package main

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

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
		tg.OnSnapshot([]Agent{{ID: "a", Title: "A", Phase: "done"}, {ID: "b", Title: "B", Phase: phase, LastMsg: ChatMsg{"agent", "ответ"}}})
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
