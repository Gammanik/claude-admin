# How suparagent works

One Go process reads the files Claude Code writes and streams them to the browser.

```mermaid
flowchart LR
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

| | |
|---|---|
| `main.go`, `server.go` | command line, HTTP API, live updates, sign-in |
| `transcript.go`, `events.go` | transcripts, hooks and status |
| `send.go` | writing to sessions, stopping them |
| `telegram.go`, `tghtml.go` | the bot and the look of its messages |
| `fs.go`, `prs.go` | file browser, pull request state |
| `app.jsx`, `topics.jsx`, `agent.jsx`, `composer.jsx`, `ui.jsx` | board, groups, agent page, message box, shared parts |
| `live.js`, `md.js`, `data.js` | API client, markdown, demo data |

The frontend is React compiled in the browser, with no build step. Your own settings live in
`~/.claude/suparagent/`: `board.json` for columns, names and groups, `prices.json` for model prices.
