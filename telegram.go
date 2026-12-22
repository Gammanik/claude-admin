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
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	lastFrom  string                      // the agent the bot wrote about last
	held      tgAsk                       // the owner's message waiting for an agent to be picked
	asks      map[string]int              // agent → the owner's message it is answering
	albums    map[string]*tgAlbum         // pictures sent together, while they arrive
	last      []map[string]any            // agents of the latest snapshot
	chatPath  string
	watch     map[string]*tgWatch
}

func newTelegram(token, publicURL, dataDir string) *Telegram {
	t := &Telegram{token: token, publicURL: strings.TrimRight(publicURL, "/"), path: filepath.Join(dataDir, "telegram.json"), client: &http.Client{Timeout: 70 * time.Second}, phases: map[string]string{}, msgAgent: map[int]string{}, watch: map[string]*tgWatch{}, asks: map[string]int{}, albums: map[string]*tgAlbum{}, chatPath: filepath.Join(dataDir, "telegram-chat.json")}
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
		return noURL(err)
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

type tgMsg struct {
	MessageID int    `json:"message_id"`
	Text      string `json:"text"`
	Caption   string `json:"caption"`
	Album     string `json:"media_group_id"`
	Photo     []struct {
		FileID string `json:"file_id"`
	} `json:"photo"` // sizes, the largest last
	Document *struct {
		FileID string `json:"file_id"`
		Mime   string `json:"mime_type"`
	} `json:"document"`
	From struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
	} `json:"from"`
	Chat struct {
		ID int64 `json:"id"`
	} `json:"chat"`
	ReplyTo *struct {
		MessageID int `json:"message_id"`
	} `json:"reply_to_message"`
}

func (t *Telegram) onMessage(m *tgMsg) {
	o := t.owner()
	if o != 0 && m.From.ID != o {
		_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Это личный бот, доступа у вас нет."}, nil)
		return
	}
	if o != 0 && m.Text == "/agents" {
		t.hold(tgAsk{})
		t.picker(m.Chat.ID, "Кому пишем?")
		return
	}
	if o != 0 && !strings.HasPrefix(m.Text, "/start") {
		t.compose(m)
		return
	}
	if !strings.HasPrefix(m.Text, "/start") {
		return
	}
	was := t.owner()
	switch owner := t.claim(m.From.ID); {
	case m.From.ID != owner:
		_ = t.call("sendMessage", map[string]any{"chat_id": m.Chat.ID, "text": "Этот бот уже привязан к другому аккаунту."}, nil)
	case was != 0:
		t.picker(m.Chat.ID, "Выбери агента, и твои сообщения пойдут ему. /agents — сменить, доска — кнопка «Агенты».")
	}
}

// image kinds Claude can look at
var imageExt = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}

// compose turns the owner's message into text for an agent. A picture is saved to disk and
// its path goes with the text: the agent opens it itself.
func (t *Telegram) compose(m *tgMsg) {
	file, ext := "", ""
	if n := len(m.Photo); n > 0 {
		file, ext = m.Photo[n-1].FileID, ".jpg"
	} else if m.Document != nil && imageExt[m.Document.Mime] != "" {
		file, ext = m.Document.FileID, imageExt[m.Document.Mime]
	} else if m.Text == "" {
		t.sendTo(m.Chat.ID, m.MessageID, "Это агенту не передано: понимаю только текст и картинки.")
		return
	}
	if file == "" {
		t.route(m, m.Text)
		return
	}
	path := filepath.Join(filepath.Dir(t.chatPath), "inbox", fmt.Sprintf("%s-%d%s", time.Now().Format("2006-01-02"), m.MessageID, ext))
	fetch := func() bool {
		if err := t.download(file, path); err != nil {
			log.Printf("telegram: picture: %v", err)
			t.sendTo(m.Chat.ID, m.MessageID, "❌ Не получилось скачать картинку, агенту ничего не передано. Пришли ещё раз.")
			return false
		}
		return true
	}
	if m.Album == "" {
		go func() {
			if fetch() {
				t.route(m, withPictures(m.Caption, []string{path}))
			}
		}()
		return
	}
	// an album comes as separate messages: collect them into one
	t.mu.Lock()
	al := t.albums[m.Album]
	if al == nil {
		al = &tgAlbum{first: m}
		t.albums[m.Album] = al
		time.AfterFunc(albumWait, func() { t.flushAlbum(m.Album) })
	}
	al.paths = append(al.paths, path)
	if m.Caption != "" {
		al.caption = m.Caption
	}
	al.wg.Add(1)
	t.mu.Unlock()
	go func() {
		defer al.wg.Done()
		if !fetch() {
			al.failed.Store(true)
		}
	}()
}

