// The live-session engine, independent of React: audio capture, transcription, echo removal, end-of-turn detection,
// prepared-answer matching, AI answers, autosave and audio reconnection. React views subscribe to its snapshots.
import * as Q from '@shared/question';
import type { AnswerRecord, PrepQuestion, Session, SessionCtx, Speaker } from '@shared/types';
import type { FailedHotkey } from '@shared/ipc';
import { api, errMsg, isMac, uid } from './api';
import { SegmentRecorder, getMicStream, getThemStream, type SegmentInfo } from './audio';
import { LiveTranscriber } from './streaming';
import { logInfo, logWarn } from './logging';

export interface LiveEntry {
  id: string; speaker: Speaker; text: string; t: number; pending: boolean;
  start?: number | null; end?: number; q?: boolean; answered?: boolean;
  partial?: boolean; // live words of a sentence still being spoken (streaming transcription)
}
export interface LiveAnswer {
  reqId: string; label: string; text: string; status: 'streaming' | 'done' | 'error' | 'stopped'; meta: string; prepared?: boolean;
}
export interface LiveView {
  id: string; ctx: SessionCtx; startedAt: number; transcript: LiveEntry[]; answers: LiveAnswer[];
  levels: Record<Speaker, number>; hasMic: boolean; ending: boolean;
}

export interface LiveDeps {
  notify(message: string, isError?: boolean): void;
  endKey(): string; // label of the "end session" hotkey, for messages
}

export class LiveSession {
  readonly id: string;
  readonly ctx: SessionCtx;
  readonly startedAt: number;
  private transcript: LiveEntry[];
  private records: AnswerRecord[];
  private recByReq = new Map<string, AnswerRecord>();
  private answers: LiveAnswer[] = [];
  private levels: Record<Speaker, number> = { them: 0, me: 0 };
  private themRec!: SegmentRecorder;
  private micRec: SegmentRecorder | null = null;
  private recorders: SegmentRecorder[] = [];
  private streaming = false; // Deepgram live transcription instead of per-sentence clips
  private transcribers: Partial<Record<Speaker, LiveTranscriber>> = {};
  private openEntry: Partial<Record<Speaker, LiveEntry>> = {};
  private prepared: PrepQuestion[] = [];
  private pendingJobs = new Set<Promise<void>>();
  private inflight = new Set<string>();
  private latestReq: string | null = null;
  private echoWarned = false;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private dirty = true;
  private ended = false;
  private ending = false;
  private conn: { provider?: string; model?: string } = {};
  private listeners = new Set<() => void>();
  private snap!: LiveView;
  private unsubs: (() => void)[] = [];
  private levelFrame = 0;
  private sentTranscript = '';
  private transcriptTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(ctx: SessionCtx, private readonly deps: LiveDeps, resume?: Session | null) {
    this.ctx = ctx;
    this.id = resume?.id ?? uid();
    this.startedAt = resume?.startedAt ?? Date.now();
    this.transcript = (resume?.transcript ?? []).map((e) => ({ ...e, id: uid(), pending: false }));
    this.records = resume?.answers ?? [];
    if (resume) this.markAnswered(); // don't auto-answer something from before the interruption
    this.publish();
  }

