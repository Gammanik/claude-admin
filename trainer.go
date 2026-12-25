package main

// The study trainer in Telegram: an optional local app with its own examiner dialog per
// topic. The bot treats a topic like one more agent ("trainer:<topic>"): plain messages
// and replies go to it, and once a day it asks a question on the latest topic.
// Off unless <data dir>/trainer.json exists.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const trainerID = "trainer:"

type trainer struct {
	URL    string `json:"url"`  // where the trainer listens
	Dir    string `json:"dir"`  // its folder: started from here when it is not running
	Hour   int    `json:"hour"` // the daily question comes after this hour; 0 = 11, negative = never
	state  string
	mu     sync.Mutex // one question to the examiner at a time
	client *http.Client
}

type trainerTopic struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Icon    string `json:"icon"`
	Percent int    `json:"percent"`
	Skills  []struct {
		Section string `json:"section"`
	} `json:"skills"`
}

func (t trainerTopic) sections() (out []string) {
	for _, s := range t.Skills {
		if len(out) == 0 || out[len(out)-1] != s.Section {
			out = append(out, s.Section)
		}
	}
	return out
}

type trainerTurn struct {
	T    int64            `json:"t"`
	Role string           `json:"role"`
	Text string           `json:"text"`
	Meta *trainerProgress `json:"meta"`
}

// trainerProgress is where the owner stands after a turn, and what the asked question is worth.
type trainerProgress struct {
	Percent    float64 `json:"percent"`
	Delta      float64 `json:"delta"`
	Coverage   int     `json:"coverage"`
	CoverDelta int     `json:"coverDelta"`
	Marked     bool    `json:"marked"` // the turn graded an answer
	First      int     `json:"first"`  // the streak, when this was the first answer of the day
	// what the graded answer could have given at worst and at best, and how good it was, %
	Worst    float64  `json:"worst"`
	Best     *float64 `json:"best"`
	Score    int      `json:"score"`
	Sections []struct {
		Name    string `json:"name"`
		Percent int    `json:"percent"`
		Checked int    `json:"checked"`
		Total   int    `json:"total"`
	} `json:"sections"`
	Next *struct {
		Name    string  `json:"name"`
		Section string  `json:"section"`
		Level   int     `json:"level"`
		Diff    int     `json:"diff"` // of the asked skill, 1…5
		Gain    float64 `json:"gain"`
		Loss    float64 `json:"loss"`
		Cover   int     `json:"cover"` // coverage the first answer on this skill adds
	} `json:"next"`
}

func trainerBar(percent float64) string {
	n := min(10, max(0, int(percent/10+0.5)))
	return strings.Repeat("▰", n) + strings.Repeat("▱", 10-n)
}

// stake is what the asked question can give or take.
func (p *trainerProgress) stake() string {
	if p == nil || p.Next == nil {
		return ""
	}
	n := p.Next
	out := fmt.Sprintf("✅ %+.1f%% · ❌ %+.1f%%", n.Gain, n.Loss)
	if n.Cover > 0 {
		out += fmt.Sprintf(" · охват +%d%%", n.Cover)
	}
	out += " (" + html.EscapeString(n.Section)
	if n.Diff > 0 {
		out += fmt.Sprintf(", сложность %d/5", n.Diff)
	}
	return out + ")\n\n"
}

var trainerQuestion = regexp.MustCompile(`(?m)^[ \t#*_]*(?:Следующий вопрос|Вопрос)[^\n.!]{0,60}$`)

