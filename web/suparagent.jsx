/* ============================================================
   agents-admin — suparagent
   An autonomous guard sitting above every sub-agent. It intercepts
   their tool-use approval prompts and clears the safe/boring ones
   (cd, ls, git status/diff/log, rg, cat, tests) on their behalf,
   and escalates only the risky ones (push, delete, installs, prod,
   migrations) to you. Its job is to SHRINK your decision queue —
   so it shows its guard activity + policy, not a copy of that queue.

   Per-agent opt-in: each sub-agent card has a shield toggle that
   says "ok for suparagent to auto-approve for me".
   exposes: window.Suparagent
   ============================================================ */
(function () {
const { useState, useEffect, useRef, useMemo } = React;

const nm = (a) => a.title || a.name;

/* --- command generators, grounded in each agent's repo/branch --- */
const SAFE = [
  (a) => "cd " + (a.repo || "repo"),
  (a) => "ls -la",
  () => "git status",
  () => "git diff --stat",
  () => "git log --oneline -8",
  (a) => "git branch --show-current",
  () => "git fetch origin",
  (a) => "rg \"" + pickTerm(a) + "\" src/",
  () => "cat package.json",
  () => "pwd",
  (a) => "head -40 " + (a.repo ? a.repo.split("-").pop() : "src") + "/README.md",
  (a) => "pnpm test --filter " + (a.repo || "core") + " --silent",
];
const RISKY = [
  (a) => "git push origin " + (a.branch || "main"),
  () => "git push origin main --force",
  () => "rm -rf node_modules",
  (a) => "pnpm add " + pickPkg(a),
  () => "terraform apply",
  () => "kubectl apply -f prod/",
  () => "pnpm db:migrate --env prod",
];
function pickTerm(a) {
  const hay = (a.name + " " + a.summary).toLowerCase();
  if (/zakat/.test(hay)) return "nisab";
  if (/otp|throttle/.test(hay)) return "resend";
  if (/prayer/.test(hay)) return "timezone";
  if (/payroll|allowance/.test(hay)) return "payout";
  if (/currency|wallet/.test(hay)) return "ledger";
  return "handler";
}
function pickPkg(a) {
  const hay = (a.name + " " + a.repo).toLowerCase();
  if (/mobile|ui|banner/.test(hay)) return "react-native-reanimated";
  if (/infra|gateway|bridge/.test(hay)) return "@hashicorp/terraform-cdk";
  return "zod@next";
}
const RISK_REASON = {
  "git push": "writes to a shared branch",
  "--force": "force-push rewrites history",
  "rm -rf": "destructive delete",
  "pnpm add": "adds a dependency",
  terraform: "touches infrastructure",
  kubectl: "deploys to prod",
  migrate: "runs a prod migration",
};
function reasonFor(cmd) {
  for (const k in RISK_REASON) if (cmd.includes(k)) return RISK_REASON[k];
  return "needs your call";
}
let _evid = 0;
function makeEvent(a, kind) {
  const gen = (kind === "cleared" ? SAFE : RISKY);
  const cmd = gen[Math.floor(Math.random() * gen.length)](a);
  return { id: ++_evid, agent: a, cmd, kind, t: Date.now(), reason: kind === "escalated" ? reasonFor(cmd) : null };
}

function ago(now, t) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m";
  return Math.floor(s / 3600) + "h";
}
function ShieldIcon({ size }) {
  size = size || 15;
  return React.createElement("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" },
    React.createElement("path", { d: "M12 3l8 3v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6l8-3z" }),
    React.createElement("path", { d: "M9 12l2 2 4-4" }),
  );
}

