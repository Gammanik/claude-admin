package main

import (
	"strings"
	"testing"
)

func TestTgHTML(t *testing.T) {
	for in, want := range map[string]string{
		"**жирный** и `a<b **x**`":      "<b>жирный</b> и <code>a&lt;b **x**</code>",
		"[док](https://x.io/a?b=1&c=2)": `<a href="https://x.io/a?b=1&amp;c=2">док</a>`,
		"## Итог\n\n\n- раз\n- два":     "<b>Итог</b>\n\n• раз\n• два",
		"```go\nif a < b {}\n```":       "<pre>if a &lt; b {}</pre>",
		"| a | b |\n|---|---|\nпосле":   "<pre>| a | b |\n|---|---|</pre>\nпосле",
	} {
		if got := tgHTML(in); got != want {
			t.Errorf("%q:\n got %q\nwant %q", in, got, want)
		}
	}
	r := tgReport("a<b", nil, "Начало.\n\n- пункт\n\nresult: Готово **всё**")
	if len(r) != 1 || !strings.HasPrefix(r[0], "✅ <b>a&lt;b</b>\nтвой ход\n\nГотово <b>всё</b>\n\n<blockquote expandable>Начало.") {
		t.Errorf("report: %q", r)
	}
	r = tgReport("имя", []string{"почему\nне <работает>?", "и ещё"}, "Готово")
	if want := "✅ <b>имя</b>\nтвой ход\n\n<blockquote>💬 почему не &lt;работает&gt;?\n💬 и ещё</blockquote>\nГотово"; len(r) != 1 || r[0] != want {
		t.Errorf("asked: %q", r)
	}
	for in, want := range map[string]string{
		"Сделал.\n\nПодробно.\n\nresult: готово\n\nВлить #1 в main?": "✋ <b>A</b>\nждёт твоего ответа\n\nготово\n\n❓ Влить #1 в main?\n\n<blockquote expandable>Сделал.\n\nПодробно.</blockquote>",
		"Проверил.\n\nneeds input: включи Jetson":                    "✋ <b>A</b>\nнужно от тебя\n\nвключи Jetson\n\n<blockquote expandable>Проверил.</blockquote>",
		"failed: нет доступа":                                        "❌ <b>A</b>\nне получилось\n\nнет доступа",
		"Кому писать?":                                               "✋ <b>A</b>\nждёт твоего ответа\n\n❓ Кому писать?",
		"":                                                           "✅ <b>A</b>\nтвой ход",
	} {
		if r := tgReport("A", nil, in); len(r) != 1 || r[0] != want {
			t.Errorf("%q:\n got %q\nwant %q", in, r, want)
		}
	}
	if got := tgAsked([]string{withPictures("что тут?", []string{"/a b/1.jpg", "/a b/2.jpg"})}); got != "\n\n<blockquote>💬 что тут? 🖼 🖼</blockquote>" {
		t.Errorf("pictures: %q", got)
	}
	long := "```\n" + strings.Repeat("строка кода\n", 900) + "```\nконец"
	for _, c := range tgChunks(long, 3000) {
		if len([]rune(c)) > 3020 || strings.Count(c, "```")%2 != 0 {
			t.Errorf("bad chunk: %d runes, %d fences", len([]rune(c)), strings.Count(c, "```"))
		}
	}
}
