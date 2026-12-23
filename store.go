package main

import (
	"hash/fnv"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Store keeps every recent session, parsed, plus the hook events and the board state.
type Store struct {
	cfg      Config
	mu       sync.Mutex
	sessions map[string]*Session // path → session
	events   *EventStore
	board    *Board
	prices   map[string]price
	lastScan time.Time
}

func newStore(cfg Config) *Store {
	return &Store{cfg: cfg, sessions: map[string]*Session{}, events: newEventStore(cfg.DataDir), board: loadBoard(cfg.DataDir), prices: loadPrices(cfg.DataDir)}
}

// Poll scans for new transcripts and reads appended lines. Returns true on change.
func (st *Store) Poll() bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	changed := false
	now := time.Now()
	window := time.Duration(st.cfg.Days) * 24 * time.Hour
	if now.Sub(st.lastScan) > 5*time.Second {
		st.lastScan = now
		files, _ := filepath.Glob(filepath.Join(st.cfg.ClaudeDir, "projects", "*", "*.jsonl"))
		for _, f := range files {
			if _, ok := st.sessions[f]; ok {
				continue
			}
			if fi, err := os.Stat(f); err == nil && now.Sub(fi.ModTime()) < window {
				st.sessions[f] = newSession(f)
			}
		}
	}
	for path, s := range st.sessions {
		c, err := s.Update()
		if err != nil {
			delete(st.sessions, path)
			changed = true
			continue
		}
		changed = changed || c
	}
	if st.events.Update() {
		changed = true
	}
	return changed
}

var palette = []string{"#6366f1", "#14b8a6", "#f43f5e", "#f59e0b", "#8b5cf6", "#0ea5e9", "#10b981", "#f97316", "#ec4899", "#06b6d4", "#84cc16", "#3b82f6"}

func colorFor(s string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return palette[int(h.Sum32())%len(palette)]
}

// Agent is one session as the board and the bot see it.
type Agent struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Title     string    `json:"title"`
	Summary   string    `json:"summary"`
	Color     string    `json:"av"`
	Repo      string    `json:"repo"`
	Branch    string    `json:"branch"`
	CWD       string    `json:"cwd"`
	Model     string    `json:"model"`
	Col       string    `json:"col"`
	Topic     string    `json:"topic"`
	Status    string    `json:"status"`
	Pending   *Pending  `json:"pending"` // null unless the agent waits for an answer
	Phase     string    `json:"phase"`
	PhaseTool string    `json:"phaseTool"`
	PhaseArg  string    `json:"phaseArg"`
	Turns     int       `json:"turns"`
	Ctx       int       `json:"ctx"` // context fill, %
	TokIn     int64     `json:"tokIn"`
	TokOut    int64     `json:"tokOut"`
	CacheRead int64     `json:"cacheRead"`
	Cost      float64   `json:"cost"` // USD
	ActiveSec int       `json:"activeSec"`
	SecAgo    int       `json:"secAgo"`
	Reasoning []string  `json:"reasoning"`
	LastMsg   ChatMsg   `json:"lastMsg"`
	Chat      []ChatMsg `json:"chat"`
	Asked     []string  `json:"asked"`
	PRs       []PR      `json:"prs"`
	Todos     []Todo    `json:"todos"`
	TodosDone int       `json:"todosDone"`
	TodosAll  int       `json:"todosTotal"`
	Resume    string    `json:"resume"` // the command that continues it in a terminal
	Live      bool      `json:"live"`   // false only in the demo data
}

// Agents lists the sessions of the last Days days, the most recent first.
func (st *Store) Agents() []Agent {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.board.mu.Lock()
	defer st.board.mu.Unlock()
	st.board.fresh()

	now := time.Now()
	window := time.Duration(st.cfg.Days) * 24 * time.Hour
	type item struct {
		seen  time.Time
		agent Agent
	}
	var items []item
	for _, s := range st.sessions {
		empty := s.Turns == 0 && len(s.Chat) == 0
		if seen := s.lastSeen(); !empty && !st.board.Hidden[s.ID] && now.Sub(seen) <= window {
			items = append(items, item{seen, st.agent(s, now)})
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].seen.After(items[j].seen) })
	out := make([]Agent, len(items))
	for i, it := range items {
		out[i] = it.agent
	}
	return out
}

// agent builds the view of one session. Caller holds the store and board locks.
func (st *Store) agent(s *Session, now time.Time) Agent {
	last, pre := st.events.Last(s.ID), st.events.LastPre(s.ID)
	status, pending := deriveStatus(s, last, now)
	if pending != nil {
		pending.Command = last.Command
	}
	phase, tool, arg := derivePhase(s, last, pre, status, now)

	repo := "unknown"
	if s.CWD != "" {
		repo = filepath.Base(s.CWD)
	}
	title := firstNonEmpty(st.board.Titles[s.ID], s.AITitle, s.Summary, firstLine(s.FirstPrompt, 60), repo)
	summary := firstLine(s.FirstPrompt, 160)
	if summary == title {
		summary = ""
	}
	col := st.board.Cols[s.ID]
	if col == "" {
		col = "current"
		if status == "done" {
			col = "done"
		}
	}
	lastMsg := ChatMsg{Who: "agent"}
	if n := len(s.Chat); n > 0 {
		lastMsg = s.Chat[n-1]
	}
	done := 0
	for _, t := range s.Todos {
		if t.Status == "completed" {
			done++
		}
	}
	u := s.Usage()
	return Agent{
		ID: s.ID, Name: s.ID[:min(8, len(s.ID))], Title: title, Summary: summary,
		Color: colorFor(repo), Repo: repo, Branch: s.Branch, CWD: s.CWD, Model: s.Model,
		Col: col, Topic: st.board.TopicOf[s.ID], Status: status, Pending: pending,
		Phase: phase, PhaseTool: tool, PhaseArg: arg,
		Turns: s.Turns, Ctx: s.contextPct(),
		TokIn: u.In + u.CacheWrite, TokOut: u.Out, CacheRead: u.CacheRead,
		Cost: costUSD(s.Model, u, st.prices), ActiveSec: int(s.ActiveSec),
		SecAgo:    int(now.Sub(s.lastSeen()).Seconds()),
		Reasoning: s.Reasoning, LastMsg: lastMsg, Chat: append([]ChatMsg{}, s.Chat...), Asked: s.Asked,
		PRs: enrichPRs(s.PRs), Todos: s.Todos, TodosDone: done, TodosAll: len(s.Todos),
		Resume: "cd " + shellQuote(s.Home) + " && claude --resume " + s.ID,
		Live:   true,
	}
}

func firstNonEmpty(vs ...string) string {
	for _, v := range vs {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// sessionFiles: the folder a session was started in and its transcript.
func (st *Store) sessionFiles(id string) (cwd, transcript string, ok bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for path, s := range st.sessions {
		if s.ID == id {
			return s.Home, path, true
		}
	}
	return "", "", false
}
