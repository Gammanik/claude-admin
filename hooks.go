package main

// `suparagent install-hooks`: adds the hook command to ~/.claude/settings.json.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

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
