// Live audio check: level meters for both sides plus the words actually transcribed from each.
import { useEffect, useRef, useState } from 'react';
import type { Speaker } from '@shared/types';
import { api, errMsg, uid } from '../lib/api';
import { SegmentRecorder, getMicStream, getThemStream, listInputs, type InputDevice } from '../lib/audio';
import { Meter } from './ui';
import { logInfo, logWarn } from '../lib/logging';

interface Line { id: string; who: Speaker; text: string; ms?: number; error?: boolean; pending: boolean }
interface Level { value: number; threshold: number; voiced: boolean; status: string }

const idle: Level = { value: 0, threshold: 0.0128, voiced: false, status: 'not started' };

export function AudioCheck({ themSource, micSource, language, onHeard }: {
  themSource: string; micSource: string; language: string; onHeard?(who: Speaker, text: string): void;
}) {
  const [running, setRunning] = useState(false);
  const [levels, setLevels] = useState<Record<Speaker, Level>>({ them: idle, me: idle });
  const [lines, setLines] = useState<Line[]>([]);
  const recs = useRef<SegmentRecorder[] | null>(null);
  const heardRef = useRef(onHeard);
  heardRef.current = onHeard;

  const stop = () => {
    recs.current?.forEach((r) => r.stop());
    recs.current = null;
    setRunning(false);
  };
  useEffect(() => stop, []); // stop recording when leaving the page

  const status = (who: Speaker, s: string) => setLevels((l) => ({ ...l, [who]: { ...l[who], status: s } }));

  async function start() {
    stop();
    const mine: SegmentRecorder[] = [];
    recs.current = mine;
    setRunning(true);
    setLines([]);
    const make = (stream: MediaStream, who: Speaker) => new SegmentRecorder(stream, {
      label: who,
      onLevel: (v, info) => setLevels((l) => ({
        ...l, [who]: { value: v, threshold: info.threshold, voiced: info.voiced, status: info.voiced ? 'hearing speech' : v > 0.01 ? 'background sound' : 'silent' },
      })),
      onEnded: () => status(who, 'stopped'),
      onSegment: async (blob) => {
        const id = uid();
        setLines((ls) => [{ id, who, text: '', pending: true }, ...ls]);
        const t0 = performance.now();
        try {
          const text = await api.invoke('audio:transcribe', { audio: await blob.arrayBuffer(), mimeType: blob.type, language });
          setLines((ls) => ls.map((x) => (x.id === id ? { ...x, pending: false, text: text || '(nothing recognised)', ms: performance.now() - t0 } : x)));
          if (text) heardRef.current?.(who, text);
        } catch (e) {
          logWarn(`audio check: transcription failed: ${errMsg(e)}`);
          setLines((ls) => ls.map((x) => (x.id === id ? { ...x, pending: false, text: errMsg(e), error: true } : x)));
        }
      },
    });
    try { mine.push(make(await getThemStream(themSource), 'them')); } catch (e) { status('them', errMsg(e)); logWarn(`audio check: their audio unavailable: ${errMsg(e)}`); }
    try { mine.push(make(await getMicStream(micSource), 'me')); } catch (e) { status('me', errMsg(e)); logWarn(`audio check: microphone unavailable: ${errMsg(e)}`); }
    logInfo(`audio check started · ${mine.length} source(s) · their audio: ${themSource === 'system' ? 'system' : 'input device'}`);
    if (recs.current !== mine) { mine.forEach((r) => r.stop()); return; } // stopped while starting
    await Promise.all(mine.map((r) => r.start()));
  }

  return (
    <div className="card audio-check">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>Check your audio</b>
        <button className="btn small ac-btn" type="button" onClick={() => (running ? stop() : void start())}>{running ? 'Stop test' : 'Start audio test'}</button>
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>
        Play any video with talking (that's "Them"), then say a sentence yourself ("Me"). The bars should cross the white line
        while someone talks, and the words should appear below.
      </p>
      <div className="grid">
        {(['them', 'me'] as const).map((who) => (
          <div key={who}>
            <div className="meter-label">{who === 'me' ? 'Me' : 'Them'}</div>
            <Meter big value={levels[who].value} threshold={levels[who].threshold} voiced={levels[who].voiced} />{' '}
            <span className="muted ac-status" data-who={who} style={{ fontSize: 12 }}>{levels[who].status}</span>
          </div>
        ))}
      </div>
      <div className="ac-lines" style={{ marginTop: 8 }}>
        {lines.map((l) => (
          <p key={l.id} className={'utt ' + l.who}>
            <b>{l.who === 'me' ? 'Me' : 'Them'}</b>
            {l.pending ? <span className="muted">transcribing…</span>
              : l.error ? <span style={{ color: 'var(--bad)' }}>{l.text}</span>
                : <>{l.text} <span className="muted" style={{ fontSize: 11 }}>{((l.ms ?? 0) / 1000).toFixed(1)}s</span></>}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Audio source pickers ("Their audio" / "My microphone"), shared by New Session and the setup wizard. */
export function useInputs(): InputDevice[] {
  const [inputs, setInputs] = useState<InputDevice[]>([]);
  useEffect(() => { void listInputs().then(setInputs).catch(() => setInputs([])); }, []);
  return inputs;
}

export function SourceSelects({ inputs, themSource, micSource, onThem, onMic, isMac }: {
  inputs: InputDevice[]; themSource: string; micSource: string; onThem(v: string): void; onMic(v: string): void; isMac: boolean;
}) {
  return (
    <>
      <label>Their audio
        <select id="themSource" value={themSource} onChange={(e) => onThem(e.target.value)}>
          <option value="system">System audio{isMac ? ' (macOS picker)' : ''}</option>
          {inputs.map((d) => <option key={d.id} value={d.id}>Input: {d.label}</option>)}
        </select>
      </label>
      <label>My microphone
        <select id="micSource" value={micSource} onChange={(e) => onMic(e.target.value)}>
          <option value="">Default microphone</option>
          {inputs.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      </label>
    </>
  );
}
