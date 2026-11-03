// Answer panel overlay. Shows one answer at a time (each new answer drops down from the top and streams in), or, on
// the transcript hotkey, the live transcript. Movable (grip or arrange mode), resizable (corner in arrange mode),
// compact mode; position is saved per monitor.
import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { OverlayConfig, PanelLine, PanelView } from '@shared/ipc';
import { api } from '../lib/api';
import { Markdown } from '../components/ui';

interface Ans { reqId: string; label: string; text: string; done: boolean; error?: string; meta?: string; prepared?: boolean }
interface Notice { text: string; isError: boolean; id: number }
interface CaptionState { speaker: 'me' | 'them'; text: string; final: boolean; at: number }

const SAMPLE: Ans = {
  reqId: 'sample', label: 'Example question: Tell me about yourself', done: true,
  text: '**Answers appear here.**\n- Drag anywhere to move this panel\n- Drag the blue corner to resize it\n- Press Done when it looks right',
};

export function Overlay() {
  const [answers, setAnswers] = useState<Ans[]>([]);
  const [index, setIndex] = useState(-1);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [arranging, setArranging] = useState(false);
  const [compact, setCompact] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [more, setMore] = useState(false);
  const [caption, setCaption] = useState<CaptionState | null>(null);
  const [view, setView] = useState<PanelView>('answers');
  const [lines, setLines] = useState<PanelLine[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PanelView>('answers');
  viewRef.current = view;
  const keysRef = useRef<Record<string, string>>({});
  keysRef.current = keys;
  const stick = useRef(true); // transcript view follows new lines unless you scrolled up
  const dragging = useRef(false);
  const count = useRef(0);
  count.current = answers.length;

  const showNotice = useCallback((text: string, isError = false, ms = 3500) => {
    const id = Date.now();
    setNotice({ text, isError, id });
    setTimeout(() => setNotice((n) => (n?.id === id ? null : n)), ms);
  }, []);

  useEffect(() => {
    const upd = (reqId: string, fn: (a: Ans) => Ans) => setAnswers((list) => list.map((a) => (a.reqId === reqId ? fn(a) : a)));
    const applyConfig = ({ fontSize, compact: c, keys: k, greet }: OverlayConfig) => {
      setKeys(k);
      document.documentElement.style.setProperty('--base-fs', fontSize + 'px');
      document.documentElement.style.setProperty('--fs', fontSize + 'px');
      setCompact(c);
      if (greet) showNotice(`● Listening  ·  ${k.answer} answer  ·  ${k.transcript} transcript  ·  ${k.arrange} move panel  ·  ${k.end} end`, false, 7000);
    };
    const offs = [
      api.on('ov:config', applyConfig),
      api.on('ov:start', ({ reqId, label }) => {
        setAnswers((list) => [...list, { reqId, label, text: '', done: false }].slice(-50));
        setIndex(Math.min(count.current, 49));
        // Reading the transcript: don't yank the view away, just say an answer is ready.
        if (viewRef.current === 'transcript') showNotice(`New answer ready  ·  ${keysRef.current.transcript ?? ''} to view`, false, 6000);
      }),
      api.on('ov:view', (v) => { setView(v); stick.current = true; }),
      api.on('ov:transcript', ({ lines: l }) => setLines(l)),
      api.on('ov:delta', ({ reqId, text }) => upd(reqId, (a) => ({ ...a, text: a.text + text }))),
      api.on('ov:done', ({ reqId, text, aborted, prepared, firstTokenMs }) => upd(reqId, (a) => ({
        ...a, done: true, prepared: !!prepared,
        text: prepared && text ? text : aborted && !a.text ? '_Stopped._' : a.text,
        meta: aborted ? 'stopped' : `${((firstTokenMs ?? 0) / 1000).toFixed(1)}s`,
      }))),
      api.on('ov:error', ({ reqId, message }) => upd(reqId, (a) => ({ ...a, done: true, error: message }))),
      api.on('ov:notice', ({ text, isError }) => showNotice(text, isError)),
      api.on('ov:arrange', (on) => { setArranging(on); if (!on) showNotice('Panel position saved for this screen', false, 2000); }),
      api.on('ov:compact', setCompact),
      api.on('ov:caption', (c) => setCaption({ ...c, at: Date.now() })),
      api.on('ov:key', (action) => {
        const sc = scroller.current;
        const step = Math.round((sc?.clientHeight ?? 300) * 0.6);
        if (action === 'scroll-down') sc?.scrollBy({ top: step, behavior: 'smooth' });
        if (action === 'scroll-up') sc?.scrollBy({ top: -step, behavior: 'smooth' });
        if (action === 'prev') setIndex((i) => Math.max(0, i - 1));
        if (action === 'next') setIndex((i) => Math.min(count.current - 1, i + 1));
      }),
    ];
    // Listeners are attached now: ask for the current state (settings, transcript so far, view).
    void api.invoke('overlay:ready').then(({ config, transcript, view: v }) => {
      applyConfig(config);
      if (transcript) setLines(transcript.lines);
      setView(v);
    });
    return () => offs.forEach((off) => off());
  }, [showNotice]);

  const current = answers[index] ?? (arranging ? SAMPLE : null);
  const showTranscript = view === 'transcript';

  // Transcript view: stay pinned to the newest line unless you scrolled up to read.
  useEffect(() => {
    const sc = scroller.current;
    if (showTranscript && sc && stick.current) sc.scrollTop = sc.scrollHeight;
  }, [lines, showTranscript]);

  // Captions fade out a few seconds after the last words.
  useEffect(() => {
    if (!caption) return;
    const t = setTimeout(() => setCaption((c) => (c?.at === caption.at ? null : c)), caption.final ? 4000 : 8000);
    return () => clearTimeout(t);
  }, [caption]);

  // "N more" hint when the answer is taller than the panel.
  useEffect(() => {
    const sc = scroller.current;
    const check = () => {
      const below = sc ? sc.scrollHeight - sc.scrollTop - sc.clientHeight : 0;
      setMore(below > 4);
      stick.current = below < 40;
    };
    check();
    const t = setTimeout(check, 400);
    sc?.addEventListener('scroll', check);
    return () => { clearTimeout(t); sc?.removeEventListener('scroll', check); };
  }, [current?.text, current?.done, compact, lines, showTranscript]);

  useEffect(() => {
    document.body.classList.toggle('arranging', arranging);
    document.body.classList.toggle('compact', compact);
    document.body.classList.toggle('empty', !current && !showTranscript);
  }, [arranging, compact, current, showTranscript]);

  // ---------- drag to move / resize ----------
  function startDrag(e: RPointerEvent<HTMLElement>, mode: 'move' | 'resize') {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragging.current = true;
    const sx = e.screenX;
    const sy = e.screenY;
    let start: { x: number; y: number; width: number; height: number } | undefined;
    let pending: typeof start;
    let frame = 0;
    void api.invoke('overlay:getBounds').then((b) => { start = b; });
    const move = (ev: PointerEvent) => {
      if (!start) return;
      const dx = ev.screenX - sx;
      const dy = ev.screenY - sy;
      pending = mode === 'move'
        ? { x: start.x + dx, y: start.y + dy, width: start.width, height: start.height }
        : { x: start.x, y: start.y, width: start.width + dx, height: start.height + dy };
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (pending) api.send('overlay:setBounds', pending); });
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      dragging.current = false;
      api.send('overlay:commit', undefined);
      if (!document.body.classList.contains('arranging') && !el.matches(':hover')) api.send('overlay:interactive', false);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  const pos = (answers.length > 1 && current !== SAMPLE ? `${index + 1}/${answers.length}   ` : '') + (more ? `${keys['scroll-down'] ?? ''} more` : '');

  return (
    <div id="frame" onPointerDown={(e) => { if (arranging) startDrag(e, 'move'); }}>
      {arranging && (
        <div id="arrangeBar">
          <span className="hint">Drag to move · drag the corner to resize</span>
          <button id="bCompact" type="button" className={compact ? 'on' : ''} onPointerDown={(e) => e.stopPropagation()} onClick={() => api.send('overlay:compact', !compact)}>Compact</button>
          <button id="bDone" type="button" className="primary" onPointerDown={(e) => e.stopPropagation()} onClick={() => api.send('overlay:arrange', false)}>Done</button>
        </div>
      )}
      <div id="stage">
        {showTranscript && (
          <div key="transcript" className="panel transcript-panel">
            <div className="q">Live transcript  ·  {keys.transcript} back to answers</div>
            <div className="scroller" ref={scroller}>
              {lines.length === 0 && <p className="tline idle">Listening… what's said appears here.</p>}
              {lines.map((l) => (
                <p key={l.id} className={`tline ${l.speaker}${l.partial ? ' partial' : ''}${l.pending ? ' pending' : ''}`}>
                  <b>{l.speaker === 'me' ? 'You' : 'Them'}</b>{l.pending ? 'transcribing…' : l.text}
                </p>
              ))}
            </div>
            <div className="foot">
              <span className="meta">Answers keep coming automatically</span>
              <span className="pos">{more ? `${keys['scroll-down'] ?? ''} more` : ''}</span>
            </div>
          </div>
        )}
        {!showTranscript && current && (
          <div key={current.reqId} className={'panel' + (current.done ? '' : ' streaming')}>
            <div className="q">{current.label === 'Screen' ? 'Screen analysis' : current.label}</div>
            <div className="scroller" ref={scroller}>
              {current.error ? <div className="body"><p className="err">{current.error}</p></div> : <Markdown text={current.text} done={current.done} />}
            </div>
            <div className="foot">
              <span className={'meta' + (current.prepared ? ' tag-prepared' : '')}>{current.prepared ? '✓ Your prepared answer' : current.meta ?? ''}</span>
              <span className="pos">{pos}</span>
            </div>
          </div>
        )}
      </div>
      {caption && !showTranscript && (
        <div id="caption" className={caption.final ? 'final' : 'live'}>
          <b>{caption.speaker === 'me' ? 'You' : 'Them'}</b> {caption.text.length > 160 ? '…' + caption.text.slice(-160) : caption.text}
        </div>
      )}
      <div id="notice" className={notice ? 'show' + (notice.isError ? ' error' : '') : ''}>{notice?.text}</div>
      <div id="grip" title="Drag to move"
        onMouseEnter={() => api.send('overlay:interactive', true)}
        onMouseLeave={() => { if (!dragging.current) api.send('overlay:interactive', false); }}
        onPointerDown={(e) => startDrag(e, 'move')} />
      {arranging && <div id="resize" title="Drag to resize" onPointerDown={(e) => startDrag(e, 'resize')} />}
    </div>
  );
}
