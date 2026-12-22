# suparagent

**One screen for all your Claude Code agents.** Run ten sessions at once and still know
which one is working, which one is waiting for you and what each of them just did, then
answer any of them from the browser, your phone or Telegram.

![Ten terminals become one board with live status; answering an agent from the board and from Telegram](docs/img/demo.gif)

One Go binary, no dependencies, no database, nothing to sign up for. It reads what Claude Code
already writes to `~/.claude` and serves a live board on `127.0.0.1`.

[Русская версия](README.ru.md) · [How it works](docs/ARCHITECTURE.md)

## Why

Running several agents in parallel is the fastest way to use Claude Code, and also the easiest
way to lose track: one is blocked on a permission prompt, one finished twenty minutes ago,
one is quietly looping. Terminal tabs don't tell you which is which. suparagent does:

- **Live status for every session**: working, needs you, in review, done, stalled.
  It comes from Claude Code hooks, so it is exact, not guessed.
- **The full conversation, live.** Messages, thinking, tool calls and results stream in as
  they happen, with tokens, cost and context use.
- **Talk back from anywhere.** Type into any agent from the board. Background sessions get
  the message right away; finished ones are resumed. Stop an agent with one key.
- **Your phone and Telegram.** Open the board on your phone over Tailscale Funnel, or use the
  Telegram bot: it tells you when an agent needs you and lets you reply in the chat.

## Features

| | |
|---|---|
| **Board** | Kanban columns of agents; drag to reorder, rename, hide. Keyboard first (`h j k l`, `enter`, `/`). |
| **Topics** | Nested groups of agents (per project, per feature), freshest first at every level. The open agent's chat sits on the right, with browser-like tabs (`ctrl+[` / `ctrl+]`). |
| **Agent page** | The transcript like the Claude Code CLI: steps folded, links clickable, pull requests and their state. |
| **Message box** | Float it anywhere, resize it from any corner, or drop it at the bottom of the screen to get the CLI prompt. |
| **Stop / remove** | `Delete` or `ctrl+x` stops a working agent; press again to hide it. |
| **Files** | Browse the folders your agents work in, right from the board. |
| **Phone** | A token link or a Telegram Mini App; works as a home-screen app. |
| **Telegram** | Notifications when an agent needs you or finishes; reply in the chat with text or screenshots, `/agents` to pick whom you talk to. |
| **Themes** | dark, light, beige (`t`). |

![Topics: agents grouped by project, the open agent's chat on the right](docs/img/topics.jpg)

![Board: every agent as a card with its last step](docs/img/board.jpg)

## Quick start

Requires Go 1.22+, the Claude Code CLI and macOS or Linux (`expect` is used to type into
background sessions; it ships with macOS).

```bash
git clone https://github.com/Gammanik/claude-admin && cd claude-admin
make install          # builds into ~/.local/bin and adds the hooks (backup: settings.json.bak-suparagent)
suparagent --open     # → http://127.0.0.1:4317
```

Or download a prebuilt binary for macOS or Linux from
[Releases](https://github.com/Gammanik/claude-admin/releases) and run
`suparagent install-hooks` (shows what it would add to `~/.claude/settings.json`), then
`suparagent install-hooks --write`.

The hooks only append one line per event to `~/.claude/suparagent/events.jsonl`; without
them the board still works and guesses status from transcripts.

To send messages from the board, start agents as background sessions:
`claude --bg "task"`. Sessions open in a terminal stay read-only on the board (answer them there).

### Options

| flag | default | |
|---|---|---|
| `--addr` | `127.0.0.1:4317` | listen address |
| `--days` | `7` | show sessions active in the last N days |
| `--claude-dir` | `~/.claude` | Claude Code config dir |
| `--token` | | require this token (generated when `--public-url` is set) |
| `--public-url` | | public https address of the board, e.g. from Tailscale Funnel |
| `--tg-bot-token` | | Telegram bot token from @BotFather |
| `--dev` / `--root` | | serve the frontend from disk and reload on save |

Prices for the cost estimate can be overridden in `~/.claude/suparagent/prices.json`
(`{"opus":{"in":5,"out":25}}`, USD per 1M tokens).

## Phone and Telegram

Your agents live on your laptop, so the phone looks at the laptop through a public HTTPS
address from Tailscale Funnel (free, stable address).

1. Install Tailscale and sign in: <https://tailscale.com/download>.
2. `tailscale funnel --bg 4317` prints `https://<laptop>.<tailnet>.ts.net`.
3. Optional: create a bot with @BotFather (`/newbot`) and copy its token.
4. Run:
   ```bash
   ./suparagent --public-url https://<laptop>.<tailnet>.ts.net --tg-bot-token <token>
   ```
   An access token is generated (`~/.claude/suparagent/token`); the log prints the link for
   your phone: `…/?token=…`. Nothing on the API answers without it.
5. Send `/start` to the bot: it binds to you (the first account only) and nobody else can use it.
   The menu button next to the input opens the board as a Mini App, signed in by Telegram.

Without `--public-url` and `--tg-bot-token` everything stays on 127.0.0.1. When the laptop
sleeps the board is offline: the data is nowhere else.

## Development

```bash
go run . serve --dev   # frontend from disk, the page reloads itself
go test ./...
```

The frontend is plain React with in-browser Babel: no bundler, no `node_modules`. Opened as
a static page without the server, it runs on the mock data in `data.js`.

| file | |
|---|---|
| `main.go` `server.go` | CLI, HTTP API, SSE stream, auth |
| `transcript.go` | incremental parser of Claude Code transcripts |
| `events.go` | the `hook` command and status from hook events |
| `send.go` | typing into sessions (`claude attach`), resume, stop |
| `telegram.go` | the bot: notifications, replies, Mini App sign-in |
| `fs.go` `prs.go` | file browser, pull request state |
| `app.jsx` `topics.jsx` `agent.jsx` `composer.jsx` `ui.jsx` | board, topics, agent page, message box, shared parts |
| `live.js` `md.js` | API client, tiny markdown renderer |

## License

MIT
