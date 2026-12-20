package main

// Guests: other Telegram accounts get their own empty board. Their agents run
// `claude -p` in a Docker container on an internal network: no internet, no
// way to the laptop's files or local services. The only way out is a gateway
// to the API proxy on 127.0.0.1:4316, which swaps the guest's token for the
// API key and stops a guest at its share of the owner's weekly spend.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

//go:embed guest.Dockerfile
var guestDockerfile string

const (
	guestImage   = "suparagent-guest"
	guestNet     = "sa-guests"
	guestGateway = "sa-guest-gw"
	proxyAddr    = "127.0.0.1:4316"
)

type Guest struct {
	Name    string  `json:"name"` // Telegram username without @, lowercase
	TgID    int64   `json:"tgId,omitempty"`
	Token   string  `json:"token,omitempty"`
	Pct     float64 `json:"pct"`               // share of the owner's weekly spend, %
	Current string  `json:"current,omitempty"` // session the Telegram chat writes to
}

type Guests struct {
	mu      sync.Mutex
	path    string
	cfg     Config
	owner   *Store
	List    []*Guest `json:"guests"`
	Slots   int      `json:"slots"` // registrations open to anyone who writes to the bot
	mod     time.Time
	spaces  map[string]*space
	busy    map[string]bool
	docker  sync.Mutex
	ready   bool
	checked map[string]keyCheck
	week    struct {
		at   time.Time
		cost float64
	}
}

var (
	errBusy     = errors.New("the agent is still answering the previous message")
	errNoKey    = errors.New("the API key for guests isn't set up yet")
	errOverCap  = errors.New("weekly limit reached")
	uuidRe      = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	guestNameRe = regexp.MustCompile(`[^a-z0-9_]`)
)

func loadGuests(cfg Config, owner *Store) *Guests {
	g := &Guests{path: filepath.Join(cfg.DataDir, "guests.json"), cfg: cfg, owner: owner, spaces: map[string]*space{}, busy: map[string]bool{}}
	g.fresh()
	return g
}

func (g *Guests) save() {
	raw, _ := json.MarshalIndent(g, "", "  ")
	_ = os.WriteFile(g.path, raw, 0o600)
	if fi, err := os.Stat(g.path); err == nil {
		g.mod = fi.ModTime()
	}
}

// fresh re-reads guests.json when `suparagent guest` changed it: the file is the truth.
func (g *Guests) fresh() {
	fi, err := os.Stat(g.path)
	if err != nil || !fi.ModTime().After(g.mod) {
		return
	}
	var f struct {
		List  []*Guest `json:"guests"`
		Slots int      `json:"slots"`
	}
	if raw, err := os.ReadFile(g.path); err == nil && json.Unmarshal(raw, &f) == nil {
		byName := map[string]*Guest{}
		for _, x := range g.List {
			byName[x.Name] = x
		}
		for i, n := range f.List { // keep the pointers spaces hold
			if old := byName[n.Name]; old != nil {
				*old = *n
				f.List[i] = old
			}
		}
		g.List, g.Slots, g.mod = f.List, f.Slots, fi.ModTime()
	}
}

