/* ============================================================
   Composer — the one message box: agent page, topic panel, inline decision reply.
   Grows with the text up to its height; the top edge drags the height
   (remembered per place in localStorage), a double click on it goes back to auto.
   exports: window.Composer
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;

const MIN = 38, AUTO_MAX = 220;

function Composer({ value, onChange, onSend, onEmptyEnter, pendingActive, onOptNav, onOptAccept, autoFocus, registerFocus, inline, place, targets, target, onTarget, note }) {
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
    <div className={"cmp" + (drag ? " dragging" : "") + (h ? " sized" : "")}>
      <div className="cmp-grip" onPointerDown={startDrag} onDoubleClick={resetH} title="drag to resize · double click: auto height" />
      {targets && targets.length > 1 && (
        <label className="cmp-to">
          <span>to</span>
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

window.Composer = Composer;
})();
