/* ============================================================
   suparagent — agent card on the board, delete confirmation
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;
const { statusMeta, hasReasoning, fmtAgoLong, Battery, Turns, TokenFlow, Sparkle, ClaudeStatus, ReasoningStream, PRSummary } = window;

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
function AgentCard({ agent, focused, dimmed, onFocus, onOpen, onStatusClick, onDelete, onRename, onDragStart, onDragEnd }) {
  const ref = useRef(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (focused && ref.current) {
      try { ref.current.focus({ preventScroll: true }); } catch (e) { ref.current.focus(); }
    }
  }, [focused]);

  const reason = hasReasoning(agent);

  const cls = ["card", "st-" + statusMeta(agent).key];
  if (agent.pending) cls.push("needs-input");
  if (dimmed) cls.push("dim");
  if (focused) cls.push("focused");
  if (focused) cls.push("open");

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
            : React.createElement("div", { className: "card-name" }, agent.title || agent.name)
        ),
        React.createElement("div", { className: "card-status" },
          React.createElement("button", {
            className: "pill-btn", title: "highlight " + statusMeta(agent).label + " agents",
            onClick: (e) => { e.stopPropagation(); if (onStatusClick) onStatusClick(); },
          }, React.createElement(ClaudeStatus, { agent, noIcon: true })),
          agent.prs && agent.prs.length > 0 && React.createElement(PRSummary, { prs: agent.prs })
        )
      ),

      React.createElement(CardSummary, { agent }),

      agent.live && React.createElement(LiveStats, { agent }),

      focused && React.createElement("div", { className: "reveal" },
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

Object.assign(window, { AgentCard, DeleteModal });
})();
