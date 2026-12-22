package main

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTranscriptParse(t *testing.T) {
	s := newSession("testdata/session.jsonl")
	if _, err := s.Update(); err != nil {
		t.Fatal(err)
	}
	u := s.Usage()
	// msg_1 counted once (last usage), msg_2, msg_3, plus the sidechain reply
	if u.Out != 80+20+30+5 || u.In != 100+10+20+5 || u.CacheRead != 1000+3000+4000 {
		t.Fatalf("usage = %+v", u)
	}
	if s.lastCtx != 20+4000+100 {
		t.Fatalf("lastCtx = %d", s.lastCtx)
	}
	if s.AITitle != "Payments event sourcing" || s.Branch != "feat/es" || s.Model != "claude-opus-4-5" {
		t.Fatalf("meta: %q %q %q", s.AITitle, s.Branch, s.Model)
	}
	if s.Turns != 1 || len(s.Todos) != 3 || s.Todos[0].Status != "completed" {
		t.Fatalf("turns %d todos %+v", s.Turns, s.Todos)
	}
	if got := s.Chat[len(s.Chat)-1].Text; got != "Fixed the ledger test. Ready for review?" {
		t.Fatalf("last chat %q", got)
	}
	if s.ActiveSec != 60 {
		t.Fatalf("active %v", s.ActiveSec)
	}
	for _, m := range s.Chat {
		if m.Text == "subagent noise" {
			t.Fatal("sidechain leaked into chat")
		}
	}
}

func TestIncrementalAppend(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "s.jsonl")
	all, _ := os.ReadFile("testdata/session.jsonl")
	cut := len(all) / 2
	_ = os.WriteFile(p, all[:cut], 0o644) // ends mid-line
	s := newSession(p)
	_, _ = s.Update()
	f, _ := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0o644)
	_, _ = f.Write(all[cut:])
	f.Close()
	_, _ = s.Update()
	ref := newSession("testdata/session.jsonl")
	_, _ = ref.Update()
	if s.Usage() != ref.Usage() || s.Turns != ref.Turns || len(s.Chat) != len(ref.Chat) {
		t.Fatalf("incremental %+v vs full %+v", s.Usage(), ref.Usage())
	}
}

func TestStatusFromHooks(t *testing.T) {
	s := newSession("testdata/session.jsonl")
	_, _ = s.Update()
	now := s.LastTS.Add(30 * time.Second)
	cases := []struct {
		ev   Event
		want string
		need bool
	}{
		{Event{TS: s.LastTS, Event: "PreToolUse"}, "working", false},
		{Event{TS: s.LastTS, Event: "Stop"}, "review", false},
		{Event{TS: s.LastTS, Event: "Notification", Message: "Claude needs your permission to use Bash"}, "working", true},
		{Event{TS: s.LastTS, Event: "Notification", Message: "Claude is waiting for your input"}, "review", false},
		{Event{TS: s.LastTS, Event: "SessionEnd"}, "done", false},
	}
	for _, c := range cases {
		ev := c.ev
		got, pending := deriveStatus(s, &ev, now)
		if got != c.want || (pending != nil) != c.need {
			t.Errorf("%s/%q → %s pending=%v", ev.Event, ev.Message, got, pending)
		}
	}
}

func TestPhase(t *testing.T) {
	s := newSession("testdata/session.jsonl")
	_, _ = s.Update()
	now := s.LastTS.Add(10 * time.Second)
	cases := []struct {
		ev         Event
		phase, tol string
	}{
		{Event{TS: s.LastTS, Event: "UserPromptSubmit"}, "prompt", ""},
		{Event{TS: s.LastTS, Event: "PreToolUse", Tool: "Bash"}, "tool", "Bash"},
		{Event{TS: s.LastTS, Event: "PostToolUse", Tool: "Bash"}, "thinking", ""},
		{Event{TS: s.LastTS, Event: "Notification", Message: "Claude needs your permission to use Bash"}, "permission", ""},
		{Event{TS: s.LastTS, Event: "Stop"}, "done", ""},
		{Event{TS: s.LastTS, Event: "SessionEnd"}, "ended", ""},
	}
	for _, c := range cases {
		ev := c.ev
		st, _ := deriveStatus(s, &ev, now)
		ph, tool, _ := derivePhase(s, &ev, nil, st, now)
		if ph != c.phase || tool != c.tol {
			t.Errorf("%s → %s/%s, want %s/%s", ev.Event, ph, tool, c.phase, c.tol)
		}
	}
	// stale PreToolUse → stalled
	ev := Event{TS: s.LastTS, Event: "PreToolUse", Tool: "Bash"}
	late := s.LastTS.Add(20 * time.Minute)
	st, _ := deriveStatus(s, &ev, late)
	if ph, _, _ := derivePhase(s, &ev, nil, st, late); ph != "stalled" {
		t.Errorf("stale tool → %s", ph)
	}
}

