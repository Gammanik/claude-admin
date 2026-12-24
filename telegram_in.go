package main

// From Telegram to an agent: whom the message is for, pictures, delivery.

import (
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// tgAsk is a message the owner typed in Telegram.
type tgAsk struct {
	msg  int
	text string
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

// picker lists the latest agents as buttons; a tap makes that one the current agent.
func (t *Telegram) picker(chat int64, text string) {
	t.mu.Lock()
	rows := t.trainerRows()
	agents := 0
	for _, a := range t.last {
		if agents == 12 {
			break
		}
		title := a.Title
		if r := []rune(title); len(r) > 40 {
			title = string(r[:40]) + "…"
		}
		if a.Status == "working" {
			title = "● " + title
		}
		if a.ID == t.current {
			title = "✓ " + title
		}
		rows = append(rows, []map[string]any{{"text": title, "callback_data": "a:" + a.ID}})
		agents++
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
	if topic, ok := strings.CutPrefix(id, trainerID); ok {
		t.remember(t.sendTo(chat, 0, "✍️ Пишу экзаменатору по теме "+tgBold(topic)+"\nСменить: /train или /agents"), id)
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
	if strings.HasPrefix(id, trainerID) {
		if t.train == nil {
			return
		}
		t.mu.Lock()
		t.current, t.lastFrom, t.held = id, id, tgAsk{}
		t.saveChat()
		t.mu.Unlock()
		t.remember(ask.msg, id)
		t.trainerTurn(id, chat, ask.msg, ask.text, false)
		return
	}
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
		case errors.Is(err, errUnknown):
			why = "Его сессии больше нет."
		case errors.Is(err, errWaiting):
			why = "Он ждёт ответа на запрос разрешения: ответь в его сессии."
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
