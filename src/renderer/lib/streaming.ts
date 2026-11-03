// Live (word-by-word) transcription for one speaker via the main process (Deepgram). Audio is streamed as
// webm/opus chunks; interim results become live captions and finished sentences become transcript lines.
import { UtteranceAssembler, type Utterance } from '@shared/stream';
import type { Speaker } from '@shared/types';
import { api, errMsg, uid } from './api';
import { MIME } from './audio';
import { logInfo, logWarn } from './logging';

const CHUNK_MS = 250;

export interface TranscriberHandlers {
  /** Words heard so far in the sentence being spoken (perfStart: when it started, performance.now() clock). */
  onPartial(text: string, perfStart: number): void;
  /** A finished sentence, with its speech span on the performance.now() clock. */
  onUtterance(text: string, perfStart: number, perfEnd: number): void;
  /** Connection problems the user should know about (once per outage). */
  onProblem(message: string): void;
}

export class LiveTranscriber {
  private streamId = '';
  private recorder: MediaRecorder | null = null;
  private assembler = new UtteranceAssembler();
  private t0 = 0; // performance.now() when this stream's audio started
  private sendChain: Promise<void> = Promise.resolve();
  private unsubs: (() => void)[] = [];
  private stopped = false;
  private retries = 0;
  private partialStart = 0;

  constructor(readonly speaker: Speaker, private stream: MediaStream, private readonly language: string, private readonly h: TranscriberHandlers) {
    this.unsubs.push(
      api.on('stt:result', (r) => {
        if (r.streamId !== this.streamId) return;
        const wasOpen = this.assembler.open;
        const u = this.assembler.push(r);
        if (!wasOpen && this.assembler.open) this.partialStart = this.t0 + r.start * 1000;
        this.apply(u);
      }),
      api.on('stt:utteranceEnd', ({ streamId }) => { if (streamId === this.streamId) this.apply(this.assembler.utteranceEnd()); }),
      api.on('stt:closed', ({ streamId, error }) => { if (streamId === this.streamId && !this.stopped) void this.recover(error); }),
    );
  }

  /** Is a sentence currently being spoken/transcribed? */
  get open(): boolean { return this.assembler.open; }

  async start(): Promise<void> {
    this.streamId = uid();
    this.assembler = new UtteranceAssembler();
    await api.invoke('stt:open', { streamId: this.streamId, language: this.language });
    const id = this.streamId;
    const rec = new MediaRecorder(this.stream, { mimeType: MIME, audioBitsPerSecond: 64000 });
    rec.ondataavailable = (e) => {
      if (!e.data?.size) return;
      const blob = e.data;
      // Keep chunks strictly in order: each conversion waits for the previous one.
      this.sendChain = this.sendChain.then(async () => { api.send('stt:audio', { streamId: id, data: await blob.arrayBuffer() }); });
    };
    rec.start(CHUNK_MS);
    this.t0 = performance.now();
    this.recorder = rec;
    this.retries = 0;
  }

  /** Ask the service to finish the current sentence now (user pressed "answer"). */
  finalize() { if (this.streamId) api.send('stt:finalize', { streamId: this.streamId }); }

  /** New audio device after a reconnect: restart the stream on it (a new container header is needed). */
  async restart(stream: MediaStream) {
    this.stream = stream;
    this.closeStream();
    if (!this.stopped) await this.start();
  }

  stop() {
    this.stopped = true;
    this.finalize();
    // Give the service a moment to return the last words before closing.
    setTimeout(() => { this.closeStream(); this.unsubs.forEach((u) => u()); }, 1200);
  }

  private apply(u: { partial?: string; utterance?: Utterance }) {
    if (u.partial) this.h.onPartial(u.partial, this.partialStart);
    if (u.utterance) this.h.onUtterance(u.utterance.text, this.t0 + u.utterance.start * 1000, this.t0 + u.utterance.end * 1000);
  }

  private closeStream() {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = null;
    if (this.streamId) api.send('stt:close', { streamId: this.streamId });
  }

  // The connection dropped (network, service hiccup): reconnect with backoff, keep listening.
  private async recover(error?: string) {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = null;
    this.apply(this.assembler.utteranceEnd()); // keep any words already finalised
    if (this.retries === 0) this.h.onProblem(`Live transcription interrupted${error ? ` (${error})` : ''}. Reconnecting…`);
    logWarn(`live transcription (${this.speaker}) closed: ${error ?? 'no reason'}`);
    while (!this.stopped && this.retries < 8) {
      this.retries++;
      await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** this.retries, 10000)));
      if (this.stopped) return;
      try {
        await this.start();
        logInfo(`live transcription (${this.speaker}) reconnected`);
        this.h.onProblem('Live transcription reconnected.');
        return;
      } catch (e) { logWarn(`live transcription reconnect failed: ${errMsg(e)}`); }
    }
    if (!this.stopped) this.h.onProblem('Live transcription could not reconnect. Check your internet connection and your Deepgram key.');
  }
}
