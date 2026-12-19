/* ============================================================
   agents-admin — board, columns, top bar, keyboard nav
   ============================================================ */
(function () {
const { useState, useEffect, useRef, useCallback, useMemo } = React;
const AgentCard = window.AgentCard;
const DeleteModal = window.DeleteModal;
const statusMeta = window.statusMeta;
const fmtTok = window.fmtTok;
const AgentDetail = window.AgentDetail;
const Suparagent = window.Suparagent;

// sensitive agents don't delegate to the guard by default — security / lending / KYC
const NO_DELEGATE = new Set(["credit-decision-core", "otp-resend-throttle", "edd-risk-v2"]);
const Muraqib = window.Muraqib;

function captureRect(id) {
  try {
    const card = document.querySelector('[data-agent-id="' + id + '"]');
    if (card) {
      const r = card.getBoundingClientRect();
      sessionStorage.setItem("aa.fromRect", JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }));
      sessionStorage.setItem("aa.nav", String(Date.now()));
    }
  } catch (e) {}
}

const REPLIES = [
  "Got it — picking that up this turn. I'll report back when it's ready for review.",
  "Understood. Applying that now and re-running checks.",
  "Makes sense. On it — بإذن الله this should be quick.",
  "Noted. I'll fold that into the current branch and push.",
];

function EyeIcon({ off }) {
  return React.createElement("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
    off
      ? [React.createElement("path", { key: 1, d: "M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a13.16 13.16 0 0 1-1.67 2.68" }),
         React.createElement("path", { key: 2, d: "M6.61 6.61A13.5 13.5 0 0 0 2 12s3 8 10 8a9.74 9.74 0 0 0 5.39-1.61" }),
         React.createElement("line", { key: 3, x1: 2, y1: 2, x2: 22, y2: 22 })]
      : [React.createElement("path", { key: 1, d: "M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8z" }),
         React.createElement("circle", { key: 2, cx: 12, cy: 12, r: 3 })]
  );
}

