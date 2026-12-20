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
	"errors"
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
	guests    *Guests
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
		{"command": "help", "description": "что это и как пользоваться"}, {"command": "new", "description": "начать новую тему"},
		{"command": "usage", "description": "сколько потрачено"}, {"command": "key", "description": "подключить свой ключ API"}}}, nil)
	if o := t.owner(); o != 0 {
		_ = t.call("setMyCommands", map[string]any{"scope": map[string]any{"type": "chat", "chat_id": o}, "commands": []map[string]string{
			{"command": "agents", "description": "выбрать агента, которому писать"}, {"command": "key", "description": "общий ключ API для гостей"}}}, nil)
	}
	go t.poll()
	if t.guests != nil {
		go t.announceKey()
	}
}

// announceKey tells every guest once the owner has connected the API key.
func (t *Telegram) announceKey() {
	had := t.guests.keyOK()
	for range time.Tick(20 * time.Second) {
		has := t.guests.keyOK()
		if has && !had {
			for _, x := range t.guests.Joined() {
				if g := t.guests.ByName(x["name"]); g != nil && g.TgID != 0 {
					if _, shared := t.guests.keyFor(g); !shared {
						continue // works on its own key already
					}
					t.sendTo(g.TgID, "Агенты подключены ✓ Можно писать задачу.\n\n"+guestHelp, true)
				}
			}
			log.Printf("guests: API key connected, guests told")
		}
		had = has
	}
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
				if x := t.guests.admit(m.From.ID, m.From.Username); x != nil {
					go t.guestMessage(x, m.Chat.ID, m.MessageID, m.Text)
				} else {
					_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Это личный бот, доступа у вас нет."}, nil)
				}
				continue
			}
			if o != 0 && strings.HasPrefix(m.Text, "/key") {
				go t.keyCommand(nil, m.Chat.ID, m.MessageID, m.Text)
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
func (t *Telegram) InitDataUser(initData string) (id int64, username string, ok bool) {
	vals, err := url.ParseQuery(initData)
	if err != nil {
		return 0, "", false
	}
	hash := vals.Get("hash")
	if hash == "" {
		return 0, "", false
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
		return 0, "", false
	}
	if ts, err := strconv.ParseInt(vals.Get("auth_date"), 10, 64); err != nil || time.Since(time.Unix(ts, 0)) > 24*time.Hour {
		return 0, "", false
	}
	var user struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
	}
	if json.Unmarshal([]byte(vals.Get("user")), &user) != nil || user.ID == 0 {
		return 0, "", false
	}
	return user.ID, user.Username, true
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
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in) != nil {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		id, username, ok := tg.InitDataUser(in.InitData)
		cookie := ""
		switch {
		case !ok:
		case id == tg.owner():
			cookie = token
		default:
			if x := tg.guests.admit(id, username); x != nil {
				cookie = x.Token
			}
		}
		if cookie == "" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		// Mini Apps run in an iframe on web.telegram.org: the cookie must be SameSite=None; Secure
		http.SetCookie(w, &http.Cookie{Name: "sa_token", Value: cookie, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteNoneMode, MaxAge: 365 * 24 * 3600})
		writeJSON(w, map[string]bool{"ok": true})
	}
}

func (g *Guests) admit(id int64, username string) *Guest {
	if g == nil {
		return nil
	}
	return g.Admit(id, username)
}

const guestHelp = `Привет! Это Claude — ИИ-помощник, который не только отвечает, но и сам делает: пишет и запускает код, считает, разбирает тексты, создаёт файлы. Работает в своей отдельной песочнице.

Просто напиши задачу обычным сообщением. Например:
• «Придумай план поездки на 3 дня в Казань с бюджетом»
• «Напиши на Python программу, которая считает, сколько дней до моего дня рождения, и запусти её»
• «Сделай простую веб-страницу-открытку с поздравлением»

Пока Claude работает, я показываю, что он делает, ответ придёт сюда же. Можно продолжать разговор — он помнит контекст.

/new — начать новую тему
/usage — сколько потрачено из недельного лимита
/help — это сообщение
Все разговоры и что создано — кнопка «Агенты».
Владелец бота видит эти разговоры.`

