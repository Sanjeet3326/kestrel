import { useEffect, useRef, useState } from 'react';
import type { PrepPack, PrepQuestion, PrepSummary, Profile, Story } from '@shared/types';
import { api, errMsg, uid } from '../lib/api';
import { fmtDate } from '../lib/format';
import { lastSession, saveLastSession, useApp } from '../context';
import { Notice, Spinner } from '../components/ui';

export const CATEGORIES = ['intro', 'behavioral', 'technical', 'role', 'company', 'situational', 'closing'] as const;
const CAT_LABEL: Record<string, string> = { intro: 'Intro', behavioral: 'Behavioral', technical: 'Technical', role: 'Role', company: 'Company & motivation', situational: 'Situational', closing: 'Questions to ask them' };
export const hasPlaceholder = (t?: string) => /\[add:[^\]]*\]/i.test(t ?? '');

/** Debounced autosave with a "Saved" flash. */
export function useAutosave<T>(value: T | null, save: (v: T) => Promise<unknown>, ms = 500) {
  const [savedAt, setSavedAt] = useState(0);
  const first = useRef(true);
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    if (value === null) return;
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => { void save(value).then(() => setSavedAt(Date.now())); }, ms);
    return () => clearTimeout(t);
  }, [value, save, ms]);
  const flush = async () => { if (latest.current !== null) { await save(latest.current); setSavedAt(Date.now()); } };
  return { savedAt, flush };
}

export function SavedFlag({ at }: { at: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => { if (!at) return; setShow(true); const t = setTimeout(() => setShow(false), 1200); return () => clearTimeout(t); }, [at]);
  return <span className={'saved' + (show ? ' on' : '')} id="savedFlag">Saved</span>;
}

export function PrepList() {
  const { go } = useApp();
  const [data, setData] = useState<{ packs: PrepSummary[]; stories: Story[]; profile: Profile } | null>(null);
  useEffect(() => {
    void Promise.all([api.invoke('prep:list'), api.invoke('stories:get'), api.invoke('profile:get')]).then(([packs, stories, profile]) => setData({ packs, stories, profile }));
  }, []);
  if (!data) return null;
  const approvedStories = data.stories.filter((x) => x.approved).length;
  return (
    <>
      <h1>Interview prep</h1>
      <p className="sub">Predict the questions for a specific interview, draft your answers from your real experience, and approve them.
        During the interview, an approved answer appears <b>instantly</b> when its question comes up.</p>
      {!data.profile.resume && <Notice>Add your resume under <b>Profile &amp; resume</b> first: everything here is built from it.</Notice>}
      <div className="row" style={{ marginBottom: 16 }}>
        <button className="btn primary" id="newPack" disabled={!data.profile.resume} onClick={() => go({ name: 'prep-new' })}>New prep pack</button>
        <button className="btn" id="toStories" onClick={() => go({ name: 'stories' })}>Story bank · {data.stories.length} stories, {approvedStories} approved</button>
      </div>
      <div className="list">
        {data.packs.length === 0 && <p className="muted">No prep packs yet. Create one for your next interview.</p>}
        {data.packs.map((p) => (
          <div key={p.id} className="card" data-id={p.id} onClick={() => go({ name: 'prep-pack', id: p.id })}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <b>{[p.company, p.role].filter(Boolean).join(' · ') || 'Untitled'}</b>
              <span className="muted" style={{ fontSize: 12 }}>{fmtDate(p.updatedAt)}</span>
            </div>
            <div className="progress"><i style={{ width: `${p.total ? Math.round((p.approved / p.total) * 100) : 0}%` }} /></div>
            <div className="muted" style={{ fontSize: 12 }}>{p.approved} of {p.total} answers approved</div>
          </div>
        ))}
      </div>
    </>
  );
}

interface Step { text: string; state: 'busy' | 'ok' | 'bad' }

