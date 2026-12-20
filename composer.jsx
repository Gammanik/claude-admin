/* ============================================================
   Composer — the one message box: agent page, topic window, inline decision reply.
   Grows with the text up to its height; the top edge drags the height
   (remembered per place in localStorage), a double click on it goes back to auto.
   movable: the dots (or the header) carry it anywhere on screen; once floating, the right edge
   sets the width and each corner width and height at once; double click on the dots puts it back.
   FloatComposer — a movable box that floats from the start, with the agent it writes to on top.
   exports: window.Composer, window.FloatComposer
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;

const MIN = 38, AUTO_MAX = 220;
const maxH = () => Math.max(MIN, innerHeight * 0.7);

function Composer({ movable, floatDefault, header, onBox, value, onChange, onSend, onEmptyEnter, pendingActive, onOptNav, onOptAccept, autoFocus, registerFocus, inline, place, note }) {
  const ref = useRef(null);
  const key = "aa.composerH." + (place || "agent");
  const [h, setH] = useState(() => +localStorage.getItem(key) || 0);
  const [drag, setDrag] = useState(false);

  const fit = () => {
    const el = ref.current; if (!el) return;
    if (h) { el.style.height = h + "px"; return; }
    el.style.height = "0px";
    el.style.height = Math.min(inline ? 90 : AUTO_MAX, el.scrollHeight) + "px";
  };
  useEffect(fit, [value, h]);
  useEffect(() => { if (autoFocus && ref.current) ref.current.focus(); }, [autoFocus]);
  useEffect(() => { if (registerFocus) registerFocus((mode) => {
    const el = ref.current; if (!el) return;
    el.focus();
    if (mode === "all") { el.select(); return; }
    if (mode === "keep") return;
    const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) {}
  }); }, [registerFocus]);

  const send = () => { const t = value.trim(); if (!t) return; onSend(t); onChange(""); };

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
  const [pos, setPos] = useState(() => {
    if (!movable) return null;
    try { return JSON.parse(localStorage.getItem(posKey)) || (floatDefault ? floatDefault() : null); } catch (e) { return null; }
  });
  useEffect(() => { if (onBox && boxRef.current) onBox(boxRef.current); }, [pos, h, !!note]);

  /* one gesture for every handle: dx/dy of the pointer → new placement and height */
  const gesture = (e, f) => {
    if (e.target.closest("select, button")) return;
    e.preventDefault();
    const r = boxRef.current.getBoundingClientRect();
    const p0 = pos || { x: r.left, b: innerHeight - r.bottom, w: r.width };
    const h0 = ref.current.getBoundingClientRect().height;
    const x0 = e.clientX, y0 = e.clientY;
    let lp = p0, lh = h0;
    setDrag(true);
    document.body.classList.add("cmp-moving");
    const move = (ev) => {
      const n = f(p0, h0, ev.clientX - x0, ev.clientY - y0);
      if (n.h != null) { lh = Math.round(Math.min(maxH(), Math.max(MIN, n.h))); setH(lh); }
      if (n.p) {
        const w = Math.min(innerWidth - 16, Math.max(260, n.p.w));
        const x = n.p.keepRight ? p0.x + p0.w - w : n.p.x;
        lp = { w, x: Math.min(innerWidth - w - 8, Math.max(8, x)), b: Math.min(innerHeight - 60, Math.max(8, n.p.b)) };
        setPos(lp);
      }
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      setDrag(false);
      document.body.classList.remove("cmp-moving");
      if (lh !== h0) localStorage.setItem(key, String(lh));
      if (lp !== p0 || pos) localStorage.setItem(posKey, JSON.stringify(lp));
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const topEdge = (e) => gesture(e, (p, h0, dx, dy) => ({ h: h0 - dy }));
  const moveBy = (e) => gesture(e, (p, h0, dx, dy) => ({ p: { ...p, x: p.x + dx, b: p.b - dy } }));
  const rightEdge = (e) => gesture(e, (p, h0, dx) => ({ p: { ...p, w: p.w + dx } }));
  const corner = (top, left) => (e) => gesture(e, (p, h0, dx, dy) => {
    const nh = Math.min(maxH(), Math.max(MIN, top ? h0 - dy : h0 + dy));
    return { h: nh, p: { x: p.x + dx, w: left ? p.w - dx : p.w + dx, keepRight: left, b: top ? p.b : p.b - (nh - h0) } };
  });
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
      onChange={(e) => onChange(e.target.value)} onKeyDown={onKey} />
  );
  if (inline) return <div className="cmp cmp-inline">{input}{sendBtn}</div>;

  return (
    <div ref={boxRef} className={"cmp" + (drag ? " dragging" : "") + (h ? " sized" : "") + (movable ? " movable" : "") + (pos ? " floating" : "")}
      style={pos ? { left: pos.x, bottom: pos.b, width: pos.w } : null}>
      <div className="cmp-grip" onPointerDown={topEdge} onDoubleClick={resetH} title="drag to resize · double click: auto height" />
      {movable && <span className="cmp-move" onPointerDown={moveBy} onDoubleClick={dock} title={pos ? "drag to move · double click: back in place" : "drag to move anywhere"} />}
      {pos && <>
        <div className="cmp-w" onPointerDown={rightEdge} title="drag for width" />
        <div className="cmp-c tl" onPointerDown={corner(true, true)} />
        <div className="cmp-c tr" onPointerDown={corner(true, false)} />
        <div className="cmp-c bl" onPointerDown={corner(false, true)} />
        <div className="cmp-c br" onPointerDown={corner(false, false)} />
      </>}
      {header && <div className="cmp-bar" onPointerDown={moveBy} onDoubleClick={dock} title="drag to move · double click: back in place">{header}</div>}
      <div className="cmp-row">{input}{sendBtn}</div>
      {note && <div className="cmp-note">{note}</div>}
    </div>
  );
}

