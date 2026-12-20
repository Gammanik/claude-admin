# AGENTS.md

suparagent: a live board for Claude Code sessions. A Go server (`main.go`, `server.go`, …) plus a frontend
with no build step (`*.jsx` compiled by Babel in the browser), embedded into the binary with `go:embed`.
What it does and how to run it: `README.md`; how it works inside: `docs/ARCHITECTURE.md`.

## Build and run
- `go build -o suparagent . && go vet . && go test ./...` before every commit.
- `go run . serve --dev --addr 127.0.0.1:4318`: frontend from disk, the page reloads on save. Use a port
  other than 4317 if a board is already running there. It reads your real `~/.claude`.
- Opened as static files (`python3 -m http.server` in the repo), the frontend runs on the mock data in
  `data.js`: the safe place to click around.
- After editing `*.jsx` / `*.css` / `*.js`, bump their `?v=` in `index.html` (and `agent.html` where
  they are loaded too): phones and browsers keep the old file otherwise. The binary embeds the files:
  rebuild it to see frontend changes outside `--dev`.

## Layout
- `transcript.go`: incremental parser of `~/.claude/projects/*/*.jsonl` into the agent model.
- `events.go`: the `hook` command (appends Claude Code hook events to `events.jsonl`) and the status
  and phase derived from them.
- `server.go`: HTTP API, SSE stream, board state (`board.json`), auth by token.
- `send.go`: messages into sessions (`claude attach` via `expect` for background sessions, `--resume`
  for finished ones), stop.
- `telegram.go`: owner-only bot: notifications, replies to agents, Mini App sign-in.
- Frontend: `app.jsx` (board), `topics.jsx` (Topics), `agent.jsx` (agent page), `composer.jsx`
  (message box), `ui.jsx` (shared parts), `live.js` (API client), `md.js` (markdown).
- Every `.jsx` file is an IIFE that exports through `window.X`; load order is in `index.html`.

## Conventions
- No new dependencies: Go standard library only; React, ReactDOM and Babel come from a CDN.
- Small, focused commits; the message says what changed for the user and why.
- Real sessions are real work: don't send to, stop or hide someone's agents while testing. Test sending
  on a throwaway session (`claude --bg -n zz-test "hi"`), then `claude stop` and `claude rm` it.
- `CLAUDE.local.md`, if present, holds the maintainer's local notes (not in git).
