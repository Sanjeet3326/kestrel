/* Deterministic ATS keyword match between a job description and a resume. UMD. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Ats = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const STOP = new Set(('a an and are as at be by for from has have in is it its of on or that the to was were will with you your we our ' +
    'this they their them us who what which while within about across able ability also any all can more must not other ' +
    'such than these those through up using use used work working team teams role job candidate company years year experience ' +
    'strong excellent good great new including include includes etc well per like based plus preferred required requirements ' +
    'responsibilities responsible qualifications skills skill knowledge understanding familiarity proven ideal looking join ' +
    'help build develop ensure across into over day days time environment opportunity people business') .split(' '));

  function tokenize(text) {
    return String(text || '').toLowerCase()
      .replace(/[^a-z0-9+#./\s-]/g, ' ')
      .split(/\s+/)
      .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
      .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t));
  }

  function extractKeywords(jd, limit = 40) {
    const toks = tokenize(jd);
    const freq = new Map();
    toks.forEach((t) => freq.set(t, (freq.get(t) || 0) + 1));
    for (let i = 0; i < toks.length - 1; i++) {
      const bg = toks[i] + ' ' + toks[i + 1];
      freq.set(bg, (freq.get(bg) || 0) + 1);
    }
    return [...freq.entries()]
      .filter(([k, n]) => (k.includes(' ') ? n >= 2 : k.length > 2 || /[+#]/.test(k)))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([k]) => k);
  }

  function scoreResume(jd, resume) {
    const keywords = extractKeywords(jd);
    const resumeText = ' ' + tokenize(resume).join(' ') + ' ';
    const matched = [];
    const missing = [];
    keywords.forEach((k) => (resumeText.includes(' ' + k + ' ') ? matched : missing).push(k));
    const score = keywords.length ? Math.round((matched.length / keywords.length) * 100) : 0;
    return { score, matched, missing };
  }

  return { tokenize, extractKeywords, scoreResume };
});
