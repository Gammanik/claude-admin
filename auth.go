package main

// Who may open the board: a token in a link (then a cookie), or Telegram's signature.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const authCookie = "sa_token"

func signIn(w http.ResponseWriter, token string, secure bool, site http.SameSite) {
	http.SetCookie(w, &http.Cookie{Name: authCookie, Value: token, Path: "/", HttpOnly: true, Secure: secure, SameSite: site, MaxAge: 365 * 24 * 3600})
}

// authorize: open https://host/?token=XYZ once on a device, the cookie keeps it signed in.
func authorize(token string, next http.Handler) http.Handler {
	valid := func(v string) bool { return subtle.ConstantTimeCompare([]byte(v), []byte(token)) == 1 }
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if q := r.URL.Query().Get("token"); q != "" && valid(q) {
			signIn(w, q, r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", http.SameSiteLaxMode)
			u := *r.URL
			qs := u.Query()
			qs.Del("token")
			u.RawQuery = qs.Encode()
			http.Redirect(w, r, u.RequestURI(), http.StatusFound)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api/tg-login" {
			next.ServeHTTP(w, r)
			return
		}
		tok := ""
		if c, err := r.Cookie(authCookie); err == nil {
			tok = c.Value
		}
		if b := r.Header.Get("Authorization"); strings.HasPrefix(b, "Bearer ") {
			tok = strings.TrimPrefix(b, "Bearer ")
		}
		if valid(tok) {
			next.ServeHTTP(w, r)
			return
		}
		http.Error(w, "suparagent: open this URL with ?token=…", http.StatusUnauthorized)
	})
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

// tgLogin turns the owner's valid initData into the same cookie a ?token= visit sets.
func tgLogin(tg *Telegram, token string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if tg == nil || r.Method != http.MethodPost {
			http.Error(w, "telegram login is off", http.StatusNotFound)
			return
		}
		var in struct {
			InitData string `json:"initData"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in) != nil {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		id, ok := tg.InitDataUser(in.InitData)
		if !ok || id != tg.owner() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		// Mini Apps run in an iframe on web.telegram.org: the cookie must be SameSite=None; Secure
		signIn(w, token, true, http.SameSiteNoneMode)
		writeJSON(w, map[string]bool{"ok": true})
	}
}

// InitDataUser checks Telegram's signature on Mini App initData and returns who opened it.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
func (t *Telegram) InitDataUser(initData string) (id int64, ok bool) {
	vals, err := url.ParseQuery(initData)
	if err != nil {
		return 0, false
	}
	hash := vals.Get("hash")
	if hash == "" {
		return 0, false
	}
	vals.Del("hash")
	keys := make([]string, 0, len(vals))
	for k := range vals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	lines := make([]string, 0, len(keys))
	for _, k := range keys {
		lines = append(lines, k+"="+vals.Get(k))
	}
	secret := hmacSHA256([]byte("WebAppData"), []byte(t.token))
	want := hex.EncodeToString(hmacSHA256(secret, []byte(strings.Join(lines, "\n"))))
	if !hmac.Equal([]byte(want), []byte(hash)) {
		return 0, false
	}
	if ts, err := strconv.ParseInt(vals.Get("auth_date"), 10, 64); err != nil || time.Since(time.Unix(ts, 0)) > 24*time.Hour {
		return 0, false
	}
	var user struct {
		ID int64 `json:"id"`
	}
	if json.Unmarshal([]byte(vals.Get("user")), &user) != nil || user.ID == 0 {
		return 0, false
	}
	return user.ID, true
}

func hmacSHA256(key, msg []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(msg)
	return m.Sum(nil)
}
