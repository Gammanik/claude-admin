package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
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

// server is the board over HTTP: the sessions and the open pages it pushes them to.
type server struct {
	st  *Store
	hub *Hub
}

func serve(cfg Config, static fs.FS) error {
	s := &server{st: newStore(cfg), hub: newHub()}
	s.st.Poll()

	var tg *Telegram
	if cfg.TgToken != "" {
		tg = newTelegram(cfg.TgToken, cfg.PublicURL, cfg.DataDir)
		tg.deliver = s.st.Send
		tg.Start()
	}
	go s.watch(tg)

	files := http.FileServer(http.FS(static))
	mode := ""
	if cfg.Dev {
		files = noCache(http.FileServer(http.Dir(cfg.Root)))
		mode = ", dev: live reload"
		go watchStatic(cfg.Root, func() { s.hub.send(sseMsg("reload", true)) })
	}

	mux := http.NewServeMux()
	mux.Handle("/", files)
	mux.HandleFunc("/api/agents", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, s.snapshot()) })
	mux.HandleFunc("/api/stream", s.stream)
	mux.HandleFunc("/api/fs", fsHandler)
	mux.HandleFunc("/api/board", post(s.editBoard))
	mux.HandleFunc("/api/topics", post(s.setTopics))
	mux.HandleFunc("/api/send", post(s.sendMessage))
	mux.HandleFunc("/api/stop", post(s.stopAgent))
	mux.HandleFunc("/api/tg-login", tgLogin(tg, cfg.Token))

	var handler http.Handler = mux
	if cfg.Token != "" {
		handler = authorize(cfg.Token, mux)
		if cfg.PublicURL != "" {
			log.Printf("phone / browser: %s/?token=%s", strings.TrimRight(cfg.PublicURL, "/"), cfg.Token)
		}
	}
	log.Printf("suparagent → http://%s  (claude dir %s, last %d days%s)", cfg.Addr, cfg.ClaudeDir, cfg.Days, mode)
	return http.ListenAndServe(cfg.Addr, handler)
}

// watch pushes a snapshot to the open boards and the bot on every change (and every 15 s).
func (s *server) watch(tg *Telegram) {
	lastPush := time.Now()
	for range time.Tick(time.Second) {
		if !s.st.Poll() && time.Since(lastPush) <= 15*time.Second {
			continue
		}
		snap := s.snapshot()
		s.hub.send(sseMsg("agents", snap))
		if tg != nil {
			tg.OnSnapshot(snap.Agents)
		}
		lastPush = time.Now()
	}
}

type snapshot struct {
	Agents  []Agent           `json:"agents"`
	Hooks   bool              `json:"hooks"` // false: statuses are guessed from transcripts
	Topics  []Topic           `json:"topics"`
	TopicOf map[string]string `json:"topicOf"`
}

func (s *server) snapshot() snapshot {
	topics, of := s.st.board.topics()
	return snapshot{Agents: s.st.Agents(), Hooks: s.st.events.HasAny(), Topics: topics, TopicOf: of}
}

// stream sends a full snapshot on every change (Server-Sent Events).
func (s *server) stream(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	c := s.hub.add()
	defer s.hub.remove(c)
	_, _ = w.Write(sseMsg("agents", s.snapshot()))
	fl.Flush()
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		msg := []byte(": ping\n\n")
		select {
		case <-r.Context().Done():
			return
		case msg = <-c:
		case <-ping.C:
		}
		_, _ = w.Write(msg)
		fl.Flush()
	}
}

/* ---------------- actions from the page ---------------- */

type boardEdit struct {
	ID     string  `json:"id"`
	Col    *string `json:"col"`
	Title  *string `json:"title"`
	Hidden *bool   `json:"hidden"`
}

func (s *server) editBoard(in boardEdit) error {
	if in.ID == "" {
		return errBadRequest
	}
	err := s.st.board.change(func(b *Board) {
		if in.Col != nil {
			b.Cols[in.ID] = *in.Col
		}
		if in.Title != nil {
			b.Titles[in.ID] = *in.Title
		}
		if in.Hidden != nil && *in.Hidden {
			b.Hidden[in.ID] = true
		} else if in.Hidden != nil {
			delete(b.Hidden, in.ID)
		}
	})
	return s.pushAfter(err)
}

type topicsEdit struct {
	Topics  []Topic           `json:"topics"`
	TopicOf map[string]string `json:"topicOf"`
}

func (s *server) setTopics(in topicsEdit) error {
	topics, of, err := cleanTopics(in.Topics, in.TopicOf)
	if err != nil {
		return httpError{http.StatusBadRequest, err}
	}
	return s.pushAfter(s.st.board.change(func(b *Board) { b.Topics, b.TopicOf = topics, of }))
}

func (s *server) pushAfter(err error) error {
	if err == nil {
		s.hub.send(sseMsg("agents", s.snapshot()))
	}
	return err
}

type message struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

func (s *server) sendMessage(in message) error {
	if in.ID == "" || strings.TrimSpace(in.Text) == "" {
		return errBadRequest
	}
	err := s.st.Send(in.ID, in.Text)
	if err != nil {
		log.Printf("send %s: %v", in.ID, err)
	}
	return err
}

func (s *server) stopAgent(in struct {
	ID string `json:"id"`
}) error {
	if in.ID == "" {
		return errBadRequest
	}
	return s.st.Stop(in.ID)
}

/* ---------------- HTTP helpers ---------------- */

type httpError struct {
	code int
	error
}

var errBadRequest = httpError{http.StatusBadRequest, errors.New("bad request")}

func statusOf(err error) int {
	var he httpError
	switch {
	case errors.As(err, &he):
		return he.code
	case errors.Is(err, errUnknown):
		return http.StatusNotFound
	case errors.Is(err, errWaiting), errors.Is(err, errInTerminal), errors.Is(err, errStopInTerminal), errors.Is(err, errNotRunning):
		return http.StatusConflict
	case errors.Is(err, errNotDelivered):
		return http.StatusGatewayTimeout
	}
	return http.StatusInternalServerError
}

// post wraps an action: JSON in, {"ok":true} or an error text out. Only the board's own page
// may call it: another site cannot send application/json without a CORS preflight.
func post[T any](do func(T) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "POST application/json only", http.StatusMethodNotAllowed)
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			if u, err := url.Parse(o); err != nil || u.Host != r.Host {
				http.Error(w, "cross-origin", http.StatusForbidden)
				return
			}
		}
		var in T
		err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in)
		if err != nil {
			err = errBadRequest
		} else {
			err = do(in)
		}
		if err != nil {
			http.Error(w, err.Error(), statusOf(err))
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	}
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
