/* Tiny, safe Markdown -> HTML renderer for streamed answers (escapes all HTML first). UMD. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Md = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  }
  function render(md) {
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    const out = [];
    let list = null; // 'ul' | 'ol'
    let fence = null; // { lang, buf }
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const line of lines) {
      if (fence) {
        if (/^\s*```/.test(line)) {
          const body = fence.buf.join('\n');
          if (fence.lang === 'mermaid') out.push(`<div class="mermaid-src" data-src="${esc(body)}"><pre><code>${esc(body)}</code></pre></div>`);
          else out.push(`<pre class="code"><code data-lang="${esc(fence.lang)}">${esc(body)}</code></pre>`);
          fence = null;
        } else fence.buf.push(line);
        continue;
      }
      const f = line.match(/^\s*```\s*([\w+#-]*)/);
      if (f) { closeList(); fence = { lang: (f[1] || '').toLowerCase(), buf: [] }; continue; }
      const h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) { closeList(); const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }
      const ul = line.match(/^\s*[-*•]\s+(.*)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        const kind = ul ? 'ul' : 'ol';
        if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
        out.push(`<li>${inline((ul || ol)[1])}</li>`);
        continue;
      }
      if (!line.trim()) { closeList(); continue; }
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
    if (fence) out.push(`<pre class="code"><code>${esc(fence.buf.join('\n'))}</code></pre>`); // still streaming
    closeList();
    return out.join('');
  }
  return { render, esc };
});
