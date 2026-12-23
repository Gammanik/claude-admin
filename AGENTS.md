# AGENTS.md

suparagent: a live board for Claude Code sessions. A Go server in the repo root plus a frontend in `web/`
with no build step (`*.jsx` compiled by Babel in the browser), embedded into the binary with `go:embed`.
What it does and how to run it: `README.md`; how it works inside: `docs/ARCHITECTURE.md`.

## Build and run
- `go build -o suparagent . && go vet . && go test ./...` before every commit.
- `go run . serve --dev --addr 127.0.0.1:4318`: frontend from disk, the page reloads on save. Use a port
  other than 4317 if a board is already running there. It reads your real `~/.claude`.
- Opened as static files (`python3 -m http.server -d web`), the frontend runs on the demo data in
  `data.js`: the safe place to click around.
- After editing `*.jsx` / `*.css` / `*.js`, bump their `?v=` in `index.html` (and `agent.html` where
  they are loaded too): phones and browsers keep the old file otherwise. The binary embeds the files:
  rebuild it to see frontend changes outside `--dev`.

## Layout
- The list of files is in `docs/ARCHITECTURE.md`: keep it current when a file appears or goes away.
- `Agent` in `store.go` is what the board gets as JSON and what the bot reads: a new field starts there.
- An action from the page is a function in `server.go` wrapped in `post`, which checks the request.
- Demo behaviour lives only in `web/demo.js` and `web/data.js`.
- Every `.jsx` file is an IIFE that exports through `window`; load order is in `index.html`.

## Conventions
- No new dependencies: Go standard library only; React, ReactDOM and Babel come from a CDN.
- Small, focused commits; the message says what changed for the user and why.
- Real sessions are real work: don't send to, stop or hide someone's agents while testing. Test sending
  on a throwaway session (`claude --bg -n zz-test "hi"`), then `claude stop` and `claude rm` it.
- `CLAUDE.local.md`, if present, holds the maintainer's local notes (not in git).
