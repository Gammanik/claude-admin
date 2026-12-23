/* ============================================================
   suparagent — client of the Go server. Without the API the demo
   data from data.js stays in place.

   exposes: window.LIVE (bool), liveSubscribe(cb(agents, data)),
   liveSend(id, text), liveStop(id), liveBoard(patch), liveTopics(topics, topicOf)
   ============================================================ */
(function () {
  if (!/^https?:/.test(location.protocol)) return;

  // inside Telegram: sign in with the Mini App's signed initData (sets the cookie)
  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg && tg.initData) {
    try {
      const l = new XMLHttpRequest();
      l.open("POST", "/api/tg-login", false);
      l.setRequestHeader("Content-Type", "application/json");
      l.send(JSON.stringify({ initData: tg.initData }));
      tg.ready();
      tg.expand();
    } catch (e) {}
    document.documentElement.classList.add("in-telegram");
  }

  // synchronous on purpose: app.jsx reads SEED_AGENTS once, at first render
  try {
    const x = new XMLHttpRequest();
    x.open("GET", "/api/agents", false);
    x.send();
    if (x.status === 401 || x.status === 403) {
      document.addEventListener("DOMContentLoaded", () => {
        document.body.innerHTML = '<div style="font:14px/1.5 monospace;padding:32px;color:#c2cbd4;background:#0b0d10;min-height:100vh">' +
          "suparagent: no access.<br>Open the link with <b>?token=…</b> printed by <code>suparagent</code>, or the board from the Telegram bot.</div>";
      });
      window.SEED_AGENTS = [];
      return;
    }
    if (x.status !== 200) return;
    const data = JSON.parse(x.responseText);
    if (!data || !Array.isArray(data.agents)) return;
    window.SEED_AGENTS = data.agents;
    window.SEED_TOPICS = data.topics || [];
    window.SEED_TOPICOF = data.topicOf || {};
    window.LIVE = true;
    document.documentElement.classList.add("live");
    window.LIVE_HOOKS = !!data.hooks;
  } catch (e) {
    return;
  }

  const subs = new Set();
  window.liveSubscribe = function (cb) { subs.add(cb); return () => subs.delete(cb); };

  let es;
  function connect() {
    es = new EventSource("/api/stream");
    es.addEventListener("agents", (e) => {
      try {
        const data = JSON.parse(e.data);
        window.LIVE_HOOKS = !!data.hooks;
        subs.forEach((cb) => cb(data.agents, data));
      } catch (err) {}
    });
    es.addEventListener("reload", () => location.reload()); // `suparagent serve --dev`
    es.onerror = () => { es.close(); setTimeout(connect, 2000); };
  }
  connect();

  /* resolves to an error text, or null when it worked */
  const post = (path, body) => fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => r.ok ? null : r.text().then((t) => t.trim() || "HTTP " + r.status))
    .catch((e) => "network: " + e.message);

  window.liveSend = (id, text) => post("/api/send", { id, text });
  window.liveStop = (id) => post("/api/stop", { id });
  window.liveTopics = (topics, topicOf) => post("/api/topics", { topics, topicOf });
  window.liveBoard = (patch) => post("/api/board", patch); // { id, col?, title?, hidden? }
})();
