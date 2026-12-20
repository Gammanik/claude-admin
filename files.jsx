/* ============================================================
   Files view — read-only browser over the laptop's file system (GET /api/fs).
   URL: #files=<path>. Places: home, root, the agents' working folders.
   exports: window.FilesView
   ============================================================ */
(function () {
const { useState, useEffect, useMemo, useRef } = React;

const fsUrl = (path, extra) => "/api/fs?path=" + encodeURIComponent(path) + (extra || "");
const pathFromHash = () => {
  const m = location.hash.match(/^#files=(.*)$/);
  return m ? decodeURIComponent(m[1]) : "~";
};

function fmtSize(n) {
  if (n < 1024) return n + " B";
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n < 10 ? n.toFixed(1) : Math.round(n)) + " " + u[i];
}
function fmtWhen(t) {
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + "m";
  if (s < 86400) return Math.round(s / 3600) + "h";
  if (s < 86400 * 30) return Math.round(s / 86400) + "d";
  return new Date(t).toLocaleDateString();
}

function Glyph({ dir }) {
  return dir
    ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" /></svg>
    : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4" /></svg>;
}

function Preview({ file, home, onClose }) {
  const raw = fsUrl(file.path, "&raw=1");
  const name = file.path.split("/").pop();
  const isMD = /\.(md|markdown)$/i.test(name);
  const [asText, setAsText] = useState(!isMD);
  const boxRef = useRef(null);
  const [zoom, resetZoom] = window.usePinchZoom(boxRef, "aa.fsZoom");
  const MD = window.MD;
  let body;
  if (file.kind === "image") body = <img className="fv-img" src={raw} alt={name} />;
  else if (file.kind === "video") body = <video className="fv-img" src={raw} controls />;
  else if (file.kind === "audio") body = <audio src={raw} controls />;
  else if (file.kind === "pdf") body = <a className="fv-btn" href={raw} target="_blank" rel="noopener">open PDF</a>;
  else if (file.kind === "text") {
    body = isMD && !asText && MD
      ? <div className="fv-md md"><MD text={file.text} /></div>
      : <pre className="fv-text">{file.text}</pre>;
  } else body = <div className="fv-note">binary file</div>;
  return (
    <div className="fv-preview">
      <div className="fv-ph">
        <button className="fv-back" onClick={onClose} title="back to the folder">←</button>
        <span className="fv-pname" title={file.path}>{name}</span>
        <span className="fv-meta">{fmtSize(file.size)} · {fmtWhen(file.mtime)}</span>
        {isMD && file.kind === "text" && <button className="fv-btn" onClick={() => setAsText((v) => !v)}>{asText ? "rendered" : "source"}</button>}
        <a className="fv-btn" href={fsUrl(file.path, "&raw=1&dl=1")}>download</a>
      </div>
      {file.truncated && <div className="fv-note">first 2 MB shown — download for the rest</div>}
      <div className="fv-pbody" ref={boxRef}><div data-zoom style={{ zoom }}>{body}</div></div>
      <window.ZoomBadge zoom={zoom} onReset={resetZoom} />
    </div>
  );
}

function FilesView({ agents, view, onSwitch, theme, onTheme }) {
  const [path, setPath] = useState(pathFromHash);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [filter, setFilter] = useState("");
  const [hidden, setHidden] = useState(() => localStorage.getItem("aa.fsHidden") === "1");
  const listRef = useRef(null);

  useEffect(() => { localStorage.setItem("aa.fsHidden", hidden ? "1" : "0"); }, [hidden]);
  useEffect(() => {
    const onHash = () => { if (location.hash.startsWith("#files")) setPath(pathFromHash()); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    let off = false;
    setErr("");
    fetch(fsUrl(path)).then((r) => r.ok ? r.json() : r.text().then((t) => Promise.reject(t.trim() || "HTTP " + r.status)))
      .then((d) => { if (off) return; setData(d); setFilter(""); if (d.dir && listRef.current) listRef.current.scrollTop = 0; })
      .catch((e) => { if (!off) setErr(String(e)); });
    return () => { off = true; };
  }, [path]);

  const go = (p) => { if (p === path) return; history.pushState(null, "", "#files=" + encodeURIComponent(p)); setPath(p); };
  const home = data && data.home;
  const dirPath = data ? (data.dir ? data.path : data.parent) : null;
  const file = data && !data.dir ? data : null;
  const [listing, setListing] = useState(null);
  useEffect(() => { if (data && data.dir) setListing(data); }, [data]);
  useEffect(() => {
    if (!file || (listing && listing.path === file.parent)) return;
    fetch(fsUrl(file.parent)).then((r) => r.ok ? r.json() : null).then((d) => d && setListing(d)).catch(() => {});
  }, [file && file.path]);

  const places = useMemo(() => {
    const seen = new Set();
    const out = [{ label: "~", path: "~" }, { label: "/", path: "/" }];
    ((window.ME || {}).guests || []).forEach((x) => out.push({ label: "@" + x.name, path: x.work, title: "@" + x.name + "'s work folder" }));
    (agents || []).forEach((a) => {
      if (!a.cwd || seen.has(a.cwd)) return;
      seen.add(a.cwd);
      out.push({ label: a.cwd.split("/").pop(), path: a.cwd, title: a.cwd });
    });
    return out;
  }, [agents]);

  const crumbs = useMemo(() => {
    if (!dirPath) return [];
    const parts = [];
    let base = "";
    if (home && (dirPath === home || dirPath.startsWith(home + "/"))) {
      parts.push({ label: "~", path: home });
      base = home;
    } else parts.push({ label: "/", path: "/" });
    dirPath.slice(base.length).split("/").filter(Boolean).forEach((seg) => {
      base = (base === "/" ? "" : base) + "/" + seg;
      parts.push({ label: seg, path: base });
    });
    return parts;
  }, [dirPath, home]);

  const entries = useMemo(() => {
    if (!listing) return [];
    const f = filter.trim().toLowerCase();
    return listing.entries.filter((e) => (hidden || e.name[0] !== ".") && (!f || e.name.toLowerCase().includes(f)));
  }, [listing, filter, hidden]);
  const join = (dir, name) => (dir === "/" ? "" : dir) + "/" + name;

  return (
    <div className={"files-view" + (file ? " has-file" : "")}>
      {window.ViewSwitch && React.createElement(window.ViewSwitch, { view, onSwitch, theme, onTheme })}
      <div className="fv-places">
        {places.map((p) => (
          <button key={p.path} className={"fv-place" + (dirPath && (dirPath === p.path || (p.path === "~" && dirPath === home)) ? " on" : "")} title={p.title || p.path} onClick={() => go(p.path)}>{p.label}</button>
        ))}
      </div>
      <div className="fv-main">
        <div className="fv-list">
          <div className="fv-crumbs">
            {crumbs.map((c, i) => (
              <React.Fragment key={c.path}>
                {i > 0 && <span className="fv-sep">/</span>}
                <button className="fv-crumb" onClick={() => go(c.path)}>{c.label}</button>
              </React.Fragment>
            ))}
          </div>
          <div className="fv-tools">
            <input className="fv-filter" value={filter} placeholder="filter" onChange={(e) => setFilter(e.target.value)} />
            <button className={"fv-btn" + (hidden ? " on" : "")} title="show dotfiles" onClick={() => setHidden((v) => !v)}>.*</button>
            {dirPath && dirPath !== "/" && <button className="fv-btn" title="parent folder" onClick={() => go(listing && listing.parent ? listing.parent : "/")}>..</button>}
          </div>
          {err && <div className="fv-err">{err}</div>}
          <div className="fv-rows" ref={listRef}>
            {entries.map((e) => {
              const p = join(listing.path, e.name);
              return (
                <button key={e.name} className={"fv-row" + (e.dir ? " dir" : "") + (file && file.path === p ? " on" : "")} onClick={() => go(p)}>
                  <span className="fv-ico"><Glyph dir={e.dir} /></span>
                  <span className="fv-name">{e.name}{e.link ? " ↪" : ""}</span>
                  <span className="fv-size">{e.dir ? "" : fmtSize(e.size)}</span>
                  <span className="fv-when">{e.mtime && !e.mtime.startsWith("0001") ? fmtWhen(e.mtime) : ""}</span>
                </button>
              );
            })}
            {listing && !entries.length && <div className="fv-note">{filter ? "nothing matches" : "empty folder"}</div>}
          </div>
        </div>
        {file && <Preview file={file} home={home} onClose={() => go(file.parent)} />}
      </div>
    </div>
  );
}

window.FilesView = FilesView;
})();
