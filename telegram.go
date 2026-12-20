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
	"fmt"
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
	deliver   func(id, text string) error // owner's reply → that agent's session
	msgAgent  map[int]string              // bot message → agent it is about
	current   string                      // the agent the owner's plain messages go to
	last      []map[string]any            // agents of the latest snapshot
	chatPath  string
	watch     map[string]*tgWatch
	noKeyAt   time.Time
}

func newTelegram(token, publicURL, dataDir string) *Telegram {
	t := &Telegram{token: token, publicURL: strings.TrimRight(publicURL, "/"), path: filepath.Join(dataDir, "telegram.json"), client: &http.Client{Timeout: 70 * time.Second}, phases: map[string]string{}, msgAgent: map[int]string{}, watch: map[string]*tgWatch{}, chatPath: filepath.Join(dataDir, "telegram-chat.json")}
	t.loadChat()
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
	_ = t.call("setMyCommands", map[string]any{"commands": []map[string]string{
		{"command": "agents", "description": "выбрать агента, которому писать"}}}, nil)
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
				MessageID int    `json:"message_id"`
				Text      string `json:"text"`
				From      struct {
					ID       int64  `json:"id"`
					Username string `json:"username"`
				} `json:"from"`
				Chat struct {
					ID int64 `json:"id"`
				} `json:"chat"`
				ReplyTo *struct {
					MessageID int `json:"message_id"`
				} `json:"reply_to_message"`
			} `json:"message"`
			Callback *struct {
				ID   string `json:"id"`
				Data string `json:"data"`
				From struct {
					ID int64 `json:"id"`
				} `json:"from"`
				Message struct {
					Chat struct {
						ID int64 `json:"id"`
					} `json:"chat"`
				} `json:"message"`
			} `json:"callback_query"`
		}
		if err := t.call("getUpdates", map[string]any{"offset": offset, "timeout": 50, "allowed_updates": []string{"message", "callback_query"}}, &updates); err != nil {
			time.Sleep(5 * time.Second)
			continue
		}
		for _, u := range updates {
			offset = u.UpdateID + 1
			if c := u.Callback; c != nil {
				_ = t.call("answerCallbackQuery", map[string]any{"callback_query_id": c.ID}, nil)
				if id, ok := strings.CutPrefix(c.Data, "a:"); ok && c.From.ID == t.owner() {
					t.pick(id, c.Message.Chat.ID)
				}
				continue
			}
			m := u.Message
			if m == nil || m.Text == "" {
				continue
			}
			o := t.owner()
			if o != 0 && m.From.ID != o {
				_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Это личный бот, доступа у вас нет."}, nil)
				continue
			}
			if o != 0 && m.Text == "/agents" {
				t.picker(m.Chat.ID, "Кому пишем?")
				continue
			}
			if o != 0 && !strings.HasPrefix(m.Text, "/start") {
				id := ""
				if m.ReplyTo != nil {
					id = t.agentOf(m.ReplyTo.MessageID)
				}
				if id == "" {
					t.mu.Lock()
					id = t.current
					t.mu.Unlock()
				}
				if id != "" {
					go t.ownerReply(id, m.Chat.ID, m.Text)
				} else {
					t.picker(m.Chat.ID, "Кому это отправить? Выбери агента, дальше сообщения пойдут ему (/agents — сменить).")
				}
				continue
			}
			if !strings.HasPrefix(m.Text, "/start") {
				continue
			}
			was := t.owner()
			switch owner := t.claim(m.From.ID); {
			case m.From.ID != owner:
				_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Этот бот уже привязан к другому аккаунту."}, nil)
			case was != 0:
				t.picker(m.Chat.ID, "Выбери агента, и твои сообщения пойдут ему. /agents — сменить, доска — кнопка «Агенты».")
			}
		}
	}
}

func (t *Telegram) send(text string) int {
	if owner := t.owner(); owner != 0 {
		return t.sendTo(owner, text, true)
	}
	return 0
}

// sendTo returns the message id (0 on failure).
func (t *Telegram) sendTo(chat int64, text string, board bool) int {
	msg := map[string]any{"chat_id": chat, "text": text}
	if board && t.publicURL != "" {
		msg["reply_markup"] = map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Открыть доску", "web_app": map[string]string{"url": t.publicURL}}}}}
	}
	var res struct {
		MessageID int `json:"message_id"`
	}
	if err := t.call("sendMessage", msg, &res); err != nil {
		log.Printf("telegram: %v", err)
	}
	return res.MessageID
}

func (t *Telegram) edit(chat int64, msg int, text string) {
	if msg != 0 {
		_ = t.call("editMessageText", map[string]any{"chat_id": chat, "message_id": msg, "text": text}, nil)
	}
}

