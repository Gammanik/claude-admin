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
	needRe   = regexp.MustCompile(`(?m)^needs input:[ \t]*(.+)$`)
	failRe   = regexp.MustCompile(`(?m)^failed:[ \t]*(.+)$`)
	picRe    = regexp.MustCompile(`(?m)^` + pictureLine + `.*$`)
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
		q = strings.Join(strings.Fields(picRe.ReplaceAllString(q, "🖼")), " ")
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

// tgReport lays an agent's answer out as messages: name and state, the question, the gist, what
// the agent asks of the owner, the rest folded. The gist is its "needs input:", "failed:" or
// "result:" line, or else the first paragraph.
func tgReport(title string, asked []string, text string) []string {
	icon, state, gist, rest := "✅", "твой ход", "", strings.TrimSpace(text)
	for _, k := range []struct {
		re          *regexp.Regexp
		icon, state string
	}{{needRe, "✋", "нужно от тебя"}, {failRe, "❌", "не получилось"}, {resultRe, "✅", "твой ход"}} {
		if m := k.re.FindStringSubmatchIndex(rest); m != nil {
			icon, state, gist = k.icon, k.state, rest[m[2]:m[3]]
			rest = strings.TrimSpace(rest[:m[0]] + rest[m[1]:])
			break
		}
	}
	question := ""
	if i := strings.LastIndex(rest, "\n\n"); strings.HasSuffix(rest, "?") && len([]rune(rest[i+1:])) <= 400 && !strings.Contains(rest[i+1:], "```") {
		question, rest = strings.TrimSpace(rest[i+1:]), strings.TrimSpace(rest[:max(i, 0)])
		if icon == "✅" {
			icon, state = "✋", "ждёт твоего ответа"
		}
	}
	if gist == "" {
		if p, more, _ := strings.Cut(rest, "\n\n"); len([]rune(p)) <= 700 && !strings.Contains(p, "```") {
			gist, rest = p, more
		}
	}
	if r := []rune(gist); len(r) > 700 {
		gist = string(r[:700]) + "…"
	}
	head := icon + " <b>" + html.EscapeString(title) + "</b>\n" + state + tgAsked(asked)
	sep := "\n"
	if len(asked) == 0 {
		sep = "\n\n"
	}
	if gist != "" {
		head += sep + tgHTML(gist)
		sep = "\n\n"
	}
	if question != "" {
		head += sep + "❓ " + tgHTML(question)
	}
	var out []string
	for i, c := range tgChunks(rest, 2000) {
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
