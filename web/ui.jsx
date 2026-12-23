/* ============================================================
   agents-admin — card, reasoning stream, quick reply, status
   exports: window.AgentCard, window.fmtAgo, window.GitIcon,
            window.ReasoningStream, window.statusMeta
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

function GitIcon() {
  return (
    React.createElement("svg", { className: "ico", width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
      React.createElement("line", { x1: 6, y1: 3, x2: 6, y2: 15 }),
      React.createElement("circle", { cx: 18, cy: 6, r: 3 }),
      React.createElement("circle", { cx: 6, cy: 18, r: 3 }),
      React.createElement("path", { d: "M18 9a9 9 0 0 1-9 9" })
    )
  );
}

/* ---- task glyphs: a role icon per agent, picked from its repo/branch/summary ---- */
const P = (d) => React.createElement("path", { key: d, d });
const L = (a, b, c, e) => React.createElement("line", { key: "l" + a + b + c + e, x1: a, y1: b, x2: c, y2: e });
const C = (cx, cy, r) => React.createElement("circle", { key: "c" + cx + cy + r, cx, cy, r });
const GLYPHS = {
  server:   () => [React.createElement("rect", { key: 1, x: 3, y: 4, width: 18, height: 7, rx: 2 }), React.createElement("rect", { key: 2, x: 3, y: 13, width: 18, height: 7, rx: 2 }), L(7, 7.5, 7.01, 7.5), L(7, 16.5, 7.01, 16.5)],
  bank:     () => [P("M3 9l9-5 9 5"), L(4, 9, 4, 19), L(9, 9, 9, 19), L(15, 9, 15, 19), L(20, 9, 20, 19), L(3, 21, 21, 21)],
  send:     () => [P("M22 2L11 13"), P("M22 2l-7 20-4-9-9-4 20-7z")],
  coins:    () => [React.createElement("ellipse", { key: 1, cx: 9, cy: 7, rx: 6, ry: 3 }), P("M3 7v5c0 1.7 2.7 3 6 3s6-1.3 6-3V7"), P("M9 15c0 1.7 2.7 3 6 3s6-1.3 6-3v-5")],
  moon:     () => [P("M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z")],
  target:   () => [C(12, 12, 9), C(12, 12, 5), C(12, 12, 1.5)],
  shield:   () => [P("M12 3l8 3v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6l8-3z")],
  bell:     () => [P("M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"), P("M13.7 21a2 2 0 0 1-3.4 0")],
  wallet:   () => [P("M3 7a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"), P("M16 12h5v-3h-5a1.5 1.5 0 0 0 0 3z")],
  layout:   () => [React.createElement("rect", { key: 1, x: 3, y: 4, width: 18, height: 16, rx: 2 }), L(3, 9, 21, 9), L(9, 9, 9, 20)],
  flask:    () => [P("M9 3h6"), P("M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3"), L(7.5, 14, 16.5, 14)],
  chart:    () => [L(4, 20, 4, 10), L(10, 20, 10, 4), L(16, 20, 16, 13), L(20, 20, 4, 20)],
  cpu:      () => [React.createElement("rect", { key: 1, x: 6, y: 6, width: 12, height: 12, rx: 2 }), L(9, 2, 9, 5), L(15, 2, 15, 5), L(9, 19, 9, 22), L(15, 19, 15, 22), L(2, 9, 5, 9), L(2, 15, 5, 15), L(19, 9, 22, 9), L(19, 15, 22, 15)],
  gift:     () => [React.createElement("rect", { key: 1, x: 3, y: 8, width: 18, height: 4, rx: 1 }), P("M12 8v13"), P("M5 12v9h14v-9"), P("M12 8C12 8 11 3 8 3a2.5 2.5 0 0 0 0 5h4zM12 8s1-5 4-5a2.5 2.5 0 0 1 0 5h-4z")],
};
const GLYPH_RULES = [
  [/zakat/, "coins"], [/prayer/, "moon"], [/ramadan|crescent/, "moon"],
  [/gift|eid/, "gift"], [/pay(ment)?|send|completion|wallet|currency/, "wallet"],
  [/saving|goal/, "target"], [/otp|login|rate|throttle|edd|risk|due|security|auth/, "shield"],
  [/notif|digest/, "bell"], [/monitor|metric|dashboard/, "chart"],
  [/infra|gateway|bridge|helm|deploy|route/, "server"],
  [/credit|lending|qard|loan/, "bank"], [/payroll|allowance|family|household/, "wallet"],
  [/rtl|arabic|banner|home|mobile|ui|layout/, "layout"], [/test|suite|integration|snapshot/, "flask"],
];
function pickGlyph(agent) {
  const hay = (agent.name + " " + agent.repo + " " + agent.branch + " " + agent.summary).toLowerCase();
  for (const [re, key] of GLYPH_RULES) if (re.test(hay)) return key;
  return "cpu";
}
function Avatar({ agent, lg }) {
  const key = agent.glyph || pickGlyph(agent);
  const col = agent.av;
  return React.createElement("div", {
    className: "avatar" + (lg ? " lg" : ""),
    style: { color: col, background: col + "1f", boxShadow: "inset 0 0 0 1px " + col + "55" },
  },
    React.createElement("svg", { width: lg ? 24 : 16, height: lg ? 24 : 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" },
      (GLYPHS[key] || GLYPHS.cpu)()
    )
  );
}
function TrashIcon() {
  return React.createElement("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
    React.createElement("path", { d: "M3 6h18" }),
    React.createElement("path", { d: "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" }),
    React.createElement("path", { d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" }),
    React.createElement("line", { x1: 10, y1: 11, x2: 10, y2: 17 }),
    React.createElement("line", { x1: 14, y1: 11, x2: 14, y2: 17 })
  );
}
function PencilIcon() {
  return React.createElement("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
    React.createElement("path", { d: "M12 20h9" }),
    React.createElement("path", { d: "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" })
  );
}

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
    React.createElement("span", { className: "up" }, "↑" + window.fmtTok(agent.tokOut)),
    React.createElement("span", { className: "down" }, "↓" + window.fmtTok(agent.tokIn))
  );
}

/* status pill — clean text, no glyph, no animation */
function StatusPill({ agent }) {
  const m = statusMeta(agent);
  return React.createElement("span", { className: "stat-pill st-" + m.key }, m.label);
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
function pickGerund(id) {
  let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return GERUNDS[h % GERUNDS.length];
}
function shortAgo(s) {
  s = Math.max(0, Math.floor(s));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60); if (m < 60) return m + "m";
  const h = Math.floor(m / 60); if (h < 24) return h + "h";
  return Math.floor(h / 24) + "d";
}
function ClaudeStatus({ agent, now, big, noIcon, iconOnly }) {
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

/* ---------------- PRs / MRs: chip + hover preview ---------------- */
const PR_STATUS = {
  merged:  { label: "merged",  cls: "pr-merged" },   // purple
  ready:   { label: "ready",   cls: "pr-ready" },     // green
  open:    { label: "open",    cls: "pr-open" },       // blue
  changes: { label: "changes", cls: "pr-changes" },    // amber
  draft:   { label: "draft",   cls: "pr-draft" },      // gray
  closed:  { label: "closed",  cls: "pr-closed" },     // gray
};
const CHECK_GLYPH = { passing: "✓", failing: "✗", pending: "•" };
const GH_ORG = "malaiinfra";
function ghPrUrl(pr) { return pr.url || "https://github.com/" + GH_ORG + "/" + pr.repo + "/pull/" + pr.num; }
function prRepoPath(pr) { const m = /github\.com\/([^/]+\/[^/]+)/.exec(pr.url || ""); return m ? m[1] : GH_ORG + "/" + pr.repo; }
function prTitle(pr) { return pr.title && pr.title !== "#" + pr.num ? pr.title : ""; }

/* hover-card controller: keeps the popup alive while the cursor crosses the gap
   between the chip and the portal'd card, and lets a click PIN it open so you
   can move into it and interact. Esc / outside-click dismisses a pinned card. */
function useHoverPop() {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const [pinned, setPinned] = useState(false);
  const timer = useRef(null);
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  const place = () => { const el = ref.current; if (!el) return; const r = el.getBoundingClientRect(); setPos({ left: r.left, top: r.bottom + 7, anchorTop: r.top }); };
  const open = () => { clearTimeout(timer.current); place(); };
  const cancelClose = () => clearTimeout(timer.current);
  const scheduleClose = () => { if (pinnedRef.current) return; clearTimeout(timer.current); timer.current = setTimeout(() => setPos(null), 180); };
  const pin = () => { clearTimeout(timer.current); place(); setPinned(true); };
  const close = () => { clearTimeout(timer.current); setPinned(false); setPos(null); };
  const toggle = () => { if (pinnedRef.current) close(); else pin(); };
  useEffect(() => {
    if (!pinned) return;
    const onDoc = () => close();
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const id = setTimeout(() => { document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey); }, 0);
    return () => { clearTimeout(id); document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [pinned]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { ref, pos, pinned, open, cancelClose, scheduleClose, pin, close, toggle };
}

function PRPreview({ pr, pos, pinned, onEnter, onLeave }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open;
  const W = 344;
  const left = Math.max(12, Math.min(pos.left, window.innerWidth - W - 12));
  const flip = pos.top > window.innerHeight - 215;
  const style = { position: "fixed", left: left + "px", width: W + "px" };
  if (flip) style.bottom = (window.innerHeight - pos.anchorTop + 7) + "px"; else style.top = pos.top + "px";
  return (
    React.createElement("div", {
      className: "pr-pop" + (pinned ? " pinned" : ""), style,
      onMouseEnter: onEnter, onMouseLeave: onLeave,
      onMouseDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(),
    },
      React.createElement("div", { className: "pr-pop-top" },
        React.createElement("span", { className: "pr-state " + st.cls }, React.createElement("span", { className: "pr-state-dot" }), st.label),
        React.createElement("span", { className: "pr-pop-repo" }, prRepoPath(pr)),
        pr.env && React.createElement("span", { className: "pr-env" }, pr.env)
      ),
      React.createElement("div", { className: "pr-pop-title" }, prTitle(pr), " ", React.createElement("span", { className: "pr-pop-hash" }, "#" + pr.num)),
      pr.base && React.createElement("div", { className: "pr-pop-branch" },
        "merge into ", React.createElement("code", null, pr.base),
        pr.stacked ? React.createElement("span", { className: "pr-stacked" }, " · stacked " + pr.stacked) : null
      ),
      pr.additions != null && React.createElement("div", { className: "pr-pop-stats" },
        React.createElement("span", { className: "pr-add" }, "+" + pr.additions),
        React.createElement("span", { className: "pr-del" }, "−" + pr.deletions),
        React.createElement("span", { className: "pr-files" }, pr.files + " files · " + pr.commits + " commits")
      ),
      (pr.checks || pr.updatedSec != null) && React.createElement("div", { className: "pr-pop-foot" },
        pr.checks && React.createElement("span", { className: "pr-check pr-check-" + pr.checks }, (CHECK_GLYPH[pr.checks] || "•") + " " + pr.checks + " checks"),
        pr.reviewers && (pr.reviewers.length
          ? React.createElement("span", { className: "pr-rev" }, pr.reviewers.join(", "))
          : React.createElement("span", { className: "pr-rev dim" }, "no reviewers")),
        pr.updatedSec != null && React.createElement("span", { className: "pr-upd" }, pr.updatedSec < 60 ? "just now" : fmtAgo(pr.updatedSec) + " ago")
      ),
      React.createElement("a", {
        className: "pr-pop-open", href: ghPrUrl(pr), target: "_blank", rel: "noopener noreferrer",
        onClick: (e) => e.stopPropagation(),
      }, "Open on GitHub", React.createElement("span", { className: "pr-pop-arrow" }, "↗"))
    )
  );
}

function prHead(pr) {
  const mm = /^(.*?)(#\d+)$/.exec(pr.id);
  return { head: (mm ? mm[1] : pr.repo + " ").replace(/[-\s]+$/, ""), num: mm ? mm[2] : ("#" + pr.num) };
}

/* one PR as a GitHub link; `bare` omits the repo label (used inside a repo group) */
function PRNum({ pr, big, bare }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open;
  const { head, num } = prHead(pr);
  const hp = useHoverPop();
  return (
    React.createElement("a", {
      ref: hp.ref, className: "pr-chip " + st.cls + (big ? " big" : "") + (bare ? " bare" : "") + (hp.pinned ? " pinned" : ""),
      href: ghPrUrl(pr),
      title: "Show " + pr.id,
      onClick: (e) => { e.stopPropagation(); e.preventDefault(); hp.toggle(); },
      onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose, onFocus: hp.open, onBlur: hp.scheduleClose,
    },
      !bare && React.createElement("span", { className: "pr-label" }, head),
      React.createElement("span", { className: "pr-num" }, num),
      pr.env && React.createElement("span", { className: "pr-env" }, pr.env),
      hp.pos && ReactDOM.createPortal(
        React.createElement(PRPreview, { pr, pos: hp.pos, pinned: hp.pinned, onEnter: hp.cancelClose, onLeave: hp.scheduleClose }),
        document.body)
    )
  );
}

function PRSummary({ prs }) {
  if (!prs || !prs.length) return null;
  const n = prs.length;
  const hp = useHoverPop();
  return React.createElement("div", {
    ref: hp.ref, className: "pr-summary" + (hp.pinned ? " pinned" : ""),
    onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose,
    onClick: (e) => { e.stopPropagation(); hp.toggle(); },
  },
    React.createElement("svg", { className: "pr-sum-ico", width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
      React.createElement("circle", { cx: 6, cy: 6, r: 2.4 }),
      React.createElement("circle", { cx: 6, cy: 18, r: 2.4 }),
      React.createElement("path", { d: "M6 8.5v7" }),
      React.createElement("circle", { cx: 18, cy: 16, r: 2.4 }),
      React.createElement("path", { d: "M18 13.5V9a3 3 0 0 0-3-3h-3" }),
      React.createElement("path", { d: "M12 3.5 9 6l3 2.5" })
    ),
    n,
    hp.pos && ReactDOM.createPortal(
      React.createElement("div", {
        className: "pr-sum-pop" + (hp.pinned ? " pinned" : ""),
        onMouseEnter: hp.cancelClose, onMouseLeave: hp.scheduleClose,
        onMouseDown: (e) => e.stopPropagation(),
        style: (function () {
        const W = Math.min(380, window.innerWidth - 24); const left = Math.max(12, Math.min(hp.pos.left, window.innerWidth - W - 12));
        const flip = hp.pos.top > window.innerHeight - 180;
        const s = { position: "fixed", left: left + "px", width: W + "px" };
        if (flip) s.bottom = (window.innerHeight - hp.pos.anchorTop + 7) + "px"; else s.top = hp.pos.top + "px";
        return s;
      })() },
        prs.map((pr, i) => React.createElement(MRRow, { key: i, pr }))
      ),
      document.body)
  );
}

/* one PR in a list: state, title, then number, repo, agent and when it last changed */
function MRRow({ pr, who }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open, w = who && who(pr);
  return React.createElement("a", { className: "mr-row", href: ghPrUrl(pr), target: "_blank", rel: "noopener noreferrer", onClick: (e) => e.stopPropagation() },
    React.createElement("span", { className: "mr-state " + st.cls }, st.label),
    React.createElement("span", { className: "mr-main" },
      React.createElement("span", { className: "mr-title" }, prTitle(pr) || pr.repo),
      React.createElement("span", { className: "mr-sub" }, "#" + pr.num + " · " + pr.repo + (w ? " · " + w : "") + (pr.updatedSec != null ? " · updated " + (pr.updatedSec < 60 ? "just now" : fmtAgo(pr.updatedSec) + " ago") : ""))
    )
  );
}

/* a count that opens the list of its PRs: state, number, title, the agent that made it (`who`) */
function MRList({ prs, label, className, who }) {
  const hp = useHoverPop();
  if (!prs || !prs.length) return null;
  const order = { open: 0, draft: 1, ready: 1, changes: 1, merged: 2, closed: 3 };
  const list = prs.slice().sort((a, b) => (order[a.status] ?? 1) - (order[b.status] ?? 1) || (a.updatedSec ?? 1e12) - (b.updatedSec ?? 1e12) || b.num - a.num);
  return React.createElement("button", {
    ref: hp.ref, className: "mr-count " + (className || "") + (hp.pinned ? " pinned" : ""), title: prs.length + " PRs",
    onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose,
    onClick: (e) => { e.stopPropagation(); hp.toggle(); },
  }, label,
    hp.pos && ReactDOM.createPortal(
      React.createElement("div", {
        className: "mr-pop" + (hp.pinned ? " pinned" : ""),
        onMouseEnter: hp.cancelClose, onMouseLeave: hp.scheduleClose,
        onMouseDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(),
        style: (function () {
          const W = Math.min(420, window.innerWidth - 24), left = Math.max(12, Math.min(hp.pos.left, window.innerWidth - W - 12));
          const flip = hp.pos.top > window.innerHeight - 260;
          const s = { position: "fixed", left: left + "px", width: W + "px" };
          if (flip) s.bottom = (window.innerHeight - hp.pos.anchorTop + 7) + "px"; else s.top = hp.pos.top + "px";
          return s;
        })() },
        list.map((pr) => React.createElement(MRRow, { key: pr.id, pr, who }))
      ),
      document.body)
  );
}

function PRList({ prs, big }) {
  if (!prs || !prs.length) return null;
  // one cluster per repo: its count, the latest 3 PRs, the rest behind "+N"
  const groups = [], byRepo = {};
  prs.forEach((pr) => {
    let g = byRepo[pr.repo];
    if (!g) { g = byRepo[pr.repo] = { repo: pr.repo, items: [] }; groups.push(g); }
    g.items.push(pr);
  });
  return React.createElement("div", { className: "pr-list" + (big ? " big" : "") },
    groups.map((g) => {
      if (g.items.length === 1) return React.createElement(PRNum, { key: g.repo, pr: g.items[0], big });
      return React.createElement("span", { className: "pr-grp", key: g.repo },
        React.createElement("span", { className: "pr-grp-head" }, prHead(g.items[0]).head),
        React.createElement(MRList, { prs: g.items, label: g.items.length, className: "pr-grp-n" })
      );
    })
  );
}

/* PR index across every agent — so any #NN reference can resolve status + preview */
const PR_INDEX = (function () {
  const m = {};
  try {
    (window.SEED_AGENTS || []).forEach((a) => (a.prs || []).forEach((pr) => { if (!m[pr.num]) m[pr.num] = pr; }));
  } catch (e) {}
  return m;
})();

/* markdown body that turns every #NN into a live PR hovercard (status + preview) */
function MD({ text, repo }) {
  const ref = useRef(null);
  const [hover, setHover] = useState(null); // { pr, pos }
  const html = mdToHtml(text || "", repo);

  useEffect(() => {
    const root = ref.current; if (!root) return;
    const refs = root.querySelectorAll("a.gh-ref");
    const cleanups = [];
    refs.forEach((el) => {
      const num = +el.getAttribute("data-num");
      const pr = PR_INDEX[num];
      if (pr) {
        el.classList.add(PR_STATUS[pr.status] ? PR_STATUS[pr.status].cls : "pr-open");
        el.setAttribute("href", ghPrUrl(pr));
        el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener noreferrer");
        const enter = () => { const r = el.getBoundingClientRect(); setHover({ pr, pos: { left: r.left, top: r.bottom + 7, anchorTop: r.top } }); };
        const leave = () => setHover(null);
        el.addEventListener("mouseenter", enter); el.addEventListener("mouseleave", leave);
        cleanups.push(() => { el.removeEventListener("mouseenter", enter); el.removeEventListener("mouseleave", leave); });
      } else {
        el.classList.add("pr-unknown");
      }
    });
    return () => cleanups.forEach((fn) => fn());
  }, [html]);

  return React.createElement(React.Fragment, null,
    React.createElement("span", { ref, dangerouslySetInnerHTML: { __html: html } }),
    hover && ReactDOM.createPortal(React.createElement(PRPreview, { pr: hover.pr, pos: hover.pos }), document.body)
  );
}

/* ---------------- reasoning: settled text + live streaming edge ---------------- */
function lineClass(s) {
  const t = s.trimStart();
  if (t[0] === "$") return "rline tool";
  if (t[0] === "✓") return "rline ok";
  if (t[0] === "✗") return "rline bad";
  if (t[0] === "+") return "rline add";
  if (t[0] === "-" || t[0] === "−") return "rline del";
  return "rline think";
}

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
    committed.map((l, i) => React.createElement("div", { key: i, className: lineClass(l) }, l)),
    React.createElement("div", { className: lineClass(cur || " ") + " live" },
      cur,
      React.createElement("span", { className: "cursor" })
    )
  );
}

/* ---------------- quick reply ---------------- */
function QuickReply({ agent, onSend, onExpand }) {
  const [val, setVal] = useState("");
  const ref = useRef(null);
  const send = () => { const t = val.trim(); if (!t) return; onSend(t); setVal(""); };
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    else if (e.key === "Escape") { e.preventDefault(); e.target.blur(); }
  };
  return (
    React.createElement("div", { className: "quick", onClick: (e) => e.stopPropagation() },
      React.createElement("span", { className: "quick-prompt", "aria-hidden": "true" }),
      React.createElement("input", { ref, value: val, placeholder: "reply…", onChange: (e) => setVal(e.target.value), onKeyDown: onKey }),
      agent.pending
        ? React.createElement("button", { className: "quick-go choice", title: "open fullscreen to decide", onClick: (e) => { e.stopPropagation(); onExpand(); } }, "decide ⤢")
        : React.createElement("button", { className: "quick-go", title: "fullscreen", onClick: (e) => { e.stopPropagation(); onExpand(); } }, "⤢")
    )
  );
}

/* ---------------- delete (trash) ---------------- */
function CardTrash({ onDelete, onRename }) {
  return React.createElement("div", { className: "card-actions" },
    onRename && React.createElement("button", {
      className: "card-act", title: "rename agent",
      onClick: (e) => { e.stopPropagation(); onRename(); },
    }, React.createElement(PencilIcon)),
    React.createElement("button", {
      className: "card-act card-trash", title: "delete agent",
      onClick: (e) => { e.stopPropagation(); onDelete(); },
    }, React.createElement(TrashIcon))
  );
}

/* ---------------- delete confirm modal (y/n, keyboard-driven) ---------------- */
function DeleteModal({ agent, onConfirm, onCancel }) {
  const ref = useRef(null);
  const [val, setVal] = useState("");
  useEffect(() => { if (ref.current) ref.current.focus(); }, []);
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); onCancel(); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const v = val.trim().toLowerCase();
      if (v === "" || v === "y" || v === "yes") onConfirm(); else onCancel();
    }
  };
  return React.createElement("div", { className: "modal-scrim", onClick: onCancel },
    React.createElement("div", { className: "modal", onClick: (e) => e.stopPropagation() },
      React.createElement("div", { className: "modal-q" },
        "delete agent ", React.createElement("b", null, agent.name), "?"
      ),
      React.createElement("div", { className: "modal-sub" }, "this removes it from the board. ", React.createElement("span", null, agent.repo + " / " + agent.branch)),
      React.createElement("div", { className: "modal-prompt" },
        React.createElement("span", { className: "mp-sign" }, "delete? (y/n)"),
        React.createElement("input", { ref, value: val, placeholder: "y", onChange: (e) => setVal(e.target.value), onKeyDown: onKey }),
        React.createElement("span", { className: "mp-cursor" })
      ),
      React.createElement("div", { className: "modal-acts" },
        React.createElement("button", { className: "modal-btn danger", onClick: onConfirm }, "delete ", React.createElement("span", { className: "k" }, "y")),
        React.createElement("button", { className: "modal-btn", onClick: onCancel }, "cancel ", React.createElement("span", { className: "k" }, "n / esc"))
      )
    )
  );
}

