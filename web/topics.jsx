/* Topics view: nested, Notion-like groups of agents. Arrow keys walk the tree like the vault graph
   (up/down: rows, left/right: fold or step out/in). A docked panel on the right (history + composer)
   follows the cursor on every node: an agent shows itself, a topic its most urgent agent; p shows/hides it.
   Agents opened there stay as tabs on top of it (ctrl+[ / ctrl+] step through them, × or a middle click closes).
   Enter (long press on touch) makes a new sub-topic: inside a topic, or around the agent under the cursor. Drag agents/topics to regroup, ⌘/shift-click several to group them.
   State lives in board.json (topics + topicOf). */
(function () {
const { useState, useEffect, useMemo, useRef } = React;
const RANK = { needs: 0, error: 1, working: 2, thinking: 3, review: 4, done: 5 };
const LABEL = { needs: "needs you", error: "error", working: "working", thinking: "thinking", review: "in review", done: "done" };
const uid = () => "t" + Math.random().toString(36).slice(2, 9);
const SIDE_KEY = "aa.sidePct";
const SHOW_KEY = "aa.sideShown";
const TABS_KEY = "aa.tabs";

const THEMES = ["dark", "light", "beige"];

function ViewSwitch({ view, onSwitch, theme, onTheme }) {
  return (
    <div className="view-switch" onClick={(e) => e.stopPropagation()}>
      <button className={view === "board" ? "on" : ""} onClick={() => onSwitch("board")}>Board</button>
      <button className={view === "topics" ? "on" : ""} onClick={() => onSwitch("topics")}>Topics</button>
      <button className={view === "files" ? "on" : ""} onClick={() => onSwitch("files")}>Files</button>
      {onTheme && <button className="theme-cur" title="theme: click or t for the next one"
        onClick={() => onTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length])}>{theme}</button>}
    </div>
  );
}

