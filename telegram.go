package main

// Telegram: bot menu button → the board as a Mini App, sign-in by Telegram's
// signed initData (no token typing on the phone), and a message when an agent
// starts waiting for you. Plain Bot API over HTTPS, long polling: the bot
// needs no public address of its own; only the Mini App URL must be public.

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Telegram struct {
	token     string
	publicURL string
	path      string // telegram.json: the bound owner
	mu        sync.Mutex
	Owner     int64 `json:"owner"`
	client    *http.Client
	phases    map[string]string
	primed    bool
}

func newTelegram(token, publicURL, dataDir string) *Telegram {
	t := &Telegram{token: token, publicURL: strings.TrimRight(publicURL, "/"), path: filepath.Join(dataDir, "telegram.json"), client: &http.Client{Timeout: 70 * time.Second}, phases: map[string]string{}}
	if raw, err := os.ReadFile(t.path); err == nil {
		_ = json.Unmarshal(raw, t)
	}
	return t
}

func (t *Telegram) call(method string, payload any, out any) error {
	body, _ := json.Marshal(payload)
	resp, err := t.client.Post("https://api.telegram.org/bot"+t.token+"/"+method, "application/json", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var r struct {
		OK          bool            `json:"ok"`
		Result      json.RawMessage `json:"result"`
		Description string          `json:"description"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return err
	}
	if !r.OK {
		return &tgError{method, r.Description}
	}
	if out != nil {
		return json.Unmarshal(r.Result, out)
	}
	return nil
}

type tgError struct{ method, desc string }

func (e *tgError) Error() string { return "telegram " + e.method + ": " + e.desc }

func (t *Telegram) Start() {
	if t.publicURL != "" {
		err := t.call("setChatMenuButton", map[string]any{"menu_button": map[string]any{"type": "web_app", "text": "Агенты", "web_app": map[string]string{"url": t.publicURL}}}, nil)
		if err != nil {
			log.Printf("telegram: menu button: %v", err)
		}
	}
	var me struct {
		Username string `json:"username"`
	}
	if err := t.call("getMe", map[string]any{}, &me); err != nil {
		log.Printf("telegram: %v (check --tg-bot-token)", err)
		return
	}
	if t.owner() == 0 {
		log.Printf("telegram: send /start to @%s to bind the bot to your account", me.Username)
	} else {
		log.Printf("telegram: @%s bound to user %d", me.Username, t.owner())
	}
	go t.poll()
}

func (t *Telegram) owner() int64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.Owner
}

func (t *Telegram) poll() {
	offset := 0
	for {
		var updates []struct {
			UpdateID int `json:"update_id"`
			Message  *struct {
				Text string `json:"text"`
				From struct {
					ID int64 `json:"id"`
				} `json:"from"`
				Chat struct {
					ID int64 `json:"id"`
				} `json:"chat"`
			} `json:"message"`
		}
		if err := t.call("getUpdates", map[string]any{"offset": offset, "timeout": 50, "allowed_updates": []string{"message"}}, &updates); err != nil {
			time.Sleep(5 * time.Second)
			continue
		}
		for _, u := range updates {
			offset = u.UpdateID + 1
			m := u.Message
			if m == nil || !strings.HasPrefix(m.Text, "/start") {
				continue
			}
			was := t.owner()
			switch owner := t.claim(m.From.ID); {
			case m.From.ID != owner:
				_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Этот бот уже привязан к другому аккаунту."}, nil)
			case was != 0:
				t.send("Доска агентов:")
			}
		}
	}
}

func (t *Telegram) send(text string) {
	owner := t.owner()
	if owner == 0 {
		return
	}
	msg := map[string]any{"chat_id": owner, "text": text}
	if t.publicURL != "" {
		msg["reply_markup"] = map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Открыть доску", "web_app": map[string]string{"url": t.publicURL}}}}}
	}
	if err := t.call("sendMessage", msg, nil); err != nil {
		log.Printf("telegram: %v", err)
	}
}

// OnSnapshot sends a message when an agent starts waiting: a permission
// prompt, or a turn that just finished.
func (t *Telegram) OnSnapshot(agents []map[string]any) {
	t.mu.Lock()
	var out []string
	for _, a := range agents {
		id, _ := a["id"].(string)
		phase, _ := a["phase"].(string)
		prev, seen := t.phases[id]
		t.phases[id] = phase
		if !t.primed || !seen || prev == phase {
			continue
		}
		title, _ := a["title"].(string)
		busy := prev == "prompt" || prev == "tool" || prev == "thinking"
		switch {
		case phase == "permission":
			q := ""
			if p, ok := a["pending"].(map[string]any); ok {
				q, _ = p["question"].(string)
			}
			out = append(out, "✋ "+title+"\n"+q)
		case phase == "done" && busy:
			last := ""
			if m, ok := a["lastMsg"].(ChatMsg); ok {
				last = firstLine(m.Text, 200)
			}
			out = append(out, "✓ "+title+" — твой ход\n"+last)
		case phase == "stalled" && busy:
			out = append(out, "⚠ "+title+" — молчит посреди хода")
		}
	}
	t.primed = true // the first snapshot only learns the current phases
	t.mu.Unlock()
	for _, m := range out {
		t.send(m)
	}
}

// ValidInitData checks Telegram's signature on Mini App initData and that it is the owner.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
func (t *Telegram) ValidInitData(initData string) bool {
	vals, err := url.ParseQuery(initData)
	if err != nil {
		return false
	}
	hash := vals.Get("hash")
	if hash == "" {
		return false
	}
	vals.Del("hash")
	keys := make([]string, 0, len(vals))
	for k := range vals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	lines := make([]string, 0, len(keys))
	for _, k := range keys {
		lines = append(lines, k+"="+vals.Get(k))
	}
	secret := hmacSHA256([]byte("WebAppData"), []byte(t.token))
	want := hex.EncodeToString(hmacSHA256(secret, []byte(strings.Join(lines, "\n"))))
	if !hmac.Equal([]byte(want), []byte(hash)) {
		return false
	}
	if ts, err := strconv.ParseInt(vals.Get("auth_date"), 10, 64); err != nil || time.Since(time.Unix(ts, 0)) > 24*time.Hour {
		return false
	}
	var user struct {
		ID int64 `json:"id"`
	}
	if json.Unmarshal([]byte(vals.Get("user")), &user) != nil {
		return false
	}
	if user.ID == 0 {
		return false
	}
	return t.claim(user.ID) == user.ID
}

// claim binds the bot to the first account that reaches it (/start or the Mini
// App with a valid signature) and returns the owner.
func (t *Telegram) claim(id int64) int64 {
	t.mu.Lock()
	if t.Owner != 0 {
		defer t.mu.Unlock()
		return t.Owner
	}
	t.Owner = id
	raw, _ := json.Marshal(t)
	_ = os.MkdirAll(filepath.Dir(t.path), 0o755)
	_ = os.WriteFile(t.path, raw, 0o600)
	t.mu.Unlock()
	log.Printf("telegram: bound to user %d", id)
	go t.send("Готово, бот привязан к вам. Доска — кнопка «Агенты» слева от поля ввода; сюда буду писать, когда агент ждёт вас.")
	return id
}

func hmacSHA256(key, msg []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(msg)
	return m.Sum(nil)
}

// tgLogin turns valid initData into the same cookie a ?token= visit sets.
func tgLogin(tg *Telegram, token string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if tg == nil || r.Method != http.MethodPost {
			http.Error(w, "telegram login is off", http.StatusNotFound)
			return
		}
		var in struct {
			InitData string `json:"initData"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in) != nil || !tg.ValidInitData(in.InitData) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		// Mini Apps run in an iframe on web.telegram.org: the cookie must be SameSite=None; Secure
		http.SetCookie(w, &http.Cookie{Name: "sa_token", Value: token, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteNoneMode, MaxAge: 365 * 24 * 3600})
		writeJSON(w, map[string]bool{"ok": true})
	}
}
