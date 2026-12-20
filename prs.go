package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"strings"
	"sync"
	"time"
)

type prInfo struct {
	status, title string
	updated       time.Time
	fetched       time.Time
	busy          bool
}

var prCache = struct {
	sync.Mutex
	m   map[string]*prInfo
	sem chan struct{}
}{m: map[string]*prInfo{}, sem: make(chan struct{}, 3)}

func enrichPRs(prs []PR) []PR {
	if len(prs) == 0 {
		return prs
	}
	out := make([]PR, len(prs))
	copy(out, prs)
	prCache.Lock()
	defer prCache.Unlock()
	for i := range out {
		u := out[i].URL
		if !strings.HasPrefix(u, "https://github.com/") {
			continue
		}
		c := prCache.m[u]
		if c == nil {
			c = &prInfo{}
			prCache.m[u] = c
		}
		if c.status != "" {
			out[i].Status, out[i].Title = c.status, c.title
			out[i].UpdatedSec = int(time.Since(c.updated).Seconds())
		}
		ttl := 3 * time.Minute
		if c.status == "merged" || c.status == "closed" {
			ttl = 6 * time.Hour
		}
		if !c.busy && time.Since(c.fetched) > ttl {
			c.busy = true
			go fetchPR(u, c)
		}
	}
	return out
}

func fetchPR(url string, c *prInfo) {
	prCache.sem <- struct{}{}
	defer func() { <-prCache.sem }()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gh", "pr", "view", url, "--json", "state,title,isDraft,updatedAt")
	cmd.Env = cleanEnv()
	b, err := cmd.Output()
	var r struct {
		State, Title string
		IsDraft      bool
		UpdatedAt    time.Time
	}
	if err == nil {
		err = json.Unmarshal(b, &r)
	}
	prCache.Lock()
	defer prCache.Unlock()
	c.busy, c.fetched = false, time.Now()
	if err != nil {
		return
	}
	c.status, c.title, c.updated = strings.ToLower(r.State), r.Title, r.UpdatedAt
	if c.status == "open" && r.IsDraft {
		c.status = "draft"
	}
}