/* ---------------- agent card ---------------- */
function AgentCard({ agent, focused, dimmed, now, onFocus, onOpen, onStatusClick, onQuickSend, onDelete, onRename, onToggleAuto, onDragStart, onDragEnd }) {
  const ref = useRef(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (focused && ref.current) {
      try { ref.current.focus({ preventScroll: true }); } catch (e) { ref.current.focus(); }
    }
  }, [focused]);

  const elapsed = (now - agent.since) / 1000;
  const open = focused;            // reveal only on the active card
  const reason = hasReasoning(agent);
  const spending = isSpending(agent);

  const cls = ["card", "st-" + statusMeta(agent).key];
  if (agent.pending) cls.push("needs-input");
  if (dimmed) cls.push("dim");
  if (focused) cls.push("focused");
  if (open) cls.push("open");

  return (
    React.createElement("div", {
      ref, className: cls.join(" "), tabIndex: -1, draggable: true,
      "data-agent-id": agent.id,
      onClick: (e) => { e.stopPropagation(); focused ? onOpen() : onFocus(); },
      onDoubleClick: (e) => { e.stopPropagation(); onOpen(); },
      onDragStart: (e) => { e.dataTransfer.effectAllowed = "move"; onDragStart(); },
      onDragEnd,
    },
      React.createElement(CardTrash, { onDelete, onRename: () => setEditing(true) }),

      /* header */
      React.createElement("div", { className: "card-head" },
        React.createElement("span", { className: "card-mark cstat st-" + statusMeta(agent).key },
          React.createElement(Sparkle, { size: 15, live: statusMeta(agent).key === "working" })
        ),
        React.createElement("div", { className: "card-id" },
          editing
            ? React.createElement("input", {
                className: "card-name-edit", defaultValue: agent.title || agent.name, autoFocus: true,
                onClick: (e) => e.stopPropagation(),
                onBlur: (e) => { setEditing(false); const v = e.target.value.trim(); if (v && onRename) onRename(v); },
                onKeyDown: (e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") { e.preventDefault(); const v = e.target.value.trim(); setEditing(false); if (v && onRename) onRename(v); }
                  else if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
                },
              })
            : React.createElement("div", { className: "card-name" }, agent.title || agent.name),
          agent.owner && agent.owner !== "Nikita" && React.createElement("div", { className: "card-branch" },
            React.createElement("span", { className: "owner-tag" }, "@" + agent.owner)
          )
        ),
        React.createElement("div", { className: "card-status" },
          onToggleAuto && React.createElement("button", {
            className: "supa-deleg " + (agent.autoApprove !== false ? "on" : "off"),
            title: agent.autoApprove !== false
              ? "suparagent auto-approves safe commands for this agent \u2014 click to require you"
              : "you approve every command for this agent \u2014 click to let suparagent clear safe ones",
            onClick: (e) => { e.stopPropagation(); onToggleAuto(); },
          },
            React.createElement("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" },
              React.createElement("path", { d: "M12 3l8 3v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6l8-3z" }),
              agent.autoApprove !== false
                ? React.createElement("path", { d: "M9 12l2 2 4-4" })
                : React.createElement("path", { d: "M9.5 14.5l5-5" }),
            ),
          ),
          React.createElement("button", {
            className: "pill-btn", title: "highlight " + statusMeta(agent).label + " agents",
            onClick: (e) => { e.stopPropagation(); if (onStatusClick) onStatusClick(); },
          }, React.createElement(ClaudeStatus, { agent, now, noIcon: true })),
          agent.prs && agent.prs.length > 0 && React.createElement(PRSummary, { prs: agent.prs })
        )
      ),

      React.createElement(CardSummary, { agent }),

      agent.live && React.createElement(LiveStats, { agent }),

      open && React.createElement("div", { className: "reveal" },
        reason && agent.reasoning && React.createElement(ReasoningStream, { lines: agent.reasoning, agentId: agent.id, compact: true }),
        React.createElement("div", { className: "card-meta" },
          React.createElement(Battery, { ctx: agent.ctx }),
          !agent.live && React.createElement("span", null, React.createElement(Turns, { n: agent.turns })),
          !agent.live && React.createElement("span", { className: "meta-hover" }, React.createElement(TokenFlow, { agent }))
        )
      )
    )
  );
}

