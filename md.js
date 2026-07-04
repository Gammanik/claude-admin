/* ============================================================
   tiny markdown → html  (exports window.mdToHtml)
   supports: # headings, **bold**, *italic*, `code`, ```fences```,
   > quote, - / 1. lists, [text](url), --- hr, paragraphs
   ============================================================ */
(function () {
  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function inline(s, repo) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    // GitHub-style #NN references → tagged so React can attach a PR hovercard + status
    s = s.replace(/(^|[^\w&#])#(\d+)\b/g, '$1<a class="gh-ref" data-num="$2">#$2</a>');
    return s;
  }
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