  /** Connect audio, start recording, hide the app and show the answer panel. */
  static async start(ctx: SessionCtx, deps: LiveDeps, resume?: Session | null): Promise<{ session: LiveSession; failedHotkeys: FailedHotkey[] }> {
    await api.invoke('permissions:check');
    const themStream = await getThemStream(ctx.themSource).catch((e: unknown) => { logWarn(`live: their audio unavailable: ${errMsg(e)}`); throw e; });
    let micStream: MediaStream | null = null;
    try { micStream = await getMicStream(ctx.micSource); } catch (e) {
      logWarn(`live: microphone unavailable: ${errMsg(e)}`);
      if (ctx.transcribeMe) deps.notify('Microphone unavailable: ' + errMsg(e), true);
    }
    const s = new LiveSession(ctx, deps, resume);
    const pack = ctx.prepId ? await api.invoke('prep:get', ctx.prepId).catch(() => null) : null;
    s.prepared = (pack?.questions ?? []).filter((x) => x.approved && x.answer);
    const info = await api.invoke('connection:describe');
    s.conn = { provider: info.ai.label, model: info.ai.model };
    s.streaming = !!info.stt.streaming;
    s.themRec = new SegmentRecorder(themStream, s.recorderOpts('them'));
    s.recorders.push(s.themRec);
    if (micStream && ctx.transcribeMe) {
      s.micRec = new SegmentRecorder(micStream, s.recorderOpts('me'));
      s.recorders.push(s.micRec);
    } else micStream?.getTracks().forEach((t) => t.stop());
    s.subscribeStreams();
    if (s.streaming) {
      // Live word-by-word transcription; the local recorders still provide levels and voice detection.
      s.transcribers.them = s.makeTranscriber('them', themStream);
      if (s.micRec && micStream) s.transcribers.me = s.makeTranscriber('me', micStream);
      try {
        await Promise.all(Object.values(s.transcribers).map((t) => t.start()));
      } catch (e) {
        s.recorders.forEach((r) => r.stop());
        Object.values(s.transcribers).forEach((t) => t.stop());
        throw new Error('Could not start live transcription: ' + errMsg(e));
      }
    }
    await Promise.all(s.recorders.map((r) => r.start()));
    const mode = await api.invoke('window:mode', 'live');
    if (resume) deps.notify('Session resumed. Recording again.');
    // Crash safety: write the session to disk every few seconds while anything changed.
    void s.autosave();
    s.timers.push(setInterval(() => void s.autosave(), 4000));
    // Watchdog: warn if nothing at all has been heard from the other side.
    const watchdog = setInterval(() => {
      if (s.ended) return;
      if (s.themRec.totalSpeechMs() > 0) { clearInterval(watchdog); return; }
      deps.notify(`No sound from the other person yet. Check "Their audio" (${ctx.themSource === 'system' ? 'system audio' : 'selected input'}) and your call's speaker output.`, true);
    }, 45000);
    s.timers.push(watchdog);
    logInfo(`live session ${resume ? 'resumed' : 'started'} · mic ${s.micRec ? 'on' : 'off'} · ${s.prepared.length} prepared answers · ${s.streaming ? 'live streaming' : 'per-sentence'} transcription`);
    s.publish();
    return { session: s, failedHotkeys: mode.failedHotkeys ?? [] };
  }

  // ---------- subscription (for React's useSyncExternalStore) ----------
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snap;
  private publish() {
    this.syncPanelTranscript();
    this.snap = {
      id: this.id, ctx: this.ctx, startedAt: this.startedAt, transcript: [...this.transcript], answers: [...this.answers],
      levels: { ...this.levels }, hasMic: !!this.micRec, ending: this.ending,
    };
    this.listeners.forEach((fn) => fn());
  }

  /** Keep the answer panel's transcript view current (it records whether or not the view is showing). */
  private syncPanelTranscript() {
    const recent = this.transcript.slice(-150);
    const sig = recent.map((e) => `${e.id}${e.pending ? 'p' : ''}${e.partial ? '~' : ''}${e.text.length}`).join('|');
    if (sig === this.sentTranscript || this.transcriptTimer) return;
    this.transcriptTimer = setTimeout(() => {
      this.transcriptTimer = null;
      const lines = this.transcript.slice(-150).map((e) => ({ id: e.id, speaker: e.speaker, text: e.text, partial: !!e.partial, pending: e.pending }));
      this.sentTranscript = lines.map((e) => `${e.id}${e.pending ? 'p' : ''}${e.partial ? '~' : ''}${e.text.length}`).join('|');
      if (!this.ended) api.send('overlay:transcript', { lines });
    }, 120);
  }

  private recorderOpts(label: Speaker) {
    return {
      label,
      record: !this.streaming,
      onSegment: (blob: Blob, who: Speaker, info: SegmentInfo) => this.onSegment(blob, who, info),
      onEnded: (who: Speaker, why?: 'muted') => this.onEnded(who, why),
      onLevel: (v: number) => {
        this.levels[label] = v;
        if (!this.levelFrame) this.levelFrame = requestAnimationFrame(() => { this.levelFrame = 0; this.publish(); });
      },
    };
  }

