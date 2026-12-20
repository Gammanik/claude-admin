/* Topics view: nested, Notion-like groups of agents. Drag an agent onto a topic, drag a topic onto another to nest it,
   tick several agents and group them into a new topic. State lives in board.json (topics + topicOf). */
(function () {
const { useState, useEffect, useMemo } = React;
const RANK = { needs: 0, error: 1, working: 2, thinking: 3, review: 4, done: 5 };
const LABEL = { needs: "needs you", error: "error", working: "working", thinking: "thinking", review: "in review", done: "done" };
const uid = () => "t" + Math.random().toString(36).slice(2, 9);

function TopicsView({ agents, now, onOpen }) {
  const [topics, setTopics] = useState(window.SEED_TOPICS || []);
  const [of, setOf] = useState(window.SEED_TOPICOF || {});
  const [sel, setSel] = useState(() => new Set());
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");

  useEffect(() => window.liveSubscribe
    ? window.liveSubscribe((_, d) => { if (d && d.topics) { setTopics(d.topics); setOf(d.topicOf || {}); } })
    : undefined, []);

  const commit = (t, o) => { setTopics(t); setOf(o); if (window.liveTopics) window.liveTopics(t, o); };
  const byId = useMemo(() => Object.fromEntries(topics.map((t) => [t.id, t])), [topics]);
  const kids = (pid) => topics.filter((t) => (t.parent || "") === (pid || ""));
  const byRecent = (a, b) => a.secAgo - b.secAgo;
  const own = (tid) => agents.filter((a) => of[a.id] === tid && byId[tid]).sort(byRecent);
  const ungrouped = agents.filter((a) => !of[a.id] || !byId[of[a.id]]).sort(byRecent);
  const subtree = (tid) => { const out = own(tid).slice(); kids(tid).forEach((k) => out.push(...subtree(k.id))); return out; };
  const isUnder = (tid, anc) => { let p = byId[tid] && byId[tid].parent; while (p) { if (p === anc) return true; p = byId[p] && byId[p].parent; } return false; };

  const rollup = (list) => {
    const n = {};
    list.forEach((a) => { const k = window.statusMeta(a).key; n[k] = (n[k] || 0) + 1; });
    const key = Object.keys(n).sort((x, y) => RANK[x] - RANK[y])[0] || "done";
    return { key, n, total: list.length };
  };

  const upd = (id, patch) => commit(topics.map((t) => t.id === id ? { ...t, ...patch } : t), of);
  const addTopic = (parent) => {
    const t = { id: uid(), title: "New topic", parent: parent || "" };
    commit([...topics, t].map((x) => x.id === parent ? { ...x, collapsed: false } : x), of);
    setEditing(t.id);
  };
  const removeTopic = (t) => {
    const hasStuff = kids(t.id).length || own(t.id).length;
    if (hasStuff && !window.confirm('Delete topic "' + t.title + '"? Its agents become ungrouped, sub-topics move up.')) return;
    const o = { ...of };
    Object.keys(o).forEach((k) => { if (o[k] === t.id) delete o[k]; });
    commit(topics.filter((x) => x.id !== t.id).map((x) => x.parent === t.id ? { ...x, parent: t.parent || "" } : x), o);
  };
  const dropOn = (tid) => {
    if (!drag) return;
    if (drag.kind === "agent") {
      const ids = sel.has(drag.id) ? [...sel] : [drag.id];
      const o = { ...of };
      ids.forEach((id) => { if (tid) o[id] = tid; else delete o[id]; });
      commit(topics, o);
      setSel(new Set());
    } else if (drag.id !== tid && !isUnder(tid, drag.id)) {
      const moved = byId[drag.id];
      commit([...topics.filter((t) => t.id !== drag.id), { ...moved, parent: tid || "" }]
        .map((t) => t.id === tid ? { ...t, collapsed: false } : t), of);
    }
    setDrag(null); setOver(null);
  };
  const groupSelected = () => {
    const t = { id: uid(), title: name.trim() || "New topic", parent: "" };
    const o = { ...of };
    sel.forEach((id) => { o[id] = t.id; });
    commit([...topics, t], o);
    setSel(new Set()); setName("");
  };
  const toggleSel = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const agentRow = (a) => {
    const m = window.statusMeta(a);
    return (
      <div key={a.id} className={"tp-agent" + (sel.has(a.id) ? " sel" : "")} draggable
        onDragStart={() => setDrag({ kind: "agent", id: a.id })} onDragEnd={() => { setDrag(null); setOver(null); }}
        onClick={() => onOpen(a.id)}>
        <input type="checkbox" checked={sel.has(a.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggleSel(a.id)} />
        <span className={"tp-dot st-" + m.key} title={m.label} />
        <span className="tp-title">{a.title}</span>
        <span className="tp-sub">{a.repo}{a.branch ? " · " + a.branch : ""}</span>
        <span className="tp-meta">{m.label} · {window.fmtAgo(a.secAgo)}{a.cost > 0 ? " · $" + a.cost.toFixed(2) : ""}</span>
      </div>
    );
  };

  const topicBlock = (t) => {
    const list = subtree(t.id), r = rollup(list);
    const children = kids(t.id), mine = own(t.id);
    const bits = Object.keys(r.n).sort((x, y) => RANK[x] - RANK[y]).map((k) => r.n[k] + " " + LABEL[k]).join(" · ");
    return (
      <div key={t.id} className="tp">
        <div className={"tp-head" + (over === t.id ? " over" : "")} draggable
          onDragStart={(e) => { setDrag({ kind: "topic", id: t.id }); e.stopPropagation(); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}
          onDragOver={(e) => { if (drag && !(drag.kind === "topic" && (drag.id === t.id || isUnder(t.id, drag.id)))) { e.preventDefault(); e.stopPropagation(); setOver(t.id); } }}
          onDragLeave={() => { if (over === t.id) setOver(null); }}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOn(t.id); }}>
          <button className="tp-chev" onClick={() => upd(t.id, { collapsed: !t.collapsed })}>{t.collapsed ? "▸" : "▾"}</button>
          <span className={"tp-dot st-" + r.key} />
          {editing === t.id ? (
            <input className="tp-edit" autoFocus defaultValue={t.title}
              onBlur={(e) => { upd(t.id, { title: e.target.value.trim() || t.title }); setEditing(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") setEditing(null); e.stopPropagation(); }} />
          ) : (
            <span className="tp-name" onDoubleClick={() => setEditing(t.id)}>{t.title}</span>
          )}
          <span className="tp-meta">{r.total ? r.total + (r.total === 1 ? " agent" : " agents") + (bits ? " · " + bits : "") : "empty"}</span>
          <span className="tp-acts">
            <button title="add sub-topic" onClick={() => addTopic(t.id)}>+</button>
            <button title="rename" onClick={() => setEditing(t.id)}>✎</button>
            <button className="x" title="delete topic" onClick={() => removeTopic(t)}>×</button>
          </span>
        </div>
        {!t.collapsed && (
          <div className="tp-body"
            onDragOver={(e) => { if (drag && drag.kind === "agent") { e.preventDefault(); e.stopPropagation(); setOver(t.id); } }}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOn(t.id); }}>
            {children.map(topicBlock)}
            {mine.map(agentRow)}
            {!children.length && !mine.length && <div className="tp-empty">drop agents here</div>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="topics" onClick={() => setSel(new Set())}>
      <div className="topics-in" onClick={(e) => e.stopPropagation()}>
        <div className="tp-top">
          <h1>Topics</h1>
          <span className="tp-hint">drag agents into topics, drag topics into topics, tick several to group them</span>
          <span className="foot-spacer" />
          <button className="tp-add" onClick={() => addTopic("")}>+ topic</button>
        </div>
        {kids("").map(topicBlock)}
        <div className={"tp ungrouped" + (over === "" ? " over" : "")}
          onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(""); } }}
          onDragLeave={() => { if (over === "") setOver(null); }}
          onDrop={(e) => { e.preventDefault(); dropOn(""); }}>
          <div className="tp-head static"><span className="tp-dot st-done" /><span className="tp-name">Ungrouped</span>
            <span className="tp-meta">{ungrouped.length}</span></div>
          <div className="tp-body flat">{ungrouped.map(agentRow)}
            {!ungrouped.length && <div className="tp-empty">every agent is in a topic</div>}</div>
        </div>
      </div>
      {sel.size > 0 && (
        <div className="tp-bar" onClick={(e) => e.stopPropagation()}>
          <b>{sel.size}</b> selected
          <input placeholder="topic name" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") groupSelected(); e.stopPropagation(); }} />
          <button className="go" onClick={groupSelected}>Group into topic</button>
          <button onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}
    </div>
  );
}

window.TopicsView = TopicsView;
})();
