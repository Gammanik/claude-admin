# AGENTS.md

Доска агентов Claude Code: Go-сервер (`main.go`, `server.go`, `send.go`, …) + фронт без сборки (`*.jsx` через Babel в браузере, вшиты в бинарь `go:embed`). Обзор и запуск — `README.md`.

## Несколько сессий в одном репо
Здесь часто одновременно работают несколько сессий Claude. Чтобы не затирать друг друга:
- Перед правкой: `git pull --rebase`, `ListAgents` и короткое сообщение тем, кто в этом репо: какие файлы берёшь.
- Коммить сразу и маленькими кусками, файлы — явными путями (`git add a.jsx b.css`), пушить в `main` (`git pull --rebase` перед push). Не держать несохранённые правки дольше одной задачи.
- Чужие незакоммиченные правки не коммитить, не stash-ить, не откатывать. Неясно, чьи, — спросить сессии или пользователя.
- После коммита, меняющего поведение, сообщить остальным одной строкой: хеш и что поменялось.

## Сборка и рабочий сервер
- Сборка: `go build -o suparagent . && go vet .` (если `go` ругается на версию тулчейна — `env -u GOROOT go build …`).
- `./suparagent` в корне — это и сервер, и бинарь хуков (`~/.claude/settings.json` вызывает `<путь>/suparagent hook`): не переименовывать и не удалять.
- Рабочий сервер собирать только из чистого `origin/main`, не из рабочего каталога с чужими правками:
  ```bash
  git fetch -q && git worktree add --detach /tmp/sa-build origin/main
  (cd /tmp/sa-build && go build -o ~/Documents/proj/personal/agents-admin/suparagent .)
  git worktree remove /tmp/sa-build
  cp ~/Documents/proj/personal/agents-admin/suparagent ~/.claude/suparagent/bin/suparagent
  ```
  Рабочий сервер и `tailscaled` (userspace, Funnel на 443 → 4317) крутит launchd: `~/Library/LaunchAgents/com.suparagent.{server,tailscaled}.plist`, стартуют при входе и поднимаются после падения. Руками `./suparagent` на 4317 не запускать.
  launchd запускает копию из `~/.claude/suparagent/bin/` с рабочей папкой `~/.claude/suparagent`: каждый новый бинарь в `~/Documents` macOS заново спрашивает про доступ к «Документам», и до клика сервер висит, не стартуя. Прокси Claude API для гостей — `127.0.0.1:4316`.
  Перезапуск после сборки: `launchctl kickstart -k gui/$(id -u)/com.suparagent.server`. Лог: `~/.claude/suparagent/server.log`. Токен бота — `~/.claude/suparagent/tg-token`. Перед перезапуском предупредить остальных.
- Фронт: после правок `*.jsx`/`*.css` поднять `?v=` в `index.html` и `agent.html`, иначе телефон держит старое из кеша.

## Проверка
- `go build` и `go vet`, затем реальный прогон в браузере: открыть доску, нет ошибок в консоли, затронутый экран работает.
- Отправку в сессии (`/api/send`) проверять только на одноразовой сессии (`claude --bg -n zz-… "…"`), потом `claude stop` + `claude rm` и скрыть карточку.