func randToken() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func (g *Guests) ByToken(tok string) *Guest {
	if tok == "" {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.fresh()
	for _, x := range g.List {
		if x.Token != "" && x.Token == tok {
			return x
		}
	}
	return nil
}

// Admit returns the guest for a Telegram account: already bound, invited by
// username, or taking one of the open slots. Nil: not a guest.
func (g *Guests) Admit(tgID int64, username string) *Guest {
	username = strings.ToLower(strings.TrimPrefix(username, "@"))
	g.mu.Lock()
	defer g.mu.Unlock()
	g.fresh()
	for _, x := range g.List {
		if x.TgID != 0 && x.TgID == tgID {
			return x
		}
	}
	var x *Guest
	if username != "" {
		if y := g.find(username); y != nil && y.TgID == 0 {
			x = y
		}
	}
	if x == nil && g.Slots > 0 {
		name := username
		if name == "" || g.find(name) != nil {
			name = fmt.Sprintf("tg%d", tgID)
		}
		x = &Guest{Name: name, Pct: 5}
		g.List = append(g.List, x)
		g.Slots--
	}
	if x == nil {
		return nil
	}
	x.TgID, x.Token = tgID, randToken()
	g.save()
	log.Printf("guests: @%s joined (telegram %d)", x.Name, tgID)
	return x
}

func (g *Guests) find(name string) *Guest {
	for _, x := range g.List {
		if x.Name == name {
			return x
		}
	}
	return nil
}

func (g *Guests) ByName(name string) *Guest {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.fresh()
	return g.find(strings.ToLower(strings.TrimPrefix(name, "@")))
}

// Joined lists the guests that came in, with the folder their agents work in.
func (g *Guests) Joined() []map[string]string {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.fresh()
	out := []map[string]string{}
	for _, x := range g.List {
		if x.TgID != 0 {
			out = append(out, map[string]string{"name": x.Name, "work": filepath.Join(g.dir(x), "home", "work")})
		}
	}
	return out
}

func (g *Guests) ByTg(id int64) *Guest {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, x := range g.List {
		if x.TgID == id {
			return x
		}
	}
	return nil
}

func (g *Guests) dir(x *Guest) string {
	return filepath.Join(g.cfg.DataDir, "guests", guestNameRe.ReplaceAllString(x.Name, "_"))
}

func (g *Guests) container(x *Guest) string {
	return "sa-guest-" + guestNameRe.ReplaceAllString(x.Name, "_")
}

// space is the guest's own board: a store over the container's ~/.claude.
func (g *Guests) space(x *Guest) *space {
	g.mu.Lock()
	defer g.mu.Unlock()
	if sp := g.spaces[x.Name]; sp != nil {
		return sp
	}
	dir := g.dir(x)
	home := filepath.Join(dir, "home")
	_ = os.MkdirAll(filepath.Join(home, ".claude", "projects"), 0o755)
	_ = os.MkdirAll(filepath.Join(home, "work"), 0o755)
	cfg := g.cfg
	cfg.ClaudeDir, cfg.DataDir, cfg.Days = filepath.Join(home, ".claude"), dir, 30
	sp := newSpace(cfg, x, g)
	g.spaces[x.Name] = sp
	return sp
}

/* ---------------- spend ---------------- */

func (st *Store) WeekCost() float64 {
	st.mu.Lock()
	defer st.mu.Unlock()
	sum := 0.0
	for _, s := range st.sessions {
		if time.Since(s.LastTS) < 7*24*time.Hour {
			sum += costUSD(s.Model, s.Usage(), st.prices)
		}
	}
	return sum
}

// Budget: what the guest spent this week and its cap, in API dollars.
func (g *Guests) Budget(x *Guest) (spent, limit float64) {
	g.mu.Lock()
	if time.Since(g.week.at) > 30*time.Second {
		g.mu.Unlock()
		c := g.owner.WeekCost()
		g.mu.Lock()
		g.week.at, g.week.cost = time.Now(), c
	}
	limit = g.week.cost * x.Pct / 100
	g.mu.Unlock()
	return g.space(x).st.WeekCost(), limit
}

func (g *Guests) apiKey() string {
	raw, _ := os.ReadFile(filepath.Join(g.cfg.DataDir, "guest-api-key"))
	return strings.TrimSpace(string(raw))
}

// keyOK: the shared key is one the API accepts.
func (g *Guests) keyOK() bool { return g.valid(g.apiKey()) }

func (g *Guests) ownKeyPath(x *Guest) string { return filepath.Join(g.dir(x), "api-key") }

// keyFor: the guest's own key if it sent one, else the owner's shared key (then the weekly cap applies).
func (g *Guests) keyFor(x *Guest) (key string, shared bool) {
	if raw, err := os.ReadFile(g.ownKeyPath(x)); err == nil && strings.TrimSpace(string(raw)) != "" {
		return strings.TrimSpace(string(raw)), false
	}
	return g.apiKey(), true
}

// SetKey stores a key (x nil: the shared one) and says whether the API accepts it; a rejected key isn't kept.
func (g *Guests) SetKey(x *Guest, k string) bool {
	k = strings.TrimSpace(k)
	if !g.valid(k) {
		return false
	}
	path := filepath.Join(g.cfg.DataDir, "guest-api-key")
	if x != nil {
		path = g.ownKeyPath(x)
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
	}
	return os.WriteFile(path, []byte(k+"\n"), 0o600) == nil
}

// valid: the API accepts the key (a free models call; accepted keys are remembered, rejected ones rechecked after a minute).
func (g *Guests) valid(k string) bool {
	if k == "" {
		return false
	}
	g.mu.Lock()
	if c, ok := g.checked[k]; ok && (c.ok || time.Since(c.at) < time.Minute) {
		g.mu.Unlock()
		return c.ok
	}
	g.mu.Unlock()
	ok := false
	req, _ := http.NewRequest("GET", "https://api.anthropic.com/v1/models", nil)
	req.Header.Set("x-api-key", k)
	req.Header.Set("anthropic-version", "2023-06-01")
	if resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req); err == nil {
		ok = resp.StatusCode == 200
		resp.Body.Close()
	}
	g.mu.Lock()
	if g.checked == nil || len(g.checked) > 50 {
		g.checked = map[string]keyCheck{}
	}
	g.checked[k] = keyCheck{ok, time.Now()}
	g.mu.Unlock()
	return ok
}

