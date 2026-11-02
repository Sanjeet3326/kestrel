import { useState } from 'react';
import type { KeywordReport } from '@shared/ats';
import type { AtsReview } from '@shared/types';
import { api, errMsg } from '../lib/api';
import { useApp } from '../context';
import { Notice, Spinner } from '../components/ui';

export function Ats() {
  const { toast } = useApp();
  const [jd, setJd] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ keywordReport: KeywordReport; review: AtsReview | null } | null>(null);

  async function run() {
    if (!jd.trim()) { toast('Paste a job description.'); return; }
    setBusy(true);
    try { setRes(await api.invoke('ats:score', { jd })); } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }
  const k = res?.keywordReport;
  const r = res?.review;
  return (
    <>
      <h1>Resume ATS check</h1>
      <p className="sub">Compares your saved resume to a job description: keyword coverage plus AI review and fixes.</p>
      <textarea rows={10} maxLength={20000} value={jd} onChange={(e) => setJd(e.target.value)} placeholder="Paste the job description" />
      <div className="row" style={{ marginTop: 10 }}><button className="btn primary" disabled={busy} onClick={() => void run()}>{busy ? <><Spinner /> Scoring…</> : 'Score my resume'}</button></div>
      {k && (
        <div style={{ marginTop: 18 }}>
          <div className="grid">
            <div className="card"><div className="muted">Keyword match</div><div className="score">{k.score}%</div></div>
            {r && !r.error && <div className="card"><div className="muted">AI overall</div><div className="score">{r.overall}</div><div>{r.verdict}</div></div>}
          </div>
          <h2>Matched</h2><div>{k.matched.length ? k.matched.map((x) => <span key={x} className="tag ok">{x}</span>) : <span className="muted">none</span>}</div>
          <h2>Missing</h2><div>{k.missing.length ? k.missing.map((x) => <span key={x} className="tag miss">{x}</span>) : <span className="muted">none</span>}</div>
          {r?.error && <Notice>AI review unavailable: {r.error}</Notice>}
          {!!r?.fixes?.length && <><h2>Suggested fixes</h2><ol>{r.fixes.map((x, i) => <li key={i}>{x}</li>)}</ol></>}
          {r?.rewrittenSummary && <><h2>Tailored summary</h2><div className="card">{r.rewrittenSummary}</div></>}
        </div>
      )}
    </>
  );
}
