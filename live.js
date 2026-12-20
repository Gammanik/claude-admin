/* ============================================================
   live data layer — replaces the mock SEED_AGENTS when the page is
   served by the Go binary (`suparagent`). Opened as a plain file or
   without the API, the mock data from data.js stays in place.

   exposes: window.LIVE (bool), window.liveSubscribe(cb(agents, data)), window.liveBoard(patch), window.liveTopics(topics, topicOf), window.liveSend(id, text) / window.liveStop(id) → error text or null
   ============================================================ */
(function () {
  /* ?as=<guest>: the owner reads a guest's board */
  const AS = new URLSearchParams(location.search).get("as") || "";
  const AS_Q = AS ? "?as=" + encodeURIComponent(AS) : "";
  window.VIEW_AS = AS;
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
    x.open("GET", "/api/agents" + AS_Q, false);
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
    window.ME = data.me || { owner: true };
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
    es = new EventSource("/api/stream" + AS_Q);
    es.addEventListener("agents", (e) => {
      try {
        const data = JSON.parse(e.data);
        window.LIVE_HOOKS = !!data.hooks;
        window.ME = data.me || window.ME;
        subs.forEach((cb) => cb(data.agents, data));
      } catch (err) {}
    });
    es.addEventListener("reload", () => location.reload()); // `suparagent serve --dev`
    es.onerror = () => { es.close(); setTimeout(connect, 2000); };
  }
  connect();

  window.liveSend = function (id, text) {
    return fetch("/api/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: id, text: text }),
    }).then((r) => r.ok ? null : r.text().then((t) => t.trim() || "HTTP " + r.status))
      .catch((e) => "network: " + e.message);
  };

  window.liveStop = function (id) {
    return fetch("/api/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: id }),
    }).then((r) => r.ok ? null : r.text().then((t) => t.trim() || "HTTP " + r.status))
      .catch((e) => "network: " + e.message);
  };

  window.liveTopics = function (topics, topicOf) {
    return fetch("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topics: topics, topicOf: topicOf }),
    }).catch(() => {});
  };

  window.liveBoard = function (patch) {
    return fetch("/api/board", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  };
})();
