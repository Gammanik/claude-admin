/* ============================================================
   Composer — the one message box: agent page, topic window, inline decision reply.
   Grows with the text up to its height; the top edge drags the height
   (remembered per place in localStorage), a double click on it goes back to auto.
   movable: the dots carry it anywhere on screen; once floating, the right edge
   sets the width and each corner width and height at once; double click on the dots puts it back.
   Dropped at the bottom of the screen it sticks there like the Claude Code CLI input (under the right
   panel when let go right of its edge, across the screen when left of it): a rule above,
   a "›" prompt; no handles, it grows upward with its lines
   and the pages above move with it (only in this mode);
   dragging the dots up lets it float again.
   No labels inside the box; a click anywhere in it puts the caret in the text.
   FloatComposer — a movable box that floats from the start; errors go to a toast.
   exports: window.Composer, window.FloatComposer
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;

const MIN = 22, MINW = 260, AUTO_MAX = 220; // px

function Composer({ movable, floatDefault, value, onChange, onSend, onEmptyEnter, pendingActive, onOptNav, onOptAccept, autoFocus, registerFocus, inline, place }) {
  const ref = useRef(null);
  const key = "aa.composerH." + (place || "agent");
  const [h, setH] = useState(() => +localStorage.getItem(key) || 0);
  const [drag, setDrag] = useState(false);

  const stuckRef = useRef(false);
  const fit = () => {
    const el = ref.current; if (!el) return;
    if (h && !stuckRef.current) { el.style.height = h + "px"; return; }
    el.style.height = "0px";
    el.style.height = Math.min(inline ? 90 : stuckRef.current ? innerHeight * 0.5 : AUTO_MAX, el.scrollHeight) + "px";
  };
  useEffect(() => { if (autoFocus && ref.current) ref.current.focus(); }, [autoFocus]);
  useEffect(() => { if (registerFocus) registerFocus((mode) => {
    const el = ref.current; if (!el) return;
    el.focus();
    if (mode === "all") { el.select(); return; }
    if (mode === "keep") return;
    const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) {}
  }); }, [registerFocus]);

  /* our own caret: a steady block the size of the drag dots, put where the text caret is
     (a hidden copy of the text up to the caret tells where that is) */
  const [caret, setCaret] = useState(null);
  const mirror = useRef(null);
  const placeCaret = () => {
    const ta = ref.current;
    if (!ta || document.activeElement !== ta || ta.selectionStart !== ta.selectionEnd) { setCaret(null); return; }
    const cs = getComputedStyle(ta);
    const m = mirror.current || (mirror.current = document.body.appendChild(document.createElement("div")));
    m.style.cssText = "position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:" + cs.boxSizing +
      ";width:" + ta.clientWidth + "px;font:" + cs.font + ";letter-spacing:" + cs.letterSpacing + ";padding:" + cs.padding;
    m.textContent = ta.value.slice(0, ta.selectionStart);
    const mark = m.appendChild(document.createElement("span"));
    mark.textContent = "\u200b";
    const lh = parseFloat(cs.lineHeight) || 20;
    setCaret({ x: ta.offsetLeft + mark.offsetLeft, y: ta.offsetTop + mark.offsetTop - ta.scrollTop + lh / 2 });
  };
  useEffect(() => {
    document.addEventListener("selectionchange", placeCaret);
    return () => { document.removeEventListener("selectionchange", placeCaret); if (mirror.current) mirror.current.remove(); };
  }, []);

  const send = () => { if (!value.trim()) return; onSend(value); onChange(""); }; // sent as typed: spaces and blank lines stay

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
    requestAnimationFrame(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = caret; });
  };

  const onKey = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (pendingActive && !value.trim()) {
      if (e.key === "ArrowDown") { e.preventDefault(); if (onOptNav) onOptNav(1); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); if (onOptNav) onOptNav(-1); return; }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (onOptAccept) onOptAccept(); return; }
    }
    if (onEmptyEnter && !inline && !value.trim() && ((e.key === "Enter" && !e.shiftKey) || e.key === "ArrowLeft")) {
      e.preventDefault(); onEmptyEnter(); return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault(); send(); return;
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === "b") { e.preventDefault(); wrap("**", "**"); }
    else if (k === "i") { e.preventDefault(); wrap("_", "_"); }
    else if (k === "e") { e.preventDefault(); wrap("`", "`"); }
    else if (k === "k") { e.preventDefault(); wrap("[", "](url)"); }
  };

  /* placement: null = in the page; {x, b, w} = floating, left / bottom / width in px */
  const posKey = "aa.cmpPos." + (place || "agent");
  const boxRef = useRef(null);
  const [snapping, setSnapping] = useState(false);
  const [pos, setPos] = useState(() => {
    if (!movable) return null;
    try { return JSON.parse(localStorage.getItem(posKey)) || (floatDefault ? floatDefault() : null); } catch (e) { return null; }
  });
  /* stuck to the bottom, the pages above end where it starts and move up as it grows (--cmp-float-h);
     dock "right" sits under the right panel only (or the right half), "bottom" spans the screen */
  useEffect(() => {
    const el = boxRef.current, root = document.documentElement;
    if (!(pos && pos.dock) || !el) return;
    const right = pos.dock === "right";
    root.dataset.cmpDock = pos.dock;
    /* the scrolled pages under it move with it: what was at their bottom stays in view, like a terminal */
    const put = () => {
      el.style.left = right ? Math.round(sideLeft()) + "px" : "";
      const pages = [...document.querySelectorAll(".tp-side .tpp-scroll, .tp-side .thread, .page:not(.page-docked) .thread" + (right ? "" : ", .topics"))];
      const gap = pages.map((p) => p.scrollHeight - p.clientHeight - p.scrollTop);
      root.style.setProperty("--cmp-float-h", Math.round(innerHeight - el.getBoundingClientRect().top + 12) + "px");
      pages.forEach((p, i) => { if (gap[i] < 40) p.scrollTop = p.scrollHeight; });
    };
    put();
    const ro = new ResizeObserver(put); ro.observe(el);
    const side = document.querySelector(".tp-side");
    if (side) ro.observe(side);
    addEventListener("resize", put);
    return () => { ro.disconnect(); removeEventListener("resize", put); el.style.left = ""; root.style.removeProperty("--cmp-float-h"); delete root.dataset.cmpDock; };
  }, [pos, h]);
  const stuck = !!(pos && pos.dock);
  stuckRef.current = stuck;
  useEffect(fit, [value, h, stuck]);
  useEffect(placeCaret, [value, h, pos]);

  /* one gesture for every handle: dx/dy of the pointer → new placement and height */
  /* one gesture for every handle: it moves some sides of the box (screen px); the other sides stay put,
     a side stops at the screen edge, the box keeps a minimum size */
  const gesture = (e, sides) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    const r0 = boxRef.current.getBoundingClientRect();
    const stuck = pos && pos.dock;
    const fw = Math.min(560, innerWidth - 16), fl = Math.max(8, Math.min(innerWidth - 8 - fw, e.clientX - 12));
    const r = stuck && sides === "move" ? { left: fl, right: fl + fw, top: r0.top, bottom: r0.bottom, height: r0.height } : r0;
    const h0 = ref.current.getBoundingClientRect().height;
    const extra = r.height - h0;
    const minH = MIN + extra, M = 8;
    const x0 = e.clientX, y0 = e.clientY;
    let lp = null, lh = h0, snap = false;
    setDrag(true);
    document.body.classList.add("cmp-moving");
    const move = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      let { left: L, right: R, top: T, bottom: B } = r;
      if (sides === "move") {
        const mx = Math.min(innerWidth - M - R, Math.max(M - L, dx)), my = Math.min(innerHeight - M - B, Math.max(M - T, dy));
        L += mx; R += mx; T += my; B += my;
      } else {
        if (sides.includes("l")) L = Math.min(R - MINW, Math.max(M, L + dx));
        if (sides.includes("r")) R = Math.max(L + MINW, Math.min(innerWidth - M, R + dx));
        if (sides.includes("t")) T = Math.min(B - minH, Math.max(M, T + dy));
        if (sides.includes("b")) B = Math.max(T + minH, Math.min(innerHeight - M, B + dy));
      }
      if (sides !== "move" && (sides.includes("t") || sides.includes("b"))) { lh = Math.round(B - T - extra); setH(lh); }
      if (sides === "move") { snap = ev.clientY > innerHeight - 36 && (ev.clientX > sideLeft() ? "right" : "bottom"); setSnapping(snap); }
      if (stuck && sides !== "move") return;
      if (pos || sides === "move" || sides.includes("l") || sides.includes("r") || sides.includes("b")) {
        lp = { x: Math.round(L), w: Math.round(R - L), b: Math.round(innerHeight - B) };
        setPos(lp);
      }
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      setDrag(false);
      document.body.classList.remove("cmp-moving");
      setSnapping(false);
      if (lh !== h0) localStorage.setItem(key, String(lh));
      if (snap) lp = { dock: snap };
      if (lp) { setPos(lp); localStorage.setItem(posKey, JSON.stringify(lp)); }
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const topEdge = (e) => gesture(e, "t");
  const moveBy = (e) => gesture(e, "move");
  const rightEdge = (e) => gesture(e, "r");
  const corner = (top, left) => (e) => gesture(e, (top ? "t" : "b") + (left ? "l" : "r"));
  const resetH = () => { setH(0); localStorage.removeItem(key); };
  const dock = () => { localStorage.removeItem(posKey); setPos(floatDefault ? floatDefault() : null); };

  const has = !!value.trim();
  const sendBtn = (
    <button className={"cmp-send" + (has ? " ready" : "")} title="send (Enter)" disabled={!has} onClick={send}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5" /><path d="M6 11l6-6 6 6" /></svg>
    </button>
  );
  const input = (
    <textarea ref={ref} className="cmp-input" value={value} rows={1} spellCheck={false}
      placeholder={inline ? "Write your own response…" : ""}
      onChange={(e) => onChange(e.target.value)} onKeyDown={onKey}
      onFocus={placeCaret} onBlur={() => setCaret(null)} onScroll={placeCaret} />
  );
  const caretEl = caret && <span className="cmp-caret" style={{ left: caret.x, top: caret.y }} />;
  if (inline) return <div className="cmp cmp-inline cmp-row">{input}{caretEl}{sendBtn}</div>;

  return (
    <>
    <div ref={boxRef} className={"cmp" + (drag ? " dragging" : "") + (h ? " sized" : "") + (movable ? " movable" : "") + (pos ? " floating" : "") + (stuck ? " stuck" : "")}
      style={pos && !stuck ? { left: pos.x, bottom: pos.b, width: pos.w } : null}
      onMouseDown={(e) => { if (e.target === e.currentTarget || e.target.classList.contains("cmp-row")) { e.preventDefault(); ref.current && ref.current.focus(); } }}>
      {!stuck && <div className="cmp-grip" onPointerDown={topEdge} onDoubleClick={resetH} title="drag to resize · double click: auto height" />}
      {movable && <span className="cmp-move" onPointerDown={moveBy} onDoubleClick={dock} title={pos ? "drag to move · double click: back in place" : "drag to move anywhere"} />}
      {pos && !stuck && <>
        <div className="cmp-w" onPointerDown={rightEdge} title="drag for width" />
        <div className="cmp-c tl" onPointerDown={corner(true, true)} />
        <div className="cmp-c tr" onPointerDown={corner(true, false)} />
        <div className="cmp-c bl" onPointerDown={corner(false, true)} />
        <div className="cmp-c br" onPointerDown={corner(false, false)} />
      </>}
      <div className="cmp-row">{stuck && <span className="cmp-prompt">›</span>}{input}{caretEl}{sendBtn}</div>
    </div>
    {snapping && <div className="cmp-snap" style={snapping === "right" ? { left: Math.round(sideLeft()) } : null} />}
    </>
  );
}

/* where the right dock starts: the right panel's left edge, or the middle of the screen */
function sideLeft() {
  const s = document.querySelector(".tp-side");
  return s ? s.getBoundingClientRect().left : innerWidth / 2;
}

/* a box floating in the bottom-right corner from the start */
function FloatComposer({ place, targets }) {
  const [drafts, setDrafts] = useState({});
  const cur = targets[0];
  if (!cur) return null;
  const send = (t) => {
    if (!window.liveSend) { window.toast("not connected"); return; }
    const name = cur.title || cur.name;
    window.liveSend(cur.id, t).then((err) => window.toast(err ? "not sent to «" + name + "»: " + err : "sent to «" + name + "»", err ? 8000 : 2500));
  };
  const def = () => { const w = Math.min(560, Math.max(320, innerWidth * 0.36)); return { x: innerWidth - w - 24, b: 20, w }; };
  return (
    <div className="cmp-float" onKeyDown={(e) => e.stopPropagation()}>
      <Composer place={place} movable floatDefault={def}
        value={drafts[cur.id] || ""} onChange={(v) => setDrafts((d) => ({ ...d, [cur.id]: v }))} onSend={send} />
    </div>
  );
}

window.Composer = Composer;
window.FloatComposer = FloatComposer;
})();
