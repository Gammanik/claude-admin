# How suparagent works

One Go process reads the files Claude Code writes and streams them to the browser.

```mermaid
flowchart TB
  CC[Claude Code sessions] -->|transcripts| P["~/.claude/projects/*.jsonl"]
  CC -->|hooks| E["~/.claude/suparagent/events.jsonl"]
  P --> S[suparagent]
  E --> S
  S -->|live updates| B[Board in the browser]
  S <-->|notifications, replies| T[Telegram bot]
  B -->|replies| S
  S -->|"claude attach / --resume"| CC
```

## Reading

- **Transcripts** give messages, tool calls, tokens, cost and pull requests. Only the lines added since
  the last read are parsed.
- **Hooks** give the status. Each event is one line in `events.jsonl`, and the last one decides:

| last event | status |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | working |
| `Notification` asking for permission | needs you |
| `Stop`, idle `Notification` | in review (your turn) |
| `SessionEnd` | done |

A working session silent for 15 minutes is stalled. Without hooks the status is guessed from the
transcript.

## Writing

| session | how a message gets in |
|---|---|
| background | typed into `claude attach` with `expect` |
| finished | `claude --bg --resume`, from the folder it was started in |
| open in a terminal | refused: answer it there |

A message to a background session counts as delivered once it shows up in the transcript. If it
doesn't, it is typed once more, then reported as failed.

## Telegram

- The bot belongs to the first account that sends `/start`.
- A reply goes to the agent whose message it answers. Other messages go to the agent you are talking to;
  if another one has written since, the bot asks which one you mean.
- Pictures are saved to `~/.claude/suparagent/inbox/`, and the agent gets the path.

## Access

The server listens on `127.0.0.1` and refuses other addresses without a token. `--public-url` turns the
token on: the link with `?token=…` signs a device in with a cookie, and Telegram's Mini App signs in by
Telegram's signature.

## Files

| Go | |
|---|---|
| `main.go`, `hooks.go` | command line, hook installation |
| `server.go`, `hub.go`, `auth.go` | HTTP API, live updates, sign-in |
| `store.go`, `board.go`, `price.go` | agents as the board shows them, columns and groups, cost |
| `transcript.go`, `events.go`, `status.go` | transcripts, hook events, the status made of them |
| `send.go` | writing to sessions, stopping them |
| `telegram.go`, `telegram_in.go`, `telegram_out.go`, `telegram_html.go` | the bot: connection, messages to agents, notifications, formatting |
| `trainer.go` | optional: a local study trainer as one more interlocutor of the bot (topics, sections, one question a day); on only with `<data dir>/trainer.json`: `{"url": "http://127.0.0.1:8777", "dir": "<trainer folder>", "hour": 11}` |
| `fs.go`, `prs.go` | file browser, pull request state |

| `web/` | |
|---|---|
| `app.jsx`, `topics.jsx`, `files.jsx`, `agent.jsx` | board, groups, files, agent page |
| `card.jsx`, `composer.jsx`, `pr.jsx`, `ui.jsx` | agent card, message box, pull requests, shared parts |
| `live.js`, `md.js` | API client, markdown |
| `data.js`, `demo.js` | demo agents and what they do without a server |

The frontend is React compiled in the browser, with no build step. Your own settings live in
`~/.claude/suparagent/`: `board.json` for columns, names and groups, `prices.json` for model prices.
