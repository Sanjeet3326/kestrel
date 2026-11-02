import { useEffect, useState } from 'react';
import type { Session, SessionRow } from '@shared/types';
import { api, errMsg } from '../lib/api';
import { fmtDate, fmtTime } from '../lib/format';
import { useApp } from '../context';
import { Markdown, Spinner } from '../components/ui';

const duration = (s: { startedAt: number; endedAt?: number; savedAt?: number }) => fmtTime((s.endedAt ?? s.savedAt ?? s.startedAt) - s.startedAt);

export function Sessions() {
  const { go } = useApp();
  const [list, setList] = useState<SessionRow[] | null>(null);
  useEffect(() => { void api.invoke('sessions:list').then(setList); }, []);
  return (
    <>
      <h1>Past sessions</h1>
      <p className="sub">Transcripts, AI notes and action items from your calls.</p>
      <div className="list">
        {list?.length === 0 && <p className="muted">No sessions yet.</p>}
        {list?.map((s) => (
          <div key={s.id} className="card" data-id={s.id} onClick={() => go({ name: 'session', id: s.id })}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b>{s.title}</b>
              <span>{s.status === 'live' && <><span className="pill" style={{ color: 'var(--warn)' }}>interrupted</span> </>}<span className="pill">{s.mode}</span></span>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>{fmtDate(s.startedAt)} · {duration(s)}</div>
            {s.summary && <div style={{ marginTop: 6 }}>{s.summary.slice(0, 220)}{s.summary.length > 220 ? '…' : ''}</div>}
          </div>
        ))}
      </div>
    </>
  );
}

function toMarkdown(s: Session): string {
  const sm = s.summary;
  const li = (a?: string[]) => (a?.length ? a.map((x) => `- ${x}`).join('\n') : '- (none)');
  return `# ${s.title}\n\n${fmtDate(s.startedAt)} · ${s.mode} · ${duration(s)}\n\n## Summary\n${sm?.summary || '(none)'}\n\n## Key points\n${li(sm?.keyPoints)}\n\n## Action items\n${li(sm?.actionItems)}\n\n${sm?.feedback ? `## Feedback\n${sm.feedback}\n\n` : ''}## Transcript\n${s.transcript.map((e) => `**[${fmtTime(e.t)}] ${e.speaker === 'me' ? 'Me' : 'Them'}:** ${e.text}`).join('\n\n')}\n\n## AI suggestions\n${s.answers.map((a) => `### ${a.question}\n${a.answer}`).join('\n\n')}\n`;
}

export function SessionDetail({ id }: { id: string }) {
  const { go, toast } = useApp();
  const [s, setS] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api.invoke('sessions:get', id).then((x) => (x ? setS(x) : go({ name: 'sessions' }))); }, [id, go]);
  if (!s) return null;
  const sm = s.summary;
  const List = ({ items }: { items?: string[] }) => (items?.length ? <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="muted">None.</p>);

  async function regenerate() {
    if (!s) return;
    setBusy(true);
    try { const summary = await api.invoke('session:summarize', s); const next = { ...s, summary }; await api.invoke('sessions:save', next); setS(next); } catch (e) { toast(errMsg(e), true); }
    setBusy(false);
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>{s.title}</h1>
        <div className="row">
          <button className="btn small" disabled={busy} onClick={() => void regenerate()}>{busy ? <><Spinner /> Working…</> : 'Regenerate notes'}</button>
          <button className="btn small" onClick={async () => { const p = await api.invoke('sessions:export', { name: s.title, markdown: toMarkdown(s) }); if (p) toast('Saved to ' + p); }}>Export .md</button>
          <button className="btn small danger" onClick={async () => { if (confirm('Delete this session permanently?')) { await api.invoke('sessions:delete', s.id); go({ name: 'sessions' }); } }}>Delete</button>
        </div>
      </div>
      <p className="sub">{fmtDate(s.startedAt)} · {s.mode} · {duration(s)} · {s.model ?? ''}</p>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Summary</h2><p>{sm?.summary || 'No notes generated.'}</p>
        <h2>Key points</h2><List items={sm?.keyPoints} />
        <h2>Action items</h2><List items={sm?.actionItems} />
        {!!sm?.questionsAsked?.length && <><h2>Questions asked</h2><List items={sm.questionsAsked} /></>}
        {sm?.feedback && <><h2>Feedback</h2><p>{sm.feedback}</p></>}
      </div>
      <h2>Transcript</h2>
      <div className="card">
        {s.transcript.length === 0 && <p className="muted">Empty.</p>}
        {s.transcript.map((e, i) => <p key={i} className={'utt ' + e.speaker}><b>{e.speaker === 'me' ? 'Me' : 'Them'}</b><span className="muted">{fmtTime(e.t)}</span> {e.text}</p>)}
      </div>
      <h2>AI suggestions ({s.answers.length})</h2>
      {s.answers.map((a, i) => <div key={i} className="answer"><div className="q">{a.question}</div><Markdown text={a.answer} /></div>)}
    </>
  );
}
