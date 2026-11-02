import { useRef, useState } from 'react';
import type { MockFeedback } from '@shared/types';
import { api, errMsg } from '../lib/api';
import { recordOnce } from '../lib/audio';
import { lastSession, useApp } from '../context';
import { Markdown, Select, Spinner } from '../components/ui';

const KINDS: [string, string][] = [['mixed behavioral and technical', 'Mixed'], ['behavioral', 'Behavioral'], ['technical', 'Technical'], ['system design', 'System design']];

export function Mock() {
  const { toast } = useApp();
  const l = lastSession();
  const [form, setForm] = useState({ role: l.role ?? '', company: l.company ?? '', jd: l.instructions ?? '', kind: KINDS[0][0], count: '5' });
  const [questions, setQuestions] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);

  async function generate() {
    setLoading(true);
    try { const r = await api.invoke('mock:questions', { ...form, count: Number(form.count) }); setQuestions(r.questions.slice(0, Number(form.count))); } catch (e) { toast(errMsg(e), true); }
    setLoading(false);
  }

  return (
    <>
      <h1>Mock interview</h1>
      <p className="sub">Practise with AI-generated questions for the role, answer by voice or text, and get scored feedback.</p>
      <div className="grid">
        <label>Position<input value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} /></label>
        <label>Company<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
        <label>Focus<Select value={form.kind} onChange={(v) => setForm({ ...form, kind: v })} options={KINDS} /></label>
        <label>Questions<Select value={form.count} onChange={(v) => setForm({ ...form, count: v })} options={[['3', '3'], ['5', '5'], ['8', '8']]} /></label>
      </div>
      <h2>Job description</h2>
      <textarea rows={6} maxLength={20000} value={form.jd} onChange={(e) => setForm({ ...form, jd: e.target.value })} />
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={loading} onClick={() => void generate()}>{loading ? <><Spinner /> Generating…</> : questions ? 'Regenerate questions' : 'Generate questions'}</button>
      </div>
      {questions && <MockRun key={questions.join('|')} role={form.role} questions={questions} />}
    </>
  );
}

function MockRun({ role, questions }: { role: string; questions: string[] }) {
  const { toast } = useApp();
  const [i, setI] = useState(0);
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState<MockFeedback | null>(null);
  const [results, setResults] = useState<(MockFeedback & { question: string })[]>([]);
  const [busy, setBusy] = useState<'rec' | 'stt' | 'score' | null>(null);
  const rec = useRef<{ stop(): Promise<Blob> } | null>(null);

  const next = () => { setI(i + 1); setAnswer(''); setFeedback(null); };

  async function toggleRecord() {
    try {
      if (!rec.current) { rec.current = await recordOnce(); setBusy('rec'); return; }
      setBusy('stt');
      const blob = await rec.current.stop();
      rec.current = null;
      const text = await api.invoke('audio:transcribe', { audio: await blob.arrayBuffer(), mimeType: blob.type, language: 'auto' });
      setAnswer((a) => (a + ' ' + text).trim());
    } catch (e) { toast(errMsg(e), true); rec.current = null; }
    setBusy(null);
  }

  async function score() {
    if (!answer.trim()) { toast('Answer first.'); return; }
    setBusy('score');
    try { const fb = await api.invoke('mock:feedback', { role, question: questions[i], answer }); setFeedback(fb); setResults((r) => [...r, { ...fb, question: questions[i] }]); } catch (e) { toast(errMsg(e), true); }
    setBusy(null);
  }

  if (i >= questions.length) {
    const avg = results.reduce((a, r) => a + (Number(r.score) || 0), 0) / (results.length || 1);
    return (
      <div className="card" style={{ marginTop: 18 }}>
        <div className="score">{avg.toFixed(1)} / 10</div>
        <p className="muted">Average across {results.length} answers.</p>
        {results.map((r, n) => <p key={n}><b>Q{n + 1}.</b> {r.question} — <b>{r.score}</b>/10</p>)}
      </div>
    );
  }
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="muted">Question {i + 1} of {questions.length}</div>
      <h2 style={{ marginTop: 4 }}>{questions[i]}</h2>
      <textarea rows={6} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Type your answer, or record it." />
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn" disabled={busy === 'stt' || busy === 'score'} onClick={() => void toggleRecord()}>{busy === 'rec' ? '■ Stop & transcribe' : busy === 'stt' ? <><Spinner /> Transcribing…</> : '● Record answer'}</button>
        {!feedback && <button className="btn primary" disabled={!!busy} onClick={() => void score()}>{busy === 'score' ? <><Spinner /> Scoring…</> : 'Get feedback'}</button>}
        <button className="btn" onClick={next}>Skip</button>
      </div>
      {feedback && (
        <div style={{ marginTop: 12 }}>
          <div className="score">{feedback.score}/10</div>
          <h2>Strengths</h2><ul>{feedback.strengths?.map((x, n) => <li key={n}>{x}</li>)}</ul>
          <h2>Improve</h2><ul>{feedback.improvements?.map((x, n) => <li key={n}>{x}</li>)}</ul>
          <h2>Stronger answer</h2><div className="answer"><Markdown text={feedback.betterAnswer ?? ''} /></div>
          <button className="btn primary" onClick={next}>{i + 1 < questions.length ? 'Next question' : 'See results'}</button>
        </div>
      )}
    </div>
  );
}