/* right panel for a topic: summaries and statuses of its agents on top, their recent chat below, one composer */
function TopicPanel({ topic, list, onPick }) {
  const kind = (a) => window.statusMeta(a).key;
  const sorted = list.slice().sort((a, b) => (RANK[kind(a)] ?? 9) - (RANK[kind(b)] ?? 9) || a.secAgo - b.secAgo);
  const MD = window.MD;
  return (
    <div className="tpp">
      <div className="tpp-top"><b>{topic.title}</b><span>{list.length} {list.length === 1 ? "agent" : "agents"}</span></div>
      <div className="tpp-scroll">
        {!sorted.length && <div className="tpp-none">no agents in this topic</div>}
        <div className="tpp-sum">
          {sorted.map((a) => {
            const m = window.statusMeta(a);
            return (
              <div key={a.id} className="tpp-row" onClick={() => onPick(a.id)}>
                <span className="tpp-line"><span className={"tp-st st-" + m.key}>{m.label}</span>
                  <b>{a.title}</b><span className="tpp-dim">{window.fmtAgo(a.secAgo)}{a.todosTotal ? " · " + a.todosDone + "/" + a.todosTotal + " tasks" : ""}{a.prs && a.prs.length ? " · " + a.prs.slice(0, 2).map((p) => p.id).join(" ") + (a.prs.length > 2 ? " +" + (a.prs.length - 2) : "") : ""}</span></span>
                {a.summary && <span className="tpp-note">{a.summary}</span>}
              </div>
            );
          })}
        </div>
        <div className="tpp-chat">
          {sorted.map((a) => {
            const msgs = (a.chat || []).slice(-3);
            if (!msgs.length) return null;
            return (
              <div key={a.id} className="tpp-blk">
                <div className="tpp-who" onClick={() => onPick(a.id)}>{a.title}</div>
                {msgs.map((m, i) => m.who === "user"
                  ? <div key={i} className="tpp-user">{m.text.length > 400 ? m.text.slice(0, 400) + "…" : m.text}</div>
                  : <div key={i} className="tpp-agent">{MD ? <MD text={m.text.length > 900 ? m.text.slice(0, 900) + "…" : m.text} repo={a.repo} /> : m.text}</div>)}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TopicsView({ agents, now, view, onSwitch, theme, onTheme }) {
  const [topics, setTopics] = useState(window.SEED_TOPICS || []);
  const [of, setOf] = useState(window.SEED_TOPICOF || {});
  const [sel, setSel] = useState(() => new Set());
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [cur, setCur] = useState(null);          // "t:<id>" | "a:<id>"
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(SHOW_KEY) !== "0"; } catch (e) { return true; } });
  /* on a phone the chat doesn't fit beside the list: a tapped agent opens it full screen */
  const [phone, setPhone] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 640px)"), f = () => setPhone(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  const [tabs, setTabs] = useState(() => { try { return JSON.parse(localStorage.getItem(TABS_KEY)) || []; } catch (e) { return []; } });
  const [pct, setPct] = useState(() => { try { return Math.min(75, Math.max(25, parseFloat(localStorage.getItem(SIDE_KEY)) || 42)); } catch (e) { return 42; } });
  const keyRef = useRef(null);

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

  /* freshest first at every level: a topic counts as fresh as its freshest agent, and inside a topic
     its sub-topics and agents are one list by that */
  const ageOf = (t) => subtree(t.id).reduce((m, a) => Math.min(m, a.secAgo), Infinity);
  const fresh = (x, y) => (x.age - y.age) || 0;
  const roots = () => kids("").map((t) => ({ t, age: ageOf(t) })).sort(fresh).map((x) => x.t);
  const items = (tid) => [...kids(tid).map((t) => ({ t, age: ageOf(t) })), ...own(tid).map((a) => ({ a, age: a.secAgo }))].sort(fresh);

  /* visible rows in render order: the cursor walks this list */
  const rows = [];
  const walk = (t, parentKey) => {
    const k = "t:" + t.id;
    rows.push({ key: k, kind: "t", id: t.id, parent: parentKey, collapsed: !!t.collapsed });
    if (!t.collapsed) items(t.id).forEach((x) => x.t ? walk(x.t, k) : rows.push({ key: "a:" + x.a.id, kind: "a", id: x.a.id, parent: k }));
  };
  roots().forEach((t) => walk(t, null));
  ungrouped.forEach((a) => rows.push({ key: "a:" + a.id, kind: "a", id: a.id, parent: null }));

  const busy = (a) => window.statusMeta(a).key === "working";
  /* "2/10": working agents of all, the working count in Claude orange; then the PRs they made */
  const tally = (list) => {
    const w = list.filter(busy).length, seen = {}, prs = [], by = {};
    list.forEach((a) => (a.prs || []).forEach((p) => { if (!seen[p.id]) { seen[p.id] = 1; prs.push(p); by[p.id] = a.title; } }));
    return { w, total: list.length, prs, who: (p) => by[p.id] };
  };
  /* a group: "w/total" by its name, its MRs on the right; an agent: its MRs and age on the right */
  const count = (list, solo) => {
    const r = tally(list), MR = window.MRList;
    const mr = r.prs.length > 0 && MR && <MR prs={r.prs} label={r.prs.length + " mr"} className="tp-mr" who={solo ? null : r.who} />;
    if (solo) return <span className="tp-meta tp-right">{mr}<span title={"last activity " + window.fmtAgoLong(list[0].secAgo) + " ago"}>{window.fmtAgo(list[0].secAgo)}</span></span>;
    return <>
      <span className="tp-meta">{r.total ? <span className="tp-n"><span className={r.w ? "tp-w" : ""}>{r.w}</span>/{r.total}</span> : "empty"}</span>
      <span className="tp-meta tp-right">{mr}</span>
    </>;
  };

  const upd = (id, patch) => commit(topics.map((t) => t.id === id ? { ...t, ...patch } : t), of);
  const addTopic = (parent) => {
    const t = { id: uid(), title: "New topic", parent: parent || "" };
    commit([...topics, t].map((x) => x.id === parent ? { ...x, collapsed: false } : x), of);
    setEditing(t.id); setCur("t:" + t.id);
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
  /* every ungrouped agent with a repo goes into a root topic named after the repo */
  const groupByRepo = () => {
    const t = topics.slice(), o = { ...of };
    ungrouped.forEach((a) => {
      if (!a.repo) return;
      let top = t.find((x) => !x.parent && x.title === a.repo);
      if (!top) { top = { id: uid(), title: a.repo, parent: "" }; t.push(top); }
      o[a.id] = top.id;
    });
    commit(t, o);
  };
  const toggleSel = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const moveTo = (key) => setCur(key);

  /* Enter or a long press: a topic gets a new sub-topic, an agent moves into a new topic next to it */
  const newSub = (key) => {
    const id = key.slice(2);
    if (key[0] === "t") { addTopic(id); return; }
    const parent = byId[of[id]] ? of[id] : "";
    const t = { id: uid(), title: "New topic", parent };
    commit([...topics, t], { ...of, [id]: t.id });
    setEditing(t.id); setCur("t:" + t.id);
  };
  const press = useRef(null);
  const hold = (key) => ({
    onTouchStart: () => { press.current = setTimeout(() => { press.current = "fired"; moveTo(key); newSub(key); if (navigator.vibrate) navigator.vibrate(15); }, 500); },
    onTouchMove: () => { if (press.current !== "fired") clearTimeout(press.current); press.current = null; },
    onTouchEnd: (e) => { if (press.current === "fired") e.preventDefault(); else clearTimeout(press.current); press.current = null; },
    onContextMenu: (e) => e.preventDefault(),
  });

  /* keyboard: same feel as the vault graph */
  keyRef.current = (e) => {
    const t = e.target, tag = (t.tagName || "").toLowerCase();
    if (tag === "textarea" || tag === "input" || t.isContentEditable) {
      if (e.key === "Escape" && t.closest && t.closest(".tp-side")) { e.preventDefault(); t.blur(); }
      return;
    }
    if (window.isStopKey(e) && cur && cur[0] === "a") {
      e.preventDefault();
      window.stopOrRemove(agents.find((a) => a.id === cur.slice(2)), (id) => window.liveBoard && window.liveBoard({ id, hidden: true }));
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || !rows.length) return;
    const i = rows.findIndex((r) => r.key === cur), r = rows[i];
    let next = null;
    if (e.key === "ArrowDown") next = rows[i < 0 ? 0 : Math.min(rows.length - 1, i + 1)];
    else if (e.key === "ArrowUp") next = rows[i < 0 ? rows.length - 1 : Math.max(0, i - 1)];
    else if (e.key === "ArrowLeft" && r) {
      if (r.kind === "t" && !r.collapsed) { upd(r.id, { collapsed: true }); e.preventDefault(); return; }
      next = rows.find((x) => x.key === r.parent);
    } else if (e.key === "ArrowRight" && r && r.kind === "t") {
      if (r.collapsed) { upd(r.id, { collapsed: false }); e.preventDefault(); return; }
      const n = rows[i + 1]; if (n && n.parent === r.key) next = n;
    } else if (e.key === "Enter" && r) {
      e.preventDefault(); newSub(r.key); return;
    } else if (e.key === "p") { e.preventDefault(); setShown((v) => !v); return; }
    else if (e.key === "t" && onTheme) { e.preventDefault(); onTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]); return; }
    else return;
    e.preventDefault();
    if (next) {
      moveTo(next.key);
      const el = document.querySelector('[data-row="' + next.key + '"]');
      if (el) el.scrollIntoView({ block: "nearest" });
    }
  };
  useEffect(() => {
    const h = (e) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /* resizable docked panel: one thin line */
  const startResize = (e) => {
    e.preventDefault();
    const move = (ev) => setPct(Math.min(75, Math.max(25, (window.innerWidth - ev.clientX) / window.innerWidth * 100)));
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); document.body.classList.remove("tp-resizing"); };
    document.body.classList.add("tp-resizing");
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", up);
  };
  useEffect(() => { try { localStorage.setItem(SIDE_KEY, String(Math.round(pct * 10) / 10)); } catch (e) {} }, [pct]);
  useEffect(() => { try { localStorage.setItem(SHOW_KEY, shown ? "1" : "0"); } catch (e) {} }, [shown]);

  /* the panel follows the cursor on every node: an agent shows itself, a topic its most urgent agent */
  const urgent = (list) => list.slice().sort((a, b) => (RANK[window.statusMeta(a).key] ?? 9) - (RANK[window.statusMeta(b).key] ?? 9) || byRecent(a, b))[0];
  const openAgent = !cur ? null
    : cur[0] === "a" ? agents.find((a) => a.id === cur.slice(2))
    : byId[cur.slice(2)] ? urgent(subtree(cur.slice(2))) : null;

  /* tabs: the agents opened in the panel, like browser tabs; ctrl+[ / ctrl+] step through them */
  const tabList = tabs.map((id) => agents.find((a) => a.id === id)).filter(Boolean);
  useEffect(() => {
    if (!openAgent || tabs.includes(openAgent.id)) return;
    setTabs((t) => [...t, openAgent.id].slice(-10));
  }, [openAgent && openAgent.id]);
  useEffect(() => { try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)); } catch (e) {} }, [tabs]);
  const closeTab = (id) => {
    const i = tabList.findIndex((a) => a.id === id), rest = tabList.filter((a) => a.id !== id);
    setTabs(rest.map((a) => a.id));
    if (openAgent && openAgent.id === id) setCur(rest.length ? "a:" + rest[Math.min(i, rest.length - 1)].id : null);
  };
  const tabRef = useRef(null);
  tabRef.current = (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey || (e.code !== "BracketLeft" && e.code !== "BracketRight") || !tabList.length) return;
    e.preventDefault(); e.stopPropagation();
    const i = tabList.findIndex((a) => openAgent && a.id === openAgent.id), d = e.code === "BracketRight" ? 1 : -1;
    const n = tabList[i < 0 ? 0 : (i + d + tabList.length) % tabList.length];
    setCur("a:" + n.id);
    if (!phone) setShown(true);
  };
  useEffect(() => {
    const h = (e) => tabRef.current(e);
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  const agentRow = (a) => {
    const key = "a:" + a.id;
    return (
      <div key={a.id} data-row={key} className={"tp-agent" + (sel.has(a.id) ? " sel" : "") + (cur === key ? " cur" : "")} draggable
        onDragStart={() => setDrag({ kind: "agent", id: a.id })} onDragEnd={() => { setDrag(null); setOver(null); }}
        onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) toggleSel(a.id); else { moveTo(key); if (phone) setPeek(true); } }} {...hold(key)}>
        <span className="tp-title">{busy(a) && <window.CliSpin />}{a.title}</span>
        {count([a], true)}
      </div>
    );
  };

  const topicBlock = (t) => {
    const list = subtree(t.id), key = "t:" + t.id;
    return (
      <div key={t.id} className="tp">
        <div data-row={key} className={"tp-head" + (over === t.id ? " over" : "") + (t.collapsed ? " folded" : "") + (cur === key ? " cur" : "")} draggable
          onClick={() => { moveTo(key); if (editing !== t.id) upd(t.id, { collapsed: !t.collapsed }); }} {...hold(key)}
          onDragStart={(e) => { setDrag({ kind: "topic", id: t.id }); e.stopPropagation(); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}
          onDragOver={(e) => { if (drag && !(drag.kind === "topic" && (drag.id === t.id || isUnder(t.id, drag.id)))) { e.preventDefault(); e.stopPropagation(); setOver(t.id); } }}
          onDragLeave={() => { if (over === t.id) setOver(null); }}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOn(t.id); }}>
          {editing === t.id ? (
            <input className="tp-edit" autoFocus defaultValue={t.title} onClick={(e) => e.stopPropagation()}
              onBlur={(e) => { upd(t.id, { title: e.target.value.trim() || t.title }); setEditing(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") setEditing(null); e.stopPropagation(); }} />
          ) : (
            <span className="tp-name" onDoubleClick={(e) => { e.stopPropagation(); setEditing(t.id); }}>{t.title}</span>
          )}
          {count(list)}
          <span className="tp-acts" onClick={(e) => e.stopPropagation()}>
            <button title="add sub-topic" onClick={() => addTopic(t.id)}>+</button>
            <button className="x" title="delete topic" onClick={() => removeTopic(t)}>×</button>
          </span>
        </div>
        {!t.collapsed && (
          <div className="tp-body"
            onDragOver={(e) => { if (drag && drag.kind === "agent") { e.preventDefault(); e.stopPropagation(); setOver(t.id); } }}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropOn(t.id); }}>
            {items(t.id).map((x) => x.t ? topicBlock(x.t) : agentRow(x.a))}
          </div>
        )}
      </div>
    );
  };

  const listRef = useRef(null);
  const [tzoom, resetTzoom] = window.usePinchZoom(listRef, "aa.topicsZoom");
  const Detail = window.AgentDetail;
  return (
    <div className="topics-wrap">
      <div className="topics" ref={listRef} onClick={() => setSel(new Set())}>
        <window.ZoomBadge zoom={tzoom} onReset={resetTzoom} />
        <div className="topics-in" data-zoom style={{ zoom: tzoom, maxWidth: !phone && !shown ? "min(860px, calc((" + (100 - pct) + "vw - 57px) / " + tzoom + "))" : undefined }} onClick={(e) => e.stopPropagation()}>
          <div className="tp-top">
            <h1>Topics</h1>
            <ViewSwitch view={view} onSwitch={onSwitch} theme={theme} onTheme={onTheme} />
            <button className="tp-add toggle" title="show / hide the agent panel (p)" onClick={() => setShown((v) => !v)}>{shown ? "hide panel" : "show panel"}</button>
            {ungrouped.some((a) => a.repo) && <button className="tp-add" title="put ungrouped agents into topics named after their repo" onClick={groupByRepo}>group by repo</button>}
          </div>
          {roots().map(topicBlock)}
          <div className={"tp ungrouped" + (over === "" ? " over" : "")}
            onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(""); } }}
            onDragLeave={() => { if (over === "") setOver(null); }}
            onDrop={(e) => { e.preventDefault(); dropOn(""); }}>
            <div className="tp-body flat">{ungrouped.map(agentRow)}</div>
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
      {(phone ? peek : shown) && Detail && (
        <>
          {!phone && <div className="tp-grip" onMouseDown={startResize} onDoubleClick={() => setPct(42)} title="drag to resize, double-click to reset" />}
          <div className={"tp-side" + (phone ? " phone" : "")} style={phone ? null : { width: pct + "%" }}>
            {!phone && tabList.length > 0 && <div className="tp-tabs" title="ctrl+[ / ctrl+] to switch">
              {tabList.map((a) => (
                <div key={a.id} className={"tp-tab" + (openAgent && openAgent.id === a.id ? " on" : "")}
                  onClick={() => setCur("a:" + a.id)} onAuxClick={(e) => { if (e.button === 1) closeTab(a.id); }}>
                  {busy(a) && <window.CliSpin />}<span className="tp-tab-t">{a.title}</span>
                  <button className="tp-tab-x" title="close tab" onClick={(e) => { e.stopPropagation(); closeTab(a.id); }}>×</button>
                </div>
              ))}
            </div>}
            {cur && cur[0] === "t" && byId[cur.slice(2)]
              ? <TopicPanel key={cur} topic={byId[cur.slice(2)]} list={subtree(cur.slice(2))} onPick={(id) => moveTo("a:" + id)} />
              : openAgent
              ? React.createElement(Detail, { key: openAgent.id, agentId: openAgent.id, agent: openAgent, docked: true, noComposer: !phone, onClose: () => (phone ? setPeek(false) : setShown(false)) })
              : <div className="tp-empty">{cur ? "no agents here" : "pick a topic or an agent"}</div>}
          </div>
        </>
      )}
      {!phone && window.FloatComposer && <window.FloatComposer place="topics" targets={composeTargets(cur, agents, subtree)} />}
    </div>
  );
}

/* who the floating composer writes to: the agent under the cursor, or a topic's agents, most urgent first */
function composeTargets(cur, agents, subtree) {
  if (!cur) return [];
  if (cur[0] === "a") return agents.filter((a) => a.id === cur.slice(2));
  const kind = (a) => window.statusMeta(a).key;
  return subtree(cur.slice(2)).slice().sort((a, b) => (RANK[kind(a)] ?? 9) - (RANK[kind(b)] ?? 9) || a.secAgo - b.secAgo);
}

window.ViewSwitch = ViewSwitch;
window.THEMES = THEMES;
window.TopicsView = TopicsView;
})();
