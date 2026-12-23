# suparagent

**Один экран для всех агентов Claude Code.** Видно, кто работает, а кто ждёт вас, и ответить
можно из браузера, с телефона или в Telegram.

<img src="docs/img/demo.ru.gif" width="480" alt="Десять терминалов складываются в одну доску со статусами; ответ агенту с доски и из Telegram">

[English](README.md) · [Как устроено](docs/ARCHITECTURE.md)

- **Живой статус** каждой сессии: работает, ждёт ответа, на проверке, завис, готово. Берётся из
  хуков Claude Code.
- **Вся переписка**: сообщения, вызовы инструментов, пул-реквесты, токены и стоимость, сразу по ходу
  работы.
- **Ответ откуда угодно**: с доски, с телефона или через бота в Telegram, который сам пишет, когда
  агент ждёт вас.
- **Всё на вашем ноутбуке**: один бинарник на Go на `127.0.0.1`, без базы и регистрации.

![Topics: агенты по проектам, справа переписка открытого агента](docs/img/topics.jpg)

## Установка

Нужны macOS или Linux, Claude Code и `expect` (в macOS он есть).

```bash
curl -L "https://github.com/Gammanik/claude-admin/releases/latest/download/suparagent-$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').tar.gz" | tar xz suparagent
mkdir -p ~/.local/bin && mv suparagent ~/.local/bin/
~/.local/bin/suparagent install-hooks --write   # добавит хуки Claude Code, старые настройки сохранит
~/.local/bin/suparagent --open                  # http://127.0.0.1:4317
```

Из исходников, с Go 1.22+: склонируйте репозиторий и выполните `make install`.

Чтобы писать агентам с доски, запускайте их так: `claude --bg "задача"`. Сессии, открытые в
терминале, на доске только для чтения. Все флаги: `suparagent serve --help`.

## Телефон и Telegram

1. Поставьте [Tailscale](https://tailscale.com/download) и выполните `tailscale funnel --bg 4317`.
   Он покажет ваш публичный адрес.
2. Для Telegram создайте бота у @BotFather и скопируйте токен.
3. Запустите доску с ними:
   ```bash
   suparagent --public-url https://<ноутбук>.<tailnet>.ts.net --tg-bot-token <токен>
   ```
4. Откройте на телефоне ссылку из лога, а боту отправьте `/start`. Он слушается только первого,
   кто это сделал.

Чтобы ответить агенту в Telegram, ответьте на его сообщение текстом или скриншотом. Доска работает,
пока ноутбук не спит.

## Разработка

`make dev` берёт фронтенд с диска и сам обновляет страницу, `make check` собирает и запускает тесты.
Для работы над кодом с агентом: [AGENTS.md](AGENTS.md).

Лицензия MIT
