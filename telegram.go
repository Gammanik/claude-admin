package main

// Telegram: bot menu button → the board as a Mini App, sign-in by Telegram's
// signed initData (no token typing on the phone), and a message when an agent
// starts waiting for you. Plain Bot API over HTTPS, long polling: the bot
// needs no public address of its own; only the Mini App URL must be public.

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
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
	lastFrom  string                      // the agent the bot wrote about last
	held      tgAsk                       // the owner's message waiting for an agent to be picked
	asks      map[string]int              // agent → the owner's message it is answering
	albums    map[string]*tgAlbum         // pictures sent together, while they arrive
	last      []Agent                     // agents of the latest snapshot
	chatPath  string
	watch     map[string]*tgWatch
	train     *trainer // the study trainer, nil when not configured
}

func newTelegram(token, publicURL, dataDir string) *Telegram {
	t := &Telegram{token: token, publicURL: strings.TrimRight(publicURL, "/"), path: filepath.Join(dataDir, "telegram.json"), client: &http.Client{Timeout: 70 * time.Second}, phases: map[string]string{}, msgAgent: map[int]string{}, watch: map[string]*tgWatch{}, asks: map[string]int{}, albums: map[string]*tgAlbum{}, chatPath: filepath.Join(dataDir, "telegram-chat.json"), train: loadTrainer(dataDir)}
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
	commands := []map[string]string{{"command": "agents", "description": "выбрать агента, которому писать"}}
	if t.train != nil {
		commands = append(commands, map[string]string{"command": "train", "description": "тренажёр: выбрать тему и раздел"})
		go func() {
			for now := time.Now(); ; now = <-time.After(10 * time.Minute) {
				t.trainerDaily(now)
			}
		}()
	}
	_ = t.call("setMyCommands", map[string]any{"commands": commands}, nil)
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
	owner, start := t.owner(), strings.HasPrefix(m.Text, "/start")
	switch {
	case owner == 0 && start:
		t.claim(m.From.ID)
	case owner == 0:
	case m.From.ID != owner:
		t.sendTo(m.Chat.ID, 0, "Это личный бот, доступа у вас нет.")
	case start:
		t.picker(m.Chat.ID, "Выбери агента, и твои сообщения пойдут ему. /agents — сменить, доска — кнопка «Агенты».")
	case m.Text == "/agents":
		t.hold(tgAsk{})
		t.picker(m.Chat.ID, "Кому пишем?")
	case m.Text == "/train" && t.train != nil:
		go t.trainerMenu(m.Chat.ID)
	default:
		t.compose(m)
	}
}

// noURL drops the address from a network error: it has the bot token in it.
func noURL(err error) error {
	var u *url.Error
	if errors.As(err, &u) {
		return u.Err
	}
	return err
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
				if c.From.ID != t.owner() {
					continue
				}
				if id, ok := strings.CutPrefix(c.Data, "a:"); ok {
					t.pick(id, c.Message.Chat.ID)
				} else if t.train != nil && c.Data == "train" {
					t.hold(tgAsk{})
					go t.trainerMenu(c.Message.Chat.ID)
				} else if t.train != nil && (strings.HasPrefix(c.Data, "t:") || strings.HasPrefix(c.Data, "s:")) {
					go t.trainerPick(c.Data, c.Message.Chat.ID)
				}
				continue
			}
			if u.Message != nil {
				t.onMessage(u.Message)
			}
		}
	}
}

// sendTo posts HTML text and returns the message id (0 on failure); replyTo ≠ 0 makes it
// a reply to that message.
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

// claim binds the bot to the account that sent the first /start. Only the poll loop calls it.
func (t *Telegram) claim(id int64) {
	t.mu.Lock()
	t.Owner = id
	raw, _ := json.Marshal(t)
	_ = os.MkdirAll(filepath.Dir(t.path), 0o755)
	_ = os.WriteFile(t.path, raw, 0o600)
	t.mu.Unlock()
	log.Printf("telegram: bound to user %d", id)
	t.sendTo(id, 0, "Готово, бот привязан к вам. Доска — кнопка «Агенты» слева от поля ввода; сюда буду писать, когда агент ждёт вас.")
}
