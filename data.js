/* ============================================================
   agents-admin — mock data
   exposes: window.SEED_COLUMNS, window.SEED_AGENTS, window.fmtTok
   status model: working | thinking | review | error | done  (+ pending → "needs you")
   reasoning: array of lines (strings); lines starting $ ✓ ✗ render as tool/result
   ============================================================ */
(function () {
  const AV = {
    indigo: "#6366f1", teal: "#14b8a6", rose: "#f43f5e", amber: "#f59e0b",
    violet: "#8b5cf6", sky: "#0ea5e9", emerald: "#10b981", orange: "#f97316",
    pink: "#ec4899", cyan: "#06b6d4", lime: "#84cc16", slate: "#64748b",
    fuchsia: "#d946ef", blue: "#3b82f6", red: "#ef4444",
  };

  window.SEED_COLUMNS = [
    { id: "backlog",         name: "backlog",         color: "#64748b" },
    { id: "todo",            name: "todo",            color: "#0ea5e9" },
    { id: "current",         name: "current",         color: "#5fd97f" },
    { id: "waiting_pr",      name: "waiting_pr",      color: "#f59e0b" },
    { id: "waiting_last_pr", name: "waiting_last_pr", color: "#f97316" },
    { id: "dev_test",        name: "dev_test",        color: "#8b5cf6" },
    { id: "done",            name: "done",            color: "#64748b" },
  ];

  const c = (who, text) => ({ who, text });

  window.SEED_AGENTS = [
    /* ---------------- BACKLOG — thinking (planning, parked) ---------------- */
    {
      id: "multi-currency-wallet", owner: "Nikita", title: "Multi-currency wallet", name: "multi-currency-wallet", av: AV.slate,
      repo: "mal-core", branch: "feat/multi-currency-wallet", col: "backlog", status: "thinking",
      summary: "Hold many currencies in one wallet, FX fee shown on every rate.",
      turns: 6, ctx: 11, tokIn: 2100, tokOut: 1400, secAgo: 86400 * 2,
      reasoning: [
        "Sketching the model: one ledger per currency, no commingling.",
        "FX spread must be shown inline next to each rate — transparency first.",
        "Cross-currency spend should never move money silently — confirm first.",
      ],
      lastMsg: c("agent", "Plan drafted and parked in backlog. Pull me into todo when you want me to start building."),
      chat: [
        c("agent", "Quick plan before I build. Two calls I want your read on:\n\n1. **Balances** — hold native balances per currency (USD, EUR, GBP, AED…), or auto-convert everything to AED on receipt?\n2. **FX spread** — show it as a percentage, or as the absolute amount added to the mid-market rate?"),
        c("user", "Hold native balances. And show the spread as the absolute amount next to the rate — people understand dirhams, not basis points."),
        c("agent", "Agreed — native balances, absolute spread inline. So a transfer preview reads:\n\n`1 USD = 3.67 AED · +0.04 spread`\n\nNo hidden markup — the fee is named right next to the number. One more: when a balance is empty and you spend in that currency, do we auto-pull from AED at that moment, or block and ask first?"),
        c("user", "Ask first. Never move someone's money across currencies without a confirm."),
        c("agent", "Good — that's the honest default. Every cross-currency pull goes behind an explicit confirm sheet showing the rate, the spread, and the exact amounts on both sides.\n\nModel I'll build:\n- one ledger per currency, no commingling\n- mid-market rate from the feed, spread applied **and** shown inline\n- cross-currency spend → confirm sheet, never silent"),
        c("user", "Which currencies do we launch with?"),
        c("agent", "Starting set, by demand in the GCC corridor:\n\n- **AED** — home currency, always present\n- **USD, EUR, GBP** — the big three for remittance and travel\n- **SAR, EGP, PKR, INR** — top remittance destinations for our users\n\nEach is a separate ledger. Adding a currency later is config, not a migration — the ledger model is generic."),
        c("user", "Where does the rate come from, and how often does it refresh?"),
        c("agent", "Mid-market rate from our FX provider's streaming feed. Plan:\n\n- a quote is **valid for 60 seconds** — the confirm sheet shows a live countdown\n- if it expires before you confirm, we re-fetch and re-show, never silently re-price\n- the spread is a fixed config per currency pair, applied on top of mid-market\n\nSo what you see on the sheet is exactly what settles."),
        c("user", "What happens if the feed goes down mid-transfer?"),
        c("agent", "Fail closed — we never guess a rate.\n\n- if the feed is stale (no tick in 90s) we **block new cross-currency transfers** and show \"Rates are catching up, try again in a moment\"\n- in-flight confirmed transfers already locked their rate, so they settle normally\n- same-currency transfers are unaffected — no FX needed\n\nHonest beats available here. We don't move someone's money on a number we're not sure of."),
        c("user", "Good. How do we show this in the app so it doesn't feel scary?"),
        c("agent", "Calm and concrete. The confirm sheet reads like a receipt, not a warning:\n\n- big line: **You send AED 367 → Sarah gets USD 100**\n- under it, dimmed: `rate 1 USD = 3.67 AED · +0.04 spread · fee AED 4`\n- a 60s countdown ring on the confirm button, not a red banner\n- بارك الله on the success screen\n\nNothing hidden, nothing alarming — just the exact numbers, named plainly."),
        c("user", "Park it with this plan. Pull me in when you start the ledgers."),
        c("agent", "Done. Parked in backlog with the full plan: native per-currency ledgers, mid-market + named spread, 60s quote with fail-closed feed handling, receipt-style confirm sheet.\n\nPull me into todo and I'll scaffold the ledgers first, then wire the rate feed."),
      ],
    },
    {
      id: "arabic-rtl-audit", owner: "Nikita", title: "Arabic RTL audit", name: "arabic-rtl-audit", av: AV.cyan,
      repo: "mal-mobile", branch: "chore/arabic-rtl-audit", col: "backlog", status: "thinking",
      summary: "Check Arabic screens for mirrored icons and clipped text.",
      turns: 2, ctx: 7, tokIn: 1500, tokOut: 900, secAgo: 86400 * 3,
      reasoning: [
        "Catalogued 42 Arabic screens that need an RTL pass.",
        "Directional icons (back, send, chevrons) are the usual offenders.",
        "Planning a snapshot diff: LTR baseline vs. RTL render.",
      ],
      lastMsg: c("agent", "Scoped the audit surface (42 screens). Parked in backlog, ready when you are."),
      chat: [c("agent", "Catalogued 42 Arabic screens to audit. Parked in backlog — move me to todo to begin.")],
    },

    /* ---------------- TODO — one needs you, one thinking ---------------- */
    {
      id: "credit-decision-core", owner: "Nikita", title: "Qard credit decisions", name: "epic-credit-decision", av: AV.violet,
      repo: "mal-lending", branch: "epic/credit-decision", col: "todo", status: "thinking",
      summary: "Approve or decline interest-free (Qard) loan requests.",
      turns: 4, ctx: 21, tokIn: 4600, tokOut: 4000, secAgo: 3600,
      lastMsg: c("agent", "Blockers I need your call on before coding: reuse vs. new context for Qard, package layout, and the autoloan Oscilar boundary."),
      pending: {
        kind: "choose",
        question: "Reuse vs. new context for Qard credit decisions — how should I structure it before scaffolding?",
        options: [
          { label: "Extend the existing autoloan context", primary: true, reply: "Extending the autoloan Oscilar context. I'll add a Qard rule pack inside it and reuse the shared decision engine." },
          { label: "Stand up a new bounded context", reply: "Standing up a fresh `qard` bounded context with its own package layout. Scaffolding the decision engine boundary now." },
          { label: "Let me think — hold", reply: "Holding. I'll stay parked in todo until you decide." },
        ],
      },
      chat: [
        c("agent", "## Blockers I need your call on before coding\n1. Reuse vs. new context — extend the existing `autoloan` Oscilar context for Qard, or stand up a separate `qard` bounded context?\n2. Package layout and the shared rule engine.\nLet me know and I'll start scaffolding."),
      ],
    },
    {
      id: "eid-gift-send", owner: "Vitaliy", title: "Eid gift send", name: "feat-eid-gift-send", av: AV.pink,
      repo: "mal-payments", branch: "feat/eid-gift-send", col: "todo", status: "thinking",
      summary: "Send money as an Eid gift with a blessing.",
      turns: 2, ctx: 9, tokIn: 1900, tokOut: 1300, secAgo: 7200,
      reasoning: [
        "Reusing the existing send rails; layering a blessing-message step.",
        "Greeting templates in Arabic + English, sender can edit.",
        "Queued behind credit-decision — ready to scaffold on the go-ahead.",
      ],
      lastMsg: c("agent", "Queued behind credit-decision. Ready to start when you are."),
      chat: [c("agent", "Queued. I've read the brief — send the go-ahead and I'll scaffold the send flow.")],
    },

    /* ---------------- CURRENT — working (live tokens) ---------------- */
    {
      id: "addons-gateway-mal", owner: "Nikita", title: "Add-ons gateway routing", name: "feat-addons-gateway-mal", av: AV.emerald,
      repo: "platform-infrastructure", branch: "feat/addons-gateway-domains", col: "current", status: "working",
      prs: [{ id: "platform-#385", repo: "platform-infrastructure", num: 385, env: "dev", status: "merged", title: "Add-ons gateway domains — dev tfvars", base: "main", additions: 38, deletions: 4, files: 3, commits: 1, checks: "passing", reviewers: ["platform-bot"], updatedSec: 5400 }, { id: "platform-#386", repo: "platform-infrastructure", num: 386, env: "uat", status: "open", title: "Add-ons gateway domains — UAT tfvars", base: "main", additions: 72, deletions: 9, files: 6, commits: 2, checks: "pending", reviewers: ["platform-bot"], updatedSec: 600 }, { id: "platform-#388", repo: "platform-infrastructure", num: 388, env: "prod", status: "draft", title: "Add-ons gateway domains — prod tfvars", base: "main", additions: 70, deletions: 8, files: 6, commits: 1, checks: "pending", reviewers: [], updatedSec: 120, stacked: "after #386" }],
      summary: "Route add-ons gateway traffic to test and production.",
      turns: 11, ctx: 20, tokIn: 4500, tokOut: 2800, secAgo: 43,
      reasoning: [
        "$ rg additional_api_domains infra_v2/envs",
        "Mirroring the dev gateway wiring into UAT and prod tfvars.",
        "+ enable_lending_bridge_route = true",
        "+ lending-bridge.uat.mal.ai → additional_api_domains",
        "No per-domain DLQ needed — the bridge is stateless.",
      ],
      lastMsg: c("agent", "Replicating the gateway/domain wiring to UAT and prod tfvars."),
      chat: [
        c("user", "Mirror the gateway routes into UAT and prod too, not just dev."),
        c("agent", "On it. Adding `enable_lending_bridge_route` and the env domains to `additional_api_domains` across UAT + prod. Will leave the dev DLQ out since the bridge is stateless."),
      ],
    },
    {
      id: "zakat-auto-calc", owner: "Nikita", title: "Zakat auto-calculator", name: "feat-zakat-auto-calc", av: AV.amber,
      repo: "mal-core", branch: "feat/zakat-auto-calc", col: "current", status: "working",
      summary: "Calculate Zakat automatically from the live gold price.",
      turns: 17, ctx: 34, tokIn: 9200, tokOut: 6100, secAgo: 12,
      reasoning: [
        "Nisab is 87.48g of gold — pulling the live spot price.",
        "$ GET /feeds/xau-usd → cache 15m",
        "Gating the 2.5% rate on hawl_completed_at, not a rolling 365 days.",
        "Counting cash + savings for v1; surfacing assets scope as a question.",
      ],
      lastMsg: c("agent", "Caching the gold spot price for 15min; gating the 2.5% rate on hawl completion."),
      chat: [
        c("user", "Make sure we don't recalculate before a full Hijri year has passed."),
        c("agent", "Right — gating on `hawl_completed_at` per holding, not a rolling 365 days. بإذن الله this keeps it correct across leap months."),
      ],
    },
    {
      id: "prayer-times-tz", owner: "Lokesh", title: "Prayer times timezone fix", name: "fix-prayer-times-tz", av: AV.sky,
      repo: "mal-mobile", branch: "fix/prayer-times-tz", col: "current", status: "working",
      summary: "Fix wrong prayer-time timezone for travelling customers.",
      turns: 8, ctx: 15, tokIn: 3100, tokOut: 1900, secAgo: 90,
      reasoning: [
        "Cache keys on coordinates but not the device timezone.",
        "cacheKey = `${lat},${lng}:${ianaZone}`",
        "Invalidating on onTimezoneChanged so flights refresh times.",
        "$ jest prayer-times -t 'DXB→LHR'",
      ],
      lastMsg: c("agent", "Keying the cache on IANA zone and invalidating on timezone change."),
      chat: [c("user", "Repro: someone flew Dubai→London and saw yesterday's times."), c("agent", "Found it — cache wasn't keyed on tz. Adding the zone to the key + invalidation on `onTimezoneChanged`.")],
    },
    {
      id: "mal-lending-bridge", owner: "Nikita", title: "Lending bridge service", name: "feat-mal-lending-bridge", av: AV.indigo,
      repo: "mal-lending", branch: "feat/mal-lending-bridge", col: "current", status: "working",
      prs: [{ id: "lending-#146", repo: "mal-lending", num: 146, status: "ready", title: "Add lending-bridge service to helm-deploy + routing", base: "main", additions: 124, deletions: 18, files: 6, commits: 4, checks: "passing", reviewers: ["coderabbit", "Nikita"], updatedSec: 280 }, { id: "service-#188", repo: "mal-services-deployment", num: 188, env: "dev", status: "merged", title: "Deploy lending-bridge — dev", base: "main", additions: 46, deletions: 2, files: 4, commits: 1, checks: "passing", reviewers: ["platform-bot"], updatedSec: 2400 }, { id: "service-#189", repo: "mal-services-deployment", num: 189, env: "uat", status: "ready", title: "Deploy lending-bridge — uat", base: "main", additions: 44, deletions: 2, files: 4, commits: 1, checks: "passing", reviewers: ["platform-bot"], updatedSec: 800, stacked: "on #188" }, { id: "service-#190", repo: "mal-services-deployment", num: 190, env: "staging", status: "open", title: "Deploy lending-bridge — staging", base: "main", additions: 44, deletions: 2, files: 4, commits: 1, checks: "pending", reviewers: ["platform-bot"], updatedSec: 400, stacked: "on #189" }, { id: "service-#191", repo: "mal-services-deployment", num: 191, env: "prod", status: "draft", title: "Deploy lending-bridge — prod", base: "main", additions: 44, deletions: 2, files: 4, commits: 1, checks: "pending", reviewers: [], updatedSec: 90, stacked: "on #190" }],
      summary: "Stand up the lending-bridge service and wire its routing.",
      turns: 13, ctx: 19, tokIn: 4600, tokOut: 3600, secAgo: 67,
      reasoning: [
        "$ git diff --stat origin/main",
        "Only helm-deploy.yml changes — the service name in the dropdown.",
        "Everything else is already templated; nothing else to touch.",
        "✓ readiness probe /healthz matches the new service",
      ],
      lastMsg: c("agent", "Confirming helm-deploy only needs the service-name edit; checking the readiness probe."),
      chat: [c("agent", "Plan: verify the branch is complete & correct, confirm `mal-lending-bridge` is the only edit in `helm-deploy.yml`, then push for review.")],
    },

    /* ---------------- WAITING_PR — in review ---------------- */
    {
      id: "edd-risk-v2", owner: "Nikita", title: "EDD risk scoring v2", name: "feat-edd-risk-v2", av: AV.rose,
      repo: "mal-edd", branch: "feat/edd-risk-v2", col: "waiting_pr", status: "review",
      prs: [{ id: "edd-#412", repo: "mal-edd", num: 412, status: "changes", title: "Enhanced due-diligence risk scoring v2", base: "main", additions: 540, deletions: 120, files: 21, commits: 12, checks: "passing", reviewers: ["Mohammed", "coderabbit"], updatedSec: 1500 }],
      summary: "New risk score for enhanced due-diligence (KYC) checks.",
      turns: 22, ctx: 41, tokIn: 12400, tokOut: 8800, secAgo: 1500,
      lastMsg: c("agent", "PR #412 is up. Waiting on review — I addressed the 3 earlier comments on the sanctions-list matcher."),
      chat: [c("agent", "PR #412 open. I resolved the sanctions-list matcher comments; ready for another look when you have a moment.")],
    },
    {
      id: "allowance-scheduler", owner: "Vitaliy", title: "Allowance scheduler", name: "feat-allowance-scheduler", av: AV.teal,
      repo: "mal-family", branch: "feat/allowance-scheduler", col: "waiting_pr", status: "review",
      summary: "Schedule weekly kids' allowances on Hijri-calendar dates.",
      turns: 15, ctx: 28, tokIn: 6700, tokOut: 4900, secAgo: 2700,
      lastMsg: c("agent", "PR open. One question for the reviewer: should the schedule pause automatically during Ramadan?"),
      chat: [c("agent", "PR up. Open question: pause allowances during Ramadan, or leave that to the parent? I defaulted to leaving it on.")],
    },
    {
      id: "daily-digest", owner: "Nikita", title: "Daily notification digest", name: "feat-daily-digest", av: AV.orange,
      repo: "mal-notifications", branch: "feat/daily-digest", col: "waiting_pr", status: "review",
      prs: [{ id: "notif-#56", repo: "mal-notifications", num: 56, status: "changes", title: "Daily notification digest batching", base: "main", additions: 142, deletions: 28, files: 6, commits: 5, checks: "failing", reviewers: ["coderabbit"], updatedSec: 558 }],
      summary: "Bundle a day's notifications into one digest.",
      turns: 9, ctx: 17, tokIn: 4600, tokOut: 7000, secAgo: 558,
      lastMsg: c("agent", "CodeRabbit flagged 2 nits on the batching window. Want me to apply both or just the dedup one?"),
      pending: {
        kind: "approve",
        question: "Both CodeRabbit nits are safe to auto-apply. Approve the codemod + commit?",
        command: "$ pnpm codemod batch-window && git commit -am 'fix: dedup before send + window const'",
        options: [
          { label: "Approve & run", primary: true, reply: "Running it — codemod applied, committed, and pushed to the PR." },
          { label: "Deny", danger: true, reply: "Skipped. I'll leave the nits for you to handle manually." },
        ],
      },
      chat: [c("agent", "Two CodeRabbit nits: (1) batching window magic number, (2) dedup before send. Both safe — approve and I'll run the codemod.")],
    },

    /* ---------------- WAITING_LAST_PR — in review ---------------- */
    {
      id: "savings-goal-cards", owner: "Lokesh", title: "Savings goal cards", name: "feat-savings-goal-cards", av: AV.lime,
      repo: "mal-mobile", branch: "feat/savings-goal-cards", col: "waiting_last_pr", status: "review",
      prs: [{ id: "mobile-#201", repo: "mal-mobile", num: 201, status: "merged", title: "Savings goal model + store (stack base)", base: "main", additions: 210, deletions: 30, files: 9, commits: 6, checks: "passing", reviewers: ["Mohammed"], updatedSec: 9000 }, { id: "mobile-#204", repo: "mal-mobile", num: 204, status: "ready", title: "Savings goal cards UI (stack tip)", base: "feat/savings-goal-model", additions: 176, deletions: 22, files: 7, commits: 4, checks: "passing", reviewers: ["coderabbit"], updatedSec: 4200, stacked: "on mobile-#201" }],
      summary: "Cards where customers track progress toward a savings goal.",
      turns: 19, ctx: 31, tokIn: 8100, tokOut: 5500, secAgo: 4200,
      lastMsg: c("agent", "Rebased clean on main. This is the last PR in the stack — just needs the final approval."),
      chat: [c("agent", "Last PR in the stack, rebased on `main`, CI green. Waiting on the final approval to merge the whole chain.")],
    },
    {
      id: "review-completion", owner: "Vitaliy", title: "Payment completion flow", name: "feat-review-completion", av: AV.fuchsia,
      repo: "mal-payments", branch: "feat/review-completion", col: "waiting_last_pr", status: "review",
      prs: [{ id: "service-#121", repo: "mal-payments", num: 121, status: "ready", title: "Payment review → completion flow", base: "main", additions: 318, deletions: 64, files: 14, commits: 9, checks: "passing", reviewers: ["coderabbit", "Vitaliy"], updatedSec: 3300 }],
      summary: "Review a payment, then confirm it went through.",
      turns: 16, ctx: 26, tokIn: 7200, tokOut: 5100, secAgo: 3300,
      lastMsg: c("agent", "Everything green. Final sign-off and this ships."),
      chat: [c("agent", "Review→completion flow done, tests green. This is the final PR — ready when you are.")],
    },

    /* ---------------- DEV_TEST — working / error ---------------- */
    {
      id: "household-payroll", owner: "Nikita", title: "Household payroll", name: "feat-household-payroll", av: AV.blue,
      repo: "mal-family", branch: "feat/household-payroll", col: "dev_test", status: "working",
      prs: [{ id: "family-#103", repo: "mal-family", num: 103, status: "draft", title: "Household payroll batch runs", base: "main", additions: 287, deletions: 54, files: 11, commits: 7, checks: "pending", reviewers: [], updatedSec: 90 }],
      summary: "Pay household staff automatically on a set schedule.",
      turns: 24, ctx: 38, tokIn: 11200, tokOut: 7400, secAgo: 8,
      reasoning: [
        "$ pnpm test:integration --filter payroll",
        "✓ 42 / 51 passing",
        "Prorated mid-month case is green after the rounding fix.",
        "Watching concurrent_payout — was flaky on the shared ledger lock.",
      ],
      lastMsg: c("agent", "42/51 integration tests passing; watching the concurrent payout case."),
      chat: [c("agent", "Running the integration suite. Prorated mid-month case is fixed; just validating the concurrent-payout lock now.")],
    },
    {
      id: "otp-resend-throttle", owner: "Nikita", title: "OTP resend throttle", name: "fix-otp-resend-throttle", av: AV.red,
      repo: "mal-core", branch: "fix/otp-resend-throttle", col: "dev_test", status: "error",
      prs: [{ id: "core-#99", repo: "mal-core", num: 99, status: "draft", title: "Atomic OTP resend throttle", base: "main", additions: 64, deletions: 12, files: 3, commits: 2, checks: "failing", reviewers: [], updatedSec: 35 }],
      summary: "Limit how often the 'resend code' button can be used.",
      turns: 31, ctx: 47, tokIn: 14900, tokOut: 9600, secAgo: 35,
      reasoning: [
        "✗ otp throttle › blocks 4th resend within 60s  (flaky)",
        "Fails ~1 in 5 — the counter and TTL reset aren't atomic.",
        "A fast double-tap slips a 4th send through the window.",
        "fix: Lua INCR + EXPIRE in one round-trip",
        "Need your call: hard-fail the 4th attempt, or queue it?",
      ],
      lastMsg: c("agent", "Test still flaky — the counter and TTL reset aren't atomic. Hard-fail the 4th attempt or queue it?"),
      pending: {
        kind: "choose",
        question: "The resend race is a non-atomic INCR+EXPIRE. I'll fix it with a Lua script — what should the 4th attempt within 60s do?",
        options: [
          { label: "Hard-fail with a clear error", primary: true, reply: "Going with a hard-fail: 'Too many requests. Try again in 60s.' Atomic Lua INCR+EXPIRE, then rejecting the 4th. Re-running the suite." },
          { label: "Queue it for after the window", reply: "Queuing the 4th send for the next window. Adding a deferred-dispatch path and a test for it." },
          { label: "Discard the resend race — reset PR", danger: true, reply: "Reverting the throttle change and reopening from main. Starting clean." },
        ],
      },
      chat: [c("agent", "Blocked on a decision: the resend race is a non-atomic INCR+EXPIRE. I can make it atomic with a Lua script — but should the 4th attempt hard-fail or queue?")],
    },
    {
      id: "ramadan-home-banner", owner: "Lokesh", title: "Ramadan home banner", name: "feat-ramadan-home-banner", av: AV.violet,
      repo: "mal-mobile", branch: "feat/ramadan-home-banner", col: "dev_test", status: "working",
      summary: "Snapshot-testing the Ramadan home banner across all three themes.",
      turns: 12, ctx: 22, tokIn: 5400, tokOut: 3800, secAgo: 50,
      reasoning: [
        "$ jest --ci banner.snapshot",
        "Light and dark snapshots match.",
        "Beige diff is just the crescent stroke — the intended token.",
        "→ updating the beige baseline",
      ],
      lastMsg: c("agent", "Light/dark snapshots match; updating the beige baseline for the crescent stroke."),
      chat: [c("agent", "Snapshot tests across themes. Only diff is the beige crescent stroke — that's the correct token, so I'm refreshing the baseline.")],
    },

    /* ---------------- DONE ---------------- */
    {
      id: "monitoring-decomp", owner: "Nikita", title: "Monitoring decomposition", name: "chore-monitoring-decomp", av: AV.slate,
      repo: "mal-infra", branch: "chore/monitoring-decomp", col: "done", status: "done",
      prs: [{ id: "infra-#88", repo: "mal-infra", num: 88, status: "merged", title: "Decompose monitoring stack into per-service dashboards", base: "main", additions: 902, deletions: 1140, files: 33, commits: 18, checks: "passing", reviewers: ["Lokesh", "coderabbit"], updatedSec: 600 }],
      summary: "Decomposed the monitoring stack into per-service dashboards — all checks green.",
      turns: 28, ctx: 17, tokIn: 4600, tokOut: 7000, secAgo: 558,
      lastMsg: c("agent", "Done — split the monolith dashboard into 9 per-service boards. Merged to main, all checks green."),
      chat: [c("agent", "Shipped. Monitoring is now decomposed per service; the old monolith board is archived. Anything else?")],
    },
    {
      id: "login-rate-limit", owner: "Nikita", title: "Login rate limit", name: "fix-login-rate-limit", av: AV.emerald,
      repo: "mal-core", branch: "fix/login-rate-limit", col: "done", status: "done",
      prs: [{ id: "core-#73", repo: "mal-core", num: 73, status: "merged", title: "Sliding-window login rate limiter", base: "main", additions: 88, deletions: 41, files: 5, commits: 3, checks: "passing", reviewers: ["Mohammed"], updatedSec: 6000 }],
      summary: "Shipped the login rate-limit fix — merged to main, no rate_limit_event since.",
      turns: 14, ctx: 19, tokIn: 4500, tokOut: 2700, secAgo: 6000,
      lastMsg: c("agent", "Merged. Sliding-window limiter is live; no rate_limit_event fired in the last 2h."),
      chat: [c("agent", "Merged to main. Switched to a sliding-window limiter — clean so far, no events fired.")],
    },
  ];

  window.fmtTok = function (n) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "k";
    return String(n);
  };
})();