export function PrepNew() {
  const { go, toast } = useApp();
  const l = lastSession();
  const [form, setForm] = useState({ company: l.company ?? '', role: l.role ?? '', jd: l.instructions ?? '', count: '25' });
  const [stories, setStories] = useState<Story[] | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [withStories, setWithStories] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void Promise.all([api.invoke('stories:get'), api.invoke('profile:get')]).then(([s, p]) => { setStories(s); setProfile(p); setWithStories(s.length === 0); });
  }, []);
  if (!stories || !profile) return null;
  const step = (text: string) => { setSteps((s) => [...s, { text, state: 'busy' }]); };
  const finish = (text: string, state: 'ok' | 'bad' = 'ok') => setSteps((s) => s.map((x, i) => (i === s.length - 1 ? { text, state } : x)));

  async function generate() {
    if (!form.role.trim() && !form.jd.trim()) { toast('Add at least the position or the job description.', true); return; }
    setBusy(true);
    setSteps([]);
    try {
      if (withStories) {
        step('Reading your resume and drafting STAR stories…');
        const before = (await api.invoke('stories:get')).length;
        const after = (await api.invoke('stories:fromResume')).length;
        finish(`Story bank: ${after - before} new stories drafted (${after} total)`);
      }
      step(`Predicting ${form.count} likely questions and drafting your answers… (about a minute)`);
      const pack = await api.invoke('prep:generate', { company: form.company.trim(), role: form.role.trim(), jd: form.jd, count: Number(form.count) });
      finish(`${pack.questions.length} questions ready for review`);
      go({ name: 'prep-pack', id: pack.id });
    } catch (e) {
      setSteps((s) => [...s.filter((x) => x.state !== 'busy'), { text: errMsg(e), state: 'bad' }]);
      setBusy(false);
    }
  }

  return (
    <>
      <h1>New prep pack</h1>
      <p className="sub">Kestrel reads your resume and the job description, predicts the most likely questions, and drafts an answer for each from your real experience. You review and approve them next.</p>
      <div className="grid">
        <label>Company<input id="pCompany" value={form.company} placeholder="Acme Corp" onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
        <label>Position<input id="pRole" value={form.role} placeholder="Senior Backend Engineer" onChange={(e) => setForm({ ...form, role: e.target.value })} /></label>
        <label>How many questions<select id="pCount" value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })}><option>20</option><option>25</option><option>30</option></select></label>
      </div>
      <h2>Job description</h2>
      <textarea id="pJd" rows={10} maxLength={20000} value={form.jd} onChange={(e) => setForm({ ...form, jd: e.target.value })} placeholder="Paste the full job description. The more detail, the better the predictions." />
      <label className="check" style={{ margin: '10px 0' }}>
        <input type="checkbox" id="pStories" checked={withStories} onChange={(e) => setWithStories(e.target.checked)} />
        {stories.length ? `Also add new stories from my resume to my story bank (you have ${stories.length})` : 'Build my story bank from my resume first (recommended)'}
      </label>
      <div className="row">
        <button className="btn primary" id="pGo" disabled={!profile.resume || busy} onClick={() => void generate()}>Generate prep pack</button>
        <button className="btn" onClick={() => go({ name: 'prep' })}>Cancel</button>
      </div>
      <div className="steps">
        {steps.map((s, i) => (
          <div key={i} className="step">{s.state === 'busy' ? <Spinner /> : s.state === 'ok' ? <span className="ok">✓</span> : <span className="bad">✕</span>} {s.text}</div>
        ))}
      </div>
    </>
  );
}

