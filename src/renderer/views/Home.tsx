import { useEffect, useState } from 'react';
import type { ConnectionInfo, PrepSummary, Profile, SessionCtx, SessionRow } from '@shared/types';
import { api, errMsg, isMac } from '../lib/api';
import { LANGUAGES, fmtDate } from '../lib/format';
import { lastSession, saveLastSession, useApp } from '../context';
import { AudioCheck, SourceSelects, useInputs } from '../components/AudioCheck';
import { ConnectionLine, Notice, Select, Spinner } from '../components/ui';

const MODES: [string, string][] = [['interview', 'Job interview'], ['sales', 'Sales call'], ['client', 'Client call'], ['meeting', 'Meeting']];

function initialCtx(): SessionCtx {
  const l = lastSession();
  return {
    prepId: l.prepId ?? '', mode: l.mode ?? 'interview', company: l.company ?? '', role: l.role ?? '', language: l.language ?? 'en',
    style: l.style ?? 'concise', instructions: l.instructions ?? '', useResume: l.useResume !== false, autoAnswer: l.autoAnswer !== false,
    transcribeMe: l.transcribeMe !== false, themSource: l.themSource ?? 'system', micSource: l.micSource ?? '',
  };
}

export function Home() {
  const { go, toast, startLive, keys } = useApp();
  const [ctx, setCtx] = useState<SessionCtx>(initialCtx);
  const [conn, setConn] = useState<ConnectionInfo | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [packs, setPacks] = useState<PrepSummary[]>([]);
  const [interrupted, setInterrupted] = useState<SessionRow[]>([]);
  const [starting, setStarting] = useState(false);
  const inputs = useInputs();
  const set = <K extends keyof SessionCtx>(k: K, v: SessionCtx[K]) => setCtx((c) => ({ ...c, [k]: v }));

  const load = async () => {
    const [c, p, list, sessions] = await Promise.all([
      api.invoke('connection:describe'), api.invoke('profile:get'), api.invoke('prep:list'), api.invoke('sessions:list'),
    ]);
    setConn(c); setProfile(p); setPacks(list); setInterrupted(sessions.filter((s) => s.status === 'live'));
  };
  useEffect(() => { void load(); }, []);

  async function pickPack(id: string) {
    set('prepId', id);
    if (!id) return;
    const pack = await api.invoke('prep:get', id);
    if (!pack) return;
    setCtx((c) => ({
      ...c, prepId: id, mode: 'interview', company: pack.company || c.company, role: pack.role || c.role,
      instructions: !c.instructions.trim() && pack.jd ? pack.jd.slice(0, 20000) : c.instructions,
    }));
  }

  async function start() {
    saveLastSession(ctx);
    if (!conn?.ai.ok || !conn.stt.ok) { toast('Finish the API setup in Settings first.', true); return; }
    setStarting(true);
    try { await startLive(ctx); } catch (e) { setStarting(false); toast(errMsg(e), true); }
  }

  // Interrupted (crashed / force-quit) sessions: resume recording, or close them out with notes.
  async function recover(id: string, act: 'resume' | 'finish' | 'discard') {
    const s = await api.invoke('sessions:get', id);
    if (!s) return load();
    if (act === 'discard') {
      if (!confirm('Delete this interrupted session and its transcript?')) return;
      await api.invoke('sessions:delete', id);
      return load();
    }
    if (act === 'resume') {
      if (!s.ctx) { toast('This session cannot be resumed; use "Save & write notes".', true); return; }
      try { await startLive(s.ctx, s); } catch (e) { toast(errMsg(e), true); }
      return;
    }
    s.status = 'done';
    s.endedAt = s.savedAt ?? Date.now();
    if (s.transcript.length) { try { s.summary = await api.invoke('session:summarize', s); } catch (e) { toast('Could not generate notes: ' + errMsg(e), true); } }
    await api.invoke('sessions:save', s);
    go({ name: 'session', id });
  }

  return (
    <>
      <h1>New session</h1>
      <p className="sub">Kestrel listens to both sides of the call, detects questions, and suggests answers grounded in your resume, stories and notes.</p>
      {interrupted.map((x) => <RecoverCard key={x.id} row={x} onAct={(a) => recover(x.id, a)} />)}
      {conn && (
        <div className="card row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
          <div><div className="muted" style={{ fontSize: 12 }}>AI for answers</div><ConnectionLine {...conn.ai} /></div>
          <div><div className="muted" style={{ fontSize: 12 }}>Transcription</div><ConnectionLine {...conn.stt} /></div>
          <button className="btn small" onClick={() => go({ name: 'settings' })}>Change in Settings</button>
        </div>
      )}
      {profile && !profile.resume && <Notice>No resume saved yet. Add one under <b>Profile &amp; resume</b> for personalised answers.</Notice>}
      <div className="grid">
        <label>Prep pack
          <select id="prepId" value={ctx.prepId} onChange={(e) => void pickPack(e.target.value)}>
            <option value="">None</option>
            {packs.map((p) => <option key={p.id} value={p.id}>{[p.company, p.role].filter(Boolean).join(' · ') || 'Untitled'} ({p.approved}/{p.total} approved)</option>)}
          </select>
        </label>
        <label>Session type<Select id="mode" value={ctx.mode} onChange={(v) => set('mode', v as SessionCtx['mode'])} options={MODES} /></label>
        <label>Company<input id="company" value={ctx.company} placeholder="Acme Corp" onChange={(e) => set('company', e.target.value)} /></label>
        <label>Position / topic<input id="role" value={ctx.role} placeholder="Senior Backend Engineer" onChange={(e) => set('role', e.target.value)} /></label>
        <label>Language<Select id="language" value={ctx.language} onChange={(v) => set('language', v)} options={LANGUAGES} /></label>
        <label>Answer style<Select id="style" value={ctx.style} onChange={(v) => set('style', v as SessionCtx['style'])} options={[['concise', 'Concise'], ['detailed', 'Detailed']]} /></label>
        <SourceSelects inputs={inputs} themSource={ctx.themSource} micSource={ctx.micSource} isMac={isMac}
          onThem={(v) => set('themSource', v)} onMic={(v) => set('micSource', v)} />
      </div>
      <h2>Instructions &amp; job description</h2>
      <textarea id="instructions" maxLength={20000} rows={7} value={ctx.instructions} onChange={(e) => set('instructions', e.target.value)}
        placeholder="Paste the job description, call agenda, product notes, or guidance like: “Emphasise my AWS and Kafka experience. Keep answers under 30 seconds.”" />
      <div className="counter">{ctx.instructions.length.toLocaleString()} / 20,000</div>
      <div className="row" style={{ margin: '10px 0 18px' }}>
        {([['useResume', 'Use my resume'], ['autoAnswer', 'Auto-answer detected questions'], ['transcribeMe', 'Transcribe my side']] as const).map(([k, l]) => (
          <label key={k} className="check"><input type="checkbox" id={k} checked={ctx[k]} onChange={(e) => set(k, e.target.checked)} /> {l}</label>
        ))}
      </div>
      <div style={{ marginBottom: 16 }}>
        <AudioCheck themSource={ctx.themSource} micSource={ctx.micSource} language={ctx.language} />
      </div>
      <div className="row">
        <button className="btn primary" id="start" disabled={starting} onClick={() => void start()}>Start session</button>
        {starting && <span className="muted"><Spinner /> Connecting audio…</span>}
      </div>
      <Notice>
        When the session starts this window hides and only answers appear at the top of your screen. The transcript is
        recorded in the background; press <b>{keys.transcript}</b> to show it live in the panel (press again for answers).{' '}
        <b>{keys.answer}</b> answer now · <b>{keys.screenshot}</b> analyze screen · <b>{keys['scroll-down']}</b> scroll ·{' '}
        <b>{keys.prev}</b>/<b>{keys.next}</b> previous/next answer · <b>{keys['toggle-visibility']}</b> hide/show ·{' '}
        <b>{keys.arrange}</b> move/resize panel · <b>{keys.compact}</b> compact · <b>{keys.end}</b> end session. Change them in Settings.
      </Notice>
      <Notice>
        Let the other participants know when you are transcribing a call, and follow the rules of the interview, exam or meeting
        you are in. The answer panel is a normal window and appears in screen shares.
      </Notice>
    </>
  );
}

function RecoverCard({ row, onAct }: { row: SessionRow; onAct(a: 'resume' | 'finish' | 'discard'): Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (a: 'resume' | 'finish' | 'discard') => { setBusy(a); try { await onAct(a); } finally { setBusy(null); } };
  return (
    <div className="card recover" data-id={row.id}>
      <div><b>Interrupted session:</b> {row.title || 'Untitled'} · {row.lines} transcript lines · last saved {fmtDate(row.savedAt)}</div>
      <p className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>Kestrel closed before this session ended. Nothing was lost up to the last autosave.</p>
      <div className="row">
        <button className="btn small primary" data-act="resume" disabled={!!busy} onClick={() => void act('resume')}>{busy === 'resume' ? <><Spinner /> Reconnecting…</> : 'Resume session'}</button>
        <button className="btn small" data-act="finish" disabled={!!busy} onClick={() => void act('finish')}>{busy === 'finish' ? <><Spinner /> Writing notes…</> : 'Save & write notes'}</button>
        <button className="btn small danger" data-act="discard" disabled={!!busy} onClick={() => void act('discard')}>Discard</button>
      </div>
    </div>
  );
}