// summary opens a message: what the answer gave, where the owner stands, what the asked
// question is worth either way, and the sections folded away.
func (p *trainerProgress) summary() string {
	if p == nil {
		return ""
	}
	out := ""
	if p.Marked {
		out = fmt.Sprintf("За ответ: <b>%+.1f%%</b> уровень", p.Delta)
		if p.Best != nil {
			out += fmt.Sprintf(" (из %+.1f…%+.1f, ответ на %d%%)", p.Worst, *p.Best, p.Score)
		}
		if p.CoverDelta > 0 {
			out += fmt.Sprintf(", <b>+%d%%</b> охват", p.CoverDelta)
		}
		out += "\n"
	}
	out += fmt.Sprintf("%s уровень <b>%.1f%%</b> · охват <b>%d%%</b>", trainerBar(p.Percent), p.Percent, p.Coverage)
	if len(p.Sections) > 0 {
		var rows []string
		for _, s := range p.Sections {
			rows = append(rows, fmt.Sprintf("%s %d%% %s (%d из %d)", trainerBar(float64(s.Percent)), s.Percent, html.EscapeString(s.Name), s.Checked, s.Total))
		}
		out += "\n<blockquote expandable>Разделы\n" + strings.Join(rows, "\n") + "</blockquote>"
	}
	return out + "\n\n"
}

func loadTrainer(dataDir string) *trainer {
	raw, err := os.ReadFile(filepath.Join(dataDir, "trainer.json"))
	if err != nil {
		return nil
	}
	tr := &trainer{}
	if err := json.Unmarshal(raw, tr); err != nil || tr.URL == "" {
		log.Printf("trainer: trainer.json needs a url: %v", err)
		return nil
	}
	tr.URL = strings.TrimRight(tr.URL, "/")
	if tr.Hour == 0 {
		tr.Hour = 11
	}
	tr.state = filepath.Join(dataDir, "trainer-state.json")
	tr.client = &http.Client{Timeout: 16 * time.Minute}
	return tr
}

func (tr *trainer) request(method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, _ := json.Marshal(in)
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, tr.URL+path, body)
	if err != nil {
		return err
	}
	resp, err := tr.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("тренажёр ответил %s", resp.Status)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// topics also starts the trainer if nothing answers at its address.
func (tr *trainer) topics() ([]trainerTopic, error) {
	var s struct {
		Topics []trainerTopic `json:"topics"`
	}
	err := tr.request("GET", "/api/skills", nil, &s)
	if err != nil && tr.Dir != "" {
		cmd := exec.Command("python3", "review.py", "--no-open")
		cmd.Dir = tr.Dir
		if serr := cmd.Start(); serr != nil {
			return nil, serr
		}
		go func() { _ = cmd.Wait() }()
		for i := 0; i < 20 && err != nil; i++ {
			time.Sleep(500 * time.Millisecond)
			err = tr.request("GET", "/api/skills", nil, &s)
		}
	}
	return s.Topics, err
}

func (tr *trainer) history(topic string) []trainerTurn {
	var h struct {
		History []trainerTurn `json:"history"`
	}
	_ = tr.request("GET", "/api/talk?topic="+url.QueryEscape(topic), nil, &h)
	return h.History
}

// ask sends one turn to the examiner; hidden turns are requests of the bot, not the owner's words.
func (tr *trainer) ask(topic, message string, hidden bool) (answer string, progress *trainerProgress, err error) {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	var r struct {
		Answer string           `json:"answer"`
		Error  string           `json:"error"`
		Meta   *trainerProgress `json:"meta"`
	}
	in := map[string]any{"topic": topic, "message": message, "hidden": hidden, "via": "telegram"}
	if err := tr.request("POST", "/api/talk", in, &r); err != nil {
		return "", nil, err
	}
	if r.Error != "" {
		return "", nil, fmt.Errorf("%s", r.Error)
	}
	return r.Answer, r.Meta, nil
}

// latest is the topic talked about last, here or on the trainer's page, and when the owner
// last said something anywhere.
func (tr *trainer) latest() (topic string, ownerAt time.Time, err error) {
	topics, err := tr.topics()
	if err != nil || len(topics) == 0 {
		return "", time.Time{}, err
	}
	topic = topics[0].ID
	var last, owner int64
	for _, tp := range topics {
		for _, turn := range tr.history(tp.ID) {
			if turn.T > last {
				last, topic = turn.T, tp.ID
			}
			if turn.Role == "user" && turn.T > owner {
				owner = turn.T
			}
		}
	}
	return topic, time.Unix(owner, 0), nil
}