function CardSummary({ agent }) {
  const task = agent.summary || [agent.repo, agent.branch].filter(Boolean).join(" \u00b7 ");
  const last = ((agent.lastMsg && agent.lastMsg.text) || "").trim();
  if (!task && !last) return null;
  return React.createElement("div", { className: "card-sum" },
    task && React.createElement("div", { className: "card-sum-task" }, task),
    last && last !== task && React.createElement("div", { className: "card-sum-last" }, last));
}

function fmtDur(sec) {
  if (!sec || sec < 60) return "0m";
  return sec < 3600 ? Math.floor(sec / 60) + "m" : Math.floor(sec / 3600) + "h";
}

/* what the agent is doing right now, from Claude Code hooks (transcript guess without them) */
const ICON = {
  send:     ["M22 2L11 13", "M22 2l-7 20-4-9-9-4z"],
  terminal: ["M4 4h16v16H4z", "M8 9l3 3-3 3", "M13 15h3"],
  file:     ["M14 3H6v18h12V7z", "M14 3v4h4", "M9 13h6", "M9 17h4"],
  pencil:   ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  search:   ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3"],
  globe:    ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3c3 3 3 15 0 18", "M12 3c-3 3-3 15 0 18"],
  agents:   ["M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M2 21v-1a7 7 0 0 1 14 0v1", "M16 3.1a4 4 0 0 1 0 7.8", "M22 21v-1a7 7 0 0 0-4-6.3"],
  todo:     ["M10 6h10", "M10 12h10", "M10 18h10", "M4 6l1.5 1.5L8 5", "M4 12l1.5 1.5L8 11", "M4 18l1.5 1.5L8 17"],
  plug:     ["M9 2v6", "M15 2v6", "M6 8h12v4a6 6 0 0 1-12 0z", "M12 18v4"],
  cog:      ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M12 2v3", "M12 19v3", "M2 12h3", "M19 12h3", "M4.9 4.9l2.1 2.1", "M17 17l2.1 2.1", "M4.9 19.1L7 17", "M17 7l2.1-2.1"],
  dots:     ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  hand:     ["M18 11V6a2 2 0 0 0-4 0v5", "M14 10V4a2 2 0 0 0-4 0v6", "M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0"],
  check:    ["M5 12l5 5L20 7"],
  stop:     ["M6 6h12v12H6z"],
  alert:    ["M12 9v4", "M12 17h.01", "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"],
};