type keyCheck struct {
	ok bool
	at time.Time
}

/* ---------------- running agents ---------------- */

func docker(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, "docker", args...).CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("docker %s: %v: %s", args[0], err, strings.TrimSpace(string(out)))
	}
	return strings.TrimSpace(string(out)), nil
}

func running(name string) bool {
	out, err := docker("inspect", "-f", "{{.State.Running}}", name)
	return err == nil && out == "true"
}

// ensure starts the guest's container, the internal network and the gateway to the API proxy.
func (g *Guests) ensure(x *Guest) error {
	g.docker.Lock()
	defer g.docker.Unlock()
	if !g.ready {
		if _, err := docker("image", "inspect", guestImage); err != nil {
			cmd := exec.Command("docker", "build", "-q", "-t", guestImage, "-")
			cmd.Stdin = strings.NewReader(guestDockerfile)
			if out, err := cmd.CombinedOutput(); err != nil {
				return fmt.Errorf("docker build: %v: %s", err, out)
			}
		}
		if _, err := docker("network", "inspect", guestNet); err != nil {
			if _, err := docker("network", "create", "--internal", guestNet); err != nil {
				return err
			}
		}
		if !running(guestGateway) {
			_, _ = docker("rm", "-f", guestGateway)
			if _, err := docker("run", "-d", "--name", guestGateway, "--restart", "unless-stopped", "--read-only", "--cap-drop", "ALL",
				"--security-opt", "no-new-privileges", "--memory", "64m", guestImage,
				"socat", "TCP-LISTEN:4316,fork,reuseaddr", "TCP:host.docker.internal:4316"); err != nil {
				return err
			}
			if _, err := docker("network", "connect", "--alias", "sa-gw", guestNet, guestGateway); err != nil {
				return err
			}
		}
		g.ready = true
	}
	name := g.container(x)
	if running(name) {
		return nil
	}
	_, _ = docker("rm", "-f", name)
	_, err := docker("run", "-d", "--name", name, "--restart", "unless-stopped", "--network", guestNet,
		"--memory", "2g", "--cpus", "2", "--pids-limit", "512", "--read-only", "--tmpfs", "/tmp",
		"--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"-v", filepath.Join(g.dir(x), "home")+":/home/node",
		"-e", "ANTHROPIC_BASE_URL=http://sa-gw:4316", "-e", "ANTHROPIC_API_KEY="+x.Token,
		"-e", "DISABLE_AUTOUPDATER=1", "-e", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
		guestImage, "sleep", "infinity")
	return err
}

// Ask sends text to the guest's session sid ("" starts a new one) and returns
// at once; done gets claude's final answer or the error.
// Step is what an agent is doing right now: a tool call, or a line of text it said.
type Step struct{ Tool, Arg, Text string }

func (g *Guests) Ask(x *Guest, sid, text string, progress func(Step), done func(sid, answer string, err error)) (string, error) {
	key, shared := g.keyFor(x)
	if !g.valid(key) {
		return "", errNoKey
	}
	if spent, limit := g.Budget(x); shared && spent >= limit {
		return "", fmt.Errorf("%w: $%.2f of $%.2f", errOverCap, spent, limit)
	}
	known := false
	if sid != "" {
		_, _, known = g.space(x).st.sessionFiles(sid)
		if !known && !uuidRe.MatchString(sid) {
			return "", errors.New("unknown session")
		}
	} else {
		sid = newUUID()
	}
	g.mu.Lock()
	if g.busy[sid] {
		g.mu.Unlock()
		return "", errBusy
	}
	g.busy[sid] = true
	g.mu.Unlock()
	go func() {
		defer func() { g.mu.Lock(); delete(g.busy, sid); g.mu.Unlock() }()
		if err := g.ensure(x); err != nil {
			log.Printf("guests: %v", err)
			done(sid, "", err)
			return
		}
		flag := "--session-id"
		if known {
			flag = "--resume"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, "docker", "exec", "-i", "-w", "/home/node/work", g.container(x),
			"claude", "-p", "--dangerously-skip-permissions", "--output-format", "stream-json", "--verbose", flag, sid)
		cmd.Stdin = strings.NewReader(text)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.StdoutPipe()
		if err == nil {
			err = cmd.Start()
		}
		if err != nil {
			done(sid, "", err)
			return
		}
		answer, failed := "", false
		sc := bufio.NewScanner(out)
		sc.Buffer(make([]byte, 1<<20), 32<<20)
		for sc.Scan() {
			var ev struct {
				Type    string
				Result  string
				IsError bool `json:"is_error"`
				Message struct {
					Content []struct {
						Type, Text, Name string
						Input            json.RawMessage
					}
				}
			}
			if json.Unmarshal(sc.Bytes(), &ev) != nil {
				continue
			}
			switch ev.Type {
			case "assistant":
				for _, c := range ev.Message.Content {
					switch {
					case progress == nil:
					case c.Type == "text" && strings.TrimSpace(c.Text) != "":
						progress(Step{Text: strings.TrimSpace(c.Text)})
					case c.Type == "tool_use":
						progress(Step{Tool: c.Name, Arg: toolArg(c.Name, c.Input)})
					}
				}
			case "result":
				answer, failed = strings.TrimSpace(ev.Result), ev.IsError
			}
		}
		err = cmd.Wait()
		if err == nil && failed {
			err = errors.New(firstLine(answer, 300))
		}
		if err != nil && stderr.Len() > 0 {
			err = fmt.Errorf("%v: %s", err, firstLine(stderr.String(), 300))
		}
		done(sid, answer, err)
	}()
	return sid, nil
}