// guestMessage: a guest talks to its agents right in the chat, and sees their steps.
func (t *Telegram) guestMessage(x *Guest, chat int64, msgID int, text string) {
	g := t.guests
	if strings.HasPrefix(text, "/key") { // before the mirror: the key never reaches the owner's chat
		t.keyCommand(x, chat, msgID, text)
		return
	}
	owner := t.owner()
	mirror := func(line string) { // the owner sees the guest's chat as it happens
		if owner != 0 {
			if r := []rune(line); len(r) > 700 {
				line = string(r[:700]) + "…"
			}
			t.sendTo(owner, line, false)
		}
	}
	mirror("💬 @" + x.Name + ": " + text)
	say := func(msg string, board bool) {
		t.sendTo(chat, msg, board)
		mirror("🤖 → @" + x.Name + ": " + msg)
	}
	switch {
	case strings.HasPrefix(text, "/start"), text == "/help":
		help := guestHelp
		if k, _ := g.keyFor(x); !g.valid(k) {
			help += "\n\n" + keyHint
		}
		say(help, true)
		return
	case text == "/new":
		g.SetCurrent(x, "")
		say("Хорошо, следующее сообщение начнёт новую тему.", false)
		return
	case text == "/usage":
		spent, limit := g.Budget(x)
		say(fmt.Sprintf("За неделю потрачено $%.2f из $%.2f.", spent, limit), false)
		return
	}
	stop := make(chan struct{})
	var mu sync.Mutex
	status, steps, said := 0, 0, ""
	progress := func(s Step) {
		mu.Lock()
		defer mu.Unlock()
		if s.Text != "" { // what it says between steps goes as messages; the last one is the answer
			if said != "" {
				t.sendLong(chat, said)
				mirror("🤖 → @" + x.Name + ": " + said)
			}
			said = s.Text
			return
		}
		steps++
		line := stepLine(steps, s.Tool, s.Arg)
		if status == 0 {
			status = t.sendTo(chat, line, false)
		} else {
			t.edit(chat, status, line)
		}
	}
	sid, err := g.Ask(x, x.Current, text, progress, func(sid, answer string, err error) {
		close(stop)
		mu.Lock()
		defer mu.Unlock()
		if status != 0 {
			t.edit(chat, status, fmt.Sprintf("✓ готово, шагов: %d", steps))
		}
		if err != nil {
			say("Не получилось: "+err.Error(), false)
			return
		}
		if answer == "" {
			answer = said
		}
		if answer == "" {
			answer = "(Claude ничего не ответил)"
		}
		t.sendLong(chat, answer)
		mirror("🤖 → @" + x.Name + ": " + answer)
	})
	switch {
	case errors.Is(err, errOverCap):
		say("Лимит на эту неделю исчерпан. /usage покажет траты.", false)
	case errors.Is(err, errNoKey):
		say(keyHint, false)
		t.mu.Lock()
		tell := time.Since(t.noKeyAt) > time.Hour
		if tell {
			t.noKeyAt = time.Now()
		}
		t.mu.Unlock()
		if tell {
			t.send("@" + x.Name + " пишет агентам, а ключ API для гостей ещё не подключён (~/.claude/suparagent/guest-api-key).")
		}
	case errors.Is(err, errBusy):
		say("Claude ещё отвечает на прошлое сообщение, подожди немного.", false)
	case err != nil:
		say("Не получилось: "+err.Error(), false)
	default:
		if sid != x.Current {
			g.SetCurrent(x, sid)
		}
		go func() {
			for {
				_ = t.call("sendChatAction", map[string]any{"chat_id": chat, "action": "typing"}, nil)
				select {
				case <-stop:
					return
				case <-time.After(4 * time.Second):
				}
			}
		}()
	}
}

const keyHint = `Чтобы Claude заработал, нужен ключ API Anthropic:
1. Зайди на console.anthropic.com → Settings → API Keys → Create Key.
2. В Billing пополни баланс (хватит $5, расход идёт с твоего аккаунта Anthropic).
3. Скопируй ключ и пришли сюда: /key sk-ant-…
Сообщение с ключом я сразу удалю.`

// keyCommand: "/key sk-ant-…" from a guest (its own key) or the owner (x nil: the shared key).
func (t *Telegram) keyCommand(x *Guest, chat int64, msgID int, text string) {
	_ = t.call("deleteMessage", map[string]any{"chat_id": chat, "message_id": msgID}, nil)
	k := strings.TrimSpace(strings.TrimPrefix(text, "/key"))
	if k == "" {
		t.sendTo(chat, keyHint, false)
		return
	}
	ok := t.guests != nil && t.guests.SetKey(x, k)
	switch {
	case ok && x == nil:
		t.sendTo(chat, "✓ Общий ключ для гостей принят, сообщение с ним удалено. Гости на нём ограничены своей долей твоего недельного расхода.", false)
	case ok:
		t.sendTo(chat, "✓ Ключ принят, сообщение с ним удалено. Можно писать задачу!", false)
	default:
		t.sendTo(chat, "✗ Anthropic не принял этот ключ. Проверь, что он скопирован целиком (начинается с sk-ant-) и что на балансе есть деньги.", false)
	}
	if x != nil {
		if o := t.owner(); o != 0 {
			msg := "🔑 @" + x.Name + " подключил(а) свой ключ API"
			if !ok {
				msg = "🔑 @" + x.Name + " прислал(а) ключ API, Anthropic его не принял"
			}
			t.sendTo(o, msg, false)
		}
	}
}