function toolIcon(name) {
  if (!name) return "cog";
  if (name === "Bash") return "terminal";
  if (name === "Read") return "file";
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return "pencil";
  if (name === "Grep" || name === "Glob") return "search";
  if (name === "WebFetch" || name === "WebSearch") return "globe";
  if (name === "Task" || name === "Agent") return "agents";
  if (name === "TodoWrite") return "todo";
  if (name.startsWith("mcp__")) return "plug";
  return "cog";
}

function toolLabel(name) {
  if (!name) return "tool";
  if (name.startsWith("mcp__")) return name.slice(5).replace("__", " \u00b7 ");
  return name.toLowerCase();
}

const PHASES = {
  prompt:     { label: "prompt sent",    icon: "send",  tip: "prompt sent, the model is working on it" },
  tool:       { label: null,             icon: null,    tip: "running a tool" },
  thinking:   { label: "thinking",       icon: "dots",  tip: "reading the tool result" },
  permission: { label: "needs approval", icon: "hand",  tip: "waiting for you to approve a tool call" },
  done:       { label: null,             icon: "check", tip: "turn finished, waiting for you" },
  ended:      { label: null,             icon: "stop",  tip: "session closed" },
  stalled:    { label: "stalled",        icon: "alert", tip: "silent mid-turn for a while, or the last tool failed" },
};

