/* ============================================================
   suparagent — shared parts: time, status, meters, reasoning,
   pinch zoom, stop/remove keys, toast
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;

/* browser chrome and the iOS keyboard area follow the theme background */
function syncThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (bg) document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bg));
}
new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
syncThemeColor();

/* one unit, the largest: now, 37m, 9h, 2d */
function fmtAgo(s) {
  s = Math.max(0, Math.floor(s));
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  return Math.floor(s / 86400) + "d";
}
/* the exact form for a tooltip: 9h 26m */
function fmtAgoLong(s) {
  s = Math.max(0, Math.floor(s));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return [d && d + "d", h && h + "h", m + "m"].filter(Boolean).join(" ");
}

function fmtTok(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

/* status model — one source of truth */
function statusMeta(a) {
  if (a.pending) return { key: "needs", label: "needs you" };
  switch (a.status) {
    case "working": return { key: "working", label: "working" };
    case "thinking": return { key: "thinking", label: "thinking" };
    case "review":   return { key: "review",   label: "in review" };
    case "error":    return { key: "error",    label: "error" };
    case "done":     return { key: "done",      label: "done" };
    default:          return { key: "thinking", label: a.status };
  }
}
function isSpending(a) { return !a.pending && a.status === "working"; }     // live tokens
function hasReasoning(a) { return !a.pending && (a.status === "working" || a.status === "thinking" || a.status === "error"); }

/* context battery + usage bar */
function Battery({ ctx }) {
  const lvl = ctx > 85 ? "crit" : ctx > 60 ? "warn" : "ok";
  return React.createElement("span", { className: "ctxg ctxg-" + lvl, title: ctx + "% of context used" },
    React.createElement("span", { className: "ctxg-fill", style: { width: Math.max(0, Math.min(100, ctx)) + "%" } }),
    React.createElement("span", { className: "ctxg-pct" }, ctx + "%")
  );
}

function Turns({ n }) {
  return React.createElement("span", { className: "turns", title: n + " turns" },
    React.createElement("svg", { width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.4, strokeLinecap: "round", strokeLinejoin: "round" },
      React.createElement("path", { d: "M20 12a8 8 0 1 1-2.4-5.7" }),
      React.createElement("path", { d: "M20 4v4.5h-4.5" })),
    n || 0);
}

/* live token flow — ↑ output / ↓ input (changes live while working) */
function TokenFlow({ agent }) {
  return React.createElement("span", { className: "tok-flow", title: "↑ output · ↓ input (live)" },
    React.createElement("span", { className: "up" }, "↑" + fmtTok(agent.tokOut)),
    React.createElement("span", { className: "down" }, "↓" + fmtTok(agent.tokIn))
  );
}

/* Claude-style sparkle — a starburst of spokes; spins + breathes when live */
function Sparkle({ size, live }) {
  const N = 10, cx = 12, cy = 12, rin = 2.2, rout = 9.4, lines = [];
  for (let i = 0; i < N; i++) {
    const a = (Math.PI * 2 * i) / N - Math.PI / 2;
    lines.push(React.createElement("line", {
      key: i,
      x1: +(cx + Math.cos(a) * rin).toFixed(2), y1: +(cy + Math.sin(a) * rin).toFixed(2),
      x2: +(cx + Math.cos(a) * rout).toFixed(2), y2: +(cy + Math.sin(a) * rout).toFixed(2),
    }));
  }
  return React.createElement("svg", {
    className: "sparkle" + (live ? " live" : ""), width: size || 13, height: size || 13,
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
  }, lines);
}

/* the Claude Code CLI spinner: these glyphs forward and back, in Claude orange */
const SPIN = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
function CliSpin() {
  const [i, setI] = useState(() => Math.floor(Date.now() / 120) % SPIN.length);
  useEffect(() => { const t = setInterval(() => setI((n) => (n + 1) % SPIN.length), 120); return () => clearInterval(t); }, []);
  return React.createElement("span", { className: "cli-spin", "aria-hidden": "true" }, SPIN[i]);
}

/* Claude-style status line — animated sparkle + a self-written status word. */
const GERUNDS = [
  "Incubating", "Percolating", "Conjuring", "Noodling", "Marinating", "Simmering",
  "Churning", "Pondering", "Wrangling", "Untangling", "Finagling", "Distilling",
  "Brewing", "Tinkering", "Spelunking", "Ruminating", "Compiling", "Crystallizing",
];
function ClaudeStatus({ agent, big, noIcon, iconOnly }) {
  const m = statusMeta(agent);
  const working = m.key === "working";
  // rotate the "thinking" adjective slowly — only while working, gentle, no flicker
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setStep((s) => s + 1), 5200);
    return () => clearInterval(t);
  }, [working]);

  let word = null;
  if (working) {
    let h = 0; const id = agent.id; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    word = GERUNDS[(h + step) % GERUNDS.length] + "…";
  } else if (m.key === "error")    word = "Stuck";
  else if (m.key === "done")     word = "Shipped";
  // needs-you, thinking, review, idle → icon only, no word
  if (iconOnly) word = null;

  return React.createElement("span", { className: "cstat st-" + m.key + (big ? " big" : "") + (word ? "" : " icon-only") },
    !noIcon && React.createElement(Sparkle, { size: big ? 16 : 13, live: working }),
    word && React.createElement("span", { className: "cstat-word", key: word }, word)
  );
}

