# How suparagent works

One process, no database, no build step. The server is a thin reader on top of `~/.claude`;
everything you see is drawn in the browser. Files are the API: sessions are the JSONL
transcripts Claude Code writes anyway, status comes from hook events appended to one file.

```
~/.claude/projects/<project>/<session>.jsonl        Claude Code transcripts (append-only)
~/.claude/suparagent/events.jsonl                   one line per hook event (suparagent hook)
        │                                                      │
        └──────────── read incrementally, every second ────────┘
                                  │
                           suparagent serve
                 ┌────────────────┼──────────────────────┐
          GET /api/agents   GET /api/stream (SSE)   POST /api/send · /api/stop
                 │                │                       │
                 ▼                ▼                       ▼
          board, topics,     live updates           claude attach (background session)
          agent pages        on every change        claude --bg --resume (finished one)
```

## Reading sessions

`transcript.go` keeps a byte offset per transcript and parses only what was appended since
the last poll, so a 50 MB session costs nothing after the first read. Each line updates the
agent model: title, last messages, tool calls with their arguments and results, thinking,
token usage and cost (prices per model, overridable in `prices.json`), context fill, todo list,
pull requests mentioned in the output.

Sessions active in the last `--days` days are shown. Board state that is yours, not Claude's
(columns, renames, hidden cards, topics), lives in `~/.claude/suparagent/board.json`.

## Status

`suparagent install-hooks --write` adds one command to every Claude Code hook event in
`~/.claude/settings.json`: `suparagent hook`, which appends the event as one JSON line to
`events.jsonl` and exits. The server tails that file and keeps the last event per session.

| last event | status | phase on the card |
|---|---|---|
| `UserPromptSubmit` | working | prompt sent, model thinking |
| `PreToolUse` | working | running a tool (name and argument shown) |
| `PostToolUse` | working | reading the tool's result |
| `Notification` (permission) | needs you | the call waiting for approval |
| `Notification` (idle), `Stop` | review | turn finished, your move |
| `SessionEnd` | done | session closed |

A `SubagentStop` that arrives after the turn ended is ignored (Claude Code sends one after
every `Stop`). A working session silent for 15 minutes shows as stalled. Without hooks, status
is guessed from the age and kind of the last transcript line.

## Talking to agents

`POST /api/send {id, text}`:

- **background session** (`claude --bg`): `expect` runs `claude attach <id>`, waits for the
  screen to settle, pastes the text as a bracketed paste and presses Enter. A busy session
  queues it, the same as typing in its terminal. The server then waits until the text shows up
  in the transcript; if it doesn't within 12 s it types it once more, then reports failure.
- **finished session**: `claude --bg --resume <id> <text>` continues it in the background.
- **session open in a terminal**: refused; answer it there.

`POST /api/stop {id}` runs `claude stop` for background sessions. On the board, `Delete` or
`ctrl+x` stops a working agent and a second press within 3 s hides its card.

## Frontend

Plain React 18 with in-browser Babel: each `.jsx` file is an IIFE that exports through
`window.X`, loaded in order by `index.html`. `live.js` fetches `/api/agents` once
(synchronously, before the first render) and then follows `/api/stream`; opened without the
server, the page falls back to the mock data in `data.js`.

- `app.jsx`: the board: columns, drag and drop, keyboard navigation.
- `topics.jsx`: nested groups, freshest first at every level; the right panel shows the
  agent under the cursor (or a topic's most urgent one), with tabs for the agents opened there.
- `agent.jsx`: the transcript, rendered like the Claude Code CLI.
- `composer.jsx`: the message box: floating, resizable from any side, or stuck to the bottom
  of the screen (under the right panel when dropped right of its edge), where the pages above
  move up as it grows.

## Access from outside

By default the server listens on `127.0.0.1` only and refuses to listen elsewhere without a token.
With `--public-url` (for example a Tailscale Funnel address) a token is generated and required:
open `/?token=…` once and an HttpOnly cookie keeps the device signed in; API calls also accept
`Authorization: Bearer`. The cookie is SameSite, and sending to or stopping an agent also
checks `Origin` against the host.

With `--tg-bot-token` the Telegram bot:

- binds to the first account that sends `/start` and ignores everyone else;
- sends a message when an agent needs you, finishes a turn or stalls;
- saves pictures you send to `~/.claude/suparagent/inbox/` and gives the agent their paths;
- forwards your message to the agent whose message you reply to, or to the one you picked
  (`/agents`); if another agent has written since, or delivery fails, it asks whom to send to;
- signs the Mini App in by checking Telegram's signature on `initData` (HMAC with the bot token,
  at most 24 h old) and then sets the same cookie as the token link.
