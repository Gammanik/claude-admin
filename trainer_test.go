package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A trainer topic works like an agent: the daily question comes once, and the answer goes back to it.
func TestTrainer(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/skills":
			io.WriteString(w, `{"topics":[{"id":"go","name":"go","percent":5,"skills":[{"section":"a"}]}]}`)
		case r.Method == "GET":
			io.WriteString(w, `{"history":[]}`)
		default:
			raw, _ := io.ReadAll(r.Body)
			asked = append(asked, string(raw))
			io.WriteString(w, `{"answer":"why?","meta":{"percent":5.5,"next":{"section":"a","gain":1.2,"loss":-0.4}}}`)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "trainer.json"), []byte(`{"url":"`+srv.URL+`"}`), 0o600)
	f := &tgFake{}
	tg := newTelegram("", "", dir)
	tg.client, tg.Owner = &http.Client{Transport: f}, 1
	noon := time.Date(2030, 1, 2, 12, 0, 0, 0, time.Local)
	tg.trainerDaily(noon)
	tg.trainerDaily(noon.Add(time.Hour))
	if len(asked) != 1 || len(f.sent) != 1 || !strings.Contains(f.sent[0]["text"].(string), "why?") || !strings.Contains(f.sent[0]["text"].(string), "+1.2%") || !strings.Contains(f.sent[0]["text"].(string), "-0.4%") {
		t.Fatalf("one daily question: %v %v", asked, f.sent)
	}
	if id := tg.addressee(); id != "trainer:go" {
		t.Fatalf("plain answer goes to the trainer, got %q", id)
	}
	tg.ownerReply("trainer:go", 1, tgAsk{7, "because"})
	f.sent = nil
	tg.trainerSend("trainer:go", 1, 7, "not quite\n\n**Вопрос 2** (b)\n\nhow?", &trainerProgress{Marked: true})
	if len(f.sent) != 2 || !strings.Contains(f.sent[1]["text"].(string), "how?") || strings.Contains(f.sent[0]["text"].(string), "how?") {
		t.Fatalf("review and next question apart: %v", f.sent)
	}
	if len(asked) != 2 || !strings.Contains(asked[1], `"message":"because"`) || !strings.Contains(asked[1], `"hidden":false`) {
		t.Fatalf("answer: %v", asked)
	}
}
