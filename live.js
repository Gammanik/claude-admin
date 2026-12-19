/* ============================================================
   live data layer — replaces the mock SEED_AGENTS when the page is
   served by the Go binary (`suparagent`). Opened as a plain file or
   without the API, the mock data from data.js stays in place.

   exposes: window.LIVE (bool), window.liveSubscribe(cb), window.liveBoard(patch)
   ============================================================ */
(function () {
  if (!/^https?:/.test(location.protocol)) return;

  // synchronous on purpose: app.jsx reads SEED_AGENTS once, at first render
  try {
    const x = new XMLHttpRequest();
    x.open("GET", "/api/agents", false);
    x.send();
    if (x.status !== 200) return;
    const data = JSON.parse(x.responseText);
    if (!data || !Array.isArray(data.agents)) return;
    window.SEED_AGENTS = data.agents;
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
        subs.forEach((cb) => cb(data.agents));
      } catch (err) {}
    });
    es.addEventListener("reload", () => location.reload()); // `suparagent serve --dev`
    es.onerror = () => { es.close(); setTimeout(connect, 2000); };
  }
  connect();

  window.liveBoard = function (patch) {
    return fetch("/api/board", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  };
})();
