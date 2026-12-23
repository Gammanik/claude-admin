package main

// Sending a message from the board into a Claude Code session, the same way
// typing it in the session would:
//   - a background session (claude --bg / agent view): `claude attach` under a
//     pseudo-terminal (expect) at the background pty's size (200x50: a resize
//     redraws and drops keys typed meanwhile), wait for the screen to settle,
//     paste the text, Enter, detach. A stopped one is brought back by attach.
//     The text shows up in `claude agents` / attach.
//   - a session nobody runs: `claude --bg --resume <id> <text>` continues it in
//     the background under the same id.
//   - an interactive session open in a terminal: refused, type there.
// Delivery is confirmed by the transcript: Claude Code appends the prompt (or,
// when the agent is busy, a queue-operation enqueue with it) within seconds.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

var (
	errUnknown        = errors.New("unknown session")
	errWaiting        = errors.New("the agent is waiting for a permission answer: answer it in the session")
	errInTerminal     = errors.New("this session is open in a terminal: type there")
	errStopInTerminal = errors.New("this session is open in a terminal: stop it there")
	errNotRunning     = errors.New("not running")
	// Claude Code usually opens a session in 0.1 s, but has been seen taking almost a minute.
	errSlow         = errors.New("Claude Code did not open the session in time, nothing was sent: try again")
	errNotDelivered = errors.New("the session did not take the message (nothing in its transcript): check it and send again")
)

// errUntrusted: only the user may tell Claude Code that a folder is safe to work in.
type errUntrusted struct{ dir string }

func (e errUntrusted) cmd() string { return "cd " + shellQuote(e.dir) + " && claude" }
func (e errUntrusted) Error() string {
	return "Claude Code does not trust this folder yet, nothing was sent. Run once in a terminal, accept the question, then send again: " + e.cmd()
}

// Send types text into a session, unless the agent waits for a permission answer there.
func (st *Store) Send(id, text string) error {
	cwd, transcript, ok := st.sessionFiles(id)
	if !ok {
		return errUnknown
	}
	for _, a := range st.Agents() {
		if a.ID == id && a.Pending != nil {
			return errWaiting
		}
	}
	return sendToSession(id, cwd, transcript, text)
}

// Stop interrupts a background session (`claude stop`; its conversation stays and a message resumes it).
func (st *Store) Stop(id string) error {
	if _, _, ok := st.sessionFiles(id); !ok {
		return errUnknown
	}
	return stopSession(id)
}

type cliSession struct {
	ID        string `json:"id"`
	SessionID string `json:"sessionId"`
	Kind      string `json:"kind"`
	PID       int    `json:"pid"`
}

var sendLocks sync.Map // session id → *sync.Mutex

// cleanEnv drops the variables of the Claude Code session the server may have
// been started from: with them `claude` acts as that session's child.
func cleanEnv() []string {
	var out []string
	for _, kv := range os.Environ() {
		k := kv[:strings.IndexByte(kv, '=')+1]
		if k == "CLAUDECODE=" || k == "CLAUDE_PID=" || k == "CLAUDE_JOB_DIR=" || k == "CLAUDE_EFFORT=" || strings.HasPrefix(k, "CLAUDE_CODE_") {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "TERM=xterm-256color")
}

func claudeCmd(ctx context.Context, dir string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, "claude", args...)
	c.Env = cleanEnv()
	c.Dir = dir
	return c
}

func findCLISession(sessionID string) (*cliSession, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := claudeCmd(ctx, "", "agents", "--json", "--all").Output()
	if err != nil {
		return nil, err
	}
	var list []cliSession
	if err := json.Unmarshal(out, &list); err != nil {
		return nil, err
	}
	for i := range list {
		if list[i].SessionID == sessionID {
			return &list[i], nil
		}
	}
	return nil, nil
}

const attachScript = `
set stty_init "rows 50 cols 200"
log_user 0
spawn claude attach $env(SA_ID)
expect -timeout 40 "agents" {} eof { exit 3 } timeout { exit 4 }
set timeout 1
set end [expr {[clock milliseconds] + 3000}]
expect -re ".+" { if {[clock milliseconds] < $end} exp_continue } timeout {}
send -- "\x1b\[200~"
send -- $env(SA_MSG)
send -- "\x1b\[201~"
expect -timeout 1 -re ".+" {} timeout {}
sleep 0.5
send -- "\r"
set end [expr {[clock milliseconds] + 1500}]
expect -re ".+" { if {[clock milliseconds] < $end} exp_continue } timeout {}
catch { close }
catch { wait -nowait }
`

func sendToSession(sessionID, cwd, transcript, text string) error {
	var from int64
	if fi, err := os.Stat(transcript); err == nil {
		from = fi.Size()
	}
	for try := 0; try < 2; try++ { // a busy session now and then drops the pasted text: one more go
		err := deliver(sessionID, cwd, text)
		if errors.Is(err, errSlow) { // nothing was typed yet, so typing again cannot double it
			if try == 1 {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		if waitInTranscript(transcript, from, text, 12*time.Second) {
			return nil
		}
	}
	return errNotDelivered
}

func waitInTranscript(path string, from int64, text string, wait time.Duration) bool {
	line := strings.TrimSpace(strings.SplitN(strings.TrimSpace(text), "\n", 2)[0])
	if r := []rune(line); len(r) > 60 {
		line = string(r[:60])
	}
	q, _ := json.Marshal(line)
	needle := q[1 : len(q)-1]
	for end := time.Now().Add(wait); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		_, _ = f.Seek(from, io.SeekStart)
		b, _ := io.ReadAll(io.LimitReader(f, 8<<20))
		_ = f.Close()
		if bytes.Contains(b, needle) {
			return true
		}
	}
	return false
}

func deliver(sessionID, cwd, text string) error {
	mu, _ := sendLocks.LoadOrStore(sessionID, &sync.Mutex{})
	mu.(*sync.Mutex).Lock()
	defer mu.(*sync.Mutex).Unlock()

	cs, err := findCLISession(sessionID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if cs != nil && cs.Kind == "background" {
		c := exec.CommandContext(ctx, "expect", "-c", attachScript)
		c.Env = append(cleanEnv(), "SA_ID="+cs.ID, "SA_MSG="+text)
		c.Dir = cwd
		out, err := c.CombinedOutput()
		if c.ProcessState != nil && c.ProcessState.ExitCode() == 4 {
			return errSlow
		}
		if err != nil {
			return errors.New("claude attach: " + strings.TrimSpace(err.Error()+" "+string(out)))
		}
		return nil
	}
	if cs != nil && cs.PID != 0 {
		return errInTerminal
	}
	if out, err := claudeCmd(ctx, cwd, "--bg", "--resume", sessionID, text).CombinedOutput(); err != nil {
		if strings.Contains(string(out), "Workspace not trusted") {
			return errUntrusted{cwd}
		}
		return errors.New("claude --bg --resume: " + strings.TrimSpace(err.Error()+" "+string(out)))
	}
	return nil
}

func stopSession(sessionID string) error {
	cs, err := findCLISession(sessionID)
	if err != nil {
		return err
	}
	if cs != nil && cs.Kind != "background" && cs.PID != 0 {
		return errStopInTerminal
	}
	if cs == nil || cs.Kind != "background" {
		return errNotRunning
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if out, err := claudeCmd(ctx, "", "stop", cs.ID).CombinedOutput(); err != nil {
		return errors.New("claude stop: " + strings.TrimSpace(err.Error()+" "+string(out)))
	}
	return nil
}