/* ---------------- trackpad pinch: scale a view, not the whole page ----------------
   Chrome/Firefox send a pinch as ctrl+wheel, Safari as gesture* events. The scale goes on the
   box's [data-zoom] child (or the box itself), the point under the fingers stays put, frames are
   batched per animation frame and React hears the final value once the fingers stop. */
const ZMIN = 0.5, ZMAX = 2;
function usePinchZoom(boxRef, key) {
  const [zoom, setZoom] = useState(() => { try { return parseFloat(localStorage.getItem(key)) || 1; } catch (e) { return 1; } });
  const zr = useRef(zoom);
  useEffect(() => {
    const box = boxRef.current; if (!box) return;
    let acc = 0, at = [0, 0], raf = 0, save = 0, g0 = 1;
    const target = () => box.querySelector("[data-zoom]") || box;
    const apply = (nz, x, y) => {
      nz = Math.min(ZMAX, Math.max(ZMIN, Math.round(nz * 1000) / 1000));
      if (nz === zr.current) return;
      const r = box.getBoundingClientRect(), px = x - r.left, py = y - r.top;
      const fx = (box.scrollLeft + px) / Math.max(1, box.scrollWidth), fy = (box.scrollTop + py) / Math.max(1, box.scrollHeight);
      zr.current = nz; target().style.zoom = String(nz);
      box.scrollLeft = fx * box.scrollWidth - px; box.scrollTop = fy * box.scrollHeight - py;
      clearTimeout(save); save = setTimeout(() => setZoom(zr.current), 180);
    };
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      acc += Math.max(-40, Math.min(40, e.deltaY)); at = [e.clientX, e.clientY];
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const d = acc; acc = 0; apply(zr.current * Math.exp(-d * 0.011), at[0], at[1]); });
    };
    const onStart = (e) => { e.preventDefault(); e.stopPropagation(); g0 = zr.current; };
    const onChange = (e) => { e.preventDefault(); e.stopPropagation(); apply(g0 * e.scale, e.clientX, e.clientY); };
    box.addEventListener("wheel", onWheel, { passive: false });
    box.addEventListener("gesturestart", onStart); box.addEventListener("gesturechange", onChange);
    return () => {
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("gesturestart", onStart); box.removeEventListener("gesturechange", onChange);
      cancelAnimationFrame(raf); clearTimeout(save);
    };
  }, [boxRef.current]);
  useEffect(() => { try { localStorage.setItem(key, String(zoom)); } catch (e) {} }, [zoom]);
  const reset = () => { zr.current = 1; const b = boxRef.current; if (b) (b.querySelector("[data-zoom]") || b).style.zoom = "1"; setZoom(1); };
  return [zoom, reset];
}
/* shows the scale while it isn't 100%; a click puts it back */
function ZoomBadge({ zoom, onReset }) {
  if (Math.abs(zoom - 1) < 0.005) return null;
  return React.createElement("button", { className: "zoom-badge", title: "back to 100%", onClick: (e) => { e.stopPropagation(); onReset(); } }, Math.round(zoom * 100) + "%");
}
/* a pinch outside any zoomable view must not zoom the page itself */
document.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
document.addEventListener("gesturestart", (e) => e.preventDefault());