func TestTelegramInitData(t *testing.T) {
	tg := &Telegram{token: "123:ABC", Owner: 42, phases: map[string]string{}}
	sign := func(vals url.Values) string {
		keys := make([]string, 0)
		for k := range vals {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var lines []string
		for _, k := range keys {
			lines = append(lines, k+"="+vals.Get(k))
		}
		secret := hmacSHA256([]byte("WebAppData"), []byte(tg.token))
		vals.Set("hash", hex.EncodeToString(hmacSHA256(secret, []byte(strings.Join(lines, "\n")))))
		return vals.Encode()
	}
	now := strconv.FormatInt(time.Now().Unix(), 10)
	good := sign(url.Values{"auth_date": {now}, "user": {`{"id":42,"first_name":"Nick","username":"nick"}`}, "query_id": {"q"}})
	if id, ok := tg.InitDataUser(good); !ok || id != 42 {
		t.Fatal("valid initData rejected")
	}
	if _, ok := tg.InitDataUser(strings.Replace(good, "Nick", "Eve", 1)); ok {
		t.Fatal("tampered initData accepted")
	}
	old := sign(url.Values{"auth_date": {"1000"}, "user": {`{"id":42}`}})
	if _, ok := tg.InitDataUser(old); ok {
		t.Fatal("stale initData accepted")
	}
}

func TestAsked(t *testing.T) {
	s := newSession("x")
	for _, l := range []string{
		`{"type":"user","message":{"content":"старый вопрос"}}`,
		`{"type":"user","origin":{"kind":"human"},"message":{"content":"новый вопрос"}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"<pasted_content id=\"a\">\nлог\n</pasted_content>\nи вот","origin":{"kind":"human"}}}`,
		`{"type":"attachment","attachment":{"type":"queued_command","prompt":"фон закончил","origin":{"kind":"task-notification"}}}`,
		`{"type":"user","origin":{"kind":"peer"},"message":{"content":"от другого агента"}}`,
		`{"type":"user","isCompactSummary":true,"message":{"content":"This session is being continued"}}`,
	} {
		s.handleLine([]byte(l))
	}
	if got := strings.Join(s.Asked, "|"); got != "новый вопрос|лог\nи вот" {
		t.Fatalf("asked %q", got)
	}
	if len(s.Chat) != 4 {
		t.Fatalf("chat %+v", s.Chat)
	}
}

func TestHome(t *testing.T) {
	s := newSession("/p/-Users-me-notes/x.jsonl")
	for _, d := range []string{"/Users/me/notes", "/Users/me/notes/работа"} {
		s.handleLine([]byte(`{"type":"user","cwd":"` + d + `","message":{"content":"a"}}`))
	}
	if s.Home != "/Users/me/notes" || s.CWD != "/Users/me/notes/работа" {
		t.Fatalf("home %q cwd %q", s.Home, s.CWD)
	}
}

func TestAddressee(t *testing.T) {
	tg := newTelegram("", "", t.TempDir())
	tg.current = "a"
	if got := tg.addressee(); got != "a" {
		t.Fatalf("nobody else wrote: %q", got)
	}
	tg.lastFrom = "b"
	if got := tg.addressee(); got != "" {
		t.Fatalf("another agent wrote last, must ask: %q", got)
	}
}

type tgFake struct {
	mu   sync.Mutex
	sent []map[string]any
}

func (f *tgFake) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method == "GET" { // a file
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("pic")), Header: http.Header{}}, nil
	}
	var m map[string]any
	_ = json.NewDecoder(r.Body).Decode(&m)
	m["method"] = path.Base(r.URL.Path)
	f.sent = append(f.sent, m)
	body := `{"ok":true,"result":{"message_id":` + strconv.Itoa(100+len(f.sent)) + `}}`
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
}

