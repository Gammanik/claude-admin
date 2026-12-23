package main

// The board is the only state suparagent owns: columns, names, hidden cards and topics.
// Everything else is read from Claude Code.

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Topic struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Parent    string `json:"parent"`
	Collapsed bool   `json:"collapsed,omitempty"`
}

type Board struct {
	mu      sync.Mutex
	path    string
	Cols    map[string]string `json:"cols"`
	Titles  map[string]string `json:"titles"`
	Hidden  map[string]bool   `json:"hidden"`
	Topics  []Topic           `json:"topics"`  // nested topics; slice order is the order among siblings
	TopicOf map[string]string `json:"topicOf"` // session id -> topic id
	mod     time.Time
}

func loadBoard(dataDir string) *Board {
	b := &Board{path: filepath.Join(dataDir, "board.json")}
	if raw, err := os.ReadFile(b.path); err == nil {
		_ = json.Unmarshal(raw, b)
	}
	b.Cols, b.Titles, b.TopicOf = orEmpty(b.Cols), orEmpty(b.Titles), orEmpty(b.TopicOf)
	b.Hidden = orEmpty(b.Hidden)
	if b.Topics == nil {
		b.Topics = []Topic{}
	}
	if fi, err := os.Stat(b.path); err == nil {
		b.mod = fi.ModTime()
	}
	return b
}

func orEmpty[V any](m map[string]V) map[string]V {
	if m == nil {
		return map[string]V{}
	}
	return m
}

// fresh re-reads board.json when another process (a second suparagent on the same data dir) changed it,
// so one instance never overwrites the other's edits. Caller holds mu.
func (b *Board) fresh() {
	fi, err := os.Stat(b.path)
	if err != nil || !fi.ModTime().After(b.mod) {
		return
	}
	n := loadBoard(filepath.Dir(b.path))
	b.Cols, b.Titles, b.Hidden, b.Topics, b.TopicOf, b.mod = n.Cols, n.Titles, n.Hidden, n.Topics, n.TopicOf, n.mod
}

// cleanTopics validates a client-sent topic tree: unique ids, existing parents, no cycles.
func cleanTopics(ts []Topic, of map[string]string) ([]Topic, map[string]string, error) {
	if len(ts) > 500 {
		return nil, nil, errors.New("too many topics")
	}
	byID := map[string]int{}
	out := make([]Topic, 0, len(ts))
	for _, t := range ts {
		t.ID, t.Title = strings.TrimSpace(t.ID), strings.TrimSpace(t.Title)
		if t.ID == "" || len(t.ID) > 64 || len(t.Title) > 120 {
			return nil, nil, errors.New("bad topic")
		}
		if _, dup := byID[t.ID]; dup {
			return nil, nil, errors.New("duplicate topic id")
		}
		byID[t.ID] = len(out)
		out = append(out, t)
	}
	for _, t := range out {
		if t.Parent != "" {
			if _, ok := byID[t.Parent]; !ok {
				return nil, nil, errors.New("unknown parent")
			}
		}
		p, steps := t.Parent, 0
		for p != "" {
			if p == t.ID || steps > len(out) {
				return nil, nil, errors.New("cycle")
			}
			p = out[byID[p]].Parent
			steps++
		}
	}
	clean := map[string]string{}
	for sid, tid := range of {
		if _, ok := byID[tid]; ok && sid != "" {
			clean[sid] = tid
		}
	}
	return out, clean, nil
}

// topics returns copies, safe to use without the lock.
func (b *Board) topics() ([]Topic, map[string]string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.fresh()
	return append([]Topic{}, b.Topics...), maps.Clone(b.TopicOf)
}

// change edits the board and writes it to disk.
func (b *Board) change(edit func(*Board)) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.fresh()
	edit(b)
	return b.save()
}

func (b *Board) save() error {
	raw, _ := json.MarshalIndent(b, "", "  ")
	_ = os.MkdirAll(filepath.Dir(b.path), 0o755)
	tmp := b.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, b.path); err != nil {
		return err
	}
	if fi, err := os.Stat(b.path); err == nil {
		b.mod = fi.ModTime()
	}
	return nil
}