export function PrepPackView({ id }: { id: string }) {
  const { go, toast } = useApp();
  const [pack, setPack] = useState<PrepPack | null>(null);
  const [stories, setStories] = useState<Story[]>([]);
  const [filter, setFilter] = useState('all');
  const save = useRef((p: PrepPack) => api.invoke('prep:save', p)).current;
  const { savedAt, flush } = useAutosave(pack, save);
  useEffect(() => {
    void Promise.all([api.invoke('prep:get', id), api.invoke('stories:get')]).then(([p, s]) => { if (!p) go({ name: 'prep' }); else { setPack(p); setStories(s); } });
  }, [id, go]);
  if (!pack) return null;

  const update = (qid: string, patch: Partial<PrepQuestion>) => setPack((p) => p && ({ ...p, questions: p.questions.map((q) => (q.id === qid ? { ...q, ...patch } : q)) }));
  const ok = pack.questions.filter((q) => q.approved).length;
  const shown = pack.questions.filter((q) => filter === 'all' || q.category === filter);

  function approve(q: PrepQuestion, on: boolean) {
    if (on && !q.answer.trim()) { toast('Write an answer before approving it.', true); return; }
    if (on && hasPlaceholder(q.answer) && !confirm('This answer still has [add: …] placeholders. Approve it anyway?')) return;
    update(q.id, { approved: on });
  }
  function approveAll() {
    if (!pack) return;
    const ready = (q: PrepQuestion) => q.answer.trim() && !hasPlaceholder(q.answer);
    const pending = pack.questions.filter((q) => !q.approved);
    const skipped = pending.filter((q) => !ready(q)).length;
    setPack({ ...pack, questions: pack.questions.map((q) => (ready(q) ? { ...q, approved: true } : q)) });
    toast(skipped ? `Approved ${pending.length - skipped}. ${skipped} still need your input ([add: …] or empty).` : 'All answers approved.');
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>{[pack.company, pack.role].filter(Boolean).join(' · ') || 'Prep pack'}</h1>
          <div className="row">
            <div className="progress" style={{ width: 200 }}><i style={{ width: `${pack.questions.length ? Math.round((ok / pack.questions.length) * 100) : 0}%` }} /></div>
            <span className="muted" id="stats">{ok} of {pack.questions.length} approved</span><SavedFlag at={savedAt} />
          </div>
        </div>
        <div className="row">
          <button className="btn primary" id="useIt" onClick={async () => {
            await flush();
            saveLastSession({ prepId: pack.id, company: pack.company, role: pack.role, mode: 'interview', ...(pack.jd ? { instructions: pack.jd.slice(0, 20000) } : {}) });
            go({ name: 'home' });
          }}>Use in a session</button>
          <button className="btn" id="approveAll" onClick={approveAll}>Approve all</button>
          <button className="btn" id="addQ" onClick={() => setPack({ ...pack, questions: [{ id: uid(), question: '', category: filter === 'all' ? 'role' : filter, why: '', storyId: '', answer: '', approved: false }, ...pack.questions] })}>Add question</button>
          <button className="btn danger" id="delPack" onClick={async () => { if (confirm('Delete this prep pack?')) { await api.invoke('prep:delete', pack.id); go({ name: 'prep' }); } }}>Delete</button>
        </div>
      </div>
      <p className="sub" style={{ marginTop: 10 }}>Edit each answer until it sounds like you, then tick <b>Approved</b>. Only approved answers are used live, and an approved answer appears instantly when its question is asked.</p>
      <div className="chips" id="chips">
        {['all', ...CATEGORIES].map((c) => {
          const n = c === 'all' ? pack.questions.length : pack.questions.filter((q) => q.category === c).length;
          return n ? <button key={c} className={'chip' + (c === filter ? ' on' : '')} data-cat={c} onClick={() => setFilter(c)}>{c === 'all' ? 'All' : CAT_LABEL[c]} · {n}</button> : null;
        })}
      </div>
      <div id="qaList" className="list">
        {shown.length === 0 && <p className="muted">No questions in this category.</p>}
        {shown.map((q) => (
          <div key={q.id} className={'card qa' + (q.approved ? ' approved' : '')} data-id={q.id}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', gap: 10 }}>
              <input className="qa-q" value={q.question} placeholder="Question" onChange={(e) => update(q.id, { question: e.target.value })} />
              <select className="qa-cat" value={q.category} onChange={(e) => update(q.id, { category: e.target.value })}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{CAT_LABEL[c]}</option>)}
              </select>
            </div>
            {q.why && <div className="muted" style={{ fontSize: 12, margin: '4px 0' }}>Why it's likely: {q.why}</div>}
            <label style={{ margin: '6px 0' }}>Story used
              <select className="qa-story" value={q.storyId} onChange={(e) => update(q.id, { storyId: e.target.value })}>
                <option value="">None</option>
                {stories.map((st) => <option key={st.id} value={st.id}>{st.title}{st.approved ? '' : ' (not approved yet)'}</option>)}
              </select>
            </label>
            <textarea className="qa-a" rows={5} value={q.answer} placeholder="Your answer, in your own words" onChange={(e) => update(q.id, { answer: e.target.value })} />
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
              <label className="check"><input type="checkbox" className="qa-ok" checked={q.approved} onChange={(e) => approve(q, e.target.checked)} /> Approved: show this live when the question comes up</label>
              <span className="row">
                {hasPlaceholder(q.answer) && <span className="warn-tag">Fill in the [add: …] parts</span>}
                <button className="btn small danger qa-del" type="button" onClick={() => { if (confirm('Remove this question?')) setPack({ ...pack, questions: pack.questions.filter((x) => x.id !== q.id) }); }}>Remove</button>
              </span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
