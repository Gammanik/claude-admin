/* ============================================================
   agents-admin — fullscreen chat (confirmations / choices live here)
   exports: window.FullscreenChat
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;
const GitIcon = window.GitIcon;
const ReasoningStream = window.ReasoningStream;
const Avatar = window.Avatar;
const Battery = window.Battery;
const statusMeta = window.statusMeta;
const hasReasoning = window.hasReasoning;
const fmtAgo = window.fmtAgo;

function FullscreenChat({ agent, now, onSend, onChoice, onDelete, onClose }) {
  const [val, setVal] = useState("");
  const logRef = useRef(null);
  const taRef = useRef(null);

  useEffect(() => { if (taRef.current) taRef.current.focus(); }, [agent.id]);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [agent.chat.length, agent.id]);

  const send = () => {
    const t = val.trim();
    if (!t) return;
    onSend(t);
    setVal("");
    if (taRef.current) taRef.current.style.height = "20px";
  };
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    else if (e.key === "Escape") { e.preventDefault(); onClose(); }
  };
  const grow = (e) => {
    setVal(e.target.value);
    e.target.style.height = "20px";
    e.target.style.height = Math.min(160, e.target.scrollHeight) + "px";
  };

  const elapsed = (now - agent.since) / 1000;
  const meta = statusMeta(agent);
  const reason = hasReasoning(agent);

  return (
    React.createElement("div", { className: "fs-scrim", onClick: onClose },
      React.createElement("div", { className: "fs", onClick: (e) => e.stopPropagation() },
        /* ---- header ---- */
        React.createElement("div", { className: "fs-head" },
          React.createElement(Avatar, { agent, lg: true }),
          React.createElement("div", { className: "fs-id" },
            React.createElement("div", { className: "fs-name" }, agent.name,
              React.createElement("span", { className: "stat-pill st-" + meta.key },
                React.createElement("span", { className: "g" }), meta.label
              )
            ),
            React.createElement("div", { className: "fs-branch" },
              React.createElement("span", { className: "repo" }, agent.repo),
              React.createElement("span", { className: "sep" }, "/"),
              React.createElement(GitIcon),
              React.createElement("span", { className: "br" }, agent.branch),
              React.createElement("span", { className: "sep" }, "·"),
              React.createElement("span", null, agent.turns + " turns"),
              React.createElement("span", { className: "sep" }, "·"),
              React.createElement("span", null, fmtAgo(elapsed) + " in " + agent.col)
            )
          ),
          React.createElement(Battery, { ctx: agent.ctx }),
          React.createElement("button", { className: "fs-trash", title: "delete agent", onClick: () => { if (onDelete) onDelete(); } },
            React.createElement(window.TrashIcon)
          ),
          React.createElement("button", { className: "fs-close", onClick: onClose }, "esc ✕")
        ),

        /* ---- live reasoning rail (working / thinking / error) ---- */
        reason && agent.reasoning && React.createElement("div", { className: "fs-reasoning" },
          React.createElement("div", { className: "stream-label" }, React.createElement("span", { className: "live" }, meta.key === "thinking" ? "thinking" : "live reasoning")),
          React.createElement(ReasoningStream, { lines: agent.reasoning, agentId: agent.id })
        ),

        /* ---- conversation ---- */
        React.createElement("div", { className: "fs-log", ref: logRef },
          agent.chat.map((m, i) =>
            m.who === "note"
              ? React.createElement("div", { key: i, className: "msg note" }, m.text)
              : React.createElement("div", { key: i, className: "msg " + m.who },
                  React.createElement("span", { className: "who" }, m.who === "user" ? "you" : agent.name),
                  React.createElement("div", { className: "body" }, m.text)
                )
          ),

          /* ---- pending confirmation / choice ---- */
          agent.pending && React.createElement("div", { className: "pending" },
            React.createElement("div", { className: "pending-q" },
              React.createElement("span", { className: "pending-tag" + (agent.pending.kind === "approve" ? " approve" : "") }, agent.pending.kind === "approve" ? "approve" : agent.pending.kind === "confirm" ? "confirm" : "decide"),
              agent.pending.question
            ),
            agent.pending.command && React.createElement("div", { className: "pending-cmd" }, agent.pending.command),
            React.createElement("div", { className: "pending-opts" },
              agent.pending.options.map((opt, i) =>
                React.createElement("button", {
                  key: i,
                  className: "pending-opt" + (opt.danger ? " danger" : "") + (opt.primary ? " primary" : ""),
                  onClick: () => onChoice(opt),
                },
                  React.createElement("span", { className: "kbd" }, i + 1),
                  opt.label
                )
              )
            )
          )
        ),

        /* ---- input ---- */
        React.createElement("div", { className: "fs-input" },
          React.createElement("span", { className: "chat-prompt" }, agent.name, React.createElement("span", { className: "at" }, "@~ $")),
          React.createElement("textarea", { ref: taRef, value: val, rows: 1, placeholder: "message " + agent.name + "…", onChange: grow, onKeyDown: onKey }),
          React.createElement("button", { className: "fs-send", onClick: send }, "send ⏎")
        )
      )
    )
  );
}

window.FullscreenChat = FullscreenChat;
})();