// trainerMenu lists the topics.
func (t *Telegram) trainerMenu(chat int64) {
	topics, err := t.train.topics()
	if err != nil || len(topics) == 0 {
		t.sendTo(chat, 0, "Тренажёр не отвечает или в нём нет тем.")
		return
	}
	var rows [][]map[string]any
	for i, tp := range topics {
		rows = append(rows, []map[string]any{{"text": strings.TrimSpace(fmt.Sprintf("%s %s · %d%%", tp.Icon, tp.Name, tp.Percent)), "callback_data": "t:" + strconv.Itoa(i)}})
	}
	_ = t.call("sendMessage", map[string]any{"chat_id": chat, "text": "Что проходим? /agents — вернуться к агентам.", "reply_markup": map[string]any{"inline_keyboard": rows}}, nil)
}

// trainerPick handles the buttons: "t:<topic>" asks for a section, "s:<topic>:<section>" starts.
func (t *Telegram) trainerPick(data string, chat int64) {
	topics, err := t.train.topics()
	if err != nil {
		t.sendTo(chat, 0, "Тренажёр не отвечает.")
		return
	}
	f := strings.Split(data, ":")
	i, err := strconv.Atoi(f[1])
	if err != nil || i < 0 || i >= len(topics) {
		return
	}
	tp, sections := topics[i], topics[i].sections()
	if f[0] == "t" {
		rows := [][]map[string]any{{{"text": "Вся тема", "callback_data": fmt.Sprintf("s:%d:-1", i)}}}
		for j, s := range sections {
			rows = append(rows, []map[string]any{{"text": s, "callback_data": fmt.Sprintf("s:%d:%d", i, j)}})
		}
		_ = t.call("sendMessage", map[string]any{"chat_id": chat, "text": tp.Name + ": какой раздел?", "reply_markup": map[string]any{"inline_keyboard": rows}}, nil)
		return
	}
	if len(f) < 3 {
		return
	}
	j, err := strconv.Atoi(f[2])
	if err != nil || j >= len(sections) {
		return
	}
	id := trainerID + tp.ID
	t.mu.Lock()
	t.current, t.lastFrom, t.held = id, id, tgAsk{}
	t.saveChat()
	t.mu.Unlock()
	if j >= 0 {
		t.trainerTurn(id, chat, 0, "Пройдёмся по разделу «"+sections[j]+"»: спрашивай только по его навыкам, от моего уровня вверх. Задай первый вопрос.", true)
		return
	}
	// an unanswered question is waiting: repeat it instead of making a new one
	if h := t.train.history(tp.ID); len(h) > 0 && h[len(h)-1].Role == "agent" && strings.Contains(h[len(h)-1].Text, "?") {
		var p *trainerProgress
		if m := h[len(h)-1].Meta; m != nil {
			again := *m
			again.Marked, again.First, p = false, 0, &again
		}
		t.trainerSend(id, chat, 0, h[len(h)-1].Text, p)
		return
	}
	t.trainerTurn(id, chat, 0, "Задай следующий вопрос на границе моего уровня.", true)
}

// trainerTurn passes one message to the examiner and brings back the answer.
func (t *Telegram) trainerTurn(id string, chat int64, reply int, text string, hidden bool) {
	topic := strings.TrimPrefix(id, trainerID)
	wait := t.sendTo(chat, reply, "⏳ 🎓 "+tgBold(topic)+"\nдумает…")
	_, err := t.train.topics() // starts the trainer if needed
	answer, progress := "", (*trainerProgress)(nil)
	if err == nil {
		answer, progress, err = t.train.ask(topic, text, hidden)
	}
	if err != nil {
		t.edit(chat, wait, "❌ 🎓 "+tgBold(topic)+"\n"+html.EscapeString(noURL(err).Error()))
		return
	}
	_ = t.call("deleteMessage", map[string]any{"chat_id": chat, "message_id": wait}, nil)
	t.trainerSend(id, chat, reply, answer, progress)
}

