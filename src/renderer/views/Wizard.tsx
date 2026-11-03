// First-run setup wizard: AI connection -> transcription -> audio check -> resume -> ready.
import { useEffect, useState, type ReactNode } from 'react';
import type { ConnectionInfo, Profile, Settings, Speaker } from '@shared/types';
import { api, errMsg, isMac } from '../lib/api';
import { LANGUAGES } from '../lib/format';
import { lastSession, saveLastSession, useApp } from '../context';
import { AudioCheck, SourceSelects, useInputs } from '../components/AudioCheck';
import { Select, Spinner } from '../components/ui';
import { ProfileFields } from './Profile';

// Shortcuts that only fill the text fields; any other API can still be typed in.
const QUICK: [string, string, string][] = [
  ['OpenAI', 'openai', 'gpt-5'], ['Claude', 'claude', 'claude-opus-5-5'], ['Gemini', 'gemini', 'gemini-2.5-flash'],
  ['Groq', 'groq', 'openai/gpt-oss-120b'], ['DeepSeek', 'deepseek', 'deepseek-chat'], ['OpenRouter', 'openrouter', 'anthropic/claude-opus-5-5'],
];
const STEPS = ['AI service', 'Transcription', 'Audio check', 'Your resume', 'Ready'];

function Frame({ step, children, back, next, nextId = 'wNext', skip, onBack, onNext, onSkip }: {
  step: number; children: ReactNode; back?: boolean; next?: string; nextId?: string; skip?: string; onBack?(): void; onNext?(): void; onSkip?(): void;
}) {
  return (
    <div className="wizard-wrap">
      <div className="wizard-head">
        <div className="brand"><span className="logo">◆</span> Kestrel setup</div>
        <div className="wsteps">{STEPS.map((n, i) => <span key={n} className={i + 1 < step ? 'done' : i + 1 === step ? 'on' : ''}>{i + 1}. {n}</span>)}</div>
      </div>
      <div className="wizard-body">{children}</div>
      <div className="wizard-foot">
        {back ? <button className="btn" id="wBack" type="button" onClick={onBack}>Back</button> : <span />}
        <span className="row">
          {skip && <button className="btn link" id="wSkip" type="button" onClick={onSkip}>{skip}</button>}
          {next && <button className="btn primary" id={nextId} type="button" onClick={onNext}>{next}</button>}
        </span>
      </div>
    </div>
  );
}

