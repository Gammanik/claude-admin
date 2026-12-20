package main

// Hook side (`suparagent hook`): Claude Code pipes a JSON payload to stdin for
// every configured hook event; we append one line to events.jsonl and exit.
// It must be fast and must never block or print: stdout of some hooks is
// interpreted by Claude Code.
//
// Server side: EventStore tails events.jsonl and keeps the latest event per session.

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Event struct {
	TS      time.Time `json:"ts"`
	Event   string    `json:"event"`
	Session string    `json:"session"`
	CWD     string    `json:"cwd,omitempty"`
	Message string    `json:"message,omitempty"`
	Kind    string    `json:"kind,omitempty"` // notification_type, when Claude Code sends it
	Tool    string    `json:"tool,omitempty"`
	Command string    `json:"command,omitempty"`
	Arg     string    `json:"arg,omitempty"` // main argument of the tool call
}

const maxEventsFile = 50 << 20

func runHook(dataDir string) {
	defer os.Exit(0) // never fail the agent because of the dashboard
	raw, _ := io.ReadAll(io.LimitReader(os.Stdin, 4<<20))
	var in struct {
		Event   string          `json:"hook_event_name"`
		Session string          `json:"session_id"`
		CWD     string          `json:"cwd"`
		Message string          `json:"message"`
		Kind    string          `json:"notification_type"`
		Tool    string          `json:"tool_name"`
		Input   json.RawMessage `json:"tool_input"`
	}
	if json.Unmarshal(raw, &in) != nil || in.Session == "" {
		return
	}
	ev := Event{TS: time.Now().UTC(), Event: in.Event, Session: in.Session, CWD: in.CWD, Message: firstLine(in.Message, 300), Kind: in.Kind, Tool: in.Tool}
	if in.Tool != "" {
		ev.Arg = toolArg(in.Tool, in.Input)
		if in.Tool == "Bash" {
			ev.Command = ev.Arg
		}
	}
	b, _ := json.Marshal(ev)
	_ = os.MkdirAll(dataDir, 0o755)
	path := filepath.Join(dataDir, "events.jsonl")
	if st, err := os.Stat(path); err == nil && st.Size() > maxEventsFile {
		_ = os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	_, _ = f.Write(append(b, '\n')) // one write call: appends stay line-atomic
	_ = f.Close()
}

type EventStore struct {
	mu      sync.Mutex
	path    string
	offset  int64
	partial []byte
	last    map[string]Event // session → latest event
	lastPre map[string]Event // session → latest PreToolUse (what a permission prompt is about)
}

func newEventStore(dataDir string) *EventStore {
	return &EventStore{path: filepath.Join(dataDir, "events.jsonl"), last: map[string]Event{}, lastPre: map[string]Event{}}
}

// Update reads appended events; returns true when anything new arrived.
func (e *EventStore) Update() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	st, err := os.Stat(e.path)
	if err != nil {
		return false
	}
	if st.Size() < e.offset { // rotated
		e.offset, e.partial = 0, nil
	}
	if st.Size() == e.offset {
		return false
	}
	f, err := os.Open(e.path)
	if err != nil {
		return false
	}
	defer f.Close()
	_, _ = f.Seek(e.offset, io.SeekStart)
	r := bufio.NewReader(f)
	changed := false
	for {
		line, err := r.ReadBytes('\n')
		e.offset += int64(len(line))
		if err != nil {
			e.partial = append(e.partial, line...)
			break
		}
		if len(e.partial) > 0 {
			line = append(e.partial, line...)
			e.partial = nil
		}
		var ev Event
		if json.Unmarshal(line, &ev) != nil || ev.Session == "" {
			continue
		}
		if p, ok := e.last[ev.Session]; ok && ev.Event == "SubagentStop" && turnOver(p) {
			continue // a subagent finishing after the turn ended (Claude Code sends one after every Stop) is not work
		}
		e.last[ev.Session] = ev
		if ev.Event == "PreToolUse" {
			e.lastPre[ev.Session] = ev
		}
		changed = true
	}
	return changed
}

func turnOver(ev Event) bool {
	return ev.Event == "Stop" || ev.Event == "SessionEnd" || (ev.Event == "Notification" && ev.Kind == "idle_prompt")
}

