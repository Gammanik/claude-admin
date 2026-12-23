package main

// Incremental parser for Claude Code session transcripts:
// ~/.claude/projects/<project>/<sessionId>.jsonl (append-only JSONL).

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type ChatMsg struct {
	Who  string `json:"who"` // "user" | "agent"
	Text string `json:"text"`
}

type Todo struct {
	Content string `json:"content"`
	Status  string `json:"status"` // pending | in_progress | completed
}

type PR struct {
	ID         string `json:"id"`
	Repo       string `json:"repo"`
	Num        int    `json:"num"`
	URL        string `json:"url"`
	Status     string `json:"status"`
	Title      string `json:"title"`
	UpdatedSec int    `json:"updatedSec,omitempty"`
}

type usage struct {
	In, Out, CacheRead, CacheWrite int64
}

// Session is the parsed state of one transcript; it is updated in place as
// new lines are appended to the file.
type Session struct {
	ID   string
	Path string

	offset  int64
	partial []byte
	modTime time.Time

	CWD, Branch, Model string
	Home               string // where the session was started: Claude Code resumes it only from there
	AITitle, Summary   string
	FirstPrompt        string
	Asked              []string // what the user wrote in the current turn, mid-turn messages included
	Turns              int
	FirstTS, LastTS    time.Time
	ActiveSec          float64
	prevTS             time.Time

	msgUsage map[string]usage // assistant message id → last usage seen (lines repeat it per content block)
	lastCtx  int64            // context tokens of the last main-thread assistant reply

	Chat      []ChatMsg
	Reasoning []string
	Todos     []Todo
	PRs       []PR

	LastKind      string // "user" | "assistant" | "tool_result"
	LastToolError bool
	LastToolUse   bool   // last main-thread assistant line ended with a tool_use
	LastTool      string // name of that tool
	LastToolArg   string // its main argument: command, file, pattern, url…
}

const (
	maxChat      = 40
	maxMsgChars  = 6000
	maxReasoning = 8
	activeGap    = 120 * time.Second // gaps longer than this don't count as "thinking"
)

func newSession(path string) *Session {
	return &Session{
		ID:       strings.TrimSuffix(filepath.Base(path), ".jsonl"),
		Path:     path,
		msgUsage: map[string]usage{},
	}
}