func (t *Telegram) trainerSend(id string, chat int64, reply int, answer string, progress *trainerProgress) {
	head := "🎓 " + tgBold(strings.TrimPrefix(id, trainerID)) + "\n"
	send := func(text, top string) {
		for _, c := range tgChunks(text, 3000) {
			t.remember(t.sendTo(chat, reply, top+tgHTML(c)), id)
			top, reply = "", 0
		}
	}
	// the review of the answer and the next question are two messages
	if at := trainerQuestion.FindStringIndex(answer); at != nil && at[0] > 0 && progress != nil && progress.Marked {
		send(answer[:at[0]], head+progress.summary())
		send(answer[at[0]:], head+progress.stake())
	} else {
		send(answer, head+progress.summary()+progress.stake())
	}
	if progress != nil && progress.First > 0 {
		t.confetti(chat, progress.First)
	}
}

// confetti marks the first answer of the day with Telegram's party effect.
func (t *Telegram) confetti(chat int64, streak int) {
	msg := map[string]any{"chat_id": chat, "text": fmt.Sprintf("🎉 Ура, первый ответ за день! Серия: %d", streak), "message_effect_id": "5046509860389126442"}
	if t.call("sendMessage", msg, nil) != nil { // the effect works in private chats only
		delete(msg, "message_effect_id")
		_ = t.call("sendMessage", msg, nil)
	}
}

// trainerDaily asks one question a day on the latest topic, unless the owner already studied today.
func (t *Telegram) trainerDaily(now time.Time) {
	owner, today := t.owner(), now.Format("2006-01-02")
	if owner == 0 || t.train.Hour < 0 || now.Hour() < t.train.Hour || now.Hour() >= 22 {
		return
	}
	var st struct {
		Sent string `json:"sent"`
	}
	if raw, err := os.ReadFile(t.train.state); err == nil {
		_ = json.Unmarshal(raw, &st)
	}
	if st.Sent == today {
		return
	}
	topic, ownerAt, err := t.train.latest()
	if err != nil || topic == "" {
		if err != nil {
			log.Printf("trainer: daily: %v", err)
		}
		return
	}
	mark := func() {
		raw, _ := json.Marshal(map[string]string{"sent": today})
		_ = os.WriteFile(t.train.state, raw, 0o600)
	}
	if ownerAt.Format("2006-01-02") == today {
		mark()
		return
	}
	mark() // once a day even if the examiner fails: no retries that spend the quota
	answer, progress, err := t.train.ask(topic, "Ежедневное повторение: задай один короткий вопрос по слабому или давно не проверенному месту темы.", true)
	if err != nil {
		log.Printf("trainer: daily: %v", err)
		return
	}
	id := trainerID + topic
	t.mu.Lock()
	t.lastFrom = id // a plain answer goes here if nothing else is picked, else the bot asks
	if t.current == "" || strings.HasPrefix(t.current, trainerID) {
		t.current = id
	}
	t.mu.Unlock()
	t.trainerSend(id, owner, 0, answer, progress)
}

// trainerRows are the trainer's buttons in the list of agents: the latest topic and the menu.
func (t *Telegram) trainerRows() [][]map[string]any {
	if t.train == nil {
		return nil
	}
	rows := [][]map[string]any{}
	for _, id := range []string{t.lastFrom, t.current} {
		if strings.HasPrefix(id, trainerID) {
			rows = append(rows, []map[string]any{{"text": "🎓 " + strings.TrimPrefix(id, trainerID), "callback_data": "a:" + id}})
			break
		}
	}
	return append(rows, []map[string]any{{"text": "🎓 Тренажёр: выбрать тему", "callback_data": "train"}})
}