// The agent's answer is a reply to the owner's message; a failed message is offered to another agent.
func TestTelegramReplies(t *testing.T) {
	f := &tgFake{}
	tg := newTelegram("", "", t.TempDir())
	tg.client, tg.Owner = &http.Client{Transport: f}, 1
	var got []string
	tg.deliver = func(id, text string) error {
		got = append(got, id+":"+text)
		if id == "a" {
			return errUntrusted{"/x"}
		}
		return nil
	}
	snap := func(phase string) {
		tg.OnSnapshot([]map[string]any{{"id": "a", "title": "A", "phase": "done"}, {"id": "b", "title": "B", "phase": phase, "lastMsg": ChatMsg{"agent", "ответ"}}})
	}
	replyTo := func(m map[string]any) any {
		p, _ := m["reply_parameters"].(map[string]any)
		return p["message_id"]
	}
	snap("done")
	tg.ownerReply("a", 1, tgAsk{7, "вопрос"})
	if tg.held != (tgAsk{7, "вопрос"}) {
		t.Fatalf("not held after a failure: %+v", tg.held)
	}
	ask := tg.held
	tg.ownerReply("b", 1, ask)
	snap("thinking")
	snap("done")
	last := f.sent[len(f.sent)-1]
	if last["method"] != "sendMessage" || !strings.Contains(last["text"].(string), "ответ") || replyTo(last) != 7.0 {
		t.Fatalf("answer is not a reply to message 7: %+v", last)
	}
	if strings.Join(got, "|") != "a:вопрос|b:вопрос" || tg.agentOf(7) != "b" {
		t.Fatalf("delivered %v, message 7 belongs to %q", got, tg.agentOf(7))
	}
	snap("thinking") // asked from the terminal this time
	snap("done")
	if last := f.sent[len(f.sent)-1]; replyTo(last) != nil {
		t.Fatalf("must not reply to an old message: %+v", last)
	}
}

func TestTelegramPictures(t *testing.T) {
	f, got := &tgFake{}, make(chan string, 4)
	tg := newTelegram("", "", t.TempDir())
	tg.client, tg.Owner, tg.current = &http.Client{Transport: f}, 1, "a"
	tg.deliver = func(id, text string) error { got <- id + ":" + text; return nil }
	albumWait = 50 * time.Millisecond
	msg := func(raw string) {
		m := &tgMsg{}
		if err := json.Unmarshal([]byte(raw), m); err != nil {
			t.Fatal(err)
		}
		m.From.ID, m.Chat.ID = 1, 1
		tg.onMessage(m)
	}
	wait := func() string {
		select {
		case s := <-got:
			return s
		case <-time.After(2 * time.Second):
			t.Fatal("nothing delivered")
			return ""
		}
	}
	msg(`{"message_id":5,"caption":"что тут?","photo":[{"file_id":"small"},{"file_id":"big"}]}`)
	s := wait()
	head, file, _ := strings.Cut(s, "\n"+pictureLine)
	if b, _ := os.ReadFile(file); head != "a:что тут?" || string(b) != "pic" {
		t.Fatalf("one picture: %q", s)
	}
	msg(`{"message_id":6,"media_group_id":"g","caption":"две","photo":[{"file_id":"x"}]}`)
	msg(`{"message_id":7,"media_group_id":"g","document":{"file_id":"y","mime_type":"image/png"}}`)
	if s := wait(); strings.Count(s, pictureLine) != 2 || !strings.HasPrefix(s, "a:две\n") || !strings.HasSuffix(s, "-7.png") {
		t.Fatalf("album: %q", s)
	}
	msg(`{"message_id":8,"voice":{"file_id":"v"}}`)
	f.mu.Lock()
	defer f.mu.Unlock()
	if last := f.sent[len(f.sent)-1]; !strings.Contains(last["text"].(string), "только текст и картинки") || len(got) != 0 {
		t.Fatalf("voice: %+v", last)
	}
}
