import { useEffect, useRef, useState } from 'react';
import type { Profile, Story } from '@shared/types';
import { api, errMsg, uid } from '../lib/api';
import { useApp } from '../context';
import { Spinner } from '../components/ui';
import { SavedFlag, hasPlaceholder, useAutosave } from './Prep';

const FIELDS = [
  ['situation', 'Situation', 'Where and when; what was going on?'], ['task', 'Task', 'What were you responsible for?'],
  ['action', 'Action', 'What did YOU do, step by step?'], ['result', 'Result', 'What changed? Numbers if you have them.'],
] as const;
const anyPlaceholder = (st: Story) => FIELDS.some(([f]) => hasPlaceholder(st[f]));

export function Stories() {
  const { toast } = useApp();
  const [stories, setStories] = useState<Story[] | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [drafting, setDrafting] = useState(false);
  const save = useRef((list: Story[]) => api.invoke('stories:save', list)).current;
  const { savedAt, flush } = useAutosave(stories, save);
  useEffect(() => { void Promise.all([api.invoke('stories:get'), api.invoke('profile:get')]).then(([s, p]) => { setStories(s); setProfile(p); }); }, []);
  if (!stories || !profile) return null;

  const update = (id: string, patch: Partial<Story>) => setStories((l) => l && l.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  async function draft() {
    setDrafting(true);
    try {
      await flush();
      const before = stories?.length ?? 0;
      const next = await api.invoke('stories:fromResume');
      setStories(next);
      toast(`${next.length - before} new stories drafted. Review and approve them.`);
    } catch (e) { toast(errMsg(e), true); }
    setDrafting(false);
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><h1>Story bank</h1><span className="muted">{stories.length} stories · {stories.filter((x) => x.approved).length} approved</span> <SavedFlag at={savedAt} /></div>
        <div className="row">
          <button className="btn primary" id="fromResume" disabled={!profile.resume || drafting} onClick={() => void draft()}>{drafting ? <><Spinner /> Drafting from your resume…</> : 'Draft stories from my resume'}</button>
          <button className="btn" id="addStory" onClick={() => setStories([{ id: uid(), title: '', situation: '', task: '', action: '', result: '', skills: [], approved: false, source: 'manual', createdAt: Date.now() }, ...stories])}>Add a story</button>
        </div>
      </div>
      <p className="sub" style={{ marginTop: 10 }}>Your real experiences in STAR form (Situation, Task, Action, Result). Kestrel uses <b>approved</b> stories for behavioral questions, keeping your facts and wording. Drafts never invent facts; they leave <code>[add: …]</code> where your input is needed.</p>
      <div className="list" id="stList">
        {stories.length === 0 && <p className="muted">No stories yet. Draft them from your resume, or add your own.</p>}
        {stories.map((st) => (
          <div key={st.id} className={'card story' + (st.approved ? ' approved' : '')} data-id={st.id}>
            <div className="row" style={{ flexWrap: 'nowrap', gap: 10 }}>
              <input className="st-title" value={st.title} placeholder="Short memorable title, e.g. 'Payments outage at Foo'" onChange={(e) => update(st.id, { title: e.target.value })} />
              <input className="st-skills" value={st.skills.join(', ')} placeholder="Skills shown: leadership, Kafka…" onChange={(e) => update(st.id, { skills: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
            </div>
            <div className="star">
              {FIELDS.map(([f, l, ph]) => <label key={f}>{l}<textarea className="st-f" data-f={f} rows={3} placeholder={ph} value={st[f]} onChange={(e) => update(st.id, { [f]: e.target.value })} /></label>)}
            </div>
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
              <label className="check">
                <input type="checkbox" className="st-ok" checked={st.approved} onChange={(e) => {
                  if (e.target.checked && anyPlaceholder(st) && !confirm('This story still has [add: …] placeholders. Approve it anyway?')) return;
                  update(st.id, { approved: e.target.checked });
                }} /> Approved: use this story in live answers
              </label>
              <span className="row">
                {anyPlaceholder(st) && <span className="warn-tag">Fill in the [add: …] parts</span>}
                <button className="btn small danger st-del" type="button" onClick={() => { if (confirm(`Delete "${st.title}"?`)) setStories(stories.filter((x) => x.id !== st.id)); }}>Delete</button>
              </span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