var albumWait = 2 * time.Second

type tgAlbum struct {
	first   *tgMsg
	caption string
	paths   []string
	wg      sync.WaitGroup
	failed  atomic.Bool
}

func (t *Telegram) flushAlbum(id string) {
	t.mu.Lock()
	al := t.albums[id]
	delete(t.albums, id)
	t.mu.Unlock()
	al.wg.Wait()
	if !al.failed.Load() {
		t.route(al.first, withPictures(al.caption, al.paths))
	}
}

const pictureLine = "Скриншот: "

func withPictures(caption string, paths []string) string {
	if strings.TrimSpace(caption) == "" {
		caption = "Посмотри на картинку."
	}
	return caption + "\n" + pictureLine + strings.Join(paths, "\n"+pictureLine)
}

func (t *Telegram) download(fileID, path string) error {
	var f struct {
		Path string `json:"file_path"`
	}
	if err := t.call("getFile", map[string]any{"file_id": fileID}, &f); err != nil {
		return err
	}
	resp, err := t.client.Get("https://api.telegram.org/file/bot" + t.token + "/" + f.Path)
	if err != nil {
		return noURL(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download: %s", resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 20<<20)) // the Bot API gives files up to 20 MB
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

// noURL drops the address from a network error: it has the bot token in it.
func noURL(err error) error {
	var u *url.Error
	if errors.As(err, &u) {
		return u.Err
	}
	return err
}

// route sends the text to the agent it is meant for, or asks which one.
func (t *Telegram) route(m *tgMsg, text string) {
	id := ""
	if m.ReplyTo != nil {
		id = t.agentOf(m.ReplyTo.MessageID)
	}
	if id == "" {
		id = t.addressee()
	}
	if id != "" {
		go t.ownerReply(id, m.Chat.ID, tgAsk{m.MessageID, text})
		return
	}
	t.hold(tgAsk{m.MessageID, text})
	t.picker(m.Chat.ID, "Кому это отправить?")
}

func (t *Telegram) poll() {
	offset := 0
	for {
		var updates []struct {
			UpdateID int    `json:"update_id"`
			Message  *tgMsg `json:"message"`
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
			if u.Message != nil {
				t.onMessage(u.Message)
			}
		}
	}
}

func (t *Telegram) send(text string) int {
	if owner := t.owner(); owner != 0 {
		return t.sendTo(owner, 0, text)
	}
	return 0
}

// sendTo returns the message id (0 on failure).
// sendTo posts HTML text; replyTo ≠ 0 makes it a reply to that message.
func (t *Telegram) sendTo(chat int64, replyTo int, text string) int {
	msg := map[string]any{"chat_id": chat, "text": text, "parse_mode": "HTML", "link_preview_options": map[string]bool{"is_disabled": true}}
	if replyTo != 0 {
		msg["reply_parameters"] = map[string]any{"message_id": replyTo, "allow_sending_without_reply": true}
	}

	var res struct {
		MessageID int `json:"message_id"`
	}
	err := t.call("sendMessage", msg, &res)
	var refused *tgError
	if errors.As(err, &refused) { // markup Telegram does not accept: the words still have to arrive
		log.Printf("telegram: %v, sending as plain text", err)
		delete(msg, "parse_mode")
		msg["text"] = tgPlain(text)
		err = t.call("sendMessage", msg, &res)
	}
	if err != nil {
		log.Printf("telegram: %v", err)
	}
	return res.MessageID
}

func (t *Telegram) edit(chat int64, msg int, text string) {
	if msg != 0 {
		_ = t.call("editMessageText", map[string]any{"chat_id": chat, "message_id": msg, "text": text, "parse_mode": "HTML"}, nil)
	}
}

// sendLong splits a long answer into Telegram-sized messages.
var toolIcon = map[string]string{"Bash": "💻", "Read": "📖", "Write": "✏️", "Edit": "✏️", "MultiEdit": "✏️", "NotebookEdit": "✏️",
	"Grep": "🔎", "Glob": "🔎", "WebSearch": "🌐", "WebFetch": "🌐", "Task": "🤝", "Agent": "🤝", "TodoWrite": "📝"}

func stepLine(n int, tool, arg string) string {
	ic := toolIcon[tool]
	if ic == "" {
		ic = "🔧"
	}
	line := fmt.Sprintf("шаг %d · %s %s", n, ic, html.EscapeString(tool))
	if arg != "" {
		line += "\n<code>" + html.EscapeString(firstLine(arg, 120)) + "</code>"
	}
	return line
}

// tgWatch: an agent the owner wrote to from Telegram; its steps edit one status message.
// tgAsk: a message the owner typed in Telegram.
type tgAsk struct {
	msg  int
	text string
}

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
		From    string            `json:"lastFrom"`
	}
	if raw, err := os.ReadFile(t.chatPath); err == nil && json.Unmarshal(raw, &f) == nil {
		for k, v := range f.Msgs {
			if n, err := strconv.Atoi(k); err == nil {
				t.msgAgent[n] = v
			}
		}
		t.current, t.lastFrom = f.Current, f.From
	}
}

func (t *Telegram) saveChat() { // under t.mu
	msgs := make(map[string]string, len(t.msgAgent))
	for k, v := range t.msgAgent {
		msgs[strconv.Itoa(k)] = v
	}
	raw, _ := json.Marshal(map[string]any{"msgs": msgs, "current": t.current, "lastFrom": t.lastFrom})
	_ = os.WriteFile(t.chatPath, raw, 0o600)
}

func (t *Telegram) boldTitle(id string) string {
	return "<b>" + html.EscapeString(t.titleOf(id)) + "</b>"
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
		t.sendTo(chat, 0, "Агентов пока нет.")
		return
	}
	_ = t.call("sendMessage", map[string]any{"chat_id": chat, "text": text, "reply_markup": map[string]any{"inline_keyboard": rows}}, nil)
}

