// In-window view of a live session. The window is normally hidden (answers show in the overlay panel); this view is
// what you see if you bring the app window back during a session.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveSession } from '../lib/live';
import { fmtTime, langName } from '../lib/format';
import { useApp } from '../context';
import { Markdown, Meter } from '../components/ui';

export function LiveView({ session }: { session: LiveSession }) {
  const { endLive, keys } = useApp();
  const v = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [now, setNow] = useState(Date.now());
  const [ask, setAsk] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  useEffect(() => { const el = scroller.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) el.scrollTop = el.scrollHeight; }, [v.transcript]);

  if (v.ending) {
    return <div style={{ padding: 28 }}><h1>Wrapping up</h1><p className="sub"><span className="spinner" /> Finishing transcription and writing your notes…</p></div>;
  }
  return (
    <div className="live">
      <div className="live-bar">
        <span className="rec" /><span id="clock" className="muted">{fmtTime(now - v.startedAt)}</span>
        <span className="title">{v.ctx.company || 'Session'}{v.ctx.role ? ' · ' + v.ctx.role : ''}</span>
        <span className="meter-label">Them</span><span id="meter-them"><Meter value={v.levels.them} /></span>
        {v.hasMic && <><span className="meter-label">Me</span><span id="meter-me"><Meter value={v.levels.me} /></span></>}
        <label className="check" title="Generate answers automatically when a question is detected">
          <input type="checkbox" id="auto" checked={v.ctx.autoAnswer} onChange={(e) => session.setAutoAnswer(e.target.checked)} /> Auto
        </label>
        <button className="btn small" id="bAnswer" title={keys.answer} onClick={() => void session.manualAnswer()}>Answer</button>
        <button className="btn small" id="bScreen" title={keys.screenshot} onClick={() => void session.analyzeScreen(ask.trim())}>Analyze screen</button>
        <button className="btn small danger" id="bEnd" title={keys.end} onClick={() => void endLive()}>End</button>
      </div>
      <div className="live-body">
        <section className="pane">
          <div className="pane-head"><span>Live transcript</span><span className="pill">{langName(v.ctx.language)}</span></div>
          <div className="scroll" id="transcript" ref={scroller}>
            {v.transcript.length === 0 && <p className="muted">Listening… speech appears here a moment after each sentence.</p>}
            {v.transcript.map((e) => (
              <p key={e.id} className={`utt ${e.speaker}${e.pending || e.partial ? ' pending' : ''}${e.q ? ' q' : ''}`}>
                <b>{e.speaker === 'me' ? 'Me' : 'Them'}</b>{e.pending ? 'transcribing…' : e.text}
              </p>
            ))}
          </div>
        </section>
        <section className="pane">
          <div className="pane-head"><span>Suggestions</span></div>
          <div className="scroll" id="answers">
            {v.answers.map((a, i) => (
              <div key={a.reqId} className={'answer' + (i === 0 ? ' latest' : '')}>
                <div className="q">{a.label}</div>
                {a.status === 'error' ? <p style={{ color: 'var(--bad)' }}>{a.text}</p> : <Markdown text={a.text} done={a.status !== 'streaming'} />}
                <div className="meta">
                  <span className="status">{a.status === 'streaming' ? <span className="spinner" /> : a.meta}</span>
                  {a.status === 'streaming' && <button className="btn small stop" onClick={() => session.cancel(a.reqId)}>Stop</button>}
                </div>
              </div>
            ))}
          </div>
          <form className="ask" onSubmit={(e) => { e.preventDefault(); if (ask.trim()) { void session.answer(ask.trim(), 'typed'); setAsk(''); } }}>
            <input id="askInput" value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Type a question or note and press Enter…" />
            <button className="btn small">Ask</button>
          </form>
        </section>
      </div>
    </div>
  );
}
