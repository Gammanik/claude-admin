package main

// Agent replies are markdown; Telegram takes a small subset of HTML. A report is laid out
// as: the agent's name, the gist, and everything else folded in an expandable quote.

import (
	"html"
	"regexp"
	"strconv"
	"strings"
)

var (
	mdCode   = regexp.MustCompile("`([^`]+)`")
	mdLink   = regexp.MustCompile(`\[([^\]]+)\]\((https?://[^)\s]+)\)`)
	mdBold   = regexp.MustCompile(`\*\*(.+?)\*\*`)
	mdHead   = regexp.MustCompile(`^#{1,6}\s+(.*)$`)
	mdBullet = regexp.MustCompile(`^(\s*)[-*]\s+(.*)$`)
	mdRule   = regexp.MustCompile(`^\s*(-{3,}|\*{3,})\s*$`)
	mdHeld   = regexp.MustCompile("\x00(\\d+)\x00")
	resultRe = regexp.MustCompile(`(?m)^result:[ \t]*(.+)$`)
	tgTag    = regexp.MustCompile(`<[^>]*>`)
)

func tgInline(s string) string {
	s = html.EscapeString(strings.ReplaceAll(s, "\x00", ""))
	var held []string // code and links are set aside so that ** inside them stays as is
	hold := func(h string) string {
		held = append(held, h)
		return "\x00" + strconv.Itoa(len(held)-1) + "\x00"
	}
	s = mdCode.ReplaceAllStringFunc(s, func(m string) string { return hold("<code>" + m[1:len(m)-1] + "</code>") })
	s = mdLink.ReplaceAllStringFunc(s, func(m string) string {
		p := mdLink.FindStringSubmatch(m)
		return hold(`<a href="`+p[2]+`">`) + p[1] + hold("</a>")
	})
	s = mdBold.ReplaceAllString(s, "<b>$1</b>")
	return mdHeld.ReplaceAllStringFunc(s, func(m string) string {
		i, _ := strconv.Atoi(m[1 : len(m)-1])
		return held[i]
	})
}

func tgHTML(md string) string {
	var out, pre []string
	flush := func() {
		if len(pre) > 0 {
			out = append(out, "<pre>"+html.EscapeString(strings.Join(pre, "\n"))+"</pre>")
			pre = nil
		}
	}
	fence := false
	for _, ln := range strings.Split(strings.ReplaceAll(md, "\r", ""), "\n") {
		t := strings.TrimSpace(ln)
		switch {
		case strings.HasPrefix(t, "```"):
			flush()
			fence = !fence
			continue
		case fence, strings.HasPrefix(t, "|"): // a table keeps its columns only in monospace
			pre = append(pre, ln)
			continue
		}
		flush()
		if m := mdHead.FindStringSubmatch(ln); m != nil {
			ln = "<b>" + tgInline(strings.ReplaceAll(m[1], "**", "")) + "</b>"
		} else if mdRule.MatchString(ln) {
			ln = ""
		} else if m := mdBullet.FindStringSubmatch(ln); m != nil {
			ln = m[1] + "• " + tgInline(m[2])
		} else {
			ln = tgInline(strings.TrimPrefix(strings.TrimPrefix(ln, ">"), " "))
		}
		if ln == "" && (len(out) == 0 || out[len(out)-1] == "") {
			continue
		}
		out = append(out, ln)
	}
	flush()
	return strings.TrimSpace(strings.Join(out, "\n"))
}

// tgChunks cuts markdown into parts of at most n runes at line ends, reopening a cut code block.
func tgChunks(md string, n int) []string {
	var out []string
	var cur []string
	size, fence := 0, false
	cut := func() {
		if fence {
			cur = append(cur, "```")
		}
		if s := strings.TrimSpace(strings.Join(cur, "\n")); s != "" {
			out = append(out, s)
		}
		cur, size = nil, 0
		if fence {
			cur = []string{"```"}
		}
	}
	for _, ln := range strings.Split(md, "\n") {
		r := []rune(ln)
		for len(r) > n {
			cut()
			cur, size = append(cur, string(r[:n])), n
			r = r[n:]
		}
		if size+len(r)+1 > n {
			cut()
		}
		cur, size = append(cur, string(r)), size+len(r)+1
		if strings.HasPrefix(strings.TrimSpace(ln), "```") {
			fence = !fence
		}
	}
	fence = false
	cut()
	return out
}

// tgAsked quotes what the user asked, so the answer makes sense without scrolling up.
func tgAsked(asked []string) string {
	var qs []string
	for _, q := range asked[max(0, len(asked)-3):] {
		q = strings.Join(strings.Fields(q), " ")
		if r := []rune(q); len(r) > 300 {
			q = string(r[:300]) + "…"
		}
		qs = append(qs, html.EscapeString(q))
	}
	if len(qs) == 0 {
		return ""
	}
	return "\n\n<blockquote>💬 " + strings.Join(qs, "\n💬 ") + "</blockquote>"
}

// tgReport lays an agent's answer out as messages: name and state, the question, the gist (its "result:" line
// or first paragraph), the rest folded.
func tgReport(title string, asked []string, text string) []string {
	head := "✅ <b>" + html.EscapeString(title) + "</b>\nтвой ход" + tgAsked(asked)
	text = strings.TrimSpace(text)
	if text == "" {
		return []string{head}
	}
	gist, rest := "", text
	if m := resultRe.FindStringSubmatchIndex(text); m != nil {
		gist, rest = text[m[2]:m[3]], strings.TrimSpace(text[:m[0]]+text[m[1]:])
	} else if p, more, _ := strings.Cut(text, "\n\n"); len([]rune(p)) <= 700 && !strings.Contains(p, "```") {
		gist, rest = p, more
	}
	if gist != "" {
		if len([]rune(gist)) > 700 {
			gist = string([]rune(gist)[:700]) + "…"
		}
		if len(asked) == 0 {
			head += "\n"
		}
		head += "\n" + tgHTML(gist)
	}
	var out []string
	for i, c := range tgChunks(rest, 2200) {
		q := "<blockquote expandable>" + tgHTML(c) + "</blockquote>"
		if i == 0 {
			q = head + "\n\n" + q
		}
		out = append(out, q)
	}
	if len(out) == 0 {
		return []string{head}
	}
	return out
}

func tgPlain(h string) string { return html.UnescapeString(tgTag.ReplaceAllString(h, "")) }
