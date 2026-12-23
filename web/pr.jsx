/* ============================================================
   suparagent — pull requests: chips, lists, hover preview, and
   markdown whose #NN references open that preview
   ============================================================ */
(function () {
const { useState, useEffect, useRef } = React;
const fmtAgo = window.fmtAgo;

const PR_STATUS = {
  merged:  { label: "merged",  cls: "pr-merged" },   // purple
  ready:   { label: "ready",   cls: "pr-ready" },     // green
  open:    { label: "open",    cls: "pr-open" },       // blue
  changes: { label: "changes", cls: "pr-changes" },    // amber
  draft:   { label: "draft",   cls: "pr-draft" },      // gray
  closed:  { label: "closed",  cls: "pr-closed" },     // gray
};
const CHECK_GLYPH = { passing: "✓", failing: "✗", pending: "•" };
const prUrl = (pr) => pr.url || "https://github.com/" + pr.repo + "/pull/" + pr.num;
function prRepoPath(pr) { const m = /github\.com\/([^/]+\/[^/]+)/.exec(pr.url || ""); return m ? m[1] : pr.repo; }
const prAge = (pr) => pr.updatedSec < 60 ? "just now" : fmtAgo(pr.updatedSec) + " ago";
function prTitle(pr) { return pr.title && pr.title !== "#" + pr.num ? pr.title : ""; }

/* where a popup of width W goes: under its anchor, or above it when less than `room` px are left below */
function popStyle(pos, W, room) {
  const left = Math.max(12, Math.min(pos.left, window.innerWidth - W - 12));
  const s = { position: "fixed", left: left + "px", width: W + "px" };
  if (pos.top > window.innerHeight - room) s.bottom = (window.innerHeight - pos.anchorTop + 7) + "px"; else s.top = pos.top + "px";
  return s;
}

/* hover-card controller: keeps the popup alive while the cursor crosses the gap
   between the chip and the portal'd card, and lets a click PIN it open so you
   can move into it and interact. Esc / outside-click dismisses a pinned card. */
function useHoverPop() {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const [pinned, setPinned] = useState(false);
  const timer = useRef(null);
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  const place = () => { const el = ref.current; if (!el) return; const r = el.getBoundingClientRect(); setPos({ left: r.left, top: r.bottom + 7, anchorTop: r.top }); };
  const open = () => { clearTimeout(timer.current); place(); };
  const cancelClose = () => clearTimeout(timer.current);
  const scheduleClose = () => { if (pinnedRef.current) return; clearTimeout(timer.current); timer.current = setTimeout(() => setPos(null), 180); };
  const pin = () => { clearTimeout(timer.current); place(); setPinned(true); };
  const close = () => { clearTimeout(timer.current); setPinned(false); setPos(null); };
  const toggle = () => { if (pinnedRef.current) close(); else pin(); };
  useEffect(() => {
    if (!pinned) return;
    const onDoc = () => close();
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const id = setTimeout(() => { document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey); }, 0);
    return () => { clearTimeout(id); document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [pinned]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { ref, pos, pinned, open, cancelClose, scheduleClose, pin, close, toggle };
}

function PRPreview({ pr, pos, pinned, onEnter, onLeave }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open;
  return (
    React.createElement("div", {
      className: "pr-pop" + (pinned ? " pinned" : ""), style: popStyle(pos, 344, 215),
      onMouseEnter: onEnter, onMouseLeave: onLeave,
      onMouseDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(),
    },
      React.createElement("div", { className: "pr-pop-top" },
        React.createElement("span", { className: "pr-state " + st.cls }, React.createElement("span", { className: "pr-state-dot" }), st.label),
        React.createElement("span", { className: "pr-pop-repo" }, prRepoPath(pr)),
        pr.env && React.createElement("span", { className: "pr-env" }, pr.env)
      ),
      React.createElement("div", { className: "pr-pop-title" }, prTitle(pr), " ", React.createElement("span", { className: "pr-pop-hash" }, "#" + pr.num)),
      pr.base && React.createElement("div", { className: "pr-pop-branch" },
        "merge into ", React.createElement("code", null, pr.base),
        pr.stacked ? React.createElement("span", { className: "pr-stacked" }, " · stacked " + pr.stacked) : null
      ),
      pr.additions != null && React.createElement("div", { className: "pr-pop-stats" },
        React.createElement("span", { className: "pr-add" }, "+" + pr.additions),
        React.createElement("span", { className: "pr-del" }, "−" + pr.deletions),
        React.createElement("span", { className: "pr-files" }, pr.files + " files · " + pr.commits + " commits")
      ),
      (pr.checks || pr.updatedSec != null) && React.createElement("div", { className: "pr-pop-foot" },
        pr.checks && React.createElement("span", { className: "pr-check pr-check-" + pr.checks }, (CHECK_GLYPH[pr.checks] || "•") + " " + pr.checks + " checks"),
        pr.reviewers && (pr.reviewers.length
          ? React.createElement("span", { className: "pr-rev" }, pr.reviewers.join(", "))
          : React.createElement("span", { className: "pr-rev dim" }, "no reviewers")),
        pr.updatedSec != null && React.createElement("span", { className: "pr-upd" }, prAge(pr))
      ),
      React.createElement("a", {
        className: "pr-pop-open", href: prUrl(pr), target: "_blank", rel: "noopener noreferrer",
        onClick: (e) => e.stopPropagation(),
      }, "Open on GitHub", React.createElement("span", { className: "pr-pop-arrow" }, "↗"))
    )
  );
}

function prHead(pr) {
  const mm = /^(.*?)(#\d+)$/.exec(pr.id);
  return { head: (mm ? mm[1] : pr.repo + " ").replace(/[-\s]+$/, ""), num: mm ? mm[2] : ("#" + pr.num) };
}

/* one PR as a GitHub link; `bare` omits the repo label (used inside a repo group) */
function PRNum({ pr, big, bare }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open;
  const { head, num } = prHead(pr);
  const hp = useHoverPop();
  return (
    React.createElement("a", {
      ref: hp.ref, className: "pr-chip " + st.cls + (big ? " big" : "") + (bare ? " bare" : "") + (hp.pinned ? " pinned" : ""),
      href: prUrl(pr),
      title: "Show " + pr.id,
      onClick: (e) => { e.stopPropagation(); e.preventDefault(); hp.toggle(); },
      onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose, onFocus: hp.open, onBlur: hp.scheduleClose,
    },
      !bare && React.createElement("span", { className: "pr-label" }, head),
      React.createElement("span", { className: "pr-num" }, num),
      pr.env && React.createElement("span", { className: "pr-env" }, pr.env),
      hp.pos && ReactDOM.createPortal(
        React.createElement(PRPreview, { pr, pos: hp.pos, pinned: hp.pinned, onEnter: hp.cancelClose, onLeave: hp.scheduleClose }),
        document.body)
    )
  );
}

function PRSummary({ prs }) {
  if (!prs || !prs.length) return null;
  const n = prs.length;
  const hp = useHoverPop();
  return React.createElement("div", {
    ref: hp.ref, className: "pr-summary" + (hp.pinned ? " pinned" : ""),
    onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose,
    onClick: (e) => { e.stopPropagation(); hp.toggle(); },
  },
    React.createElement("svg", { className: "pr-sum-ico", width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
      React.createElement("circle", { cx: 6, cy: 6, r: 2.4 }),
      React.createElement("circle", { cx: 6, cy: 18, r: 2.4 }),
      React.createElement("path", { d: "M6 8.5v7" }),
      React.createElement("circle", { cx: 18, cy: 16, r: 2.4 }),
      React.createElement("path", { d: "M18 13.5V9a3 3 0 0 0-3-3h-3" }),
      React.createElement("path", { d: "M12 3.5 9 6l3 2.5" })
    ),
    n,
    hp.pos && ReactDOM.createPortal(
      React.createElement("div", {
        className: "pr-sum-pop" + (hp.pinned ? " pinned" : ""),
        onMouseEnter: hp.cancelClose, onMouseLeave: hp.scheduleClose,
        onMouseDown: (e) => e.stopPropagation(),
        style: popStyle(hp.pos, Math.min(380, window.innerWidth - 24), 180) },
        prs.map((pr, i) => React.createElement(MRRow, { key: i, pr }))
      ),
      document.body)
  );
}

/* one PR in a list: state, title, then number, repo, agent and when it last changed */
function MRRow({ pr, who }) {
  const st = PR_STATUS[pr.status] || PR_STATUS.open, w = who && who(pr);
  return React.createElement("a", { className: "mr-row", href: prUrl(pr), target: "_blank", rel: "noopener noreferrer", onClick: (e) => e.stopPropagation() },
    React.createElement("span", { className: "mr-state " + st.cls }, st.label),
    React.createElement("span", { className: "mr-main" },
      React.createElement("span", { className: "mr-title" }, prTitle(pr) || pr.repo),
      React.createElement("span", { className: "mr-sub" }, "#" + pr.num + " · " + pr.repo + (w ? " · " + w : "") + (pr.updatedSec != null ? " · updated " + prAge(pr) : ""))
    )
  );
}

/* a count that opens the list of its PRs: state, number, title, the agent that made it (`who`) */
function MRList({ prs, label, className, who }) {
  const hp = useHoverPop();
  if (!prs || !prs.length) return null;
  const order = { open: 0, draft: 1, ready: 1, changes: 1, merged: 2, closed: 3 };
  const list = prs.slice().sort((a, b) => (order[a.status] ?? 1) - (order[b.status] ?? 1) || (a.updatedSec ?? 1e12) - (b.updatedSec ?? 1e12) || b.num - a.num);
  return React.createElement("button", {
    ref: hp.ref, className: "mr-count " + (className || "") + (hp.pinned ? " pinned" : ""), title: prs.length + " PRs",
    onMouseEnter: hp.open, onMouseLeave: hp.scheduleClose,
    onClick: (e) => { e.stopPropagation(); hp.toggle(); },
  }, label,
    hp.pos && ReactDOM.createPortal(
      React.createElement("div", {
        className: "mr-pop" + (hp.pinned ? " pinned" : ""),
        onMouseEnter: hp.cancelClose, onMouseLeave: hp.scheduleClose,
        onMouseDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(),
        style: popStyle(hp.pos, Math.min(420, window.innerWidth - 24), 260) },
        list.map((pr) => React.createElement(MRRow, { key: pr.id, pr, who }))
      ),
      document.body)
  );
}

function PRList({ prs, big }) {
  if (!prs || !prs.length) return null;
  // one cluster per repo: its count, the latest 3 PRs, the rest behind "+N"
  const groups = [], byRepo = {};
  prs.forEach((pr) => {
    let g = byRepo[pr.repo];
    if (!g) { g = byRepo[pr.repo] = { repo: pr.repo, items: [] }; groups.push(g); }
    g.items.push(pr);
  });
  return React.createElement("div", { className: "pr-list" + (big ? " big" : "") },
    groups.map((g) => {
      if (g.items.length === 1) return React.createElement(PRNum, { key: g.repo, pr: g.items[0], big });
      return React.createElement("span", { className: "pr-grp", key: g.repo },
        React.createElement("span", { className: "pr-grp-head" }, prHead(g.items[0]).head),
        React.createElement(MRList, { prs: g.items, label: g.items.length, className: "pr-grp-n" })
      );
    })
  );
}

/* PR index across every agent — so any #NN reference can resolve status + preview */
const PR_INDEX = (function () {
  const m = {};
  try {
    (window.SEED_AGENTS || []).forEach((a) => (a.prs || []).forEach((pr) => { if (!m[pr.num]) m[pr.num] = pr; }));
  } catch (e) {}
  return m;
})();

/* markdown body that turns every #NN into a live PR hovercard (status + preview) */
function MD({ text }) {
  const ref = useRef(null);
  const [hover, setHover] = useState(null); // { pr, pos }
  const html = window.mdToHtml(text || "");

  useEffect(() => {
    const root = ref.current; if (!root) return;
    const refs = root.querySelectorAll("a.gh-ref");
    const cleanups = [];
    refs.forEach((el) => {
      const num = +el.getAttribute("data-num");
      const pr = PR_INDEX[num];
      if (pr) {
        el.classList.add(PR_STATUS[pr.status] ? PR_STATUS[pr.status].cls : "pr-open");
        el.setAttribute("href", prUrl(pr));
        el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener noreferrer");
        const enter = () => { const r = el.getBoundingClientRect(); setHover({ pr, pos: { left: r.left, top: r.bottom + 7, anchorTop: r.top } }); };
        const leave = () => setHover(null);
        el.addEventListener("mouseenter", enter); el.addEventListener("mouseleave", leave);
        cleanups.push(() => { el.removeEventListener("mouseenter", enter); el.removeEventListener("mouseleave", leave); });
      } else {
        el.classList.add("pr-unknown");
      }
    });
    return () => cleanups.forEach((fn) => fn());
  }, [html]);

  return React.createElement(React.Fragment, null,
    React.createElement("span", { ref, dangerouslySetInnerHTML: { __html: html } }),
    hover && ReactDOM.createPortal(React.createElement(PRPreview, { pr: hover.pr, pos: hover.pos }), document.body)
  );
}

Object.assign(window, { PRList, MRList, PRSummary, MD });
})();
