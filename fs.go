package main

// Read-only file browser over the laptop's file system, behind the same token
// as the rest of the API.
//   GET /api/fs?path=…          a directory: its entries; a file: a preview
//   GET /api/fs?path=…&raw=1    the file itself (&dl=1: as a download)
// Raw files are served with a sandbox CSP and nosniff, and only images, PDF,
// audio and video keep their own type: an HTML file from disk can't act as the board.

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const maxPreview = 2 << 20

type fsEntry struct {
	Name  string    `json:"name"`
	Dir   bool      `json:"dir"`
	Link  bool      `json:"link,omitempty"`
	Size  int64     `json:"size"`
	MTime time.Time `json:"mtime"`
}

func fsPath(p string) string {
	home, _ := os.UserHomeDir()
	switch {
	case p == "" || p == "~":
		return home
	case strings.HasPrefix(p, "~/"):
		p = filepath.Join(home, p[2:])
	case !filepath.IsAbs(p):
		p = filepath.Join(home, p)
	}
	return filepath.Clean(p)
}

func fsHandler(w http.ResponseWriter, r *http.Request) {
	p := fsPath(r.URL.Query().Get("path"))
	st, err := os.Stat(p)
	if err != nil {
		code := 404
		if os.IsPermission(err) {
			code = 403
		}
		http.Error(w, err.Error(), code)
		return
	}
	home, _ := os.UserHomeDir()
	parent := filepath.Dir(p)
	if parent == p {
		parent = ""
	}
	if r.URL.Query().Get("raw") == "1" && !st.IsDir() {
		serveRaw(w, r, p, st)
		return
	}
	if st.IsDir() {
		list, err := os.ReadDir(p)
		if err != nil {
			http.Error(w, err.Error(), 403)
			return
		}
		out := make([]fsEntry, 0, len(list))
		for _, d := range list {
			e := fsEntry{Name: d.Name(), Dir: d.IsDir(), Link: d.Type()&os.ModeSymlink != 0}
			if info, err := os.Stat(filepath.Join(p, d.Name())); err == nil {
				e.Dir, e.Size, e.MTime = info.IsDir(), info.Size(), info.ModTime()
			}
			out = append(out, e)
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Dir != out[j].Dir {
				return out[i].Dir
			}
			return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
		})
		writeJSON(w, map[string]any{"path": p, "parent": parent, "home": home, "dir": true, "entries": out})
		return
	}
	res := map[string]any{"path": p, "parent": parent, "home": home, "dir": false, "size": st.Size(), "mtime": st.ModTime(), "kind": fileKind(p)}
	if res["kind"] == "text" || res["kind"] == "binary" {
		f, err := os.Open(p)
		if err != nil {
			http.Error(w, err.Error(), 403)
			return
		}
		b, _ := io.ReadAll(io.LimitReader(f, maxPreview))
		_ = f.Close()
		if looksText(b) {
			if len(b) == maxPreview && st.Size() > maxPreview {
				for len(b) > 0 && !utf8.Valid(b) {
					b = b[:len(b)-1]
				}
				res["truncated"] = true
			}
			res["kind"], res["text"] = "text", string(b)
		} else {
			res["kind"] = "binary"
		}
	}
	writeJSON(w, res)
}

func fileKind(p string) string {
	t := mime.TypeByExtension(strings.ToLower(filepath.Ext(p)))
	switch {
	case strings.HasPrefix(t, "image/") && !strings.Contains(t, "svg"):
		return "image"
	case strings.HasPrefix(t, "video/"):
		return "video"
	case strings.HasPrefix(t, "audio/"):
		return "audio"
	case t == "application/pdf":
		return "pdf"
	}
	return "text"
}

func looksText(b []byte) bool {
	head := b
	if len(head) > 8192 {
		head = head[:8192]
	}
	if bytes.IndexByte(head, 0) >= 0 {
		return false
	}
	for len(head) > 0 && !utf8.Valid(head) && len(b) > len(head) {
		head = head[:len(head)-1]
	}
	return utf8.Valid(head) || len(head) < 4
}

func serveRaw(w http.ResponseWriter, r *http.Request, p string, st os.FileInfo) {
	f, err := os.Open(p)
	if err != nil {
		http.Error(w, err.Error(), 403)
		return
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
	h.Set("X-Content-Type-Options", "nosniff")
	switch fileKind(p) {
	case "image", "video", "audio", "pdf":
		h.Set("Content-Type", mime.TypeByExtension(strings.ToLower(filepath.Ext(p))))
	default:
		h.Set("Content-Type", "application/octet-stream")
		buf := make([]byte, 8192)
		n, _ := f.Read(buf)
		if looksText(buf[:n]) {
			h.Set("Content-Type", "text/plain; charset=utf-8")
		}
		_, _ = f.Seek(0, io.SeekStart)
	}
	if r.URL.Query().Get("dl") == "1" {
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filepath.Base(p)}))
	}
	http.ServeContent(w, r, filepath.Base(p), st.ModTime(), f)
}
