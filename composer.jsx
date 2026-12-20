/* ============================================================
   Composer — the one message box: agent page, topic panel, inline decision reply.
   Grows with the text up to its height; the top edge drags the height
   (remembered per place in localStorage), a double click on it goes back to auto.
   FloatComposer — the same box as its own window: drag the bar to move, the right edge for width,
   the top edge for height; place and size kept in localStorage, double click on the bar resets.
   exports: window.Composer, window.FloatComposer
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;

const MIN = 38, AUTO_MAX = 220;

function Composer({ movable, value, onChange, onSend, onEmptyEnter, pendingActive, onOptNav, onOptAccept, autoFocus, registerFocus, inline, place, targets, target, onTarget, note }) {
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

  /* the top edge: drag up to make the box taller, double click for auto height */
  const startDrag = (e) => {
    e.preventDefault();
    const el = ref.current; if (!el) return;
    const y0 = e.clientY, h0 = el.getBoundingClientRect().height;
    const max = Math.max(MIN, window.innerHeight * 0.7);
    let last = h0;
    setDrag(true);
    const move = (ev) => { last = Math.round(Math.min(max, Math.max(MIN, h0 + y0 - ev.clientY))); setH(last); };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(false);
      localStorage.setItem(key, String(last));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resetH = () => { setH(0); localStorage.removeItem(key); };

  /* movable: the dots take the box out of the page to anywhere on screen; double click puts it back */
  const posKey = "aa.cmpPos." + (place || "agent");
  const boxRef = useRef(null);
  const [pos, setPos] = useState(() => { try { return movable && JSON.parse(localStorage.getItem(posKey)); } catch (e) { return null; } });
  const clamp = (p) => {
    const w = Math.min(innerWidth - 16, Math.max(260, p.w));
    return { w, x: Math.min(innerWidth - w - 8, Math.max(8, p.x)), b: Math.min(innerHeight - 60, Math.max(8, p.b)) };
  };
  const startMove = (e, width) => {
    e.preventDefault();
    const r = boxRef.current.getBoundingClientRect();
    const p0 = pos || { x: r.left, b: innerHeight - r.bottom, w: r.width };
    const x0 = e.clientX, y0 = e.clientY;
    let last = p0;
    const move = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      last = clamp(width ? { ...p0, w: p0.w + dx } : { ...p0, x: p0.x + dx, b: p0.b - dy });
      setPos(last);
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      document.body.classList.remove("cmp-moving");
      localStorage.setItem(posKey, JSON.stringify(last));
    };
    document.body.classList.add("cmp-moving");
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const dock = () => { setPos(null); localStorage.removeItem(posKey); };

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
      <div className="cmp-grip" onPointerDown={startDrag} onDoubleClick={resetH} title="drag to resize · double click: auto height" />
      {movable && <span className="cmp-move" onPointerDown={(e) => startMove(e)} onDoubleClick={dock} title={pos ? "drag to move · double click: back in place" : "drag to move anywhere"} />}
      {pos && <div className="cmp-w" onPointerDown={(e) => startMove(e, true)} title="drag for width" />}
      {targets && targets.length > 1 && (
        <label className="cmp-to">
          <select value={target || ""} onChange={(e) => onTarget(e.target.value)}>
            {targets.map((a) => <option key={a.id} value={a.id}>{a.title || a.name}</option>)}
          </select>
        </label>
      )}
      <div className="cmp-row">{input}{sendBtn}</div>
      {note && <div className="cmp-note">{note}</div>}
    </div>
  );
}

function FloatComposer({ place, targets, target, onTarget }) {
  const key = "aa.float." + place;
  const def = () => { const w = Math.min(560, Math.max(320, innerWidth * 0.36)); return { x: innerWidth - w - 24, b: 20, w }; };
  const [box, setBox] = useState(() => { try { return JSON.parse(localStorage.getItem(key)) || def(); } catch (e) { return def(); } });
  const [drafts, setDrafts] = useState({});
  const [note, setNote] = useState("");
  const cur = targets.find((a) => a.id === target) || targets[0];
  useEffect(() => { setNote(""); }, [cur && cur.id]);
  /* pages under the window keep this much room at their bottom (--cmp-float-h) */
  const winRef = useRef(null);
  useEffect(() => {
    const el = winRef.current, root = document.documentElement;
    if (!el) { root.style.removeProperty("--cmp-float-h"); return; }
    const put = () => root.style.setProperty("--cmp-float-h", Math.round(innerHeight - el.getBoundingClientRect().top + 12) + "px");
    put();
    const ro = new ResizeObserver(put); ro.observe(el);
    return () => { ro.disconnect(); root.style.removeProperty("--cmp-float-h"); };
  }, [!!cur, box]);

  const keep = (b) => {
    const w = Math.min(innerWidth - 16, Math.max(260, b.w));
    const nb = { w, x: Math.min(innerWidth - w - 8, Math.max(8, b.x)), b: Math.min(innerHeight - 80, Math.max(8, b.b)) };
    setBox(nb);
    return nb;
  };
  const drag = (e, f) => {
    if (e.target.closest("select")) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY, b0 = box;
    let last = b0;
    const move = (ev) => { last = keep(f(b0, ev.clientX - x0, ev.clientY - y0)); };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      document.body.classList.remove("cmp-moving");
      localStorage.setItem(key, JSON.stringify(last));
    };
    document.body.classList.add("cmp-moving");
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const reset = () => { localStorage.removeItem(key); setBox(def()); };

  if (!cur) return null;
  const send = (t) => {
    if (!window.liveSend) { setNote("not connected"); return; }
    setNote("sending…");
    window.liveSend(cur.id, t).then((err) => setNote(err ? "not sent: " + err : "sent"));
  };
  return (
    <div ref={winRef} className="cmp-float" style={{ left: box.x, bottom: box.b, width: box.w }} onKeyDown={(e) => e.stopPropagation()}>
      <div className="cmp-bar" onPointerDown={(e) => drag(e, (b, dx, dy) => ({ ...b, x: b.x + dx, b: b.b - dy }))} onDoubleClick={reset} title="drag to move · double click: back to the corner">
        <span className="cmp-dots" />
        {targets.length > 1
          ? <select value={cur.id} onChange={(e) => onTarget(e.target.value)}>
              {targets.map((a) => <option key={a.id} value={a.id}>{a.title || a.name}</option>)}
            </select>
          : <b>{cur.title || cur.name}</b>}
      </div>
      <Composer place={place} value={drafts[cur.id] || ""} onChange={(v) => setDrafts((d) => ({ ...d, [cur.id]: v }))} onSend={send} note={note} />
      <div className="cmp-w" onPointerDown={(e) => drag(e, (b, dx) => ({ ...b, w: b.w + dx }))} title="drag for width" />
    </div>
  );
}

window.Composer = Composer;
window.FloatComposer = FloatComposer;
})();
