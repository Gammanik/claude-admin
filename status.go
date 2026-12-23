package main

// What a session is doing, from its last hook event or, without hooks, from its transcript.

import (
	"strings"
	"time"
)

// Pending is what the agent waits for the user to answer.
type Pending struct {
	Kind     string   `json:"kind"`
	Question string   `json:"question"`
	Options  []string `json:"options"`
	Command  string   `json:"command,omitempty"`
}

// Status of a session. Hook events win when present and current; otherwise
// a transcript heuristic is used (for sessions started before hooks existed).
func deriveStatus(s *Session, ev *Event, now time.Time) (status string, pending *Pending) {
	last := s.lastSeen()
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
			return "working", &Pending{Kind: "input", Question: q, Options: []string{}}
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
	last := s.lastSeen()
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
