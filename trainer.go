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
	T    int64  `json:"t"`
	Role string `json:"role"`
	Text string `json:"text"`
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
func (tr *trainer) ask(topic, message string, hidden bool) (answer string, percent int, err error) {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	var r struct {
		Answer string       `json:"answer"`
		Error  string       `json:"error"`
		State  trainerTopic `json:"state"`
	}
	in := map[string]any{"topic": topic, "message": message, "hidden": hidden, "via": "telegram"}
	if err := tr.request("POST", "/api/talk", in, &r); err != nil {
		return "", 0, err
	}
	if r.Error != "" {
		return "", 0, fmt.Errorf("%s", r.Error)
	}
	return r.Answer, r.State.Percent, nil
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
		rows = append(rows, []map[string]any{{"text": fmt.Sprintf("%s · %d%%", tp.Name, tp.Percent), "callback_data": "t:" + strconv.Itoa(i)}})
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
		t.trainerSend(id, chat, 0, h[len(h)-1].Text, tp.Percent)
		return
	}
	t.trainerTurn(id, chat, 0, "Задай следующий вопрос на границе моего уровня.", true)
}

// trainerTurn passes one message to the examiner and brings back the answer.
func (t *Telegram) trainerTurn(id string, chat int64, reply int, text string, hidden bool) {
	topic := strings.TrimPrefix(id, trainerID)
	wait := t.sendTo(chat, reply, "⏳ 🎓 "+tgBold(topic)+"\nдумает…")
	_, err := t.train.topics() // starts the trainer if needed
	answer, percent := "", 0
	if err == nil {
		answer, percent, err = t.train.ask(topic, text, hidden)
	}
	if err != nil {
		t.edit(chat, wait, "❌ 🎓 "+tgBold(topic)+"\n"+html.EscapeString(noURL(err).Error()))
		return
	}
	_ = t.call("deleteMessage", map[string]any{"chat_id": chat, "message_id": wait}, nil)
	t.trainerSend(id, chat, reply, answer, percent)
}

func (t *Telegram) trainerSend(id string, chat int64, reply int, answer string, percent int) {
	head := fmt.Sprintf("🎓 %s · %d%%\n\n", tgBold(strings.TrimPrefix(id, trainerID)), percent)
	for _, c := range tgChunks(answer, 3500) {
		t.remember(t.sendTo(chat, reply, head+tgHTML(c)), id)
		head, reply = "", 0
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
	answer, percent, err := t.train.ask(topic, "Ежедневное повторение: задай один короткий вопрос по слабому или давно не проверенному месту темы.", true)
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
	t.trainerSend(id, owner, 0, answer, percent)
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
