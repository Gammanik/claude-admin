# suparagent

**One screen for all your Claude Code agents.** See which one is working, which one is waiting
for you, and answer it from the browser, your phone or Telegram.

<img src="docs/img/demo.gif" width="480" alt="Ten terminals become one board with live status; answering an agent from the board and from Telegram">

[Русская версия](README.ru.md) · [How it works](docs/ARCHITECTURE.md)

- **Live status** of every session: working, needs you, in review, stalled, done. It comes from
  Claude Code hooks.
- **The whole conversation**: messages, tool calls, pull requests, tokens and cost, as they happen.
- **Replies from anywhere**: the board, your phone, or a Telegram bot that writes to you when an
  agent needs you.
- **Stays on your laptop**: one Go binary on `127.0.0.1`, no database, no sign-up.

![Topics: agents grouped by project, the open agent's chat on the right](docs/img/topics.jpg)

## Install

Needs macOS or Linux, Claude Code and `expect` (macOS has it).

```bash
curl -L "https://github.com/Gammanik/claude-admin/releases/latest/download/suparagent-$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').tar.gz" | tar xz suparagent
mkdir -p ~/.local/bin && mv suparagent ~/.local/bin/
~/.local/bin/suparagent install-hooks --write   # adds Claude Code hooks, keeps a backup
~/.local/bin/suparagent --open                  # http://127.0.0.1:4317
```

From source, with Go 1.22+: clone the repository and run `make install`.

Start agents with `claude --bg "task"` to write to them from the board. Sessions open in a
terminal are read-only there. All flags: `suparagent serve --help`.

## Phone and Telegram

1. Install [Tailscale](https://tailscale.com/download) and run `tailscale funnel --bg 4317`. It prints
   your public address.
2. For Telegram, create a bot with @BotFather and copy its token.
3. Start the board with both:
   ```bash
   suparagent --public-url https://<laptop>.<tailnet>.ts.net --tg-bot-token <token>
   ```
4. Open the link from the log on your phone, and send `/start` to the bot. It obeys only the first
   account that does.

To answer an agent in Telegram, reply to its message with text or a screenshot. The board works while
the laptop is awake.

## Development

`make dev` serves the frontend from disk and reloads the page, `make check` builds and tests.
Working on the code with an agent: [AGENTS.md](AGENTS.md).

MIT License
