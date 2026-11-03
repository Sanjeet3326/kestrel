/** Deterministic ATS keyword match between a job description and a resume. */

const STOP = new Set(('a an and are as at be by for from has have in is it its of on or that the to was were will with you your we our ' +
  'this they their them us who what which while within about across able ability also any all can more must not other ' +
  'such than these those through up using use used work working team teams role job candidate company years year experience ' +
  'strong excellent good great new including include includes etc well per like based plus preferred required requirements ' +
  'responsibilities responsible qualifications skills skill knowledge understanding familiarity proven ideal looking join ' +
  'help build develop ensure across into over day days time environment opportunity people business').split(' '));

export interface KeywordReport { score: number; matched: string[]; missing: string[] }

export function tokenize(text: string): string[] {
  return String(text ?? '').toLowerCase()
    .replace(/[^a-z0-9+#./\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t));
}

export function extractKeywords(jd: string, limit = 40): string[] {
  const toks = tokenize(jd);
  const freq = new Map<string, number>();
  toks.forEach((t) => freq.set(t, (freq.get(t) ?? 0) + 1));
  for (let i = 0; i < toks.length - 1; i++) {
    const bg = toks[i] + ' ' + toks[i + 1];
    freq.set(bg, (freq.get(bg) ?? 0) + 1);
  }
  return [...freq.entries()]
    .filter(([k, n]) => (k.includes(' ') ? n >= 2 : k.length > 2 || /[+#]/.test(k)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([k]) => k);
}

export function scoreResume(jd: string, resume: string): KeywordReport {
  const keywords = extractKeywords(jd);
  const resumeText = ' ' + tokenize(resume).join(' ') + ' ';
  const matched: string[] = [];
  const missing: string[] = [];
  keywords.forEach((k) => (resumeText.includes(' ' + k + ' ') ? matched : missing).push(k));
  const score = keywords.length ? Math.round((matched.length / keywords.length) * 100) : 0;
  return { score, matched, missing };
}