function Suparagent({ agents, now, onOpen }) {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem("aa.supa.open") === "1"; } catch (e) { return false; } });
  const [active, setActive] = useState(() => { try { return localStorage.getItem("aa.supa.active") !== "0"; } catch (e) { return true; } });
  useEffect(() => { try { localStorage.setItem("aa.supa.open", open ? "1" : "0"); } catch (e) {} }, [open]);
  useEffect(() => { try { localStorage.setItem("aa.supa.active", active ? "1" : "0"); } catch (e) {} }, [active]);

  const [feed, setFeed] = useState([]);
  const [cleared, setCleared] = useState(214);
  const [escalated, setEscalated] = useState(0);

  /* who has delegated auto-approve to the guard, and who's live */
  const delegated = useMemo(() => agents.filter((a) => a.autoApprove !== false), [agents]);
  const eligible = useMemo(
    () => delegated.filter((a) => a.status === "working" || a.status === "error"),
    [delegated]
  );
  const totalCount = agents.length;

  /* keep a live ref so the interval always sees the current eligible set */
  const eligRef = useRef(eligible);
  eligRef.current = eligible;

  /* the guard at work: clear safe commands on a quick cadence, rarely escalate */
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const pool = eligRef.current;
      if (pool.length) {
        const a = pool[Math.floor(Math.random() * pool.length)];
        const escalate = Math.random() < 0.12;
        const ev = makeEvent(a, escalate ? "escalated" : "cleared");
        setFeed((f) => [ev, ...f].slice(0, 40));
        if (escalate) setEscalated((n) => n + 1); else setCleared((n) => n + 1);
      }
      timer = setTimeout(tick, 2200 + Math.random() * 2600);
    };
    let timer = setTimeout(tick, 900);
    return () => { alive = false; clearTimeout(timer); };
  }, [active]);

  /* seed a little history so the log isn't empty on first open */
  useEffect(() => {
    if (feed.length || !delegated.length) return;
    const seed = [];
    const base = delegated.filter((a) => a.status === "working");
    const src = base.length ? base : delegated;
    for (let i = 0; i < 5 && src.length; i++) {
      const a = src[i % src.length];
      const ev = makeEvent(a, "cleared");
      ev.t = Date.now() - (i + 1) * 4200;
      seed.push(ev);
    }
    setFeed(seed);
  }, [delegated.length]);

  return (
    React.createElement("div", { className: "supa" + (open ? " open" : ""), onClick: (e) => e.stopPropagation() },

      /* ---------------- collapsed bar — quiet, no streaming ---------------- */
      !open && React.createElement("button", {
        className: "supa-bar" + (active ? "" : " paused"),
        title: "suparagent · autonomous approvals",
        onClick: () => setOpen(true),
      },
        React.createElement("span", { className: "supa-mark" + (active ? " on" : "") }, React.createElement(ShieldIcon, { size: 16 })),
        React.createElement("span", { className: "supa-bar-name" }, "suparagent"),
        React.createElement("span", { className: "supa-state" + (active ? " on" : " off") }, active ? "guarding" : "paused"),
      ),

      /* ---------------- expanded console ---------------- */
      open && React.createElement("div", { className: "supa-panel" },

        React.createElement("div", { className: "supa-head" },
          React.createElement("span", { className: "supa-mark lg" + (active ? " on" : "") }, React.createElement(ShieldIcon, { size: 18 })),
          React.createElement("div", { className: "supa-title" },
            React.createElement("span", { className: "supa-name" }, "suparagent"),
            React.createElement("span", { className: "supa-role" }, "autonomous approvals"),
          ),
          React.createElement("span", { className: "supa-spacer" }),
          React.createElement("button", {
            className: "supa-switch" + (active ? " on" : ""),
            title: active ? "pause the guard" : "resume the guard",
            onClick: () => setActive((v) => !v),
          },
            React.createElement("span", { className: "supa-switch-knob" }),
            React.createElement("span", { className: "supa-switch-lbl" }, active ? "guarding" : "paused"),
          ),
          React.createElement("button", { className: "supa-x", title: "collapse", onClick: () => setOpen(false) }, "\u00d7"),
        ),

        /* stats strip */
        React.createElement("div", { className: "supa-stats" },
          React.createElement("div", { className: "supa-stat" },
            React.createElement("span", { className: "supa-num" }, cleared.toLocaleString()),
            React.createElement("span", { className: "supa-lbl" }, "auto-cleared"),
          ),
          React.createElement("div", { className: "supa-stat" },
            React.createElement("span", { className: "supa-num warn" }, escalated),
            React.createElement("span", { className: "supa-lbl" }, "sent to you"),
          ),
          React.createElement("div", { className: "supa-stat" },
            React.createElement("span", { className: "supa-num" }, delegated.length, React.createElement("span", { className: "supa-num-sub" }, "/" + totalCount)),
            React.createElement("span", { className: "supa-lbl" }, "delegated"),
          ),
        ),

        /* live guard log */
        React.createElement("div", { className: "supa-log-h" },
          React.createElement("span", null, "guard log"),
          active && React.createElement("span", { className: "supa-live" }, React.createElement("span", { className: "supa-live-dot" }), "live"),
        ),
        React.createElement("div", { className: "supa-log" },
          !active
            ? React.createElement("div", { className: "supa-log-paused" }, "paused \u2014 every sub-agent command is waiting for you")
            : feed.length
              ? feed.map((ev) => React.createElement("button", {
                  key: ev.id, className: "supa-ev " + ev.kind,
                  onClick: () => onOpen && onOpen(ev.agent.id), title: "open " + nm(ev.agent),
                },
                  React.createElement("span", { className: "supa-ev-glyph" }, ev.kind === "cleared" ? "\u2713" : "\u2191"),
                  React.createElement("code", { className: "supa-ev-cmd" }, ev.cmd),
                  React.createElement("span", { className: "supa-ev-meta" },
                    ev.kind === "escalated" && React.createElement("span", { className: "supa-ev-why" }, ev.reason),
                    React.createElement("span", { className: "supa-ev-av", style: { background: ev.agent.av } }),
                    React.createElement("span", { className: "supa-ev-agent" }, nm(ev.agent)),
                    React.createElement("span", { className: "supa-ev-t" }, ago(now, ev.t)),
                  ),
                ))
              : React.createElement("div", { className: "supa-empty" }, "no live sub-agents to guard right now"),
        ),
      ),
    )
  );
}

window.Suparagent = Suparagent;
})();
