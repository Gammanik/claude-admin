package main

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type Config struct {
	Addr      string
	ClaudeDir string
	DataDir   string
	Days      int
	Dev       bool
	Root      string // static root on disk (dev mode)
	Token     string // when set, every /api request needs it (cookie, ?token= or Bearer)
	PublicURL string // public https URL (Tailscale Funnel…) for the Telegram Mini App
	TgToken   string // Telegram bot token from @BotFather
}

/* ---------------- board: the only state we own ---------------- */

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
	b := &Board{path: filepath.Join(dataDir, "board.json"), Cols: map[string]string{}, Titles: map[string]string{}, Hidden: map[string]bool{}}
	if raw, err := os.ReadFile(b.path); err == nil {
		_ = json.Unmarshal(raw, b)
	}
	if b.Cols == nil {
		b.Cols = map[string]string{}
	}
	if b.Titles == nil {
		b.Titles = map[string]string{}
	}
	if b.Hidden == nil {
		b.Hidden = map[string]bool{}
	}
	if b.Topics == nil {
		b.Topics = []Topic{}
	}
	if b.TopicOf == nil {
		b.TopicOf = map[string]string{}
	}
	if fi, err := os.Stat(b.path); err == nil {
		b.mod = fi.ModTime()
	}
	return b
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
		return nil, nil, fmt.Errorf("too many topics")
	}
	byID := map[string]int{}
	out := make([]Topic, 0, len(ts))
	for _, t := range ts {
		t.ID, t.Title = strings.TrimSpace(t.ID), strings.TrimSpace(t.Title)
		if t.ID == "" || len(t.ID) > 64 || len(t.Title) > 120 {
			return nil, nil, fmt.Errorf("bad topic")
		}
		if _, dup := byID[t.ID]; dup {
			return nil, nil, fmt.Errorf("duplicate topic id")
		}
		byID[t.ID] = len(out)
		out = append(out, t)
	}
	for _, t := range out {
		if t.Parent != "" {
			if _, ok := byID[t.Parent]; !ok {
				return nil, nil, fmt.Errorf("unknown parent")
			}
		}
		p, steps := t.Parent, 0
		for p != "" {
			if p == t.ID || steps > len(out) {
				return nil, nil, fmt.Errorf("cycle")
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

/* ---------------- prices (USD per million tokens), overridable ---------------- */

type price struct {
	In  float64 `json:"in"`
	Out float64 `json:"out"`
}

var defaultPrices = map[string]price{
	"opus":   {In: 5, Out: 25},
	"sonnet": {In: 3, Out: 15},
	"haiku":  {In: 1, Out: 5},
}

func loadPrices(dataDir string) map[string]price {
	p := map[string]price{}
	for k, v := range defaultPrices {
		p[k] = v
	}
	if raw, err := os.ReadFile(filepath.Join(dataDir, "prices.json")); err == nil {
		var over map[string]price
		if json.Unmarshal(raw, &over) == nil {
			for k, v := range over {
				p[k] = v
			}
		}
	}
	return p
}

func costUSD(model string, u usage, prices map[string]price) float64 {
	m := strings.ToLower(model)
	pr, ok := price{}, false
	for fam, v := range prices {
		if strings.Contains(m, fam) {
			pr, ok = v, true
			break
		}
	}
	if !ok {
		pr = prices["sonnet"]
	}
	return (float64(u.In)*pr.In + float64(u.CacheWrite)*pr.In*1.25 + float64(u.CacheRead)*pr.In*0.1 + float64(u.Out)*pr.Out) / 1e6
}

/* ---------------- store ---------------- */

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

func (st *Store) Agents() []map[string]any {
	st.mu.Lock()
	defer st.mu.Unlock()
	now := time.Now()
	window := time.Duration(st.cfg.Days) * 24 * time.Hour
	st.board.mu.Lock()
	defer st.board.mu.Unlock()
	st.board.fresh()

	var out []map[string]any
	var order []time.Time
	for _, s := range st.sessions {
		if s.Turns == 0 && len(s.Chat) == 0 {
			continue // empty or aborted session
		}
		if st.board.Hidden[s.ID] {
			continue
		}
		last := s.LastTS
		if last.IsZero() {
			last = s.modTime
		}
		if now.Sub(last) > window {
			continue
		}
		var evp *Event
		if ev, ok := st.events.Last(s.ID); ok {
			evp = &ev
		}
		status, pending := deriveStatus(s, evp, now)
		if pending != nil && evp != nil && evp.Command != "" {
			pending["command"] = evp.Command
		}
		var prep *Event
		if pre, ok := st.events.LastPre(s.ID); ok {
			prep = &pre
		}
		phase, phaseTool, phaseArg := derivePhase(s, evp, prep, status, now)

		repo := filepath.Base(s.CWD)
		if s.CWD == "" {
			repo = "unknown"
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
		u := s.Usage()
		window := int64(200_000)
		if strings.Contains(strings.ToLower(s.Model), "1m") || s.lastCtx > window {
			window = 1_000_000
		}
		ctx := int(s.lastCtx * 100 / window)
		lastMsg := ChatMsg{Who: "agent", Text: ""}
		if n := len(s.Chat); n > 0 {
			lastMsg = s.Chat[n-1]
		}
		done, total := 0, len(s.Todos)
		for _, t := range s.Todos {
			if t.Status == "completed" {
				done++
			}
		}
		chat := s.Chat
		if chat == nil {
			chat = []ChatMsg{}
		}
		a := map[string]any{
			"id": s.ID, "name": s.ID[:min(8, len(s.ID))], "title": title, "summary": summary,
			"av": colorFor(repo), "repo": repo, "branch": s.Branch, "cwd": s.CWD, "model": s.Model,
			"col": col, "topic": st.board.TopicOf[s.ID], "status": status, "pending": pending,
			"phase": phase, "phaseTool": phaseTool, "phaseArg": phaseArg,
			"turns": s.Turns, "ctx": ctx,
			"tokIn": u.In + u.CacheWrite, "tokOut": u.Out, "cacheRead": u.CacheRead,
			"cost": costUSD(s.Model, u, st.prices), "activeSec": int(s.ActiveSec),
			"secAgo":    int(now.Sub(last).Seconds()),
			"reasoning": s.Reasoning, "lastMsg": lastMsg, "chat": chat,
			"prs": enrichPRs(s.PRs), "todos": s.Todos, "todosDone": done, "todosTotal": total,
			"resume": "cd " + shellQuote(s.CWD) + " && claude --resume " + s.ID,
			"live":   true,
		}
		out = append(out, a)
		order = append(order, last)
	}
	idx := make([]int, len(out))
	for i := range idx {
		idx[i] = i
	}
	sort.Slice(idx, func(i, j int) bool { return order[idx[i]].After(order[idx[j]]) })
	sorted := make([]map[string]any, 0, len(out))
	for _, i := range idx {
		sorted = append(sorted, out[i])
	}
	return sorted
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

/* ---------------- SSE hub ---------------- */

type Hub struct {
	mu      sync.Mutex
	clients map[chan []byte]bool
}

func (h *Hub) add() chan []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := make(chan []byte, 4)
	h.clients[c] = true
	return c
}

func (h *Hub) remove(c chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.clients, c)
}

func (h *Hub) send(msg []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		select {
		case c <- msg:
		default: // slow client: drop, it gets the next full snapshot
		}
	}
}

func sseMsg(event string, v any) []byte {
	raw, _ := json.Marshal(v)
	return []byte("event: " + event + "\ndata: " + string(raw) + "\n\n")
}

/* ---------------- HTTP ---------------- */

// space is one board: the owner's, or a guest's over its container's ~/.claude.
type space struct {
	st    *Store
	hub   *Hub
	guest *Guest
	g     *Guests
}

func newSpace(cfg Config, guest *Guest, g *Guests) *space {
	sp := &space{st: newStore(cfg), hub: &Hub{clients: map[chan []byte]bool{}}, guest: guest, g: g}
	sp.st.Poll()
	return sp
}

// watch pushes a snapshot to the open boards on every change (and every 15 s).
func (sp *space) watch(onSnap func([]map[string]any)) {
	go func() {
		lastPush := time.Now()
		for range time.Tick(time.Second) {
			if sp.st.Poll() || time.Since(lastPush) > 15*time.Second {
				snap := sp.snapshot()
				sp.hub.send(sseMsg("agents", snap))
				if onSnap != nil {
					onSnap(snap["agents"].([]map[string]any))
				}
				lastPush = time.Now()
			}
		}
	}()
}

func (sp *space) snapshot() map[string]any {
	b := sp.st.board
	b.mu.Lock()
	b.fresh()
	topics := append([]Topic{}, b.Topics...)
	topicOf := map[string]string{}
	for k, v := range b.TopicOf {
		topicOf[k] = v
	}
	b.mu.Unlock()
	agents := sp.st.Agents()
	me := map[string]any{"owner": sp.guest == nil}
	if sp.guest == nil && sp.g != nil {
		me["guests"] = sp.g.Joined()
	}
	if sp.guest != nil {
		for _, a := range agents {
			if id, _ := a["id"].(string); sp.g.Busy(id) {
				a["status"], a["phase"] = "working", "thinking"
			}
		}
		spent, limit := sp.g.Budget(sp.guest)
		key, shared := sp.g.keyFor(sp.guest)
		me = map[string]any{"guest": sp.guest.Name, "pct": sp.guest.Pct, "spent": spent, "limit": limit, "keyed": sp.g.valid(key), "ownKey": !shared}
	}
	return map[string]any{"agents": agents, "hooks": sp.st.events.HasAny(), "topics": topics, "topicOf": topicOf, "me": me}
}

func (sp *space) push() { sp.hub.send(sseMsg("agents", sp.snapshot())) }

func (sp *space) routes(files http.Handler) *http.ServeMux {
	mux := http.NewServeMux()
	if sp.guest == nil {
		mux.HandleFunc("/api/fs", fsHandler)
	}
	mux.HandleFunc("/api/agents", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, sp.snapshot())
	})
	mux.HandleFunc("/api/stream", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", 500)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		c := sp.hub.add()
		defer sp.hub.remove(c)
		_, _ = w.Write(sseMsg("agents", sp.snapshot()))
		fl.Flush()
		ping := time.NewTicker(25 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case msg := <-c:
				_, _ = w.Write(msg)
				fl.Flush()
			case <-ping.C:
				_, _ = w.Write([]byte(": ping\n\n"))
				fl.Flush()
			}
		}
	})
	mux.HandleFunc("/api/board", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", 405)
			return
		}
		var in struct {
			ID     string  `json:"id"`
			Col    *string `json:"col"`
			Title  *string `json:"title"`
			Hidden *bool   `json:"hidden"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil || in.ID == "" {
			http.Error(w, "bad request", 400)
			return
		}
		b := sp.st.board
		b.mu.Lock()
		b.fresh()
		if in.Col != nil {
			b.Cols[in.ID] = *in.Col
		}
		if in.Title != nil {
			b.Titles[in.ID] = *in.Title
		}
		if in.Hidden != nil {
			if *in.Hidden {
				b.Hidden[in.ID] = true
			} else {
				delete(b.Hidden, in.ID)
			}
		}
		err := b.save()
		b.mu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		sp.push()
		writeJSON(w, map[string]bool{"ok": true})
	})

	mux.HandleFunc("/api/topics", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "POST application/json only", 405)
			return
		}
		var in struct {
			Topics  []Topic           `json:"topics"`
			TopicOf map[string]string `json:"topicOf"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		ts, of, err := cleanTopics(in.Topics, in.TopicOf)
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		b := sp.st.board
		b.mu.Lock()
		b.Topics, b.TopicOf = ts, of
		err = b.save()
		b.mu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		sp.push()
		writeJSON(w, map[string]bool{"ok": true})
	})

	mux.HandleFunc("/api/send", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "POST application/json only", 405)
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			if u, err := url.Parse(o); err != nil || u.Host != r.Host {
				http.Error(w, "cross-origin", 403)
				return
			}
		}
		var in struct {
			ID   string `json:"id"`
			Text string `json:"text"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil || in.ID == "" || strings.TrimSpace(in.Text) == "" {
			http.Error(w, "bad request", 400)
			return
		}
		if sp.guest != nil {
			sid, err := sp.g.Ask(sp.guest, in.ID, in.Text, nil, func(sid, _ string, err error) {
				if err != nil {
					log.Printf("guests: @%s %s: %v", sp.guest.Name, sid, err)
				}
				sp.push()
			})
			switch {
			case errors.Is(err, errOverCap):
				http.Error(w, err.Error(), 429)
			case errors.Is(err, errNoKey):
				http.Error(w, err.Error(), 503)
			case errors.Is(err, errBusy):
				http.Error(w, err.Error(), 409)
			case err != nil:
				http.Error(w, err.Error(), 400)
			default:
				sp.push()
				writeJSON(w, map[string]any{"ok": true, "id": sid})
			}
			return
		}
		cwd, transcript, ok := sp.st.sessionFiles(in.ID)
		if !ok {
			http.Error(w, "unknown session", 404)
			return
		}
		for _, a := range sp.st.Agents() {
			if p, _ := a["pending"].(map[string]any); a["id"] == in.ID && p != nil {
				http.Error(w, "the agent is waiting for a permission answer: answer it in the session", 409)
				return
			}
		}
		if err := sendToSession(in.ID, cwd, transcript, in.Text); err != nil {
			log.Printf("send %s: %v", in.ID, err)
			code := 500
			if errors.Is(err, errInTerminal) {
				code = 409
			} else if errors.Is(err, errNotDelivered) {
				code = 504
			}
			http.Error(w, err.Error(), code)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/api/stop", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "POST application/json only", 405)
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			if u, err := url.Parse(o); err != nil || u.Host != r.Host {
				http.Error(w, "cross-origin", 403)
				return
			}
		}
		var in struct {
			ID string `json:"id"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil || in.ID == "" {
			http.Error(w, "bad request", 400)
			return
		}
		if sp.guest != nil {
			http.Error(w, "not for guests", 403)
			return
		}
		if _, _, ok := sp.st.sessionFiles(in.ID); !ok {
			http.Error(w, "unknown session", 404)
			return
		}
		if err := stopSession(in.ID); err != nil {
			code := 500
			if errors.Is(err, errNotRunning) {
				code = 409
			} else if strings.Contains(err.Error(), "terminal") {
				code = 409
			}
			http.Error(w, err.Error(), code)
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.Handle("/", files)
	return mux
}

func serve(cfg Config, static fs.FS) error {
	owner := newSpace(cfg, nil, nil)
	var guests *Guests
	if cfg.Token != "" {
		guests = loadGuests(cfg, owner.st)
		owner.g = guests
		guests.ServeProxy()
	}
	var tg *Telegram
	if cfg.TgToken != "" {
		tg = newTelegram(cfg.TgToken, cfg.PublicURL, cfg.DataDir)
		tg.guests = guests
		tg.deliver = func(id, text string) error {
			cwd, transcript, ok := owner.st.sessionFiles(id)
			if !ok {
				return errors.New("агент не найден")
			}
			for _, a := range owner.st.Agents() {
				if p, _ := a["pending"].(map[string]any); a["id"] == id && p != nil {
					return errors.New("агент ждёт ответа на запрос разрешения: ответь в его сессии")
				}
			}
			return sendToSession(id, cwd, transcript, text)
		}
		tg.Start()
		owner.watch(tg.OnSnapshot)
	} else {
		owner.watch(nil)
	}
	if cfg.Dev {
		go watchStatic(cfg.Root, func() { owner.hub.send(sseMsg("reload", true)) })
	}

	var files http.Handler
	if cfg.Dev {
		files = noCache(http.FileServer(http.Dir(cfg.Root)))
	} else {
		files = http.FileServer(http.FS(static))
	}
	ownerMux := owner.routes(files)
	ownerMux.HandleFunc("/api/tg-login", tgLogin(tg, cfg.Token))

	var handler http.Handler = ownerMux
	if cfg.Token != "" {
		var mu sync.Mutex
		muxes := map[string]http.Handler{}
		guestMux := func(x *Guest) http.Handler {
			mu.Lock()
			defer mu.Unlock()
			if m := muxes[x.Name]; m != nil {
				return m
			}
			sp := guests.space(x)
			sp.watch(nil)
			m := sp.routes(files)
			muxes[x.Name] = m
			return m
		}
		handler = authorize(cfg.Token, guests, ownerMux, guestMux)
	}
	if cfg.PublicURL != "" && cfg.Token != "" {
		log.Printf("phone / browser: %s/?token=%s", strings.TrimRight(cfg.PublicURL, "/"), cfg.Token)
	}
	log.Printf("suparagent → http://%s  (claude dir %s, last %d days%s)", cfg.Addr, cfg.ClaudeDir, cfg.Days, map[bool]string{true: ", dev: live reload", false: ""}[cfg.Dev])
	return http.ListenAndServe(cfg.Addr, handler)
}

// authorize: open https://host/?token=XYZ once on a device, the cookie keeps it signed in.
// The owner's token opens the owner's board, a guest's token that guest's own board.
func authorize(token string, guests *Guests, owner http.Handler, guest func(*Guest) http.Handler) http.Handler {
	isOwner := func(v string) bool { return subtle.ConstantTimeCompare([]byte(v), []byte(token)) == 1 }
	known := func(v string) bool { return isOwner(v) || guests.ByToken(v) != nil }
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if q := r.URL.Query().Get("token"); q != "" && known(q) {
			http.SetCookie(w, &http.Cookie{Name: "sa_token", Value: q, Path: "/", HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", SameSite: http.SameSiteLaxMode, MaxAge: 365 * 24 * 3600})
			u := *r.URL
			qs := u.Query()
			qs.Del("token")
			u.RawQuery = qs.Encode()
			http.Redirect(w, r, u.RequestURI(), http.StatusFound)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api/tg-login" {
			owner.ServeHTTP(w, r)
			return
		}
		tok := ""
		if c, err := r.Cookie("sa_token"); err == nil {
			tok = c.Value
		}
		if b := r.Header.Get("Authorization"); strings.HasPrefix(b, "Bearer ") {
			tok = strings.TrimPrefix(b, "Bearer ")
		}
		if isOwner(tok) {
			if as := r.URL.Query().Get("as"); as != "" { // the owner looks at a guest's board, read-only
				x := guests.ByName(as)
				if x == nil || x.TgID == 0 {
					http.Error(w, "no such guest", 404)
					return
				}
				if r.Method != http.MethodGet {
					http.Error(w, "a guest's board is read-only for you", 403)
					return
				}
				guest(x).ServeHTTP(w, r)
				return
			}
			owner.ServeHTTP(w, r)
			return
		}
		if x := guests.ByToken(tok); x != nil {
			guest(x).ServeHTTP(w, r)
			return
		}
		http.Error(w, "suparagent: open this URL with ?token=…", http.StatusUnauthorized)
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func noCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		h.ServeHTTP(w, r)
	})
}

// watchStatic polls the frontend files and fires onChange when any of them is saved.
func watchStatic(root string, onChange func()) {
	seen := map[string]time.Time{}
	for range time.Tick(400 * time.Millisecond) {
		changed := false
		for _, pat := range []string{"*.html", "*.jsx", "*.js", "*.css"} {
			files, _ := filepath.Glob(filepath.Join(root, pat))
			for _, f := range files {
				fi, err := os.Stat(f)
				if err != nil {
					continue
				}
				if t, ok := seen[f]; ok && !t.Equal(fi.ModTime()) {
					changed = true
				}
				seen[f] = fi.ModTime()
			}
		}
		if changed {
			onChange()
		}
	}
}