  // ---------- live streaming transcription ----------
  private makeTranscriber(speaker: Speaker, stream: MediaStream): LiveTranscriber {
    return new LiveTranscriber(speaker, stream, this.ctx.language, {
      onPartial: (text, perfStart) => {
        if (this.ended) return;
        let e = this.openEntry[speaker];
        if (!e) {
          e = { id: uid(), speaker, text, t: Date.now() - this.startedAt, pending: false, partial: true, start: perfStart };
          this.openEntry[speaker] = e;
          this.transcript.push(e);
        }
        e.text = text;
        this.caption(speaker, text, false);
        this.publish();
      },
      onUtterance: (text, perfStart, perfEnd) => {
        if (this.ended) return;
        let e = this.openEntry[speaker];
        delete this.openEntry[speaker];
        if (!e) { e = { id: uid(), speaker, text, t: Date.now() - this.startedAt, pending: false }; this.transcript.push(e); }
        Object.assign(e, { text, partial: false, start: perfStart, end: perfEnd, t: Date.now() - this.startedAt });
        if (Q.isLikelyHallucination(text)) this.remove(e);
        else { this.caption(speaker, text, true); this.onUtterance(e); }
        this.dirty = true;
        this.publish();
      },
      onProblem: (m) => this.deps.notify(m, !/reconnected/i.test(m)),
    });
  }

  /** Live caption line on the answer panel (shown only if enabled in Settings). */
  private caption(speaker: Speaker, text: string, final: boolean) { api.send('overlay:caption', { speaker, text, final }); }

  // ---------- transcription ----------
  private transcriptPrompt() {
    const tail = this.transcript.filter((e) => e.text).slice(-6).map((e) => e.text).join(' ');
    return [this.ctx.company, this.ctx.role].filter(Boolean).join(', ') + (tail ? '. ' + tail : '');
  }

  private onSegment(blob: Blob, speaker: Speaker, info: SegmentInfo) {
    if (this.ended) return;
    const entry: LiveEntry = { id: uid(), speaker, text: '', t: Date.now() - this.startedAt, pending: true, start: info.start, end: info.end };
    this.transcript.push(entry);
    this.publish();
    const job = (async () => {
      try {
        const audio = await blob.arrayBuffer();
        const text = await api.invoke('audio:transcribe', { audio, mimeType: blob.type, language: this.ctx.language, prompt: this.transcriptPrompt() });
        if (this.ended) return;
        entry.pending = false;
        if (Q.isLikelyHallucination(text)) this.remove(entry);
        else { entry.text = text; this.caption(speaker, text, true); this.onUtterance(entry); }
        this.dirty = true;
      } catch (e) {
        if (this.ended) return;
        this.remove(entry);
        this.deps.notify('Transcription failed: ' + errMsg(e), true);
      }
      this.publish();
    })();
    this.pendingJobs.add(job);
    void job.finally(() => this.pendingJobs.delete(job));
  }

  private remove(entry: LiveEntry) { const i = this.transcript.indexOf(entry); if (i >= 0) this.transcript.splice(i, 1); }

  // Echo: with speakers instead of headphones, your mic also hears the other person. Those "Me" lines are copies of
  // "Them" lines; drop them so they don't pollute the transcript or cancel a pending question.
  private dropEcho(entry: LiveEntry): boolean {
    const other: Speaker = entry.speaker === 'me' ? 'them' : 'me';
    const match = this.transcript.find((e) => e !== entry && e.speaker === other && (e.text || e.pending) && Math.abs(e.t - entry.t) < 15000
      && (entry.speaker === 'me' ? Q.isEcho(entry, e) : Q.isEcho(e, entry)));
    if (!match) return false;
    const echo = entry.speaker === 'me' ? entry : match; // the copy is always on the mic side
    this.remove(echo);
    if (!this.echoWarned) { this.echoWarned = true; this.deps.notify('Your mic is picking up the other person (echo). Use headphones for cleaner results.', true); }
    return echo === entry;
  }