const IS_PHONE = window.matchMedia("(max-width: 640px)").matches;

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("aa.theme") || "dark");
  const [columns, setColumns] = useState(() => window.SEED_COLUMNS.map((c) => ({ ...c })));
  const [agents, setAgents] = useState(() =>
    window.SEED_AGENTS.map((a) => ({
      ...a,
      since: Date.now() - a.secAgo * 1000,
      chat: a.chat.map((m) => ({ ...m })),
      autoApprove: a.autoApprove !== undefined ? a.autoApprove : !NO_DELEGATE.has(a.id),
    }))
  );
  const [filter, setFilter] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState(null);
  const TEAM = ["Nikita", "Vitaliy", "Mohammed", "Lokesh"];
  const [owners, setOwners] = useState(() => {
    try { const s = JSON.parse(localStorage.getItem("aa.owners")); if (Array.isArray(s) && s.length) return new Set(s); } catch (e) {}
    return new Set(["Nikita"]);
  });
  const [scopeOpen, setScopeOpen] = useState(false);
  const scopeRef = useRef(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageRef = useRef(null);
  const [focusedId, setFocusedId] = useState(null);
  const [delTarget, setDelTarget] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [hidden, setHidden] = useState(() => new Set());
  const [editingCol, setEditingCol] = useState(null);
  const [dragAgent, setDragAgent] = useState(null);
  const [dragCol, setDragCol] = useState(null);
  const [overCol, setOverCol] = useState(null);
  const [decideOpen, setDecideOpen] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [zoom, setZoom] = useState(() => { try { return parseFloat(localStorage.getItem("aa.zoom")) || 1; } catch (e) { return 1; } });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => { try { localStorage.setItem("aa.zoom", String(zoom)); } catch (e) {} }, [zoom]);
  const filterRef = useRef(null);
  const boardRef = useRef(null);
  const decideRef = useRef(null);
  const openAgent = useCallback((id) => { captureRect(id); setOpenId(id); }, []);

  /* theme persist */
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("aa.theme", theme);
  }, [theme]);

  useEffect(() => { localStorage.setItem("aa.owners", JSON.stringify([...owners])); }, [owners]);

  /* close the scope picker on outside-click / esc */
  useEffect(() => {
    if (!scopeOpen) return;
    const onDown = (e) => { if (scopeRef.current && !scopeRef.current.contains(e.target)) setScopeOpen(false); };
    const onEsc = (e) => { if (e.key === "Escape") { e.stopPropagation(); setScopeOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc, true);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onEsc, true); };
  }, [scopeOpen]);

  /* close the usage popover on outside-click / esc */
  useEffect(() => {
    if (!usageOpen) return;
    const onDown = (e) => { if (usageRef.current && !usageRef.current.contains(e.target)) setUsageOpen(false); };
    const onEsc = (e) => { if (e.key === "Escape") { e.stopPropagation(); setUsageOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc, true);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onEsc, true); };
  }, [usageOpen]);

  /* close the "to decide" picker on outside-click / esc */
  useEffect(() => {
    if (!decideOpen) return;
    const onDown = (e) => { if (decideRef.current && !decideRef.current.contains(e.target)) setDecideOpen(false); };
    const onEsc = (e) => { if (e.key === "Escape") { e.stopPropagation(); setDecideOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc, true);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onEsc, true); };
  }, [decideOpen]);

  /* 1s clock */
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /* live data from the Go server (live.js): replace agents on every snapshot,
     keeping the on-board order and local-only fields */
  useEffect(() => {
    if (!window.LIVE || !window.liveSubscribe) return;
    return window.liveSubscribe((list) => {
      setAgents((prev) => {
        const old = new Map(prev.map((a, i) => [a.id, { a, i }]));
        const next = list.map((s) => {
          const o = old.get(s.id);
          return {
            ...s,
            chat: s.chat || [],
            since: Date.now() - (s.secAgo || 0) * 1000,
            autoApprove: o ? o.a.autoApprove : true,
          };
        });
        const pos = (a) => (old.has(a.id) ? old.get(a.id).i : -1); // new sessions first
        return next.sort((x, y) => pos(x) - pos(y));
      });
    });
  }, []);

  /* mock stat drift — only agents actively generating (working) burn tokens; off with live data */
  useEffect(() => {
    if (window.LIVE) return;
    const t = setInterval(() => {
      setAgents((prev) => prev.map((a) => {
        if (a.pending || a.status !== "working") return a;
        const bump = Math.random();
        return {
          ...a,
          tokIn: a.tokIn + Math.round(40 + Math.random() * 220),
          tokOut: a.tokOut + Math.round(30 + Math.random() * 160),
          ctx: Math.min(96, a.ctx + (Math.random() < 0.4 ? 1 : 0)),
          turns: a.turns + (bump < 0.18 ? 1 : 0),
        };
      }));
    }, 2200);
    return () => clearInterval(t);
  }, []);

  /* ------- derived ------- */
  const f = filter.trim().toLowerCase();
  const colAgents = useMemo(() => {
    const map = {};
    columns.forEach((c) => (map[c.id] = []));
    agents.forEach((a) => {
      if (!map[a.col]) return;
      if (!owners.has(a.owner || "Nikita")) return;
      if (f && !((a.title || "") + " " + a.name + " " + a.repo + " " + a.branch + " " + a.summary + " " + (a.owner || "")).toLowerCase().includes(f)) return;
      map[a.col].push(a);
    });
    return map;
  }, [agents, columns, f, owners]);

  const counts = useMemo(() => {
    const c = { total: agents.length, working: 0, thinking: 0, review: 0, error: 0, done: 0, needs: 0 };
    agents.forEach((a) => {
      if (a.pending) c.needs++;
      c[a.status] = (c[a.status] || 0) + 1;
    });
    return c;
  }, [agents]);

  const decideCount = agents.filter((a) => a.pending).length;
  const totalTok = agents.reduce((s, a) => s + a.tokIn + a.tokOut, 0);
  const focusedAgent = focusedId ? agents.find((a) => a.id === focusedId) : null;
  /* ------- horizontal trackpad gestures move the board, not the columns ------- */
  useEffect(() => {
    const wrap = boardRef.current;
    if (!wrap) return;
    const onWheel = (e) => {
      // trackpad pinch (or ctrl+wheel) → zoom the board, anchored at the cursor
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const board = wrap.querySelector(".board");
        if (!board) return;
        const rect = wrap.getBoundingClientRect();
        const px = e.clientX - rect.left, py = e.clientY - rect.top; // cursor within the viewport
        const z = zoomRef.current;
        const nz = Math.min(1.8, Math.max(0.6, +(z - e.deltaY * 0.012).toFixed(3)));
        if (nz === z) return;
        // content point currently under the cursor (unzoomed layout px)
        const cx = (wrap.scrollLeft + px) / z, cy = (wrap.scrollTop + py) / z;
        // apply zoom + reposition synchronously so fast consecutive events chain correctly
        zoomRef.current = nz;
        board.style.zoom = String(nz);
        wrap.scrollLeft = cx * nz - px;
        wrap.scrollTop = cy * nz - py;
        setZoom(nz); // keep React state in sync (persist + re-render)
        return;
      }
      // horizontal-dominant gesture → scroll the board sideways (normal free scroll)
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        wrap.scrollLeft += e.deltaX;
        e.preventDefault();
      }
      // vertical-dominant gesture → let the column under the cursor scroll naturally
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => { wrap.removeEventListener("wheel", onWheel); };
  }, []);

  /* ------- follow the focus: keep the focused card on-screen (instant, reliable) ------- */
  useEffect(() => {
    if (!focusedId) return;
    const run = () => {
      const card = document.querySelector('[data-agent-id="' + focusedId + '"]');
      const wrap = boardRef.current;
      if (!card || !wrap) return;
      const col = card.closest(".col");
      if (col) {
        const cr = col.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), pad = 28;
        let dx = 0;
        if (cr.left < wr.left + pad) dx = cr.left - (wr.left + pad);
        else if (cr.right > wr.right - pad) dx = cr.right - (wr.right - pad);
        if (Math.abs(dx) > 1) wrap.scrollLeft += dx;
      }
      const body = card.closest(".board-wrap");
      if (body) {
        const cr = card.getBoundingClientRect(), br = body.getBoundingClientRect(), padT = 56, padB = 16;
        let dy = 0;
        if (cr.top < br.top + padT) dy = cr.top - (br.top + padT);
        else if (cr.bottom > br.bottom - padB) dy = cr.bottom - (br.bottom - padB);
        if (Math.abs(dy) > 1) body.scrollTop += dy;
      }
    };
    run();                                  // synchronous — works even if rAF is throttled
    const r = requestAnimationFrame(run);   // follow-up once layout settles
    return () => cancelAnimationFrame(r);
  }, [focusedId]);

  /* ------- agent ops ------- */
  const moveAgent = useCallback((agentId, colId, beforeId) => {
    setAgents((prev) => {
      const arr = prev.slice();
      const i = arr.findIndex((a) => a.id === agentId);
      if (i < 0) return prev;
      const [a] = arr.splice(i, 1);
      const moved = { ...a, col: colId };
      if (beforeId && beforeId !== agentId) {
        const j = arr.findIndex((x) => x.id === beforeId);
        if (j >= 0) { arr.splice(j, 0, moved); return arr; }
      }
      let last = -1;
      arr.forEach((x, idx) => { if (x.col === colId) last = idx; });
      arr.splice(last + 1, 0, moved);
      return arr;
    });
    if (window.liveBoard) window.liveBoard({ id: agentId, col: colId });
  }, []);

  const sendMessage = useCallback((agentId, text) => {
    setAgents((prev) => prev.map((a) => {
      if (a.id !== agentId) return a;
      if (window.LIVE) { // no writes into a live TTY: hand over the resume command instead
        try { navigator.clipboard.writeText(a.resume); } catch (e) {}
        const note = "Sending from the board isn't wired yet — resume command copied:\n\n`" + a.resume + "`";
        return { ...a, chat: a.chat.concat([{ who: "user", text }, { who: "agent", text: note }]) };
      }
      const reply = REPLIES[text.length % REPLIES.length];
      const chat = a.chat.concat([{ who: "user", text }, { who: "agent", text: reply }]);
      const promote = a.status === "thinking";
      return {
        ...a, chat,
        status: promote ? "working" : a.status,
        col: promote ? "current" : a.col,
        since: promote ? Date.now() : a.since,
        turns: a.turns + 1,
        lastMsg: { who: "agent", text: reply },
      };
    }));
  }, []);

  const resolveChoice = useCallback((agentId, opt) => {
    setAgents((prev) => prev.map((a) => {
      if (a.id !== agentId) return a;
      const chat = a.chat.concat([
        { who: "user", text: opt.label },
        { who: "agent", text: opt.reply },
      ]);
      const ns = opt.danger ? "thinking" : "working";
      return {
        ...a, chat, pending: null, status: ns,
        since: Date.now(), turns: a.turns + 1,
        lastMsg: { who: "agent", text: opt.reply },
      };
    }));
  }, []);

  const startAgentIn = useCallback((colId) => {
    const id = "task-" + Date.now();
    const palette = ["#6366f1", "#14b8a6", "#f43f5e", "#8b5cf6", "#0ea5e9", "#10b981"];
    setAgents((prev) => [...prev, {
      id, name: "new-agent", title: "New agent", av: palette[prev.length % palette.length],
      repo: "", branch: "", col: colId, status: "thinking", fresh: true,
      summary: "Waiting for your first instruction.",
      turns: 0, ctx: 0, tokIn: 0, tokOut: 0, since: Date.now(),
      reasoning: null,
      lastMsg: { who: "agent", text: "" },
      chat: [],
    }]);
    setFocusedId(id);
    openAgent(id);
  }, []);

  const deleteAgent = useCallback((id) => {
    setAgents((prev) => prev.filter((a) => a.id !== id));
    if (window.liveBoard) window.liveBoard({ id, hidden: true }); // hides the session; the transcript stays
    setFocusedId((cur) => (cur === id ? null : cur));
  }, []);

  const toggleAutoApprove = useCallback((id) => {
    setAgents((prev) => prev.map((a) => a.id === id ? { ...a, autoApprove: a.autoApprove === false } : a));
  }, []);

  /* ------- column ops ------- */
  const renameCol = (id, name) => setColumns((c) => c.map((x) => x.id === id ? { ...x, name: name || x.name } : x));
  const removeCol = (id) => {
    setColumns((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.findIndex((x) => x.id === id);
      const fallback = prev[idx - 1] || prev[idx + 1];
      setAgents((ag) => ag.map((a) => a.col === id ? { ...a, col: fallback.id } : a));
      return prev.filter((x) => x.id !== id);
    });
  };
  const addCol = () => {
    const id = "col_" + Date.now();
    const palette = ["#0ea5e9", "#8b5cf6", "#f59e0b", "#ec4899", "#10b981", "#f97316"];
    setColumns((c) => [...c, { id, name: "new_column", color: palette[c.length % palette.length] }]);
    setEditingCol(id);
  };
  const reorderCol = (fromId, toId) => {
    setColumns((prev) => {
      const arr = prev.slice();
      const fi = arr.findIndex((x) => x.id === fromId);
      const ti = arr.findIndex((x) => x.id === toId);
      if (fi < 0 || ti < 0 || fi === ti) return prev;
      const [m] = arr.splice(fi, 1);
      arr.splice(ti, 0, m);
      return arr;
    });
  };
  const toggleHide = (id) => setHidden((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  /* ------- keyboard navigation ------- */
  const navOrder = useMemo(() => columns.filter((c) => !hidden.has(c.id)), [columns, hidden]);

  const moveFocus = useCallback((dx, dy) => {
    const cols = navOrder.map((c) => colAgents[c.id] || []);
    if (!focusedId) {
      for (let ci = 0; ci < cols.length; ci++) if (cols[ci].length) { setFocusedId(cols[ci][0].id); return; }
      return;
    }
    let ci = -1, ri = -1;
    cols.forEach((list, c) => { const r = list.findIndex((a) => a.id === focusedId); if (r >= 0) { ci = c; ri = r; } });
    if (ci < 0) { for (let c = 0; c < cols.length; c++) if (cols[c].length) { setFocusedId(cols[c][0].id); return; } return; }
    if (dy !== 0) {
      const list = cols[ci];
      const nr = Math.max(0, Math.min(list.length - 1, ri + dy));
      if (list[nr]) setFocusedId(list[nr].id);
    } else if (dx !== 0) {
      let c = ci + dx;
      while (c >= 0 && c < cols.length) {
        if (cols[c].length) { const nr = Math.min(cols[c].length - 1, ri); setFocusedId(cols[c][nr].id); return; }
        c += dx;
      }
    }
  }, [navOrder, colAgents, focusedId]);

  useEffect(() => {
    const onKey = (e) => {
      if (openId) return;            // overlay handles its own keys
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea";
      if (typing) {
        if (e.key === "Escape" && tag === "input") { e.target.blur(); setFilter(""); setSearchOpen(false); }
        return;
      }
      switch (e.key) {
        case "j": case "ArrowDown": e.preventDefault(); moveFocus(0, 1); break;
        case "k": case "ArrowUp": e.preventDefault(); moveFocus(0, -1); break;
        case "h": case "ArrowLeft": e.preventDefault(); moveFocus(-1, 0); break;
        case "l": case "ArrowRight": e.preventDefault(); moveFocus(1, 0); break;
        case "Enter":
          if (focusedId) { e.preventDefault(); openAgent(focusedId); }
          break;
        case "Escape":
          if (statusFilter) setStatusFilter(null);
          else setFocusedId(null);
          break;
        case "/": e.preventDefault(); setSearchOpen(true); setTimeout(() => filterRef.current && filterRef.current.focus(), 0); break;
        case "n": e.preventDefault(); startAgentIn(columns[0] ? columns[0].id : "backlog"); break;
        case "t": e.preventDefault(); setTheme((t) => t === "dark" ? "light" : t === "light" ? "beige" : "dark"); break;
        default: break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moveFocus, focusedId, statusFilter, startAgentIn, columns, openId, openAgent]);

  /* ------- render ------- */
  return (
    <div className="app" onClick={() => { setFocusedId(null); }}>
      {/* ============ TOP BAR ============ */}
      <div className="topbar" onClick={(e) => e.stopPropagation()}>
        <div className="topbar-row">
          {(() => {
            const allSel = TEAM.every((t) => owners.has(t));
            const label = allSel ? "all" : (owners.size === 1 && owners.has("Nikita")) ? "Nikita"
              : (owners.size === 1 ? [...owners][0] : owners.size + " people");
            const toggle = (who) => setOwners((prev) => {
              const n = new Set(prev);
              n.has(who) ? n.delete(who) : n.add(who);
              if (n.size === 0) return new Set(["Nikita"]);
              return n;
            });
            const setAll = () => setOwners(() => allSel ? new Set(["Nikita"]) : new Set(TEAM));
            return (
              <div className="scope" ref={scopeRef}>
                <button className="mini-toggle" title="filter by owner" onClick={() => setScopeOpen((o) => !o)}>
                  {label} <span className="caret">▾</span>
                </button>
                {scopeOpen && (
                  <div className="scope-menu">
                    <button className={"scope-opt all" + (allSel ? " on" : "")} onClick={setAll}>
                      <span className="cbox">{allSel ? "✓" : ""}</span> all
                    </button>
                    <div className="scope-div" />
                    {TEAM.map((who) => (
                      <button key={who} className={"scope-opt" + (owners.has(who) ? " on" : "")} onClick={() => toggle(who)}>
                        <span className="cbox">{owners.has(who) ? "✓" : ""}</span>
                        {who}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
          {decideCount > 0 && (
            <div className="decide-wrap" ref={decideRef}>
              <button className={"decide-badge" + (decideOpen ? " on" : "")} title="agents waiting on your decision"
                onClick={(e) => { e.stopPropagation(); setDecideOpen((o) => !o); }}>
                {decideCount} to decide
              </button>
              {decideOpen && (
                <div className="decide-pop" onClick={(e) => e.stopPropagation()}>
                  <div className="decide-pop-head">pick an agent to decide on</div>
                  {agents.filter((a) => a.pending).map((a) => (
                    <button key={a.id} className="decide-row"
                      onClick={() => { setDecideOpen(false); setFocusedId(a.id); openAgent(a.id); }}>
                      <span className="dr-dot" />
                      <span className="dr-main">
                        <span className="dr-name">{a.title || a.name}</span>
                        <span className="dr-q">{(a.pending && a.pending.question) || "needs your input"}</span>
                      </span>
                      <span className="dr-repo">{a.repo}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="spacer" />
          <div className={"search" + ((searchOpen || filter) ? " open" : "")}>
            <button className="search-ico" title="search agents  /"
              onClick={() => { setSearchOpen(true); setTimeout(() => filterRef.current && filterRef.current.focus(), 0); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
            <input ref={filterRef} value={filter} placeholder="name, repo, branch…"
              onChange={(e) => setFilter(e.target.value)}
              onBlur={() => { if (!filter) setSearchOpen(false); }} />
            {filter && <button className="search-clear" title="clear" onClick={() => { setFilter(""); setSearchOpen(false); }}>✕</button>}
          </div>
          <div className="usage" ref={usageRef}>
            {(() => {
              const cap5h = 1100000, capWk = 18000000;
              const used5h = totalTok, usedWk = 6400000 + totalTok;
              const pct = (u, c) => Math.min(100, Math.round((u / c) * 100));
              const p5 = pct(used5h, cap5h), pw = pct(usedWk, capWk);
              return (
                <>
                  <button className={"usage-chip" + (usageOpen ? " on" : "")} title="usage limits"
                    onClick={(e) => { e.stopPropagation(); setUsageOpen((o) => !o); }}>
                    {p5}% <span className="u-sep">·</span> {pw}%
                  </button>
                  {usageOpen && (
                    <div className="usage-pop" onClick={(e) => e.stopPropagation()}>
                      <div className="up-row">
                        <span className="up-lbl">5-hour</span>
                        <span className="up-track"><span className={"up-fill" + (p5 > 80 ? " warn" : "")} style={{ width: p5 + "%" }} /></span>
                        <span className="up-val">{p5}%</span>
                      </div>
                      <div className="up-sub">{fmtTok(used5h)} / {fmtTok(cap5h)}</div>
                      <div className="up-row">
                        <span className="up-lbl">Weekly</span>
                        <span className="up-track"><span className={"up-fill" + (pw > 80 ? " warn" : "")} style={{ width: pw + "%" }} /></span>
                        <span className="up-val">{pw}%</span>
                      </div>
                      <div className="up-sub">{fmtTok(usedWk)} / {fmtTok(capWk)}</div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
          <button className="mini-toggle" title="theme — click to cycle: dark / light / beige"
            onClick={() => setTheme((t) => t === "dark" ? "light" : t === "light" ? "beige" : "dark")}>{theme}</button>
        </div>
      </div>

      {/* ============ BOARD ============ */}
      <div className="board-wrap" ref={boardRef} onClick={(e) => e.stopPropagation()}>
        <div className="board" style={{ zoom: zoom }}>
          {columns.map((col, i) => {
            const list = colAgents[col.id] || [];
            // phones: one column per screen, so skip empty ones instead of opening on a blank "backlog"
            if (IS_PHONE && !list.length && !dragAgent) return null;
            const manual = hidden.has(col.id);
            // columns stay in the DOM so you can scroll back to them with the trackpad;
            // only the manual eye-toggle collapses a column.
            if (manual) {
              return (
                <button key={col.id} className="col-hidden"
                  title={"show " + col.name + " (" + list.length + ")"}
                  onClick={() => toggleHide(col.id)}>
                  <span className="eye"><EyeIcon off /></span>
                  {list.length > 0 && <span className="ch-count">{list.length}</span>}
                </button>
              );
            }
            return (
              <div key={col.id}
                className={"col" + (overCol === col.id && dragAgent ? " drop-target" : "")}
                onDragOver={(e) => { if (dragAgent) { e.preventDefault(); setOverCol(col.id); } }}
                onDragLeave={() => { if (overCol === col.id) setOverCol(null); }}
              >
                <div className="col-head" draggable
                  onDragStart={(e) => { setDragCol(col.id); setDragAgent(null); e.stopPropagation(); }}
                  onDragEnd={() => { setDragCol(null); setOverCol(null); }}
                  onDragOver={(e) => { if (dragCol && dragCol !== col.id) e.preventDefault(); }}
                  onDrop={(e) => { if (dragCol) { e.preventDefault(); reorderCol(dragCol, col.id); setDragCol(null); } }}
                  onDoubleClick={() => setEditingCol(col.id)}
                >
                  {editingCol === col.id ? (
                    <span className="col-name">
                      <input autoFocus defaultValue={col.name}
                        onBlur={(e) => { renameCol(col.id, e.target.value.trim()); setEditingCol(null); }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") { renameCol(col.id, e.target.value.trim()); setEditingCol(null); }
                          if (e.key === "Escape") setEditingCol(null);
                          e.stopPropagation();
                        }} />
                    </span>
                  ) : (
                    <span className="col-name">{col.name}</span>
                  )}
                  <span className="foot-spacer" />
                  <span className="col-actions">
                    <button title="rename" onClick={(e) => { e.stopPropagation(); setEditingCol(col.id); }}>✎</button>
                    <button title="hide column" onClick={(e) => { e.stopPropagation(); toggleHide(col.id); }}><EyeIcon /></button>
                    <button className="x" title="remove column" onClick={(e) => { e.stopPropagation(); removeCol(col.id); }}>×</button>
                  </span>
                </div>
                <div className="col-body"
                  onDrop={(e) => { if (dragAgent) { e.preventDefault(); moveAgent(dragAgent, col.id, null); setDragAgent(null); setOverCol(null); } }}
                >
                  {list.map((a, idx) => (
                    <div key={a.id}
                      onDragOver={(e) => { if (dragAgent) { e.preventDefault(); e.stopPropagation(); } }}
                      onDrop={(e) => { if (dragAgent) { e.preventDefault(); e.stopPropagation(); moveAgent(dragAgent, col.id, a.id); setDragAgent(null); setOverCol(null); } }}
                    >
                      <AgentCard
                        agent={a} now={now}
                        focused={focusedId === a.id}
                        dimmed={statusFilter && statusMeta(a).key !== statusFilter}
                        onFocus={() => setFocusedId(a.id)}
                        onOpen={() => { setFocusedId(a.id); openAgent(a.id); }}
                        onStatusClick={() => setStatusFilter((c) => (c === statusMeta(a).key ? null : statusMeta(a).key))}
                        onQuickSend={(t) => sendMessage(a.id, t)}
                        onDelete={() => setDelTarget(a.id)}
                        onRename={(v) => { setAgents((prev) => prev.map((x) => x.id === a.id ? { ...x, title: v } : x)); if (window.liveBoard) window.liveBoard({ id: a.id, title: v }); }}
                        onToggleAuto={() => toggleAutoApprove(a.id)}
                        onDragStart={() => { setDragAgent(a.id); setDragCol(null); }}
                        onDragEnd={() => { setDragAgent(null); setOverCol(null); }}
                      />
                    </div>
                  ))}
                  <button className="add-ghost" title="start an agent — enter"
                    onClick={(e) => { e.stopPropagation(); startAgentIn(col.id); }}>
                    <span className="plus">+</span>
                    <span className="lbl">start agent</span>
                  </button>
                </div>
              </div>
            );
          })}
          <button className="add-col" onClick={addCol}>+ add column</button>
        </div>
      </div>

      {/* ============ FOOTER HINTS ============ */}
      <div className="hints" onClick={(e) => e.stopPropagation()}>
        <span className="hint"><span className="k">h j k l</span>navigate</span>
        <span className="hint"><span className="k">enter</span>open agent</span>
        <span className="hint"><span className="k">esc</span>close</span>
        <span className="hint"><span className="k">/</span>search</span>
        <span className="hint"><span className="k">n</span>new agent</span>
        <span className="hint"><span className="k">t</span>theme</span>
        <span className="hint-spacer" />
        <span className="hint">focus → <span className="sup">live reasoning</span></span>
        <span className="hint"><span className="k">enter</span>open & reply</span>
        <span className="hint">click status → <span className="sup">highlight same</span></span>
      </div>

      {statusFilter && (
        <button className="filter-clear" onClick={() => setStatusFilter(null)}>
          highlighting <b>{statusFilter}</b> · clear <span className="k">esc</span>
        </button>
      )}
      {delTarget && React.createElement(DeleteModal, {
        agent: agents.find((a) => a.id === delTarget) || { name: delTarget, repo: "", branch: "" },
        onConfirm: () => { deleteAgent(delTarget); setDelTarget(null); },
        onCancel: () => setDelTarget(null),
      })}
      {Suparagent && React.createElement(Suparagent, {
        agents, now,
        onOpen: (id) => { setFocusedId(id); openAgent(id); },
      })}
      {openId && AgentDetail && React.createElement(AgentDetail, { agentId: openId, agent: agents.find((a) => a.id === openId), onClose: () => setOpenId(null) })}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
})();
