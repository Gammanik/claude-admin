// suparagent — local dashboard for Claude Code agents.
//
//	suparagent                     serve on http://127.0.0.1:4317
//	suparagent serve --dev         serve the frontend from disk, live reload on save
//	suparagent install-hooks       print the hooks config for ~/.claude/settings.json
//	suparagent install-hooks --write   merge it into settings.json (backup kept)
//	suparagent hook                (called by Claude Code hooks, reads JSON on stdin)
package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"mime"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

//go:embed *.html *.jsx *.js *.css *.webmanifest *.svg
var static embed.FS

func main() {
	home, _ := os.UserHomeDir()
	claudeDir := filepath.Join(home, ".claude")
	if v := os.Getenv("CLAUDE_CONFIG_DIR"); v != "" {
		claudeDir = v
	}

	cmd := "serve"
	args := os.Args[1:]
	if len(args) > 0 && args[0] != "" && args[0][0] != '-' {
		cmd, args = args[0], args[1:]
	}

	fsFlags := flag.NewFlagSet(cmd, flag.ExitOnError)
	addr := fsFlags.String("addr", "127.0.0.1:4317", "listen address")
	dir := fsFlags.String("claude-dir", claudeDir, "Claude Code config dir")
	days := fsFlags.Int("days", 7, "show sessions active in the last N days")
	dev := fsFlags.Bool("dev", false, "serve frontend files from --root and live-reload on save")
	root := fsFlags.String("root", ".", "frontend directory for --dev")
	open := fsFlags.Bool("open", false, "open the browser")
	write := fsFlags.Bool("write", false, "install-hooks: write into settings.json")
	token := fsFlags.String("token", os.Getenv("SUPARAGENT_TOKEN"), "require this token for the API (generated when --public-url is set)")
	publicURL := fsFlags.String("public-url", os.Getenv("SUPARAGENT_PUBLIC_URL"), "public https URL of this board (e.g. from `tailscale funnel`)")
	tgToken := fsFlags.String("tg-bot-token", os.Getenv("SUPARAGENT_TG_TOKEN"), "Telegram bot token from @BotFather: Mini App + notifications")
	_ = fsFlags.Parse(args)
	dataDir := filepath.Join(*dir, "suparagent")

	switch cmd {
	case "hook":
		runHook(dataDir)
	case "install-hooks":
		if err := installHooks(*dir, *write); err != nil {
			log.Fatal(err)
		}
	case "serve":
		if *open {
			go openBrowser("http://" + *addr)
		}
		if *token == "" && (*publicURL != "" || *tgToken != "") {
			*token = loadOrCreateToken(dataDir) // a public URL forwards to localhost: loopback alone protects nothing
		}
		if *token == "" && !isLoopback(*addr) {
			log.Fatalf("refusing to listen on %s without --token (or SUPARAGENT_TOKEN): transcripts contain your code", *addr)
		}
		_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
		_ = mime.AddExtensionType(".jsx", "text/javascript")
		cfg := Config{Addr: *addr, ClaudeDir: *dir, DataDir: dataDir, Days: *days, Dev: *dev, Root: *root, Token: *token, PublicURL: *publicURL, TgToken: *tgToken}
		log.Fatal(serve(cfg, static))
	case "guest":
		if err := guestCmd(dataDir, fsFlags.Args()); err != nil {
			log.Fatal(err)
		}
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q (serve | install-hooks | hook | guest)\n", cmd)
		os.Exit(2)
	}
}

var hookEvents = []string{"SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SubagentStop", "SessionEnd"}

func installHooks(claudeDir string, write bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}
	command := shellQuote(exe) + " hook"
	path := filepath.Join(claudeDir, "settings.json")
	settings := map[string]any{}
	if raw, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(raw, &settings); err != nil {
			return fmt.Errorf("%s is not valid JSON: %w", path, err)
		}
	}
	hooks, _ := settings["hooks"].(map[string]any)
	if hooks == nil {
		hooks = map[string]any{}
	}
	for _, ev := range hookEvents {
		list, _ := hooks[ev].([]any)
		if hasCommand(list, command) {
			continue
		}
		entry := map[string]any{"hooks": []any{map[string]any{"type": "command", "command": command, "timeout": 5}}}
		if ev == "PreToolUse" || ev == "PostToolUse" {
			entry["matcher"] = "*"
		}
		hooks[ev] = append(list, entry)
	}
	settings["hooks"] = hooks
	out, _ := json.MarshalIndent(settings, "", "  ")
	if !write {
		fmt.Println(string(out))
		fmt.Fprintf(os.Stderr, "\n↑ merged settings for %s. Run with --write to apply (a backup is kept).\n", path)
		return nil
	}
	if raw, err := os.ReadFile(path); err == nil {
		if err := os.WriteFile(path+".bak-suparagent", raw, 0o644); err != nil {
			return err
		}
	}
	if err := os.WriteFile(path, append(out, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "hooks installed in %s (backup: settings.json.bak-suparagent). New Claude sessions will report status.\n", path)
	return nil
}

func hasCommand(list []any, command string) bool {
	for _, e := range list {
		m, _ := e.(map[string]any)
		hs, _ := m["hooks"].([]any)
		for _, h := range hs {
			hm, _ := h.(map[string]any)
			if hm["command"] == command {
				return true
			}
		}
	}
	return false
}

// loadOrCreateToken keeps one random token in the data dir, so phone links survive restarts.
func loadOrCreateToken(dataDir string) string {
	path := filepath.Join(dataDir, "token")
	if raw, err := os.ReadFile(path); err == nil && len(strings.TrimSpace(string(raw))) >= 16 {
		return strings.TrimSpace(string(raw))
	}
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		log.Fatal(err)
	}
	t := hex.EncodeToString(b)
	_ = os.MkdirAll(dataDir, 0o755)
	if err := os.WriteFile(path, []byte(t+"\n"), 0o600); err != nil {
		log.Fatal(err)
	}
	return t
}

func isLoopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func openBrowser(url string) {
	var c *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		c = exec.Command("open", url)
	case "windows":
		c = exec.Command("cmd", "/c", "start", url)
	default:
		c = exec.Command("xdg-open", url)
	}
	_ = c.Start()
}