export function Wizard() {
  const { saveSettings, go, toast } = useApp();
  const [step, setStep] = useState(0);
  const [s, setS] = useState<Settings | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [conn, setConn] = useState<ConnectionInfo | null>(null);
  const [tested, setTested] = useState<{ busy?: boolean; ok?: string; err?: string }>({});
  const [separate, setSeparate] = useState(false);
  const [sttErr, setSttErr] = useState('');
  const [heard, setHeard] = useState<Record<Speaker, boolean>>({ them: false, me: false });
  const l = lastSession();
  const [audio, setAudio] = useState({ themSource: l.themSource ?? 'system', micSource: l.micSource ?? '', language: l.language ?? 'en' });
  const inputs = useInputs();

  useEffect(() => { void api.invoke('settings:get').then(setS); void api.invoke('profile:get').then(setProfile); }, []);
  useEffect(() => {
    if (step === 2 || step === 5) void api.invoke('connection:describe').then((c) => { setConn(c); if (step === 2) setSeparate(!s?.sttSameAsAi || !c.stt.ok); });
    if (step === 5) void saveSettings({ onboarded: true });
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s || !profile) return null;
  const setField = (patch: Partial<Settings>) => setS({ ...s, ...patch });
  const saveAi = () => api.invoke('settings:save', { aiName: s.aiName.trim(), aiKey: s.aiKey.trim(), aiModel: s.aiModel.trim(), aiBaseUrl: s.aiBaseUrl.trim() });

  async function testAi() {
    setTested({ busy: true });
    try { await saveAi(); const r = await api.invoke('connection:test'); setTested({ ok: `✓ Connected to ${r.label} · ${r.model} in ${(r.ms / 1000).toFixed(1)}s` }); } catch (e) { setTested({ err: errMsg(e) }); }
  }

  if (step === 0) {
    return (
      <Frame step={0} next="Get started" skip="Skip setup" onNext={() => setStep(1)}
        onSkip={async () => { await saveSettings({ onboarded: true }); go({ name: 'home' }); }}>
        <h1 style={{ fontSize: 26 }}>Welcome to Kestrel</h1>
        <p className="sub" style={{ fontSize: 15 }}>Let's get you ready in about two minutes. You'll:</p>
        <ol className="wlist">
          <li><b>Connect an AI service</b>: type its name, your API key and a model.</li>
          <li><b>Set up transcription</b> so Kestrel can hear the call.</li>
          <li><b>Check your audio</b>: both sides of the call, live.</li>
          <li><b>Add your resume</b> so answers are about <i>you</i>.</li>
        </ol>
      </Frame>
    );
  }
  if (step === 1) {
    return (
      <Frame step={1} back onBack={() => setStep(0)} next="Continue" skip="Continue without testing"
        onSkip={async () => { await saveAi(); setStep(2); }}
        onNext={async () => {
          await saveAi();
          const c = await api.invoke('connection:describe');
          if (!c.ai.ok) { toast(c.ai.error ?? 'Check the AI settings', true); return; }
          if (!tested.ok) { toast('Testing your connection first…'); await testAi(); return; }
          setStep(2);
        }}>
        <h1>Which AI service should write your answers?</h1>
        <p className="sub">Type any service. These buttons just fill in the fields for popular ones.</p>
        <div className="chips">
          {QUICK.map(([label, name, model]) => (
            <button key={name} className="chip" type="button" data-n={name} onClick={() => {
              setField({ aiName: name, aiBaseUrl: '', aiModel: !s.aiModel.trim() || QUICK.some((q) => q[2] === s.aiModel.trim()) ? model : s.aiModel });
              setTested({});
            }}>{label}</button>
          ))}
        </div>
        <div className="grid" style={{ marginTop: 12 }}>
          <label>API name<input id="aName" value={s.aiName} placeholder="e.g. openai, claude, groq, my-company-llm" onChange={(e) => { setField({ aiName: e.target.value }); setTested({}); }} /></label>
          <label>API key<input id="aKey" type="password" autoComplete="off" value={s.aiKey} placeholder="paste your key" onChange={(e) => { setField({ aiKey: e.target.value }); setTested({}); }} /></label>
          <label>Model<input id="aModel" value={s.aiModel} placeholder="e.g. gpt-5" onChange={(e) => { setField({ aiModel: e.target.value }); setTested({}); }} /></label>
          <label>Base URL <span className="muted">(only for services not listed)</span><input id="aUrl" value={s.aiBaseUrl} placeholder="https://api.example.com/v1" onChange={(e) => { setField({ aiBaseUrl: e.target.value }); setTested({}); }} /></label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" id="aTest" type="button" disabled={tested.busy} onClick={() => void testAi()}>Test connection</button>
          <span id="aMsg" className="muted">
            {tested.busy && <><Spinner /> Testing…</>}
            {tested.ok && <span style={{ color: 'var(--good)' }}>{tested.ok}</span>}
            {tested.err && <span style={{ color: 'var(--bad)' }}>{tested.err}</span>}
          </span>
        </div>
      </Frame>
    );
  }
  if (step === 2) {
    const sameWorks = s.sttSameAsAi && conn?.stt.ok;
    return (
      <Frame step={2} back onBack={() => setStep(1)} next="Continue" onNext={async () => {
        await api.invoke('settings:save', { sttSameAsAi: !separate, sttName: s.sttName.trim(), sttKey: s.sttKey.trim(), sttModel: s.sttModel.trim(), sttBaseUrl: s.sttBaseUrl.trim() });
        const c = await api.invoke('connection:describe');
        if (!c.stt.ok) { setSttErr(c.stt.error ?? ''); return; }
        setStep(3);
      }}>
        <h1>Transcription: turning speech into text</h1>
        {conn && (sameWorks
          ? <div className="okbox">✓ <b>{conn.stt.label}</b> can also transcribe speech (model <code>{conn.stt.model}</code>). Nothing else to do.</div>
          : <div className="notice">{conn.ai.label || 'Your AI service'} can't transcribe audio. Add a service that can, for example <b>Groq</b> (free tier) or <b>OpenAI</b>.</div>)}
        <p className="muted" style={{ fontSize: 13 }}>Want words to appear <b>live as people speak</b>? Tick the box below and enter <code>deepgram</code> with your Deepgram key (new accounts get free credit). Groq and OpenAI work sentence by sentence.</p>
        <label className="check" style={{ margin: '12px 0' }}><input type="checkbox" id="tSep" checked={separate} onChange={(e) => setSeparate(e.target.checked)} /> Use a different service for transcription</label>
        {separate && (
          <div className="grid" id="tFields">
            <label>API name<input id="tName" value={s.sttName} placeholder="deepgram, groq or openai" onChange={(e) => setField({ sttName: e.target.value })} /></label>
            <label>API key<input id="tKey" type="password" autoComplete="off" value={s.sttKey} onChange={(e) => setField({ sttKey: e.target.value })} /></label>
            <label>Model <span className="muted">(blank = default)</span><input id="tModel" value={s.sttModel} onChange={(e) => setField({ sttModel: e.target.value })} /></label>
            <label>Base URL <span className="muted">(optional)</span><input id="tUrl" value={s.sttBaseUrl} onChange={(e) => setField({ sttBaseUrl: e.target.value })} /></label>
          </div>
        )}
        {sttErr && <p style={{ color: 'var(--bad)', fontSize: 12 }}>{sttErr}</p>}
      </Frame>
    );
  }
  if (step === 3) {
    const remember = () => { saveLastSession(audio); setStep(4); };
    return (
      <Frame step={3} back onBack={() => setStep(2)} next="Continue" skip="Skip for now" onNext={remember} onSkip={remember}>
        <h1>Check your audio</h1>
        <p className="sub">Kestrel listens to two things: <b>them</b> (your computer's sound, i.e. the call) and <b>you</b> (your microphone). Wear headphones for the best results.</p>
        <div className="grid">
          <SourceSelects inputs={inputs} themSource={audio.themSource} micSource={audio.micSource} isMac={isMac}
            onThem={(v) => setAudio({ ...audio, themSource: v })} onMic={(v) => setAudio({ ...audio, micSource: v })} />
          <label>Interview language<Select value={audio.language} onChange={(v) => setAudio({ ...audio, language: v })} options={LANGUAGES} /></label>
        </div>
        <div id="wCheck" style={{ marginTop: 14 }}>
          <AudioCheck {...audio} onHeard={(who) => setHeard((h) => ({ ...h, [who]: true }))} />
        </div>
        <div id="wHeard" className="row" style={{ marginTop: 10 }}>
          {(['them', 'me'] as const).map((w) => <span key={w} className="pill" style={heard[w] ? { color: 'var(--good)' } : undefined}>{heard[w] ? '✓' : '○'} {w === 'me' ? 'Heard you' : 'Heard them'}</span>)}
        </div>
      </Frame>
    );
  }
  if (step === 4) {
    return (
      <Frame step={4} back onBack={() => setStep(3)} next="Continue" skip="Skip for now"
        onNext={async () => { await api.invoke('profile:save', profile); setStep(5); }} onSkip={() => setStep(5)}>
        <h1>Add your resume</h1>
        <p className="sub">Answers are built from your real experience, so this matters most. Kestrel never invents jobs or numbers that aren't here.</p>
        <ProfileFields p={profile} onChange={setProfile} />
      </Frame>
    );
  }
  const item = (ok: boolean, text: ReactNode) => <li className={ok ? 'ok' : 'todo'}>{ok ? '✓' : '○'} {text}</li>;
  const hasResume = !!profile.resume.trim();
  return (
    <Frame step={5} back onBack={() => setStep(4)} next="Go to New session" nextId="wHome" skip={hasResume ? 'Build an interview prep pack' : undefined}
      onNext={() => go({ name: 'home' })} onSkip={() => go({ name: 'prep-new' })}>
      <h1>You're ready</h1>
      <ul className="checklist">
        {item(!!conn?.ai.ok, conn?.ai.ok ? <>Answers by <b>{conn.ai.label}</b> · {conn.ai.model}</> : 'AI service not set (Settings)')}
        {item(!!conn?.stt.ok, conn?.stt.ok ? <>Transcription by <b>{conn.stt.label}</b> · {conn.stt.model}</> : 'Transcription not set (Settings)')}
        {item(heard.them && heard.me, heard.them && heard.me ? 'Audio checked on both sides' : 'Audio not fully checked: run the audio check on the New session page before your call')}
        {item(hasResume, hasResume ? 'Resume added' : 'No resume yet (Profile & resume)')}
      </ul>
      <h2>Next: prepare for a specific interview</h2>
      <p className="muted">Paste a job description and Kestrel predicts the questions, drafts answers from your real stories, and shows your approved answers instantly during the call.</p>
    </Frame>
  );
}