function Icon({ name }) {
  return React.createElement("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.1, strokeLinecap: "round", strokeLinejoin: "round" },
    (ICON[name] || ICON.cog).map((d, i) => React.createElement("path", { key: i, d })));
}

/* one line: [icon what] the call itself — `$ go test ./...`, the file, the pattern */
function PhaseLine({ agent }) {
  const p = PHASES[agent.phase];
  if (!p) return null;
  if (!p.label && p.icon && !agent.phaseArg) return null;
  const isTool = agent.phase === "tool";
  const icon = isTool ? toolIcon(agent.phaseTool) : p.icon;
  const label = isTool ? toolLabel(agent.phaseTool) : p.label;
  let arg = agent.phaseArg || "";
  if (arg && agent.phaseTool === "Bash") arg = "$ " + arg;
  if (agent.phase === "permission" && agent.phaseTool) arg = toolLabel(agent.phaseTool) + "  " + arg;
  const tip = (isTool ? "running " + (agent.phaseTool || "a tool") : p.tip) + (arg ? "\n" + arg : "") +
    (window.LIVE_HOOKS ? "" : "\n(guessed from the transcript: install hooks for exact status)");
  return React.createElement("div", { className: "phase-line ph-" + agent.phase, title: tip },
    React.createElement("span", { className: "phase" }, React.createElement(Icon, { name: icon }), label),
    arg && React.createElement("code", { className: "phase-arg" }, arg));
}