  // What the other person has said in their current turn: since the last answer, since you last spoke (3+ words),
  // and without lines from long before (an 8 s+ gap starts a new turn).
  private pendingThemText(): string {
    const out: string[] = [];
    let newer: LiveEntry | null = null;
    for (let i = this.transcript.length - 1; i >= 0; i--) {
      const e = this.transcript[i];
      if (!e.text || e.partial) continue;
      if (e.answered) break;
      if (e.speaker === 'me') { if (Q.wordCount(e.text) >= 3) break; continue; }
      if (newer && newer.t - e.t > 8000) break;
      out.unshift(e.text);
      newer = e;
    }
    return out.join(' ').slice(-1500);
  }

  private markAnswered() {
    const last = [...this.transcript].reverse().find((e) => e.text && e.speaker === 'them');
    if (last) last.answered = true;
  }

  private onUtterance(entry: LiveEntry) {
    if (this.dropEcho(entry)) return;
    if (entry.speaker === 'me') return;
    const det = Q.detectQuestion(this.pendingThemText());
    if (det.isQuestion) {
      entry.q = true;
      if (this.ctx.autoAnswer) this.scheduleAutoAnswer();
    }
  }

  // End-of-turn check: people pause mid-question ("So... tell me about... your Kafka work"). Before answering, wait
  // until they have actually stopped talking and every utterance in flight is transcribed, then answer once.
  private scheduleAutoAnswer() {
    if (this.autoTimer) return;
    const since = Date.now();
    const check = () => {
      if (this.ended || this.ending) { this.autoTimer = null; return; }
      const text = this.pendingThemText();
      // Trailing off ("tell me about...") -> give them up to 2.5 s of silence to finish the sentence.
      const unfinished = Q.looksIncomplete(text) && this.themRec.quietMs() < 2500;
      const busy = this.themRec.isSpeaking() || this.pendingJobs.size > 0 || !!this.openEntry.them || unfinished;
      if (busy && Date.now() - since < 8000) { this.autoTimer = setTimeout(check, 200); return; }
      this.autoTimer = null;
      const det = Q.detectQuestion(text);
      if (!det.isQuestion) return; // you already started answering yourself
      this.markAnswered();
      const hit = this.prepared.length ? Q.matchPrepared(det.question, this.prepared) : null;
      if (hit) this.showPrepared(det.question, hit.item);
      else void this.answer(det.question, 'auto');
    };
    this.autoTimer = setTimeout(check, 300);
  }

  // ---------- answers ----------
  private plainTranscript() { return this.transcript.filter((e) => e.text && !e.partial).map(({ speaker, text }) => ({ speaker, text })); }

  private subscribeStreams() {
    const find = (reqId: string) => this.answers.find((a) => a.reqId === reqId);
    this.unsubs.push(
      api.on('llm:delta', ({ reqId, text }) => { const a = find(reqId); if (a) { a.text += text; this.publish(); } }),
      api.on('llm:done', (d) => {
        const a = find(d.reqId); if (!a) return;
        this.inflight.delete(d.reqId);
        a.status = d.aborted ? 'stopped' : 'done';
        if (d.aborted && !a.text) a.text = '_Stopped._';
        a.meta = d.aborted ? 'stopped' : `first words ${((d.firstTokenMs ?? 0) / 1000).toFixed(1)}s · done ${(d.totalMs / 1000).toFixed(1)}s`;
        const rec = this.recByReq.get(d.reqId);
        if (rec) { rec.answer = a.text; rec.latencyMs = d.firstTokenMs; }
        this.dirty = true;
        this.publish();
      }),
      api.on('llm:error', ({ reqId, message }) => {
        const a = find(reqId); if (!a) return;
        this.inflight.delete(reqId);
        a.status = 'error';
        a.text = message;
        const rec = this.recByReq.get(reqId);
        if (rec) rec.answer = '(error) ' + message;
        this.publish();
      }),
      api.on('hotkey', (action) => {
        if (action === 'answer') void this.manualAnswer();
        else if (action === 'screenshot') void this.analyzeScreen();
        else if (action === 'stop-answer') this.stopLatest();
      }),
    );
  }

