package main

// From agents to Telegram: who waits for the owner, and the steps of an agent they wrote to.

import (
	"fmt"
	"html"
)

// tgWatch is an agent the owner wrote to from Telegram: its steps edit one status message.
type tgWatch struct {
	chat    int64
	msg     int
	tool    string // the step shown now
	steps   int
	started bool // it took the message and works on it
}

type tgOut struct {
	id    string
	parts []string // messages, HTML
	reply int      // the owner's message this answers, 0 if it was not asked from Telegram
}

type tgEdit struct {
	chat int64
	msg  int
	text string
}

// OnSnapshot sends a message when an agent starts waiting: a permission prompt, or a turn
// that just finished. An agent the owner wrote to from Telegram also reports its steps.
func (t *Telegram) OnSnapshot(agents []Agent) {
	t.mu.Lock()
	var out []tgOut
	var edits []tgEdit
	for _, a := range agents {
		parts, edit := t.changes(a)
		if edit != nil {
			edits = append(edits, *edit)
		}
		if len(parts) > 0 {
			out = append(out, tgOut{a.ID, parts, t.asks[a.ID]})
			if a.Phase == "done" {
				delete(t.asks, a.ID)
			}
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
		for _, p := range m.parts {
			t.remember(t.sendTo(owner, m.reply, p), m.id)
			m.reply = 0 // only the first part is a reply
		}
	}
}

func midTurn(phase string) bool { return phase == "prompt" || phase == "tool" || phase == "thinking" }

// changes tells what is new about one agent since the last snapshot: messages for the owner
// and an edit of the status message. Under t.mu.
func (t *Telegram) changes(a Agent) (parts []string, edit *tgEdit) {
	prev, seen := t.phases[a.ID]
	t.phases[a.ID] = a.Phase
	if !t.primed {
		return nil, nil
	}
	name := tgBold(a.Title)
	finished := a.Phase == "done" && midTurn(prev)
	if w := t.watch[a.ID]; w != nil {
		w.started = w.started || midTurn(a.Phase)
		switch step := a.PhaseTool + "\x00" + a.PhaseArg; {
		case a.Phase == "done" && w.started:
			finished = true
			edit = &tgEdit{w.chat, w.msg, fmt.Sprintf("☑️ %s\nзакончил, шагов: %d", name, w.steps)}
			delete(t.watch, a.ID)
		case a.Phase == "permission" || a.Phase == "stalled":
			delete(t.watch, a.ID)
		case a.PhaseTool != "" && step != w.tool:
			w.tool = step
			w.steps++
			edit = &tgEdit{w.chat, w.msg, "⚙️ " + name + "\n" + stepLine(w.steps, a.PhaseTool, a.PhaseArg)}
		}
	}
	switch {
	case finished:
		answer := ""
		if a.LastMsg.Who == "agent" {
			answer = a.LastMsg.Text
		}
		return tgReport(a.Title, a.Asked, answer), edit
	case !seen || prev == a.Phase:
	case a.Phase == "permission":
		q := ""
		if a.Pending != nil && a.Pending.Question != "" {
			q = "\n\n<blockquote>" + html.EscapeString(firstLine(a.Pending.Question, 600)) + "</blockquote>"
		}
		return []string{"✋ " + name + "\nждёт твоего ответа" + tgAsked(a.Asked) + q}, edit
	case a.Phase == "stalled" && midTurn(prev):
		return []string{"⚠️ " + name + "\nмолчит посреди хода" + tgAsked(a.Asked)}, edit
	}
	return nil, edit
}

func tgBold(s string) string { return "<b>" + html.EscapeString(s) + "</b>" }

func (t *Telegram) boldTitle(id string) string {
	return tgBold(t.titleOf(id))
}

func (t *Telegram) titleOf(id string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, a := range t.last {
		if a.ID == id {
			return a.Title
		}
	}
	return "агент"
}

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
