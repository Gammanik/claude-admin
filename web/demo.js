/* ============================================================
   suparagent — demo behaviour: what the agents of data.js "do"
   when no server answers. With a server nothing here runs.
   exposes: window.demo = { tick, reply, steps }
   ============================================================ */
(function () {
const slug = (repo) => (repo || "core").replace("mal-", "");

/* a working agent burns tokens */
function tick(a) {
  if (a.pending || a.status !== "working") return a;
  return {
    ...a,
    tokIn: a.tokIn + Math.round(40 + Math.random() * 220),
    tokOut: a.tokOut + Math.round(30 + Math.random() * 160),
    ctx: Math.min(96, a.ctx + (Math.random() < 0.4 ? 1 : 0)),
    turns: a.turns + (Math.random() < 0.18 ? 1 : 0),
  };
}

const REPLIES = [
  "Got it — folding that into the current branch now. I'll report back when it's ready for review.",
  "Understood. Applying that and re-running the checks.",
  "Makes sense. On it — بإذن الله this should be quick.",
  "Noted. I'll rework that section and push an update to the PR.",
];

/* what the agent "does" after you reply — reasoning + a result message */
function slugify(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().split(/\s+/).slice(0, 4).join("-").slice(0, 28) || "task";
}
function reply(base, text) {
  const t = text.toLowerCase().trim();
  // a brand-new agent: greet back fast, or pick up a real task and start working
  if (base.fresh) {
    if (/^(hi|hey|hello|yo|salam|سلام|assalam|hallo|thanks|thank you|ok|okay)\b/.test(t) || t.length <= 6) return {
      pool: ["…"],
      result: "Hi! I'm ready when you are — tell me the task and which repo, and I'll scope a branch.",
      quick: true,
    };
    const branch = "feat/" + slugify(text);
    return {
      pool: [
        "Reading the task and picking the smallest first slice.",
        "$ git checkout -b " + branch,
        "Scaffolding the module and a test.",
        "+ add " + slugify(text).replace(/-/g, "_") + " skeleton",
        "+ add unit test",
        "$ git commit -am 'scaffold'",
        "Planning the draft PR.",
      ],
      result: "Started on `" + branch + "` off `main` — scaffolded the module with a failing test to drive it. I'll push a **draft PR** next. Anything you want me to prioritize or avoid?",
    };
  }
  if (/test|run|ci|check/.test(t)) return {
    pool: ["$ pnpm test --filter " + slug(base.repo), "Spinning up the suite…", "✓ unit green", "Watching the flaky case once more."],
    result: "Suite's green now. Pushed the fix and re-requested review — I'll ping you if CI flips.",
  };
  if (/rebase|main|merge/.test(t)) return {
    pool: ["$ git fetch origin && git rebase origin/main", "Replaying 4 commits…", "✓ no conflicts", "Force-pushing the branch."],
    result: "Rebased clean on `main`, force-pushed. The PR's mergeable again.",
  };
  return {
    pool: ["Reading your note and the current diff.", "$ $EDITOR src/" + slug(base.repo) + ".ts", "+ apply your feedback", "− drop the stale branch", "$ git commit -am 'address feedback'", "Pushing an update to the PR."],
    result: REPLIES[text.length % REPLIES.length],
  };
}

/* reasoning lines after a choice in a pending question */
function steps(base, opt) {
  return opt.danger
      ? ["Reverting the change set.", "$ git checkout main -- .", "− drop the experimental patch", "Reopening the branch from a clean base.", "Starting fresh."]
      : ["Locking in: " + opt.label.toLowerCase() + ".", "$ $EDITOR src/" + slug(base.repo) + ".ts", "+ implement the chosen path", "− remove the interim workaround", "$ git commit -am 'apply decision'", "✓ tests green", "Pushing and re-requesting review."];
}

window.demo = { tick, reply, steps };
})();