func (g *Guests) Busy(sid string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.busy[sid]
}

func (g *Guests) SetCurrent(x *Guest, sid string) {
	g.mu.Lock()
	x.Current = sid
	g.save()
	g.mu.Unlock()
}

/* ---------------- API proxy: guest token in, API key out ---------------- */

func (g *Guests) ServeProxy() {
	up, _ := url.Parse("https://api.anthropic.com")
	rp := &httputil.ReverseProxy{
		Director: func(r *http.Request) {
			r.URL.Scheme, r.URL.Host, r.Host = up.Scheme, up.Host, up.Host
			r.Header.Del("Authorization")
		},
		FlushInterval: -1,
	}
	fail := func(w http.ResponseWriter, code int, kind, msg string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]any{"type": "error", "error": map[string]string{"type": kind, "message": msg}})
	}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		x := g.ByToken(r.Header.Get("x-api-key"))
		if x == nil {
			fail(w, 401, "authentication_error", "unknown guest")
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/v1/") {
			fail(w, 404, "not_found_error", "not here")
			return
		}
		key, shared := g.keyFor(x)
		if !g.valid(key) {
			fail(w, 503, "api_error", errNoKey.Error())
			return
		}
		if spent, limit := g.Budget(x); shared && spent >= limit {
			fail(w, 429, "rate_limit_error", fmt.Sprintf("guest weekly limit reached: $%.2f of $%.2f", spent, limit))
			return
		}
		r.Header.Set("x-api-key", key)
		rp.ServeHTTP(w, r)
	})
	go func() {
		if err := http.ListenAndServe(proxyAddr, h); err != nil {
			log.Printf("guests: proxy: %v", err)
		}
	}()
}

// guestCmd: `suparagent guest add NAME [PCT]`, `guest remove NAME`, `guest slots N`, `guest list`.
func guestCmd(dataDir string, args []string) error {
	g := loadGuests(Config{DataDir: dataDir}, nil)
	usage := errors.New("usage: suparagent guest add <telegram username> [percent of your weekly spend, default 5] | remove <name> | slots <n> | list")
	if len(args) == 0 {
		return usage
	}
	name := ""
	if len(args) > 1 {
		name = strings.ToLower(strings.TrimPrefix(args[1], "@"))
	}
	switch {
	case args[0] == "add" && name != "":
		pct := 5.0
		if len(args) > 2 {
			if _, err := fmt.Sscan(args[2], &pct); err != nil {
				return usage
			}
		}
		if x := g.find(name); x != nil {
			x.Pct = pct
		} else {
			g.List = append(g.List, &Guest{Name: name, Pct: pct})
		}
	case args[0] == "remove" && name != "":
		for i, x := range g.List {
			if x.Name == name {
				g.List = append(g.List[:i], g.List[i+1:]...)
				break
			}
		}
	case args[0] == "slots" && name != "":
		if _, err := fmt.Sscan(name, &g.Slots); err != nil {
			return usage
		}
	case args[0] != "list":
		return usage
	}
	g.save()
	for _, x := range g.List {
		state := "waits for /start"
		if x.TgID != 0 {
			state = fmt.Sprintf("joined (telegram %d)", x.TgID)
		}
		fmt.Printf("@%s  %.0f%% of your weekly spend  %s\n", x.Name, x.Pct, state)
	}
	fmt.Printf("open slots: %d\n", g.Slots)
	return nil
}
