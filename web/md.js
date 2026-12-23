/* ============================================================
   tiny markdown → html  (exports window.mdToHtml)
   supports: # headings, **bold**, *italic*, `code`, ```fences```,
   > quote, - / 1. lists, [text](url) and bare http(s) links, --- hr, paragraphs
   ============================================================ */
(function () {
  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  /* bare http(s) addresses, minus trailing punctuation */
  const URL_RE = /\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g;
  const link = (u, text) => '<a href="' + u.replace(/"/g, "%22") + '" target="_blank" rel="noopener">' + (text || u) + "</a>";
  function inline(s, repo) {
    s = esc(s);
    /* links and code are set aside first, so emphasis and #NN never reach into them */
    const kept = [], keep = (h) => "\u0000" + (kept.push(h) - 1) + "\u0000";
    s = s.replace(/`([^`]+)`/g, (_, c) => keep("<code>" + c.replace(URL_RE, (u) => link(u)) + "</code>"));
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => keep(link(u, t)));
    s = s.replace(URL_RE, (u) => keep(link(u)));
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    // GitHub-style #NN references → tagged so React can attach a PR hovercard + status
    s = s.replace(/(^|[^\w&#])#(\d+)\b/g, '$1<a class="gh-ref" data-num="$2">#$2</a>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[+i]);
  }
  /* plain text with its addresses as links, for React: ["text", {url}, …] */
  window.linkParts = (t) => {
    const out = [];
    let last = 0;
    String(t || "").replace(URL_RE, (u, at) => { out.push(t.slice(last, at), { url: u }); last = at + u.length; return u; });
    out.push(String(t || "").slice(last));
    return out;
  };
  window.mdToHtml = function (src, repo) {
    if (!src) return "";
    const lines = src.replace(/\r/g, "").split("\n");
    let html = "", i = 0, listType = null;
    const closeList = () => { if (listType) { html += "</" + listType + ">"; listType = null; } };
    while (i < lines.length) {
      let ln = lines[i];
      // code fence
      if (/^```/.test(ln)) {
        closeList();
        let buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) { buf.push(esc(lines[i])); i++; }
        i++;
        html += "<pre><code>" + buf.join("\n") + "</code></pre>";
        continue;
      }
      if (/^\s*$/.test(ln)) { closeList(); i++; continue; }
      let m;
      if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) { closeList(); html += "<h" + m[1].length + ">" + inline(m[2], repo) + "</h" + m[1].length + ">"; i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(ln)) { closeList(); html += "<hr>"; i++; continue; }
      if ((m = ln.match(/^\s*>\s?(.*)$/))) { closeList(); html += "<blockquote>" + inline(m[1], repo) + "</blockquote>"; i++; continue; }
      if ((m = ln.match(/^\s*[-*+]\s+(.*)$/))) {
        if (listType !== "ul") { closeList(); html += "<ul>"; listType = "ul"; }
        html += "<li>" + inline(m[1], repo) + "</li>"; i++; continue;
      }
      if ((m = ln.match(/^\s*\d+\.\s+(.*)$/))) {
        if (listType !== "ol") { closeList(); html += "<ol>"; listType = "ol"; }
        html += "<li>" + inline(m[1], repo) + "</li>"; i++; continue;
      }
      // paragraph (gather consecutive plain lines)
      closeList();
      let para = [ln];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,4}\s|```|\s*>|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])) {
        para.push(lines[i]); i++;
      }
      html += "<p>" + para.map(function(l){return inline(l, repo);}).join("<br>") + "</p>";
    }
    closeList();
    return html;
  };
})();