// addressee of a message that is not a reply: the picked agent, unless another one has
// written since. Then the owner most likely means the other one, so ask instead of guessing.
func (t *Telegram) addressee() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.lastFrom != "" && t.lastFrom != t.current {
		return ""
	}
	return t.current
}

func (t *Telegram) hold(ask tgAsk) {
	t.mu.Lock()
	t.held = ask
	t.mu.Unlock()
}

func (t *Telegram) pick(id string, chat int64) {
	t.mu.Lock()
	t.current, t.lastFrom = id, id
	ask := t.held
	t.held = tgAsk{}
	t.saveChat()
	t.mu.Unlock()
	if ask.text != "" {
		go t.ownerReply(id, chat, ask)
		return
	}
	t.remember(t.sendTo(chat, 0, "✍️ Пишу агенту "+t.boldTitle(id)+"\nСледующие сообщения уйдут ему. Сменить: /agents"), id)
}

func (t *Telegram) agentOf(msg int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.msgAgent[msg]
}

// ownerReply sends the owner's Telegram reply into that agent's session and watches it work.
func (t *Telegram) ownerReply(id string, chat int64, ask tgAsk) {
	if t.deliver == nil {
		return
	}
	t.mu.Lock()
	t.current, t.lastFrom, t.held = id, id, tgAsk{}
	t.saveChat()
	t.mu.Unlock()
	t.remember(ask.msg, id) // a reply to one's own message goes to the same agent
	st := t.sendTo(chat, ask.msg, "⏳ "+t.boldTitle(id)+"\nпередаю…")
	t.remember(st, id)
	if err := t.deliver(id, ask.text); err != nil {
		why := html.EscapeString(err.Error())
		var u errUntrusted
		switch {
		case errors.As(err, &u):
			why = "Claude Code ещё не разрешено работать в его папке. Один раз выполни в терминале и согласись:\n<pre>" + html.EscapeString(u.cmd()) + "</pre>"
		case errors.Is(err, errInTerminal):
			why = "Он открыт в терминале, ответь ему там."
		case errors.Is(err, errSlow):
			why = "Claude Code слишком долго открывал сессию. Попробуй ещё раз."
		}
		t.edit(chat, st, "❌ "+t.boldTitle(id)+"\nне доставлено. "+why)
		t.hold(ask)
		t.picker(chat, "Отправить это другому агенту?")
		return
	}
	t.edit(chat, st, "⏳ "+t.boldTitle(id)+"\nработает…")
	t.mu.Lock()
	t.watch[id] = &tgWatch{chat: chat, msg: st}
	t.asks[id] = ask.msg
	t.mu.Unlock()
}