function LiveStats({ agent }) {
  const pct = agent.todosTotal ? Math.round((agent.todosDone / agent.todosTotal) * 100) : 0;
  return React.createElement(React.Fragment, null,
   React.createElement(PhaseLine, { agent }),
   React.createElement("div", { className: "card-live" },
    React.createElement("span", { title: "worked " + fmtAgoLong(agent.activeSec || 0) + " (gaps under 2 min between transcript entries)" }, fmtDur(agent.activeSec)),
    React.createElement(Turns, { n: agent.turns }),
    React.createElement(TokenFlow, { agent: { tokIn: agent.tokIn || 0, tokOut: agent.tokOut || 0 } }),
    agent.todosTotal > 0 && React.createElement("span", { className: "todo", title: "todos from the agent's TodoWrite list" },
      React.createElement("i", { className: "todo-bar" }, React.createElement("b", { style: { width: pct + "%" } })),
      agent.todosDone + "/" + agent.todosTotal)
  ));
}

window.AgentCard = AgentCard;
window.Turns = Turns;
window.TokenFlow = TokenFlow;
window.fmtDur = fmtDur;
window.PhaseLine = PhaseLine;
window.MD = MD;
window.DeleteModal = DeleteModal;
window.ClaudeStatus = ClaudeStatus;
window.Sparkle = Sparkle;
window.CliSpin = CliSpin;
window.PRList = PRList;
window.MRList = MRList;
window.usePinchZoom = usePinchZoom;
window.ZoomBadge = ZoomBadge;
window.PRSummary = PRSummary;
window.PR_STATUS = PR_STATUS;
window.Avatar = Avatar;
window.Battery = Battery;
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
window.isStopKey = isStopKey;
window.stopOrRemove = stopOrRemove;
window.toast = toast;
window.fmtAgo = fmtAgo;
window.fmtAgoLong = fmtAgoLong;
window.GitIcon = GitIcon;
window.TrashIcon = TrashIcon;
window.ReasoningStream = ReasoningStream;
window.statusMeta = statusMeta;
window.hasReasoning = hasReasoning;
})();
