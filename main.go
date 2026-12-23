// suparagent — local dashboard for Claude Code agents.
//
//	suparagent                     serve on http://127.0.0.1:4317
//	suparagent serve --dev         serve the frontend from disk, live reload on save
//	suparagent install-hooks       print the hooks config for ~/.claude/settings.json
//	suparagent install-hooks --write   merge it into settings.json (backup kept)
//	suparagent hook                (called by Claude Code hooks, reads JSON on stdin)
package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

//go:embed web
var embedded embed.FS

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

	flags := flag.NewFlagSet(cmd, flag.ExitOnError)
	addr := flags.String("addr", "127.0.0.1:4317", "listen address")
	dir := flags.String("claude-dir", claudeDir, "Claude Code config dir")
	days := flags.Int("days", 7, "show sessions active in the last N days")
	dev := flags.Bool("dev", false, "serve frontend files from --root and live-reload on save")
	root := flags.String("root", "web", "frontend directory for --dev")
	open := flags.Bool("open", false, "open the browser")
	write := flags.Bool("write", false, "install-hooks: write into settings.json")
	token := flags.String("token", os.Getenv("SUPARAGENT_TOKEN"), "require this token for the API (generated when --public-url is set)")
	publicURL := flags.String("public-url", os.Getenv("SUPARAGENT_PUBLIC_URL"), "public https URL of this board (e.g. from `tailscale funnel`)")
	tgToken := flags.String("tg-bot-token", os.Getenv("SUPARAGENT_TG_TOKEN"), "Telegram bot token from @BotFather: Mini App + notifications")
	_ = flags.Parse(args)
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
		static, _ := fs.Sub(embedded, "web")
		log.Fatal(serve(cfg, static))
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q (serve | install-hooks | hook)\n", cmd)
		os.Exit(2)
	}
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