  private track(reqId: string, label: string, question: string, source: AnswerRecord['source']) {
    this.answers.unshift({ reqId, label, text: '', status: 'streaming', meta: '' });
    const rec: AnswerRecord = { question, source, t: Date.now() - this.startedAt, answer: '' };
    this.records.push(rec);
    this.recByReq.set(reqId, rec);
    this.inflight.add(reqId);
    this.latestReq = reqId;
    this.publish();
  }

  private fail(reqId: string, e: unknown) {
    const a = this.answers.find((x) => x.reqId === reqId);
    if (a) { a.status = 'error'; a.text = errMsg(e); }
    this.inflight.delete(reqId);
    this.publish();
  }

  async answer(question: string, source: 'auto' | 'manual' | 'typed') {
    if (this.ended) return;
    const reqId = uid();
    const label = source === 'typed' ? 'You asked: ' + question : question;
    this.track(reqId, label, question, source);
    try {
      await api.invoke('answer:start', { reqId, ctx: this.ctx, question, transcript: this.plainTranscript(), label });
    } catch (e) { this.fail(reqId, e); }
  }

  /** The question matches one you prepared and approved: show your own answer instantly (no AI call). */
  private showPrepared(question: string, item: PrepQuestion) {
    const reqId = uid();
    this.answers.unshift({ reqId, label: question, text: item.answer, status: 'done', meta: 'your prepared answer', prepared: true });
    this.records.push({ question, source: 'prepared', preparedId: item.id, t: Date.now() - this.startedAt, answer: item.answer });
    this.dirty = true;
    this.publish();
    void api.invoke('answer:prepared', { reqId, label: question, text: item.answer });
  }

  async manualAnswer() {
    if (this.ended) return;
    this.recorders.forEach((r) => r.flush()); // close any utterance in progress
    Object.values(this.transcribers).forEach((t) => t.finalize());
    await new Promise((r) => setTimeout(r, 60));
    // Streaming: give the service a moment to return the final words of the sentence in progress.
    for (let i = 0; i < 15 && this.openEntry.them; i++) await new Promise((r) => setTimeout(r, 100));
    await Promise.race([Promise.all([...this.pendingJobs]), new Promise((r) => setTimeout(r, 5000))]);
    if (this.autoTimer) { clearTimeout(this.autoTimer); this.autoTimer = null; }
    let q = this.pendingThemText();
    if (!q) q = [...this.transcript].reverse().find((e) => e.speaker === 'them' && e.text)?.text ?? '';
    this.markAnswered();
    await this.answer(q, 'manual');
  }

  async analyzeScreen(note = '') {
    if (this.ended) return;
    const reqId = uid();
    this.track(reqId, 'Screen analysis', '[screenshot]', 'screen');
    try {
      await api.invoke('screen:analyze', { reqId, ctx: this.ctx, transcript: this.plainTranscript(), note });
    } catch (e) { this.fail(reqId, e); }
  }

  stopLatest() { if (this.latestReq) void api.invoke('llm:cancel', this.latestReq); }
  cancel(reqId: string) { void api.invoke('llm:cancel', reqId); }
  setAutoAnswer(on: boolean) { this.ctx.autoAnswer = on; this.publish(); }

  // ---------- crash safety ----------
  private snapshot(): Session {
    return {
      id: this.id, title: [this.ctx.company, this.ctx.role].filter(Boolean).join(' · ') || 'Untitled session',
      company: this.ctx.company, role: this.ctx.role, mode: this.ctx.mode, language: this.ctx.language, prepId: this.ctx.prepId || '',
      provider: this.conn.provider, model: this.conn.model, startedAt: this.startedAt, ctx: this.ctx,
      transcript: this.transcript.filter((e) => e.text && !e.partial).map(({ speaker, text, t }) => ({ speaker, text, t })),
      answers: this.records.map(({ question, source, t, answer, latencyMs, preparedId }) => ({ question, source, t, answer, latencyMs, preparedId })),
    };
  }