/* ---------------- reasoning: settled text + live streaming edge ---------------- */
/* what a reasoning line is, by its first character: a command, a result, a diff line or a thought */
const LINE_KIND = { "$": "tool", "✓": "ok", "✗": "bad", "+": "add", "-": "del", "−": "del" };
const lineKind = (s) => LINE_KIND[(s || "").trimStart()[0]] || "think";

function ReasoningStream({ lines, agentId, compact }) {
  const pool = (lines && lines.length) ? lines : ["…"];
  const [committed, setCommitted] = useState([]);
  const [cur, setCur] = useState("");
  const [edge, setEdge] = useState(0);      // compact: which line is "current" right now
  const idxRef = useRef(0);
  const charRef = useRef(0);

  // compact (hover) mode: advance to the next thought on a slow cadence, so a
  // hovered live agent can be followed — but swap the whole line at once (clean
  // fade), never type character-by-character. Nothing jitters.
  useEffect(() => {
    if (!compact) return;
    setEdge(pool.length - 1);
    if (pool.length < 2) return;
    let i = pool.length - 1;
    const t = setInterval(() => { i = (i + 1) % pool.length; setEdge(i); }, 3600);
    return () => clearInterval(t);
  }, [agentId, compact, pool.length]);

  useEffect(() => {
    // compact mode is handled above — no typing loop here.
    if (compact) return;
    // all existing lines appear immediately as settled text; only the last streams
    const seed = pool.length > 1 ? pool.slice(0, pool.length - 1) : [];
    setCommitted(seed);
    idxRef.current = Math.max(0, pool.length - 1);
    charRef.current = 0;
    setCur("");

    let alive = true, timer;
    const last = pool[pool.length - 1];
    const step = () => {
      if (!alive) return;
      if (charRef.current < last.length) {
        charRef.current = Math.min(last.length, charRef.current + 2);
        setCur(last.slice(0, charRef.current));
        timer = setTimeout(step, 24);
      }
      // once the live edge line is fully typed, stop — never re-type prior lines
    };
    timer = setTimeout(step, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [agentId, compact]);

  if (compact) {
    // settled text that *updates* when a new thought arrives — soft fade, no typing.
    const shown = pool[Math.min(edge, pool.length - 1)] || pool[pool.length - 1];
    return React.createElement("div", { className: "stream-text compact" },
      React.createElement("span", { className: "fade-line", key: shown }, shown)
    );
  }

  return React.createElement("div", { className: "stream-lines" },
    committed.map((l, i) => React.createElement("div", { key: i, className: "rline " + lineKind(l) }, l)),
    React.createElement("div", { className: "rline " + lineKind(cur) + " live" },
      cur,
      React.createElement("span", { className: "cursor" })
    )
  );
}

/* Ctrl+X / Delete on the selected agent: the first press stops it, a second within 3 s removes it from the board */
const isStopKey = (e) => e.key === "Delete" || e.key === "Backspace" || ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyX");
let armed = null;
function stopOrRemove(a, onRemove) {
  if (!a) return;
  const name = a.title || a.name || "agent";
  if (armed && armed.id === a.id && Date.now() - armed.at < 3000) {
    armed = null;
    onRemove(a.id);
    toast("removed «" + name + "» from the board");
    return;
  }
  armed = { id: a.id, at: Date.now() };
  if (statusMeta(a).key !== "working" || !window.liveStop) { toast("again to remove «" + name + "»"); return; }
  toast("stopping «" + name + "»…");
  window.liveStop(a.id).then((err) => toast(err ? "not stopped: " + err : "stopped «" + name + "» · again to remove"));
}
let toastT = 0;
function toast(text, ms) {
  let el = document.querySelector(".aa-toast");
  if (!el) { el = document.createElement("div"); el.className = "aa-toast"; document.body.appendChild(el); }
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove("on"), ms || 3000);
}

Object.assign(window, {
  fmtAgo, fmtAgoLong, statusMeta, hasReasoning, isSpending, lineKind,
  Battery, Turns, TokenFlow, Sparkle, CliSpin, ClaudeStatus, ReasoningStream,
  usePinchZoom, ZoomBadge, isStopKey, stopOrRemove, toast,
});
})();
