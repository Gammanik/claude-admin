/* ============================================================
   agents-admin — agent detail page (separate route)
   ============================================================ */
(function () {
const { useState, useEffect, useRef, useMemo, useCallback } = React;
const Avatar = window.Avatar, Battery = window.Battery, ReasoningStream = window.ReasoningStream, Sparkle = window.Sparkle;
const statusMeta = window.statusMeta, hasReasoning = window.hasReasoning, PRList = window.PRList, ClaudeStatus = window.ClaudeStatus;
const fmtAgo = window.fmtAgo, fmtTok = window.fmtTok, mdToHtml = window.mdToHtml, GitIcon = window.GitIcon, MD = window.MD;

const REPLIES = [
  "Got it — folding that into the current branch now. I'll report back when it's ready for review.",
  "Understood. Applying that and re-running the checks.",
  "Makes sense. On it — بإذن الله this should be quick.",
  "Noted. I'll rework that section and push an update to the PR.",
];

/* what the agent "does" after you reply — reasoning + a result message */
function slugify(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().split(/\s+/).slice(0, 4).join("-").slice(0, 28) || "task";
}
function actFromReply(base, text) {
  const t = text.toLowerCase().trim();
  // a brand-new agent: greet back fast, or pick up a real task and start working
  if (base.fresh) {
    if (/^(hi|hey|hello|yo|salam|سلام|assalam|hallo|thanks|thank you|ok|okay)\b/.test(t) || t.length <= 6) return {
      pool: ["…"],
      result: "Hi! I'm ready when you are — tell me the task and which repo, and I'll scope a branch.",
      quick: true,
    };
    const branch = "feat/" + slugify(text);
    return {
      pool: [
        "Reading the task and picking the smallest first slice.",
        "$ git checkout -b " + branch,
        "Scaffolding the module and a test.",
        "+ add " + slugify(text).replace(/-/g, "_") + " skeleton",
        "+ add unit test",
        "$ git commit -am 'scaffold'",
        "Planning the draft PR.",
      ],
      result: "Started on `" + branch + "` off `main` — scaffolded the module with a failing test to drive it. I'll push a **draft PR** next. Anything you want me to prioritize or avoid?",
    };
  }
  if (/test|run|ci|check/.test(t)) return {
    pool: ["$ pnpm test --filter " + base.repo.replace("mal-", ""), "Spinning up the suite…", "✓ unit green", "Watching the flaky case once more."],
    result: "Suite's green now. Pushed the fix and re-requested review — I'll ping you if CI flips.",
  };
  if (/rebase|main|merge/.test(t)) return {
    pool: ["$ git fetch origin && git rebase origin/main", "Replaying 4 commits…", "✓ no conflicts", "Force-pushing the branch."],
    result: "Rebased clean on `main`, force-pushed. The PR's mergeable again.",
  };
  return {
    pool: ["Reading your note and the current diff.", "$ $EDITOR src/" + (base.repo.replace("mal-", "")) + ".ts", "+ apply your feedback", "− drop the stale branch", "$ git commit -am 'address feedback'", "Pushing an update to the PR."],
    result: REPLIES[text.length % REPLIES.length],
  };
}

function getParam(k) { return new URLSearchParams(location.search).get(k); }

/* ---- Obsidian-like markdown composer ---- */
const TOOLS = [
  { k: "h", label: "H", title: "heading", wrap: ["## ", ""], line: true },
  { k: "b", label: "B", title: "bold", wrap: ["**", "**"], style: { fontWeight: 700 } },
  { k: "i", label: "i", title: "italic", wrap: ["*", "*"], style: { fontStyle: "italic" } },
  { k: "code", label: "</>", title: "code", wrap: ["`", "`"] },
  { k: "quote", label: "“”", title: "quote", wrap: ["> ", ""], line: true },
  { k: "ul", label: "•", title: "list", wrap: ["- ", ""], line: true },
  { k: "link", label: "🔗", title: "link", wrap: ["[", "](url)"] },
];

/* ---- seamless terminal composer — no toolbar, blends into the transcript ---- */
function activeMarks(v, pos) {
  const b = v.slice(0, Math.max(0, pos));
  return {
    bold: ((b.match(/\*\*/g) || []).length) % 2 === 1,
    code: ((b.match(/`/g) || []).length) % 2 === 1,
    italic: ((b.match(/_/g) || []).length) % 2 === 1,
  };
}
function Composer({ agentName, value, onChange, onSend, onEmptyEnter, pendingActive, onOptNav, onOptAccept, autoFocus, registerFocus, inline }) {
  const ref = useRef(null);
  const [tools, setTools] = useState(false);
  const [caret, setCaret] = useState(0);
  const [preview, setPreview] = useState(false);
  const grow = (el) => { if (!el) return; el.style.height = "0px"; el.style.height = Math.min(220, el.scrollHeight) + "px"; };
  useEffect(() => { grow(ref.current); }, [value]);
  useEffect(() => { if (autoFocus && ref.current) ref.current.focus(); }, [autoFocus]);
  useEffect(() => { if (registerFocus) registerFocus((mode) => {
    const el = ref.current; if (!el) return;
    el.focus();
    if (mode === "all") { el.select(); return; }
    if (mode === "keep") return; // preserve the existing caret/selection
    const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) {}
  }); }, [registerFocus]);
  const send = () => { const t = value.trim(); if (!t) return; onSend(t); onChange(""); };

  // wrap the current selection in markdown (or prefix the line for block tokens)
  const wrap = (before, after, line) => {
    const ta = ref.current; if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = value;
    let ns, caret;
    if (line) {
      const ls = v.lastIndexOf("\n", s - 1) + 1;
      ns = v.slice(0, ls) + before + v.slice(ls);
      caret = e + before.length;
    } else {
      ns = v.slice(0, s) + before + v.slice(s, e) + after + v.slice(e);
      caret = s === e ? s + before.length : e + before.length + after.length;
    }
    onChange(ns);
    requestAnimationFrame(() => { if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = caret; setCaret(caret); } });
  };

  const FMT = [
    { k: "B", t: "bold", mk: "bold", sc: "⌘B", f: () => wrap("**", "**") },
    { k: "i", t: "italic", mk: "italic", sc: "⌘I", f: () => wrap("_", "_"), em: true },
    { k: "</>", t: "code", mk: "code", sc: "⌘E", f: () => wrap("`", "`") },
    { k: "•", t: "list", sc: "", f: () => wrap("- ", "", true) },
    { k: "❝", t: "quote", sc: "", f: () => wrap("> ", "", true) },
    { k: "H", t: "heading", sc: "", f: () => wrap("## ", "", true) },
    { k: "↗", t: "link", sc: "⌘K", f: () => wrap("[", "](url)") },
  ];

  const onKey = (e) => {
    if (pendingActive && !value.trim()) {
      if (e.key === "ArrowDown") { e.preventDefault(); if (onOptNav) onOptNav(1); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); if (onOptNav) onOptNav(-1); return; }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (onOptAccept) onOptAccept(); return; }
    }
    // empty composer (not the inline decide reply): Enter or ← exits to the board.
    // judged on the live value, so SENDING a message (non-empty) never exits.
    if (!inline && !value.trim() && ((e.key === "Enter" && !e.shiftKey) || e.key === "ArrowLeft")) {
      e.preventDefault();
      if (onEmptyEnter) onEmptyEnter();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (!value.trim()) { return; }
      e.preventDefault();
      send(); return;
    }
    if (e.key === "Tab") { return; }
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === "b") { e.preventDefault(); wrap("**", "**"); }
    else if (k === "i") { e.preventDefault(); wrap("_", "_"); }
    else if (k === "e") { e.preventDefault(); wrap("`", "`"); }
    else if (k === "k") { e.preventDefault(); wrap("[", "](url)"); }
  };

  const has = !!value.trim();
  const act = activeMarks(value, caret);
  const setC = (e) => setCaret(e.target.selectionStart);
  if (inline) {
    return React.createElement("div", { className: "reply-inline" },
      React.createElement("textarea", {
        ref, className: "gc-input", value, rows: 1, spellCheck: false,
        placeholder: "Write your own response…",
        onChange: (e) => onChange(e.target.value), onKeyDown: onKey,
      }),
      React.createElement("button", { className: "gc-send" + (has ? " ready" : ""), title: "send", disabled: !has, onClick: send },
        React.createElement("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.4, strokeLinecap: "round", strokeLinejoin: "round" },
          React.createElement("path", { d: "M12 19V5" }),
          React.createElement("path", { d: "M6 11l6-6 6 6" })
        )
      )
    );
  }
  return (
    React.createElement("div", { className: "composer-stack" },
      React.createElement("div", { className: "gpt-composer" },
        React.createElement("span", { className: "gc-prompt", "aria-hidden": "true" }),
        preview
          ? React.createElement("div", { className: "gc-input gc-preview md", dangerouslySetInnerHTML: { __html: value.trim() ? mdToHtml(value, "") : '<span class="ph">Nothing to preview yet.</span>' } })
          : React.createElement("textarea", {
              ref, className: "gc-input", value, rows: 1, spellCheck: false,
              placeholder: "Message " + agentName + "…",
              onChange: (e) => onChange(e.target.value), onKeyDown: onKey,
              onSelect: setC, onClick: setC, onKeyUp: setC,
            }),
        React.createElement("button", { className: "gc-send" + (has ? " ready" : ""), title: "send", disabled: !has, onClick: send },
          React.createElement("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.4, strokeLinecap: "round", strokeLinejoin: "round" },
            React.createElement("path", { d: "M12 19V5" }),
            React.createElement("path", { d: "M6 11l6-6 6 6" })
          )
        )
      ),
      React.createElement("div", { className: "md-hint" },
        React.createElement("button", { className: "fmt-btn" + (act.bold ? " on" : ""), title: "bold  ⌘B", onMouseDown: (e) => { e.preventDefault(); wrap("**", "**"); } }, React.createElement("strong", null, "B")),
        React.createElement("button", { className: "fmt-btn" + (act.italic ? " on" : ""), title: "italic  ⌘I", onMouseDown: (e) => { e.preventDefault(); wrap("_", "_"); } }, React.createElement("em", null, "i")),
        React.createElement("button", { className: "fmt-btn mono" + (act.code ? " on" : ""), title: "code  ⌘E", onMouseDown: (e) => { e.preventDefault(); wrap("`", "`"); } }, "code"),
        React.createElement("span", { className: "md-bar-sep" }),
        React.createElement("button", { className: "fmt-btn" + (preview ? " on" : ""), title: "rendered preview", onMouseDown: (e) => { e.preventDefault(); setPreview((p) => !p); } }, preview ? "edit" : "preview")
      )
    )
  );
}

function rLineClass(s) { const t = (s || "").trimStart(); return "rline " + (t[0] === "$" ? "tool" : t[0] === "✓" ? "ok" : t[0] === "✗" ? "bad" : t[0] === "+" ? "add" : (t[0] === "-" || t[0] === "−") ? "del" : "think"); }
function txLineClass(s) { const t = (s || "").trimStart(); return "tx-rline " + (t[0] === "$" ? "tool" : t[0] === "✓" ? "ok" : t[0] === "✗" ? "bad" : t[0] === "+" ? "add" : (t[0] === "-" || t[0] === "−") ? "del" : "think"); }
function Reasoning({ lines, live }) {
  const [open, setOpen] = useState(true);
  return (
    React.createElement("div", { className: "tx-reason" },
      React.createElement("button", { className: "tx-reason-head", onClick: () => setOpen((o) => !o) },
        React.createElement("span", { className: "b" }, open ? "▾" : "▸"),
        "thought for " + lines.length + " steps",
        live && React.createElement("span", { className: "tr-live" }, "live")
      ),
      open && React.createElement("div", { className: "tx-reason-lines" },
        lines.map((l, i) => React.createElement("div", { key: i, className: txLineClass(l) }, l))
      )
    )
  );
}

/* Claude-style "thinking" vocabulary — the adjective shown before tokens stream */
const ACTING_GERUNDS = [
  "Incubating", "Percolating", "Conjuring", "Noodling", "Marinating", "Simmering",
  "Churning", "Pondering", "Wrangling", "Untangling", "Finagling", "Distilling",
  "Brewing", "Tinkering", "Spelunking", "Ruminating", "Sautéing", "Crystallizing",
  "Deliberating", "Cogitating", "Synthesizing", "Schlepping", "Mulling", "Whittling",
];
function actingElapsed(s) {
  s = Math.max(0, Math.floor(s));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60), r = s % 60;
  return m + "m" + (r < 10 ? "0" : "") + r + "s";
}

/* past-tense culinary recap words — shown once the agent stops thinking */
const RECAP_GERUNDS = [
  "Cooked", "Sautéed", "Churned", "Simmered", "Brewed", "Distilled", "Marinated",
  "Percolated", "Noodled", "Whittled", "Crystallized", "Pondered", "Conjured", "Ruminated",
];

/* persistent live "thinking" line — hangs at the very bottom of the thread as the
   last line while the agent is live (sparkle + a rotating adjective + elapsed).
   The timer counts the current thinking spell, not the agent's age. */
function LiveStatus({ agentId }) {
  const [t0] = useState(() => Date.now());
  const [tnow, setTnow] = useState(Date.now());
  const [step, setStep] = useState(0);
  useEffect(() => {
    const tick = setInterval(() => setTnow(Date.now()), 1000);
    const rot = setInterval(() => setStep((s) => s + 1), 4200);
    return () => { clearInterval(tick); clearInterval(rot); };
  }, []);
  let h = 0; for (let i = 0; i < agentId.length; i++) h = (h * 31 + agentId.charCodeAt(i)) >>> 0;
  const word = ACTING_GERUNDS[(h + step) % ACTING_GERUNDS.length];
  return (
    React.createElement("div", { className: "live-status" },
      React.createElement("span", { className: "ls-star" }, React.createElement(Sparkle, { size: 14, live: true })),
      React.createElement("span", { className: "ls-word", key: word }, word + "…"),
      React.createElement("span", { className: "ls-timer" }, "· " + actingElapsed((tnow - t0) / 1000))
    )
  );
}

/* agent is actively working on your last message — Claude-style status line
   (sparkle + a rotating adjective + a live elapsed timer), then live reasoning */
function ActingBlock({ pool, runId }) {
  const [t0] = useState(() => Date.now());
  const [sec, setSec] = useState(0);
  const [gi, setGi] = useState(() => Math.floor(Math.random() * ACTING_GERUNDS.length));
  useEffect(() => {
    const tick = setInterval(() => setSec((Date.now() - t0) / 1000), 1000);
    const rot = setInterval(() => setGi((i) => (i + 1) % ACTING_GERUNDS.length), 4200);
    return () => { clearInterval(tick); clearInterval(rot); };
  }, [t0]);
  const word = ACTING_GERUNDS[gi];
  return (
    React.createElement("div", { className: "acting" },
      React.createElement("div", { className: "acting-head" },
        React.createElement("span", { className: "acting-star" }, React.createElement(Sparkle, { size: 15, live: true })),
        React.createElement("span", { className: "acting-word", key: word }, word),
        React.createElement("span", { className: "acting-timer" }, "for " + actingElapsed(sec))
      ),
      React.createElement("div", { className: "acting-body" },
        React.createElement(ReasoningStream, { lines: pool, agentId: "act-" + runId })
      )
    )
  );
}

/* read the card rect saved by the board so we can morph in / collapse out */
function readFromRect() {
  try {
    const r = JSON.parse(sessionStorage.getItem("aa.fromRect") || "null");
    const ts = +(sessionStorage.getItem("aa.nav") || 0);
    if (r && Date.now() - ts < 2500) return r;
  } catch (e) {}
  return null;
}

function TailMessage({ text, animate, live, name, repo, onTick }) {
  const [n, setN] = useState(animate ? 0 : text.length);
  useEffect(() => {
    if (!animate) { setN(text.length); return; }
    setN(0);
    let i = 0, alive = true, timer;
    const step = () => {
      if (!alive) return;
      i = Math.min(text.length, i + 3);
      setN(i);
      if (onTick) onTick();
      if (i < text.length) timer = setTimeout(step, 16);
    };
    timer = setTimeout(step, 80);
    return () => { alive = false; clearTimeout(timer); };
  }, [text, animate]);
  const done = n >= text.length;
  return React.createElement("div", { className: "tx-turn" },
    React.createElement("span", { className: "tx-bullet" }, "●"),
    done
      ? React.createElement("div", { className: "tx-body md" },
          React.createElement(MD, { text, repo }))
      : React.createElement("div", { className: "tx-body typing" }, text.slice(0, n), React.createElement("span", { className: "type-caret" }))
  );
}

function AgentDetail({ agentId, agent, onClose, docked }) {
  const seed = useMemo(() => (window.SEED_AGENTS || []).map((a) => ({ ...a, since: Date.now() - a.secAgo * 1000 })), []);
  const id = agentId || getParam("id");
  const base = agent || seed.find((a) => a.id === id) || seed[0];

  const [theme, setTheme] = useState(() => localStorage.getItem("aa.theme") || "dark");
  useEffect(() => { document.documentElement.setAttribute("data-theme", theme); localStorage.setItem("aa.theme", theme); }, [theme]);

  // build the lead-up thread from the agent's real task + reasoning; the
  // concluding agent message becomes the streaming "tail".
  const built = useMemo(() => {
    if (base.fresh) return { convo: [], tail: null, reasoning: null };
    const t = [];
    const c0 = (base.chat || [])[0];
    if (!(c0 && c0.who === "user" && c0.text === base.summary)) t.push({ who: "user", text: base.summary });
    if (base.prs && base.prs.length) {
      const pr = base.prs[base.prs.length - 1];
      t.push({ who: "agent", text: "Pushed **" + pr.id + "** → `" + pr.base + "` · `+" + pr.additions + " −" + pr.deletions + "` across " + pr.files + " files · CI " + pr.checks + "." });
    }
    (base.chat || []).forEach((m) => t.push(m));
    let convo = t, tail = null;
    if (!base.pending && t.length && t[t.length - 1].who === "agent") {
      tail = { text: t[t.length - 1].text, animate: false };
      convo = t.slice(0, -1);
    }
    const reasoning = (base.reasoning && base.reasoning.length) ? base.reasoning : null;
    return { convo, tail, reasoning };
  }, [base.id]);

  const [msgs, setMsgs] = useState(built.convo);
  const [tail, setTail] = useState(built.tail);
  const [reasoning, setReasoning] = useState(built.reasoning);
  const [pending, setPending] = useState(base.pending || null);
  const chatKey = window.LIVE ? (base.chat || []).length + "|" + ((base.chat || []).slice(-1)[0] || {}).text + "|" + !!base.pending : "";
  const firstKey = useRef(chatKey);
  useEffect(() => {
    if (!window.LIVE || chatKey === firstKey.current) return;
    firstKey.current = chatKey;
    const c0 = (base.chat || [])[0];
    const t = (c0 && c0.who === "user" && c0.text === base.summary ? [] : [{ who: "user", text: base.summary }]).concat(base.chat || []);
    const end = !base.pending && t.length && t[t.length - 1].who === "agent";
    setMsgs(end ? t.slice(0, -1) : t);
    setTail(end ? { text: t[t.length - 1].text, animate: false } : null);
    setReasoning((base.reasoning && base.reasoning.length) ? base.reasoning : null);
    setPending(base.pending || null);
  }, [chatKey]);
  const [writeOwn, setWriteOwn] = useState(false);
  const [selOpt, setSelOpt] = useState(() => {
    const opts = (base.pending && base.pending.options) || [];
    const p = opts.findIndex((o) => o.primary);
    return p >= 0 ? p : 0;
  });
  const draftKey = "aa.draft." + (base.id || "x");
  const [draft, setDraft] = useState(() => { try { return localStorage.getItem(draftKey) || ""; } catch (e) { return ""; } });
  useEffect(() => { try { draft ? localStorage.setItem(draftKey, draft) : localStorage.removeItem(draftKey); } catch (e) {} }, [draft, draftKey]);
  const [acting, setActing] = useState(null);
  const [recap, setRecap] = useState(null);   // {word, secs} — shown once a thinking spell ends
  const [now, setNow] = useState(Date.now());
  const logRef = useRef(null);
  const pageRef = useRef(null);
  const runRef = useRef(0);
  const arrowHoldRef = useRef(0);
  const stickRef = useRef(true);
  const composerFocus = useRef(null);
  const snapRef = useRef(null);
  const [atBottom, setAtBottom] = useState(true);
  const [atTop, setAtTop] = useState(true);
  const [canScroll, setCanScroll] = useState(false);
  const [stickyUser, setStickyUser] = useState("");
  const LINE = 20; // one baseline row — must match --row in .thread

  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);

  /* sticky-bottom: follow new lines only when the reader is already at the bottom */
  const follow = useCallback(() => {
    const el = logRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, []);
  const railRef = useRef(null);
  const thumbRef = useRef(null);
  const railHideRef = useRef(null);
  const updateScrollState = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = dist < 60;
    setAtBottom(dist < 4);
    setAtTop(el.scrollTop < 4);
    const scrollable = el.scrollHeight - el.clientHeight > 6;
    setCanScroll(scrollable);
    // position rail — proportional thumb, shown while moving and faded out when idle
    const rail = railRef.current, thumb = thumbRef.current;
    if (rail && thumb && scrollable) {
      const railH = el.clientHeight;
      rail.style.height = railH + "px";
      const frac = el.clientHeight / el.scrollHeight;
      const th = Math.max(28, railH * frac);
      const top = (railH - th) * (el.scrollTop / (el.scrollHeight - el.clientHeight));
      thumb.style.height = th + "px";
      thumb.style.transform = "translateY(" + top + "px)";
      rail.classList.add("on");
      clearTimeout(railHideRef.current);
      railHideRef.current = setTimeout(() => rail && rail.classList.remove("on"), 850);
    }
    // sticky section header: the user message currently heading the visible region
    const top = el.getBoundingClientRect().top;
    const users = el.querySelectorAll(".tx-user");
    let active = null;
    for (const u of users) {
      if (u.getBoundingClientRect().top <= top + 6) active = u;
      else break;
    }
    const txt = active ? (active.querySelector(".tx-user-text") || active).textContent : "";
    setStickyUser((prev) => prev === txt ? prev : txt);
  }, []);
  const onThreadScroll = () => { updateScrollState(); };
  // continuous eased scroll — retargets a single running glide instead of restarting a
  // fresh tween per event, so rapid wheel notches blend into one smooth, accelerating
  // motion (exponential smoothing toward a moving target; lands exactly, never overshoots).
  const animRef = useRef(null);
  const targetRef = useRef(null);
  const tauRef = useRef(60);
  const animateTo = useCallback((to, dur) => {
    const el = logRef.current; if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    to = Math.max(0, Math.min(max, to));
    targetRef.current = to;
    tauRef.current = Math.max(18, (dur || 80) * 0.5);
    if (animRef.current != null) return;            // loop already running — it adopts the new target
    let last = performance.now();
    const tick = (ts) => {
      const e2 = logRef.current;
      if (!e2 || targetRef.current == null) { animRef.current = null; return; }
      const dt = Math.min(48, ts - last); last = ts;
      const k = 1 - Math.exp(-dt / tauRef.current);
      const cur = e2.scrollTop;
      const next = cur + (targetRef.current - cur) * k;
      // scrollTop reads back as an integer, so converge once we're within ~1.5px and
      // snap to the exact (row-aligned) target — otherwise the loop never terminates.
      if (Math.abs(targetRef.current - next) < 1.5) {
        e2.scrollTop = targetRef.current;
        updateScrollState();
        stickRef.current = (e2.scrollHeight - e2.scrollTop - e2.clientHeight) < 4;
        animRef.current = null; targetRef.current = null;
        return;
      }
      e2.scrollTop = next;
      updateScrollState();
      animRef.current = requestAnimationFrame(tick);
    };
    animRef.current = requestAnimationFrame(tick);
  }, [updateScrollState]);
  /* terminal-style scroll — strictly line-by-line. One mouse-wheel notch advances
     EXACTLY one row (never a partial line, never a multi-row jump); a trackpad's
     stream of small deltas accumulates until it crosses a row, then steps one. */
  const wheelAccRef = useRef(0);
  const wheelTargetRef = useRef(null);
  const wheelTimeRef = useRef(0);
  const wheelVelRef = useRef(1);
  useEffect(() => {
    const el = logRef.current; if (!el) return;
    let idle = null;
    const onWheel = (e) => {
      if (e.ctrlKey || e.metaKey) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;   // horizontal → leave for back-swipe
      e.preventDefault();
      // velocity ramp — notches arriving in quick succession build momentum (1×→7×),
      // a brief pause lets it decay back to a precise one-line-per-notch step.
      const now = performance.now();
      const gap = now - wheelTimeRef.current;
      wheelTimeRef.current = now;
      if (gap < 80) wheelVelRef.current = Math.min(7, wheelVelRef.current + 0.8);
      else if (gap > 200) wheelVelRef.current = 1;
      else wheelVelRef.current = Math.max(1, wheelVelRef.current - 0.4);
      // normalise one notch → one line, whatever the wheel reports (px / lines / pages)
      const perNotch = e.deltaMode === 1 ? 1 : (e.deltaMode === 2 ? el.clientHeight / LINE : 100);
      wheelAccRef.current += (e.deltaY / perNotch) * wheelVelRef.current;
      const step = wheelAccRef.current > 0 ? Math.floor(wheelAccRef.current) : Math.ceil(wheelAccRef.current);
      if (!step) return;
      wheelAccRef.current -= step;
      const max = el.scrollHeight - el.clientHeight;
      if (wheelTargetRef.current == null) wheelTargetRef.current = Math.round(el.scrollTop / LINE) * LINE;
      let to = wheelTargetRef.current + step * LINE;
      to = Math.max(0, Math.min(max, to));
      if (max - to < LINE) to = max;   // within a row of the end → rest flush at the bottom
      wheelTargetRef.current = to;
      stickRef.current = (max - to) < LINE * 0.5;
      // snappier the more rows we're covering, so fast scrolling tracks the wheel
      animateTo(to, Math.abs(step) > 1 ? 60 : 80);
      clearTimeout(idle);
      idle = setTimeout(() => { wheelTargetRef.current = null; wheelAccRef.current = 0; wheelVelRef.current = 1; }, 180);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); clearTimeout(idle); };
  }, [animateTo]);
  const blurComposer = () => {
    const el = document.querySelector(".gpt-composer .gc-input");
    if (el) el.blur();
  };
  const scrollLine = useCallback((dir) => {
    const el = logRef.current; if (!el) return;
    stickRef.current = false;
    const cur = Math.round(el.scrollTop / LINE);
    animateTo((cur + dir) * LINE, Math.abs(dir) > 1 ? 70 : 90);
  }, [animateTo]);
  const jumpToBottom = useCallback(() => {
    const el = logRef.current; if (!el) return;
    stickRef.current = true;
    animateTo(el.scrollHeight, 220);
    setAtBottom(true);
  }, [animateTo]);
  const jumpToTop = useCallback(() => {
    const el = logRef.current; if (!el) return;
    stickRef.current = false;
    animateTo(0, 220);
  }, [animateTo]);
  useEffect(() => { follow(); updateScrollState(); }, [msgs.length, acting, tail, reasoning, recap, follow, updateScrollState]);
  /* quantize the thread's VISIBLE height to a whole number of 24px rows, so that when the
     scroll position is on the grid BOTH the top and bottom lines are flush — never a half-line.
     (We physically size the viewport; the <24px remainder sits below as page background.) */
  useEffect(() => {
    const el = logRef.current; if (!el) return;
    const fit = () => {
      const stick = stickRef.current;
      el.style.flex = ""; el.style.height = "";        // restore flex:1 to read the natural height
      const natural = el.clientHeight;
      const rem = natural % LINE;
      if (rem > 0.5) { el.style.flex = "0 0 auto"; el.style.height = (natural - rem) + "px"; }
      if (stick) el.scrollTop = el.scrollHeight;        // keep the newest line glued to the bottom
    };
    fit();
    const body = el.closest(".page-body");
    const ro = new ResizeObserver(fit);
    if (body) ro.observe(body);
    window.addEventListener("resize", fit);
    return () => { ro.disconnect(); window.removeEventListener("resize", fit); };
  }, []);
  useEffect(() => {
    if (!acting) return;
    const i = setInterval(follow, 80);
    return () => clearInterval(i);
  }, [acting, follow]);

  /* instant open — no morph/fade; the agent window appears immediately, fully rendered */

  /* ---- close back to the board — instant ---- */
  const finish = () => { if (onClose) onClose(); else window.location.href = "index.html"; };
  const dismiss = () => { finish(); };
  const dismissRef = useRef(dismiss); dismissRef.current = dismiss;

  /* Mac trackpad two-finger "back" swipe (horizontal) → return to the board, always */
  useEffect(() => {
    const page = pageRef.current; if (!page || docked) return;
    let xAccum = 0, timer = null;
    const onWheel = (e) => {
      if (e.ctrlKey || e.metaKey) return;
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // vertical → ignore
      e.preventDefault(); // suppress the native history gesture
      xAccum += e.deltaX;
      clearTimeout(timer);
      timer = setTimeout(() => { xAccum = 0; }, 220);
      if (xAccum < -110) { xAccum = 0; clearTimeout(timer); if (dismissRef.current) dismissRef.current(); }
    };
    page.addEventListener("wheel", onWheel, { passive: false });
    return () => { page.removeEventListener("wheel", onWheel); clearTimeout(timer); };
  }, []);

  /* keyboard: Esc exits; Ctrl/Cmd+A selects only the composer; any printable key routes
     into the composer (so typing anywhere keeps writing). Enter/← on an empty composer exits. */
  useEffect(() => {
    if (docked) return; // docked panel: the list owns the keys
    const onKey = (e) => {
      if (pending && !writeOwn) return; // decide mode owns the keys
      const tag = (e.target.tagName || "").toLowerCase();
      const inInput = tag === "textarea" || tag === "input";
      if (e.key === "Escape") { e.preventDefault(); dismiss(); return; }
      // Ctrl/Cmd+A → select only the composer's text, never the whole page
      if ((e.metaKey || e.ctrlKey) && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        if (composerFocus.current) composerFocus.current("all");
        return;
      }
      // ArrowUp/ArrowDown scroll the dialog one row; holding the key auto-repeats and
      // ramps up the step so a held arrow accelerates (1 row → up to 8 rows per tick)
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && (!inInput || !draft.trim())) {
        e.preventDefault();
        arrowHoldRef.current = e.repeat ? arrowHoldRef.current + 1 : 0;
        const step = 1 + Math.min(13, Math.floor(arrowHoldRef.current / 2));
        scrollLine((e.key === "ArrowUp" ? -1 : 1) * step);
        return;
      }
      // PageUp/PageDown · Space → jump by a screenful (row-snapped, one row of overlap kept)
      if (e.key === "PageUp" || e.key === "PageDown" || (e.key === " " && (!inInput || !draft.trim()))) {
        e.preventDefault();
        const el = logRef.current;
        const rows = el ? Math.max(1, Math.floor(el.clientHeight / LINE) - 1) : 8;
        const up = e.key === "PageUp" || e.shiftKey;
        scrollLine((up ? -1 : 1) * rows);
        return;
      }
      // Home/End → jump to the very top / bottom of the transcript
      if (e.key === "Home" && (!inInput || !draft.trim())) { e.preventDefault(); jumpToTop(); return; }
      if (e.key === "End" && (!inInput || !draft.trim())) { e.preventDefault(); jumpToBottom(); return; }
      // Tab → return to the composer at the caret where it was before scrolling
      if (e.key === "Tab" && !inInput) {
        e.preventDefault();
        if (composerFocus.current) composerFocus.current("keep");
        return;
      }
      if (inInput) return; // the composer handles its own keys while focused
      // empty composer + Enter / ← → back to the board
      if ((e.key === "Enter" || e.key === "ArrowLeft") && !draft.trim()) { e.preventDefault(); dismiss(); return; }
      // any printable character → land it in the composer (append the first char so none is lost)
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setDraft((d) => d + e.key);
        if (composerFocus.current) composerFocus.current();
      }
    };
    window.addEventListener("keydown", onKey);
    const onKeyUp = (e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") arrowHoldRef.current = 0; };
    window.addEventListener("keyup", onKeyUp);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keyup", onKeyUp); };
  }, [pending, writeOwn, jumpToBottom, jumpToTop, draft]);

  /* decide mode: drive the rows from the keyboard. ↑/↓ move, Enter chooses;
     the last row is the reply field — landing on it focuses the input. */
  useEffect(() => {
    if (!pending) return;
    const N = pending.options.length; // index N = the reply field
    const onKey = (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "textarea" || tag === "input") {
        if (e.key === "ArrowUp" && !e.target.value) { e.preventDefault(); e.target.blur(); setSelOpt(N - 1); }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        if (selOpt >= N) { const t = logRef.current; if (t) t.scrollTop += 110; } // at the last row → scroll the dialog down
        else setSelOpt((i) => Math.min(N, i + 1));
      }
      else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        if (selOpt <= 0) { const t = logRef.current; if (t) t.scrollTop -= 110; } // at the top option → scroll the dialog up
        else setSelOpt((i) => Math.max(0, i - 1));
      }
      else if (e.key === "Enter") {
        e.preventDefault();
        if (selOpt < N) choose(pending.options[selOpt]);
        else if (composerFocus.current) composerFocus.current();
      } else if (/^[1-9]$/.test(e.key)) {
        const idx = +e.key - 1;
        if (idx < N) { e.preventDefault(); choose(pending.options[idx]); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, selOpt]);

  /* landing on the reply row focuses the input */
  useEffect(() => {
    if (pending && selOpt === pending.options.length && composerFocus.current) composerFocus.current();
  }, [selOpt, pending]);
  const settleTail = (extra) => setMsgs((m) => [...m, ...(tail ? [{ who: "agent", text: tail.text }] : []), extra]);

  /* run the agent: stream reasoning, then the reply types out as the new tail.
     quick = a brand-new agent answering a greeting → skip the working block. */
  const runAgent = (pool, result, quick) => {
    const rid = ++runRef.current;
    setReasoning(null);
    setRecap(null);
    if (quick) {
      setTimeout(() => { setTail({ text: result, animate: true }); }, 360);
      return;
    }
    setActing({ pool: pool, runId: rid });
    const ms = 1500 + pool.length * 420;
    const startedAt = Date.now();
    setTimeout(() => {
      setActing((cur) => (cur && cur.runId === rid ? null : cur));
      setReasoning(pool);
      // the thinking spell is over → drop the live spinner, leave a recap of how long it took
      setRecap({ word: RECAP_GERUNDS[rid % RECAP_GERUNDS.length], secs: Math.max(1, Math.round((Date.now() - startedAt) / 1000)) });
      setTail({ text: result, animate: true });
    }, ms);
  };

  const send = (text) => {
    if (window.LIVE) {
      settleTail({ who: "user", text: text });
      setTail(null); setRecap(null);
      window.liveSend(base.id, text).then((err) => { if (err) setMsgs((m) => [...m, { who: "note", text: "not sent: " + err }]); });
      return;
    }
    settleTail({ who: "user", text: text });
    setTail(null); setRecap(null);
    setPending(null); setWriteOwn(false);
    const act = actFromReply(base, text);
    setTimeout(() => runAgent(act.pool, act.result, act.quick), 280);
  };
  const choose = (opt) => {
    settleTail({ who: "user", text: opt.label });
    setTail(null); setRecap(null);
    setPending(null); setWriteOwn(false);
    const f = base.repo ? base.repo.replace("mal-", "") : "core";
    const pool = opt.danger
      ? ["Reverting the change set.", "$ git checkout main -- .", "− drop the experimental patch", "Reopening the branch from a clean base.", "Starting fresh."]
      : ["Locking in: " + opt.label.toLowerCase() + ".", "$ $EDITOR src/" + f + ".ts", "+ implement the chosen path", "− remove the interim workaround", "$ git commit -am 'apply decision'", "✓ tests green", "Pushing and re-requesting review."];
    setTimeout(() => runAgent(pool, opt.reply), 280);
  };

  const elapsed = (now - base.since) / 1000;
  const tailLive = !pending && (base.status === "working" || base.status === "thinking" || base.status === "error");

  return (
    React.createElement("div", { className: "page" + (onClose ? (docked ? " page-docked" : " page-overlay") : ""), ref: pageRef },
      /* top bar */
      React.createElement("div", { className: "page-top" },
        React.createElement("button", { className: "back", onClick: dismiss, title: docked ? "close" : undefined }, docked ? "×" : "← board"),
        React.createElement("div", { className: "pt-id" },
          React.createElement("div", { className: "pt-name" }, base.title || base.name),
          React.createElement("div", { className: "pt-sub" },
            React.createElement(window.Turns, { n: base.turns }),
            React.createElement(window.TokenFlow, { agent: base })
          ),
          base.prs && base.prs.length > 0 && React.createElement("div", { className: "pt-prs" },
            React.createElement(PRList, { prs: base.prs, big: true })
          )
        ),
        React.createElement(Battery, { ctx: base.ctx }),
        !docked && React.createElement("button", { className: "mini-toggle", title: "theme — click to cycle: dark / light / beige",
          onClick: () => setTheme((t) => t === "dark" ? "light" : t === "light" ? "beige" : "dark") }, theme)
      ),

      /* conversation */
      React.createElement("div", { className: "page-body" },
        stickyUser && !atTop && React.createElement("div", { className: "thread-sticky" },
          React.createElement("span", { className: "tx-caret", "aria-hidden": "true" }),
          React.createElement("div", { className: "tx-user-text" }, stickyUser)
        ),
        React.createElement("div", { className: "thread", ref: logRef, onScroll: onThreadScroll },
          base.fresh && msgs.length === 0 && !acting && !tail && React.createElement("div", { className: "thread-empty" },
            React.createElement(Sparkle, { size: 30, live: false }),
            React.createElement("div", { className: "te-title" }, "New agent"),
            React.createElement("div", { className: "te-sub" }, "Describe the task to get started.")
          ),
          msgs.map((m, i) =>
            m.who === "note"
              ? React.createElement("div", { key: i, className: "tx-note" }, m.text)
              : m.who === "user"
                ? React.createElement("div", { key: i, className: "tx-user" },
                    React.createElement("span", { className: "tx-caret", "aria-hidden": "true" }),
                    React.createElement("div", { className: "tx-user-text" }, m.text))
                : React.createElement("div", { key: i, className: "tx-turn" },
                    React.createElement("span", { className: "tx-bullet" }, "●"),
                    React.createElement("div", { className: "tx-body md" },
                      React.createElement(MD, { text: m.text, repo: base.repo })))
          ),
          acting && React.createElement(ActingBlock, { pool: acting.pool, runId: acting.runId }),
          !acting && reasoning && React.createElement(Reasoning, { lines: reasoning, live: tailLive }),
          !acting && recap && React.createElement("div", { className: "tx-recap" },
            React.createElement("span", { className: "tx-recap-star" }, "✻"),
            recap.word + " for " + recap.secs + "s"
          ),
          !acting && tail && React.createElement(TailMessage, { key: tail.text.slice(0, 24) + tail.animate, text: tail.text, animate: tail.animate, live: tailLive, name: base.title || base.name, repo: base.repo, onTick: follow }),
          !acting && !pending && !recap && tailLive && React.createElement(LiveStatus, { agentId: base.id }),
          !acting && pending && React.createElement("div", { className: "tx-decide" },
            pending.command && React.createElement("div", { className: "tx-perm-head" }, "Bash command"),
            pending.command && React.createElement("div", { className: "tx-perm-cmd" }, pending.command),
            pending.command && pending.question && React.createElement("div", { className: "tx-perm-desc" }, pending.question),
            React.createElement("div", { className: "tx-perm-q" }, pending.command ? "Do you want to proceed?" : pending.question),
            React.createElement("div", { className: "term-opts" },
              pending.options.map((opt, i) => React.createElement("button", {
                key: i, className: "term-opt" + (opt.danger ? " danger" : "") + (opt.primary ? " primary" : "") + (i === selOpt ? " sel" : ""),
                onClick: () => choose(opt),
              },
                React.createElement("span", { className: "term-chev" }, i === selOpt ? "❯" : ""),
                React.createElement("span", { className: "term-num" }, (i + 1) + "."),
                React.createElement("span", { className: "term-label" }, opt.label)
              )),
              React.createElement("div", { className: "term-opt reply-row" + (selOpt === pending.options.length ? " sel" : "") },
                React.createElement("span", { className: "term-chev" }, selOpt === pending.options.length ? "❯" : ""),
                React.createElement("span", { className: "term-num" }, "✎"),
                React.createElement(Composer, { agentName: base.title || base.name, value: draft, onChange: setDraft, onSend: send, onEmptyEnter: function () {}, inline: true,
                  registerFocus: (fn) => { composerFocus.current = fn; } })
              )
            ),
            React.createElement("div", { className: "tx-perm-foot" },
              React.createElement("span", { className: "k" }, "↑↓"), " move",
              React.createElement("span", { className: "sep" }, " · "),
              React.createElement("span", { className: "k" }, "↵"), " choose",
              React.createElement("span", { className: "sep" }, " · "),
              React.createElement("span", { className: "k" }, "1–9"), " pick",
              React.createElement("span", { className: "sep" }, " · "),
              React.createElement("span", { className: "k" }, "esc"), " cancel"
            )
          )
        ),

        canScroll && React.createElement("div", { className: "scroll-rail", ref: railRef },
          React.createElement("div", { className: "scroll-thumb", ref: thumbRef })
        ),

        canScroll && React.createElement("div", { className: "scroll-arrows" },
          React.createElement("button", {
            className: "scroll-arr", title: "jump to top", disabled: atTop,
            onMouseDown: (e) => { e.preventDefault(); blurComposer(); },
            onClick: jumpToTop,
          }, "↑"),
          React.createElement("button", {
            className: "scroll-arr", title: "jump to bottom", disabled: atBottom,
            onMouseDown: (e) => { e.preventDefault(); blurComposer(); },
            onClick: jumpToBottom,
          }, "↓")
        ),

        !atBottom && canScroll && React.createElement("button", {
          className: "jump-latest", title: "jump to latest", onClick: jumpToBottom,
        },
          React.createElement("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" },
            React.createElement("path", { d: "M12 5v14" }),
            React.createElement("path", { d: "M19 12l-7 7-7-7" })
          )
        ),

        /* bottom: composer for free replies; hidden while a decision is inline in the stream */
        (pending && !acting)
          ? null
          : React.createElement(Composer, { agentName: base.title || base.name, value: draft, onChange: setDraft, onSend: send, onEmptyEnter: docked ? () => {} : dismiss,
              autoFocus: !docked && !window.matchMedia("(max-width: 640px)").matches,
              registerFocus: (fn) => { composerFocus.current = fn; } })
      )
    )
  );
}

window.AgentDetail = AgentDetail;
if (document.body.hasAttribute("data-standalone")) {
  ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(AgentDetail, { agentId: getParam("id") }));
}
})();
