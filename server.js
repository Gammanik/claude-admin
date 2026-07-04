#!/usr/bin/env node
/* ============================================================
 * suparagent — local server
 * Zero dependencies. Serves the static dashboard and (later) the
 * data layer that reads your ~/.claude session files.
 *
 *   node server.js            # http://localhost:4317
 *   node server.js --port 8080
 *
 * As an installed bin:  suparagent
 * ============================================================ */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { exec } = require("child_process");

const ROOT = __dirname;
const arg = (flag, def) => { const i = process.argv.indexOf(flag); return i > -1 ? process.argv[i + 1] : def; };
const PORT = Number(arg("--port", process.env.PORT || 4317));

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".jsx": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff2": "font/woff2", ".ico": "image/x-icon",
};

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);

  // --- data layer goes here ---
  // GET /api/agents → read + parse ~/.claude session transcripts.
  // GET /api/stream → SSE tail of the JSONL files (live updates).
  // POST /api/approve → write a decision back to the agent's command queue.
  if (url.startsWith("/api/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, todo: "wire up ~/.claude reader" }));
  }

  // --- static files ---
  const rel = url === "/" ? "index.html" : url.replace(/^\/+/, "");
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end("forbidden"); }

  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  });
});

server.listen(PORT, () => {
  const at = "http://localhost:" + PORT;
  console.log("  suparagent  →  " + at);
  const open = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  exec(open + " " + at);
});
