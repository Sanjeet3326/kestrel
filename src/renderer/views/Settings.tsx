import { useCallback, useEffect, useRef, useState } from 'react';
import * as Hotkeys from '@shared/hotkeys';
import type { ConnectionInfo, Settings } from '@shared/types';
import { api, errMsg, isMac } from '../lib/api';
import { useApp } from '../context';
import { Select, Spinner } from '../components/ui';

type Form = Pick<Settings, 'aiName' | 'aiKey' | 'aiModel' | 'aiBaseUrl' | 'sttSameAsAi' | 'sttName' | 'sttKey' | 'sttModel' | 'sttBaseUrl' | 'overlayFontSize' | 'overlayOpacity' | 'effort' | 'crashReports' | 'overlayCaptions'>;

export function SettingsView() {
  const { settings, saveSettings, toast, go } = useApp();
  const [f, setF] = useState<Form>(() => ({ ...settings }));
  const [hk, setHk] = useState<Record<string, string>>(() => Hotkeys.resolve(settings.hotkeys));
  const [hkErr, setHkErr] = useState<Record<string, { text: string; bad: boolean }>>({});
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [test, setTest] = useState<{ busy?: boolean; ok?: string; err?: string }>({});
  const [crash, setCrash] = useState<{ available: boolean; active: boolean } | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  const refreshInfo = () => api.invoke('connection:describe').then(setInfo);
  useEffect(() => { void refreshInfo(); void api.invoke('crash:status').then(setCrash); }, []);

  const checkHotkeys = useCallback(async (map: Record<string, string>) => {
    const errors = Hotkeys.validate(map);
    let taken: Record<string, string> = {};
    try { taken = await api.invoke('hotkeys:check', map); } catch { /* best effort */ }
    const out: Record<string, { text: string; bad: boolean }> = {};
    for (const id of Object.keys(map)) {
      if (errors[id]) out[id] = { text: errors[id], bad: true };
      else if (taken[id]) out[id] = { text: taken[id], bad: false };
    }
    setHkErr(out);
    return errors;
  }, []);
  useEffect(() => { void checkHotkeys(hk); }, [hk, checkHotkeys]);

  async function save(quiet = false) {
    const errors = await checkHotkeys(hk);
    if (Object.keys(errors).length) { toast('Fix the highlighted shortcuts first.', true); return false; }
    await saveSettings({ ...f, hotkeys: hk });
    await refreshInfo();
    if (!quiet) toast('Settings saved.');
    return true;
  }

  async function testConn() {
    setTest({ busy: true });
    try {
      if (!(await save(true))) { setTest({}); return; }
      const r = await api.invoke('connection:test');
      setTest({ ok: `Connected to ${r.label} · ${r.model} in ${(r.ms / 1000).toFixed(1)}s` });
    } catch (e) { setTest({ err: errMsg(e) }); }
  }

  async function copyDiagnostics() {
    try { await navigator.clipboard.writeText(await api.invoke('diagnostics:get')); toast('Diagnostics copied. Paste them into a bug report or message.'); } catch (e) { toast(errMsg(e), true); }
  }

  return (
    <>
      <h1>Settings</h1>
      <p className="sub">Type any AI service: its name, your API key and the model. Keys are encrypted with your OS keychain.</p>

      <h2>AI for answers</h2>
      <div className="grid">
        <label>API name<input id="aName" value={f.aiName} onChange={(e) => set('aiName', e.target.value)} placeholder="e.g. openai, claude, gemini, groq, deepseek, openrouter, ollama" /></label>
        <label>API key<input id="aKey" type="password" autoComplete="off" value={f.aiKey} onChange={(e) => set('aiKey', e.target.value)} placeholder="paste your key" /></label>
        <label>Model<input id="aModel" value={f.aiModel} onChange={(e) => set('aiModel', e.target.value)} placeholder="e.g. gpt-5, claude-opus-5-5, gemini-2.5-flash" /></label>
        <label>Base URL <span className="muted">(custom APIs only)</span><input id="aUrl" value={f.aiBaseUrl} onChange={(e) => set('aiBaseUrl', e.target.value)} placeholder="https://api.example.com/v1" /></label>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn" id="aTest" disabled={test.busy} onClick={() => void testConn()}>Test connection</button>
        <span id="aTestMsg" className="muted">
          {test.busy && <><Spinner /> Testing…</>}
          {test.ok && <span style={{ color: 'var(--good)' }}>{test.ok}</span>}
          {test.err && <span style={{ color: 'var(--bad)' }}>{test.err}</span>}
        </span>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>
        Known names fill in the URL for you: openai, anthropic/claude, google/gemini, groq, deepseek, openrouter, mistral, together,
        xai/grok, perplexity, fireworks, ollama, lm studio. Any other service that offers an OpenAI-compatible API works too: add its base URL.
      </p>

      <h2>Transcription (speech to text)</h2>
      <label className="check"><input type="checkbox" id="tSame" checked={f.sttSameAsAi} onChange={(e) => set('sttSameAsAi', e.target.checked)} /> Use the same API as above (works for OpenAI and Groq)</label>
      <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
        For <b>word-by-word live transcription</b>, untick this and enter <code>deepgram</code> as the API name with your Deepgram key
        (model blank = nova-3). Groq and OpenAI transcribe sentence by sentence instead.
      </p>
      {!f.sttSameAsAi && (
        <div className="grid" style={{ marginTop: 10 }}>
          <label>API name<input id="tName" value={f.sttName} onChange={(e) => set('sttName', e.target.value)} placeholder="e.g. deepgram, groq, openai" /></label>
          <label>API key<input id="tKey" type="password" autoComplete="off" value={f.sttKey} onChange={(e) => set('sttKey', e.target.value)} /></label>
          <label>Model <span className="muted">(blank = default)</span><input id="tModel" value={f.sttModel} onChange={(e) => set('sttModel', e.target.value)} placeholder="e.g. nova-3, whisper-large-v3-turbo, gpt-4o-transcribe" /></label>
          <label>Base URL <span className="muted">(optional)</span><input id="tUrl" value={f.sttBaseUrl} onChange={(e) => set('sttBaseUrl', e.target.value)} placeholder="https://api.example.com/v1" /></label>
        </div>
      )}
      {info && (
        <p className="muted" id="connInfo" style={{ fontSize: 12 }}>
          Answers: {info.ai.ok ? `${info.ai.label} · ${info.ai.model}${info.ai.baseUrl ? ' · ' + info.ai.baseUrl : ''}` : <span style={{ color: 'var(--bad)' }}>{info.ai.error}</span>}<br />
          Transcription: {info.stt.ok ? `${info.stt.label} · ${info.stt.model}${info.stt.baseUrl ? ' · ' + info.stt.baseUrl : ''} · ${info.stt.streaming ? 'live, word by word' : 'sentence by sentence'}` : <span style={{ color: 'var(--bad)' }}>{info.stt.error}</span>}
        </p>
      )}

      <h2>Answer panel</h2>
      <div className="grid">
        <label>Text size <input type="range" min={13} max={30} step={1} value={f.overlayFontSize} onChange={(e) => set('overlayFontSize', Number(e.target.value))} /></label>
        <label>Opacity <input type="range" min={0.4} max={1} step={0.02} value={f.overlayOpacity} onChange={(e) => set('overlayOpacity', Number(e.target.value))} /></label>
        <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" id="captions" checked={f.overlayCaptions} onChange={(e) => set('overlayCaptions', e.target.checked)} /> Show live captions under the answer</label>
        <label>Speed vs. depth (Claude models)<Select value={f.effort} onChange={(v) => set('effort', v as Form['effort'])} options={[['low', 'Fastest'], ['medium', 'Balanced'], ['high', 'Most thorough']]} /></label>
      </div>

      <h2>Keyboard shortcuts</h2>
      <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>Active only during a live session, so they never interfere with other apps otherwise. The one exception is “Hide / show Kestrel”, which works any time. Click a shortcut, then press the new key combination (Esc cancels).</p>
      <div className="hk-table">
        {Hotkeys.ACTIONS.map((a) => (
          <div key={a.id} className="hk-row">
            <span>{a.label}</span>
            <HotkeyButton id={a.id} accel={hk[a.id]} onChange={(v) => setHk((m) => ({ ...m, [a.id]: v }))} />
            <span className={'hk-err' + (hkErr[a.id] ? (hkErr[a.id].bad ? ' bad' : ' warn') : '')} data-id={a.id}>{hkErr[a.id]?.text}</span>
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 8 }}><button className="btn small" id="hkReset" type="button" onClick={() => setHk({ ...Hotkeys.DEFAULTS })}>Reset shortcuts to defaults</button></div>

      <h2>Privacy &amp; diagnostics</h2>
      <label className="check">
        <input type="checkbox" id="crashReports" checked={f.crashReports} disabled={!crash?.available} onChange={(e) => set('crashReports', e.target.checked)} />
        Send anonymous crash reports to help fix bugs
      </label>
      <p className="muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>
        {crash?.available
          ? <>Off unless you turn it on. Reports contain the error and app/OS versions only: never transcripts, answers, your resume, prompts or API keys. Takes effect after restarting Kestrel{crash.active ? ' (currently active)' : ''}.</>
          : <>Crash reporting isn't configured in this build. Errors are still written to the local log file below.</>}
      </p>
      <div className="row">
        <button className="btn small" id="copyDiag" type="button" onClick={() => void copyDiagnostics()}>Copy diagnostics</button>
        <button className="btn small" id="openLogs" type="button" onClick={() => void api.invoke('diagnostics:openLogs')}>Open log folder</button>
      </div>

      <h2>General</h2>
      <div className="row">
        <button className="btn small" id="resetPanel" type="button" onClick={async () => { await api.invoke('overlay:resetLayouts'); toast('The answer panel will start at the top centre again.'); }}>Reset answer panel position</button>
        <button className="btn small" id="rerunWizard" type="button" onClick={() => go({ name: 'welcome' })}>Run the setup wizard again</button>
      </div>
      <div className="row" style={{ marginTop: 16 }}><button className="btn primary" id="sSave" onClick={() => void save()}>Save settings</button></div>
    </>
  );
}

/** Click, then press a key combination. Esc cancels. */
function HotkeyButton({ id, accel, onChange }: { id: string; accel: string; onChange(v: string): void }) {
  const [capturing, setCapturing] = useState(false);
  const [partial, setPartial] = useState('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { setCapturing(false); return; }
      const next = Hotkeys.fromKeyEvent(e, isMac);
      if (!next) {
        setPartial([isMac ? (e.metaKey ? '⌘' : '') : (e.ctrlKey ? 'Ctrl+' : ''), e.altKey ? (isMac ? '⌥' : 'Alt+') : '', e.shiftKey ? (isMac ? '⇧' : 'Shift+') : ''].join('') + '…');
        return;
      }
      onChangeRef.current(next);
      setCapturing(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing]);

  return (
    <button type="button" className={'btn small hk' + (capturing ? ' capturing' : '')} data-id={id} onClick={() => { setPartial(''); setCapturing(true); }}>
      {capturing ? partial || 'Press keys…' : Hotkeys.format(accel, isMac)}
    </button>
  );
}