type tgOut struct {
	id    string
	parts []string // messages, HTML
	reply int      // the owner's message this answers, 0 if it was not asked from Telegram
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
		asked, _ := a["asked"].([]string)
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
				edits = append(edits, ed{w.chat, w.msg, fmt.Sprintf("☑️ <b>%s</b>\nзакончил, шагов: %d", html.EscapeString(title), w.steps)})
				out = append(out, tgOut{id, tgReport(title, asked, last), t.asks[id]})
				delete(t.watch, id)
				delete(t.asks, id)
				t.phases[id] = phase
				continue
			case phase == "permission" || phase == "stalled":
				delete(t.watch, id)
			case tool != "" && tool+"\x00"+arg != w.tool:
				w.tool = tool + "\x00" + arg
				w.steps++
				edits = append(edits, ed{w.chat, w.msg, "⚙️ <b>" + html.EscapeString(title) + "</b>\n" + stepLine(w.steps, tool, arg)})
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
				if s, _ := p["question"].(string); s != "" {
					q = "\n\n<blockquote>" + html.EscapeString(firstLine(s, 600)) + "</blockquote>"
				}
			}
			out = append(out, tgOut{id, []string{"✋ <b>" + html.EscapeString(title) + "</b>\nждёт твоего ответа" + tgAsked(asked) + q}, t.asks[id]})
		case phase == "done" && busy:
			out = append(out, tgOut{id, tgReport(title, asked, last), t.asks[id]})
			delete(t.asks, id)
		case phase == "stalled" && busy:
			out = append(out, tgOut{id, []string{"⚠️ <b>" + html.EscapeString(title) + "</b>\nмолчит посреди хода" + tgAsked(asked)}, t.asks[id]})
		}
	}
	t.primed = true // the first snapshot only learns the current phases
	t.last = agents
	owner := t.Owner
	t.mu.Unlock()
	for _, e := range edits {
		t.edit(e.chat, e.msg, e.text)
	}
	if owner == 0 {
		return
	}
	for _, m := range out {
		t.mu.Lock()
		t.lastFrom = m.id // saved together with the message below
		t.mu.Unlock()
		for i, p := range m.parts {
			reply := m.reply
			if i > 0 {
				reply = 0
			}
			t.remember(t.sendTo(owner, reply, p), m.id)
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