// sendLong splits a long answer into Telegram-sized messages.
func (t *Telegram) sendLong(chat int64, text string) int {
	last := 0
	for r := []rune(text); len(r) > 0; {
		n := min(len(r), 4000)
		last = t.sendTo(chat, string(r[:n]), false)
		r = r[n:]
	}
	return last
}

var toolIcon = map[string]string{"Bash": "💻", "Read": "📖", "Write": "✏️", "Edit": "✏️", "MultiEdit": "✏️", "NotebookEdit": "✏️",
	"Grep": "🔎", "Glob": "🔎", "WebSearch": "🌐", "WebFetch": "🌐", "Task": "🤝", "Agent": "🤝", "TodoWrite": "📝"}

func stepLine(n int, tool, arg string) string {
	ic := toolIcon[tool]
	if ic == "" {
		ic = "🔧"
	}
	line := fmt.Sprintf("⚙️ шаг %d · %s %s", n, ic, tool)
	if arg != "" {
		line += " · " + firstLine(arg, 120)
	}
	return line
}

// tgWatch: an agent the owner wrote to from Telegram; its steps edit one status message.
type tgWatch struct {
	chat      int64
	msg       int
	tool      string
	steps     int
	lastPhase string
}

func (t *Telegram) remember(msg int, id string) {
	if msg == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.msgAgent) > 2000 {
		t.msgAgent = map[int]string{}
	}
	t.msgAgent[msg] = id
	t.saveChat()
}

// telegram-chat.json keeps which bot message is about which agent, and the picked agent, across restarts.
func (t *Telegram) loadChat() {
	var f struct {
		Msgs    map[string]string `json:"msgs"`
		Current string            `json:"current"`
	}
	if raw, err := os.ReadFile(t.chatPath); err == nil && json.Unmarshal(raw, &f) == nil {
		for k, v := range f.Msgs {
			if n, err := strconv.Atoi(k); err == nil {
				t.msgAgent[n] = v
			}
		}
		t.current = f.Current
	}
}

func (t *Telegram) saveChat() { // under t.mu
	msgs := make(map[string]string, len(t.msgAgent))
	for k, v := range t.msgAgent {
		msgs[strconv.Itoa(k)] = v
	}
	raw, _ := json.Marshal(map[string]any{"msgs": msgs, "current": t.current})
	_ = os.WriteFile(t.chatPath, raw, 0o600)
}

func (t *Telegram) titleOf(id string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, a := range t.last {
		if a["id"] == id {
			s, _ := a["title"].(string)
			return s
		}
	}
	return "агент"
}

// picker lists the latest agents as buttons; a tap makes that one the current agent.
func (t *Telegram) picker(chat int64, text string) {
	t.mu.Lock()
	var rows [][]map[string]any
	for _, a := range t.last {
		if len(rows) == 12 {
			break
		}
		id, _ := a["id"].(string)
		title, _ := a["title"].(string)
		if r := []rune(title); len(r) > 40 {
			title = string(r[:40]) + "…"
		}
		if st, _ := a["status"].(string); st == "working" {
			title = "● " + title
		}
		if id == t.current {
			title = "✓ " + title
		}
		rows = append(rows, []map[string]any{{"text": title, "callback_data": "a:" + id}})
	}
	t.mu.Unlock()
	if len(rows) == 0 {
		t.sendTo(chat, "Агентов пока нет.", true)
		return
	}
	_ = t.call("sendMessage", map[string]any{"chat_id": chat, "text": text, "reply_markup": map[string]any{"inline_keyboard": rows}}, nil)
}

func (t *Telegram) pick(id string, chat int64) {
	t.mu.Lock()
	t.current = id
	t.saveChat()
	t.mu.Unlock()
	t.remember(t.sendTo(chat, "✍️ Пишу агенту «"+t.titleOf(id)+"». Следующие сообщения уйдут ему, /agents — сменить.", false), id)
}

func (t *Telegram) agentOf(msg int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.msgAgent[msg]
}

// ownerReply sends the owner's Telegram reply into that agent's session and watches it work.
func (t *Telegram) ownerReply(id string, chat int64, text string) {
	if t.deliver == nil {
		return
	}
	t.mu.Lock()
	t.current = id
	t.saveChat()
	t.mu.Unlock()
	st := t.sendTo(chat, "⏳ → «"+t.titleOf(id)+"»: передаю…", false)
	t.remember(st, id)
	if err := t.deliver(id, text); err != nil {
		t.edit(chat, st, "Не доставлено: "+err.Error())
		return
	}
	t.edit(chat, st, "⏳ «"+t.titleOf(id)+"» работает…")
	t.mu.Lock()
	t.watch[id] = &tgWatch{chat: chat, msg: st}
	t.mu.Unlock()
}