  private async autosave() {
    if (this.ended || !this.dirty) return;
    this.dirty = false;
    try { await api.invoke('sessions:autosave', this.snapshot()); } catch { this.dirty = true; }
  }

  // Audio dropped (headset unplugged, Bluetooth hiccup, sharing stopped): reconnect automatically with backoff.
  private onEnded(who: Speaker, why?: 'muted') {
    if (this.ended) return;
    if (why === 'muted') { this.deps.notify(who === 'them' ? 'Their audio went silent (muted at the source).' : 'Your microphone was muted.', true); return; }
    void this.reconnect(who);
  }

  private async reconnect(who: Speaker) {
    const rec = who === 'them' ? this.themRec : this.micRec;
    if (!rec || rec.reconnecting) return;
    rec.reconnecting = true;
    const what = who === 'them' ? 'Their audio' : 'Your microphone';
    const { themSource, micSource } = this.ctx;
    if (who === 'them' && themSource === 'system' && isMac) {
      // macOS would need the screen-share picker again, which can't be shown silently.
      this.deps.notify(`${what} stopped. Press ${this.deps.endKey()} to end, then use "Resume session" to reconnect. Nothing is lost.`, true);
      rec.reconnecting = false;
      return;
    }
    this.deps.notify(`${what} dropped. Reconnecting…`, true);
    logInfo(`${who} audio dropped; reconnecting`);
    for (let attempt = 0; !this.ended && attempt < 15; attempt++) {
      try {
        const stream = who === 'them'
          ? await getThemStream(themSource)
          : await getMicStream(micSource).catch(() => getMicStream('')); // device gone -> default mic
        if (this.ended) { stream.getTracks().forEach((t) => t.stop()); break; }
        await rec.swap(stream);
        await this.transcribers[who]?.restart(stream);
        this.deps.notify(`${what} reconnected.`);
        logInfo(`${who} audio reconnected after ${attempt + 1} attempt(s)`);
        rec.reconnecting = false;
        return;
      } catch { /* not back yet */ }
      // Wait for a device change or the backoff delay, whichever comes first.
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(t); navigator.mediaDevices.removeEventListener('devicechange', done); resolve(); };
        const t = setTimeout(done, Math.min(1000 * 2 ** attempt, 15000));
        navigator.mediaDevices.addEventListener('devicechange', done);
      });
    }
    rec.reconnecting = false;
    if (!this.ended) this.deps.notify(`Could not reconnect ${what.toLowerCase()}. End with ${this.deps.endKey()} and resume the session after fixing it.`, true);
  }

  /** Test hook: simulate the other side's audio device disappearing. */
  simulateDrop() { this.themRec.stream.getAudioTracks()[0]?.dispatchEvent(new Event('ended')); }

  /** Stop recording, finish transcription, save, write notes. Resolves with the saved session id. */
  async end(): Promise<string> {
    if (this.ended || this.ending) return this.id;
    this.ending = true;
    this.publish();
    this.timers.forEach(clearInterval);
    if (this.autoTimer) clearTimeout(this.autoTimer);
    this.recorders.forEach((r) => r.stop());
    Object.values(this.transcribers).forEach((t) => t.stop());
    await new Promise((r) => setTimeout(r, this.streaming ? 1300 : 120));
    await Promise.race([Promise.all([...this.pendingJobs]), new Promise((r) => setTimeout(r, 15000))]);
    this.inflight.forEach((id) => void api.invoke('llm:cancel', id));
    this.ended = true;
    this.unsubs.forEach((u) => u());
    await api.invoke('window:mode', 'normal');
    const session: Session = { ...this.snapshot(), status: 'done', endedAt: Date.now(), summary: null };
    await api.invoke('sessions:save', session); // saved before the (slow) notes step, so nothing depends on it finishing
    if (session.transcript.length) {
      try { session.summary = await api.invoke('session:summarize', session); } catch (e) { this.deps.notify('Could not generate notes: ' + errMsg(e), true); }
    }
    await api.invoke('sessions:save', session);
    logInfo(`live session ended · ${session.transcript.length} lines · ${session.answers.length} answers`);
    return session.id;
  }
}