func (e *EventStore) Last(session string) (Event, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	ev, ok := e.last[session]
	return ev, ok
}

func (e *EventStore) LastPre(session string) (Event, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	ev, ok := e.lastPre[session]
	return ev, ok
}

func (e *EventStore) HasAny() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.last) > 0
}

// Status of a session. Hook events win when present and current; otherwise
// a transcript heuristic is used (for sessions started before hooks existed).
func deriveStatus(s *Session, ev *Event, now time.Time) (status string, pending map[string]any) {
	last := s.LastTS
	if last.IsZero() {
		last = s.modTime
	}
	if ev != nil && !ev.TS.Before(last.Add(-5*time.Second)) {
		idle := now.Sub(maxTime(ev.TS, last))
		switch ev.Event {
		case "SessionEnd":
			return "done", nil
		case "Stop":
			return "review", nil
		case "Notification":
			msg := strings.ToLower(ev.Message)
			if ev.Kind == "idle_prompt" || strings.Contains(msg, "waiting for your input") {
				return "review", nil
			}
			q := ev.Message
			if q == "" {
				q = "needs your input"
			}
			return "working", map[string]any{"kind": "input", "question": q, "options": []any{}}
		default: // UserPromptSubmit, PreToolUse, PostToolUse, SubagentStop, SessionStart, PreCompact
			if ev.Event == "SessionStart" && s.Turns == 0 {
				return "review", nil
			}
			if idle > 15*time.Minute { // agent died mid-turn without a Stop
				return "thinking", nil
			}
			return "working", nil
		}
	}
	age := now.Sub(last)
	switch {
	case age < 90*time.Second:
		if s.LastKind == "assistant" && !s.LastToolUse && age > 20*time.Second {
			return "review", nil
		}
		return "working", nil
	case s.LastToolError && age < time.Hour:
		return "error", nil
	case age < 48*time.Hour:
		if s.LastKind == "assistant" && !s.LastToolUse {
			return "review", nil
		}
		return "thinking", nil
	}
	return "done", nil
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// Phase is the fine-grained "what is it doing right now" shown as an icon on the card:
// prompt (prompt sent, model thinking) · tool (running a tool) · thinking (tool done,
// model reading the result) · permission (waiting for your approval) · done (turn
// finished, your move) · ended (session closed) · stalled (working, but silent >15 min).
func derivePhase(s *Session, ev *Event, pre *Event, status string, now time.Time) (phase, tool, arg string) {
	last := s.LastTS
	if last.IsZero() {
		last = s.modTime
	}
	if ev != nil && !ev.TS.Before(last.Add(-5*time.Second)) {
		switch ev.Event {
		case "UserPromptSubmit":
			phase = "prompt"
		case "PreToolUse":
			phase, tool, arg = "tool", ev.Tool, ev.Arg
		case "PostToolUse", "SubagentStop", "PreCompact":
			phase = "thinking"
		case "Notification":
			phase = "permission"
			if status == "review" {
				phase = "done"
			} else if pre != nil && ev.TS.Sub(pre.TS) < 10*time.Minute {
				tool, arg = pre.Tool, pre.Arg // the call that is waiting for approval
			}
		case "Stop":
			phase = "done"
		case "SessionEnd":
			phase = "ended"
		case "SessionStart":
			phase = "done"
		}
		if status == "thinking" && (phase == "prompt" || phase == "tool" || phase == "thinking") {
			phase = "stalled"
		}
		if phase != "" {
			return phase, tool, arg
		}
	}
	switch status {
	case "done":
		return "ended", "", ""
	case "review":
		return "done", "", ""
	case "error":
		return "stalled", s.LastTool, s.LastToolArg
	case "working":
		switch {
		case s.LastKind == "user":
			return "prompt", "", ""
		case s.LastToolUse:
			return "tool", s.LastTool, s.LastToolArg
		default:
			return "thinking", "", ""
		}
	}
	if s.LastToolUse || s.LastKind == "user" || s.LastKind == "tool_result" {
		return "stalled", "", ""
	}
	return "done", "", ""
}