type tgOut struct {
	id, text string
	long     bool
}

// OnSnapshot sends a message when an agent starts waiting: a permission
// prompt, or a turn that just finished. An agent the owner wrote to from
// Telegram also reports its steps and its whole answer.
func (t *Telegram) OnSnapshot(agents []map[string]any) {
	t.mu.Lock()
	var out []tgOut
	type ed struct {
		chat int64
		msg  int
		text string
	}
	var edits []ed
	for _, a := range agents {
		id, _ := a["id"].(string)
		phase, _ := a["phase"].(string)
		title, _ := a["title"].(string)
		last := ""
		if m, ok := a["lastMsg"].(ChatMsg); ok && m.Who == "agent" {
			last = m.Text
		}
		if w := t.watch[id]; w != nil && t.primed {
			tool, _ := a["phaseTool"].(string)
			arg, _ := a["phaseArg"].(string)
			busy := phase == "prompt" || phase == "tool" || phase == "thinking"
			if busy {
				w.lastPhase = phase
			}
			switch {
			case phase == "done" && w.lastPhase != "":
				edits = append(edits, ed{w.chat, w.msg, fmt.Sprintf("✓ %s · готово, шагов: %d", title, w.steps)})
				out = append(out, tgOut{id, last, true})
				delete(t.watch, id)
				t.phases[id] = phase
				continue
			case phase == "permission" || phase == "stalled":
				delete(t.watch, id)
			case tool != "" && tool+"\x00"+arg != w.tool:
				w.tool = tool + "\x00" + arg
				w.steps++
				edits = append(edits, ed{w.chat, w.msg, title + "\n" + stepLine(w.steps, tool, arg)})
			}
		}
		prev, seen := t.phases[id]
		t.phases[id] = phase
		if !t.primed || !seen || prev == phase {
			continue
		}
		busy := prev == "prompt" || prev == "tool" || prev == "thinking"
		switch {
		case phase == "permission":
			q := ""
			if p, ok := a["pending"].(map[string]any); ok {
				q, _ = p["question"].(string)
			}
			out = append(out, tgOut{id, "✋ " + title + "\n" + q, false})
		case phase == "done" && busy:
			if r := []rune(last); len(r) > 600 {
				last = string(r[:600]) + "…"
			}
			out = append(out, tgOut{id, "✓ " + title + " — твой ход\n" + last, false})
		case phase == "stalled" && busy:
			out = append(out, tgOut{id, "⚠ " + title + " — молчит посреди хода", false})
		}
	}
	t.primed = true // the first snapshot only learns the current phases
	t.last = agents
	owner := t.Owner
	t.mu.Unlock()
	for _, e := range edits {
		t.edit(e.chat, e.msg, e.text)
	}
	for _, m := range out {
		if m.long {
			if m.text == "" {
				m.text = "(агент ничего не написал)"
			}
			t.remember(t.sendLong(owner, m.text), m.id)
		} else {
			t.remember(t.send(m.text), m.id)
		}
	}
}

// InitDataUser checks Telegram's signature on Mini App initData and returns who opened it.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
func (t *Telegram) InitDataUser(initData string) (id int64, ok bool) {
	vals, err := url.ParseQuery(initData)
	if err != nil {
		return 0, false
	}
	hash := vals.Get("hash")
	if hash == "" {
		return 0, false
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
		return 0, false
	}
	if ts, err := strconv.ParseInt(vals.Get("auth_date"), 10, 64); err != nil || time.Since(time.Unix(ts, 0)) > 24*time.Hour {
		return 0, false
	}
	var user struct {
		ID int64 `json:"id"`
	}
	if json.Unmarshal([]byte(vals.Get("user")), &user) != nil || user.ID == 0 {
		return 0, false
	}
	return user.ID, true
}

// claim binds the bot to the first account that sends /start and returns the owner.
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

// tgLogin turns the owner's valid initData into the same cookie a ?token= visit sets.
func tgLogin(tg *Telegram, token string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if tg == nil || r.Method != http.MethodPost {
			http.Error(w, "telegram login is off", http.StatusNotFound)
			return
		}
		var in struct {
			InitData string `json:"initData"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in) != nil {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		id, ok := tg.InitDataUser(in.InitData)
		if !ok || id != tg.owner() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		// Mini Apps run in an iframe on web.telegram.org: the cookie must be SameSite=None; Secure
		http.SetCookie(w, &http.Cookie{Name: "sa_token", Value: token, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteNoneMode, MaxAge: 365 * 24 * 3600})
		writeJSON(w, map[string]bool{"ok": true})
	}
}