/* a floating box in the bottom-right corner; pages under it keep room at their bottom (--cmp-float-h) */
function FloatComposer({ place, targets, target, onTarget }) {
  const [drafts, setDrafts] = useState({});
  const [note, setNote] = useState("");
  const cur = targets.find((a) => a.id === target) || targets[0];
  useEffect(() => { setNote(""); }, [cur && cur.id]);
  const ro = useRef(null);
  const root = document.documentElement;
  const onBox = (el) => {
    const put = () => root.style.setProperty("--cmp-float-h", Math.round(innerHeight - el.getBoundingClientRect().top + 12) + "px");
    put();
    if (ro.current) ro.current.disconnect();
    ro.current = new ResizeObserver(put); ro.current.observe(el);
  };
  useEffect(() => () => { if (ro.current) ro.current.disconnect(); root.style.removeProperty("--cmp-float-h"); }, [!!cur]);

  if (!cur) return null;
  const send = (t) => {
    if (!window.liveSend) { setNote("not connected"); return; }
    setNote("sending…");
    window.liveSend(cur.id, t).then((err) => setNote(err ? "not sent: " + err : "sent"));
  };
  const def = () => { const w = Math.min(560, Math.max(320, innerWidth * 0.36)); return { x: innerWidth - w - 24, b: 20, w }; };
  const header = targets.length > 1
    ? <select value={cur.id} onChange={(e) => onTarget(e.target.value)}>
        {targets.map((a) => <option key={a.id} value={a.id}>{a.title || a.name}</option>)}
      </select>
    : <b>{cur.title || cur.name}</b>;
  return (
    <div className="cmp-float" onKeyDown={(e) => e.stopPropagation()}>
      <Composer place={place} movable floatDefault={def} header={header} onBox={onBox}
        value={drafts[cur.id] || ""} onChange={(v) => setDrafts((d) => ({ ...d, [cur.id]: v }))} onSend={send} note={note} />
    </div>
  );
}

window.Composer = Composer;
window.FloatComposer = FloatComposer;
})();
