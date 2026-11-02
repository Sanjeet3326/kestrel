import { useEffect, useState } from 'react';
import type { Profile as ProfileT } from '@shared/types';
import { api, errMsg } from '../lib/api';
import { useApp } from '../context';

export function ProfileFields({ p, onChange }: { p: ProfileT; onChange(p: ProfileT): void }) {
  const { toast } = useApp();
  async function importResume() {
    try { const t = await api.invoke('resume:import'); if (t != null) { onChange({ ...p, resume: t }); toast('Resume imported. Review it, then save.'); } } catch (e) { toast(errMsg(e), true); }
  }
  return (
    <>
      <div className="grid">
        <label>Name<input id="pName" value={p.name} onChange={(e) => onChange({ ...p, name: e.target.value })} /></label>
        <label>Headline<input id="pHead" value={p.headline} placeholder="Backend engineer, 6 yrs, fintech" onChange={(e) => onChange({ ...p, headline: e.target.value })} /></label>
      </div>
      <label style={{ marginTop: 10 }}>Key skills and terms <span className="muted">(also helps transcription spell them right)</span>
        <input id="pSkills" value={p.skills} placeholder="Go, Kafka, PostgreSQL, AWS, system design" onChange={(e) => onChange({ ...p, skills: e.target.value })} />
      </label>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}><b>Resume</b><button className="btn small" type="button" id="pImport" onClick={() => void importResume()}>Import PDF / TXT</button></div>
      <textarea id="pResume" rows={14} value={p.resume} placeholder="Paste your resume, or import a file." onChange={(e) => onChange({ ...p, resume: e.target.value })} />
    </>
  );
}

export function Profile() {
  const { toast } = useApp();
  const [p, setP] = useState<ProfileT | null>(null);
  useEffect(() => { void api.invoke('profile:get').then(setP); }, []);
  if (!p) return null;
  return (
    <>
      <h1>Profile &amp; resume</h1>
      <p className="sub">Used to personalise every answer. Stored locally on this computer.</p>
      <ProfileFields p={p} onChange={setP} />
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" id="pSave" onClick={async () => { await api.invoke('profile:save', p); toast('Profile saved.'); }}>Save profile</button>
      </div>
    </>
  );
}