// Update reads whatever was appended since the last call.
func (s *Session) Update() (changed bool, err error) {
	st, err := os.Stat(s.Path)
	if err != nil {
		return false, err
	}
	if st.Size() < s.offset { // truncated or rewritten → start over
		*s = *newSession(s.Path)
	}
	if st.Size() == s.offset {
		return false, nil
	}
	f, err := os.Open(s.Path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	if _, err := f.Seek(s.offset, io.SeekStart); err != nil {
		return false, err
	}
	r := bufio.NewReaderSize(f, 1<<20)
	for {
		line, err := r.ReadBytes('\n')
		s.offset += int64(len(line))
		if err != nil { // no trailing newline yet: keep for next round
			s.partial = append(s.partial, line...)
			break
		}
		if len(s.partial) > 0 {
			line = append(s.partial, line...)
			s.partial = nil
		}
		s.handleLine(bytes.TrimSpace(line))
	}
	s.modTime = st.ModTime()
	return true, nil
}

type rawLine struct {
	Type        string `json:"type"`
	Timestamp   string `json:"timestamp"`
	CWD         string `json:"cwd"`
	GitBranch   string `json:"gitBranch"`
	IsSidechain bool   `json:"isSidechain"`
	IsMeta      bool   `json:"isMeta"`
	IsCompact   bool   `json:"isCompactSummary"`
	Origin      origin `json:"origin"`
	Attachment  struct {
		Type   string          `json:"type"`
		Prompt json.RawMessage `json:"prompt"`
		Origin origin          `json:"origin"`
	} `json:"attachment"`
	Message json.RawMessage `json:"message"`
	Summary string          `json:"summary"`
	// metadata lines (ai-title, agent-name, pr-link): field names vary by version
	Title        string `json:"title"`
	AITitle      string `json:"aiTitle"`
	AgentName    string `json:"agentName"`
	Name         string `json:"name"`
	PRNumber     int    `json:"prNumber"`
	PRRepository string `json:"prRepository"`
	PRURL        string `json:"prUrl"`
}

// origin says who wrote a prompt: "human", "peer", "task-notification"; empty in older transcripts.
type origin struct {
	Kind string `json:"kind"`
}

type rawMessage struct {
	ID      string          `json:"id"`
	Role    string          `json:"role"`
	Model   string          `json:"model"`
	Content json.RawMessage `json:"content"`
	Usage   *struct {
		Input      int64 `json:"input_tokens"`
		Output     int64 `json:"output_tokens"`
		CacheRead  int64 `json:"cache_read_input_tokens"`
		CacheWrite int64 `json:"cache_creation_input_tokens"`
	} `json:"usage"`
}

type rawBlock struct {
	Type    string          `json:"type"`
	Text    string          `json:"text"`
	Name    string          `json:"name"`
	Input   json.RawMessage `json:"input"`
	IsError bool            `json:"is_error"`
	Content json.RawMessage `json:"content"`
}

func (s *Session) handleLine(b []byte) {
	if len(b) == 0 {
		return
	}
	var l rawLine
	if json.Unmarshal(b, &l) != nil {
		return
	}
	if ts, err := time.Parse(time.RFC3339Nano, l.Timestamp); err == nil {
		if s.FirstTS.IsZero() {
			s.FirstTS = ts
		}
		if !s.prevTS.IsZero() {
			if gap := ts.Sub(s.prevTS); gap > 0 && gap < activeGap {
				s.ActiveSec += gap.Seconds()
			}
		}
		s.prevTS = ts
		if ts.After(s.LastTS) {
			s.LastTS = ts
		}
	}
	if l.CWD != "" {
		s.CWD = l.CWD
		if s.Home == "" || notAlnum.ReplaceAllString(l.CWD, "-") == filepath.Base(filepath.Dir(s.Path)) {
			s.Home = l.CWD
		}
	}
	if l.GitBranch != "" {
		s.Branch = l.GitBranch
	}

	switch l.Type {
	case "summary":
		if l.Summary != "" {
			s.Summary = l.Summary
		}
		return
	case "ai-title", "agent-name":
		for _, v := range []string{l.AITitle, l.Title, l.AgentName, l.Name} {
			if v != "" {
				s.AITitle = v
				break
			}
		}
		return
	case "pr-link":
		if l.PRNumber > 0 {
			repo := l.PRRepository
			if i := strings.LastIndex(repo, "/"); i >= 0 {
				repo = repo[i+1:]
			}
			pr := PR{ID: repo + "-#" + itoa(l.PRNumber), Repo: repo, Num: l.PRNumber, URL: l.PRURL, Status: "open", Title: "#" + itoa(l.PRNumber)}
			for _, p := range s.PRs {
				if p.ID == pr.ID {
					return
				}
			}
			s.PRs = append(s.PRs, pr)
		}
		return
	case "attachment": // a message sent while the agent was working
		if at := l.Attachment; at.Type == "queued_command" && at.Origin.Kind == "human" && !l.IsSidechain {
			asked := s.Asked
			s.handleUser(at.Prompt)
			s.Asked = append(asked[:len(asked):len(asked)], s.Asked...)
		}
		return
	case "user", "assistant":
	default:
		return
	}
	if l.IsSidechain || len(l.Message) == 0 { // subagent traffic: not part of the main chat
		if l.IsSidechain && l.Type == "assistant" {
			s.addUsage(l.Message, false)
		}
		return
	}
	if l.Type == "assistant" {
		s.handleAssistant(l.Message)
	} else if !l.IsMeta && !l.IsCompact {
		var m rawMessage
		if json.Unmarshal(l.Message, &m) != nil {
			return
		}
		asked := s.Asked
		s.handleUser(m.Content)
		if k := l.Origin.Kind; k != "" && k != "human" {
			s.Asked = asked
		}
	}
}

func (s *Session) addUsage(raw json.RawMessage, main bool) *rawMessage {
	var m rawMessage
	if json.Unmarshal(raw, &m) != nil {
		return nil
	}
	if m.Usage != nil {
		u := usage{m.Usage.Input, m.Usage.Output, m.Usage.CacheRead, m.Usage.CacheWrite}
		key := m.ID
		if key == "" {
			key = "anon-" + itoa(len(s.msgUsage))
		}
		s.msgUsage[key] = u
		if main {
			s.lastCtx = u.In + u.CacheRead + u.CacheWrite
		}
	}
	return &m
}

func (s *Session) handleAssistant(raw json.RawMessage) {
	m := s.addUsage(raw, true)
	if m == nil {
		return
	}
	if m.Model != "" && m.Model != "<synthetic>" {
		s.Model = m.Model
	}
	blocks := parseBlocks(m.Content)
	for _, bl := range blocks {
		switch bl.Type {
		case "text":
			t := strings.TrimSpace(bl.Text)
			if t == "" {
				continue
			}
			s.pushChat("agent", t)
			s.pushReasoning(firstLine(t, 140))
			s.LastKind, s.LastToolUse = "assistant", false
		case "tool_use":
			s.pushReasoning(toolLine(bl.Name, bl.Input))
			s.LastTool, s.LastToolArg = bl.Name, toolArg(bl.Name, bl.Input)
			if bl.Name == "TodoWrite" {
				var in struct {
					Todos []Todo `json:"todos"`
				}
				if json.Unmarshal(bl.Input, &in) == nil {
					s.Todos = in.Todos
				}
			}
			s.LastKind, s.LastToolUse = "assistant", true
		}
	}
}

func (s *Session) handleUser(content json.RawMessage) {
	// content is either a plain string (a prompt) or blocks (tool results / prompt parts)
	var str string
	if json.Unmarshal(content, &str) == nil {
		s.userText(str)
		return
	}
	for _, bl := range parseBlocks(content) {
		switch bl.Type {
		case "tool_result":
			s.LastKind = "tool_result"
			s.LastToolError = bl.IsError
			if bl.IsError {
				s.pushReasoning("✗ " + firstLine(blockText(bl.Content), 120))
			}
		case "text":
			s.userText(bl.Text)
		}
	}
}

// Claude Code names a project folder after its path, with every other character turned into "-".
var notAlnum = regexp.MustCompile(`[^a-zA-Z0-9]`)

var pastedTag = regexp.MustCompile(`</?pasted_content[^>]*>\n?`)

func (s *Session) userText(raw string) {
	raw = pastedTag.ReplaceAllString(raw, "")
	t := strings.TrimSpace(raw)
	if t == "" || strings.HasPrefix(t, "<") { // slash-command wrappers, reminders, local command output
		return
	}
	if s.FirstPrompt == "" {
		s.FirstPrompt = t
	}
	s.Turns++
	s.Asked = []string{t}
	s.pushChat("user", strings.Trim(raw, "\r\n")) // spaces and blank lines as typed
	s.LastKind, s.LastToolError, s.LastToolUse = "user", false, false
}

func (s *Session) pushChat(who, t string) {
	if len(t) > maxMsgChars {
		t = t[:maxMsgChars] + "…"
	}
	s.Chat = append(s.Chat, ChatMsg{Who: who, Text: t})
	if len(s.Chat) > maxChat {
		s.Chat = s.Chat[len(s.Chat)-maxChat:]
	}
}

func (s *Session) pushReasoning(line string) {
	if line == "" {
		return
	}
	s.Reasoning = append(s.Reasoning, line)
	if len(s.Reasoning) > maxReasoning {
		s.Reasoning = s.Reasoning[len(s.Reasoning)-maxReasoning:]
	}
}

// lastSeen is the time of the last transcript line, or of the file when lines carry no time.
func (s *Session) lastSeen() time.Time {
	if s.LastTS.IsZero() {
		return s.modTime
	}
	return s.LastTS
}

func (s *Session) contextPct() int {
	window := int64(200_000)
	if strings.Contains(strings.ToLower(s.Model), "1m") || s.lastCtx > window {
		window = 1_000_000
	}
	return int(s.lastCtx * 100 / window)
}

func (s *Session) Usage() usage {
	var t usage
	for _, u := range s.msgUsage {
		t.In += u.In
		t.Out += u.Out
		t.CacheRead += u.CacheRead
		t.CacheWrite += u.CacheWrite
	}
	return t
}

func parseBlocks(raw json.RawMessage) []rawBlock {
	var bs []rawBlock
	if json.Unmarshal(raw, &bs) == nil {
		return bs
	}
	var str string
	if json.Unmarshal(raw, &str) == nil {
		return []rawBlock{{Type: "text", Text: str}}
	}
	return nil
}

func blockText(raw json.RawMessage) string {
	var str string
	if json.Unmarshal(raw, &str) == nil {
		return str
	}
	var sb strings.Builder
	for _, b := range parseBlocks(raw) {
		sb.WriteString(b.Text)
	}
	return sb.String()
}

func toolLine(name string, input json.RawMessage) string {
	var in map[string]any
	_ = json.Unmarshal(input, &in)
	str := func(k string) string { v, _ := in[k].(string); return v }
	switch name {
	case "Bash":
		return "$ " + firstLine(str("command"), 120)
	case "Read", "Write", "Edit", "MultiEdit", "NotebookEdit":
		return "→ " + name + " " + shortPath(str("file_path"))
	case "Grep", "Glob":
		return "→ " + name + " " + firstLine(str("pattern"), 80)
	case "TodoWrite":
		return "→ updated todos"
	case "Task", "Agent":
		return "→ subagent: " + firstLine(str("description"), 80)
	case "WebFetch":
		return "→ fetch " + firstLine(str("url"), 80)
	case "WebSearch":
		return "→ search " + firstLine(str("query"), 80)
	}
	return "→ " + name
}

// toolArg is the one argument worth showing on a card for a tool call.
func toolArg(name string, input json.RawMessage) string {
	var in map[string]any
	if json.Unmarshal(input, &in) != nil {
		return ""
	}
	str := func(k string) string { v, _ := in[k].(string); return v }
	switch name {
	case "Bash":
		return firstLine(str("command"), 200)
	case "Read", "Write", "Edit", "MultiEdit", "NotebookEdit":
		return shortPath(firstNonEmpty(str("file_path"), str("notebook_path")))
	case "Grep":
		if p := str("path"); p != "" {
			return firstLine(str("pattern"), 120) + "  in " + shortPath(p)
		}
		return firstLine(str("pattern"), 160)
	case "Glob":
		return firstLine(str("pattern"), 160)
	case "WebFetch":
		return firstLine(str("url"), 200)
	case "WebSearch":
		return firstLine(str("query"), 200)
	case "Task", "Agent":
		return firstLine(firstNonEmpty(str("description"), str("prompt")), 160)
	case "TodoWrite":
		return ""
	}
	for _, k := range []string{"command", "query", "url", "path", "file_path", "name", "title"} { // MCP and others: first obvious string
		if v := str(k); v != "" {
			return firstLine(v, 160)
		}
	}
	return ""
}

func firstLine(s string, max int) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	r := []rune(s)
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

func shortPath(p string) string {
	parts := strings.Split(filepath.ToSlash(p), "/")
	if len(parts) > 2 {
		return ".../" + strings.Join(parts[len(parts)-2:], "/")
	}
	return p
}

func itoa(n int) string { return strconv.Itoa(n) }
