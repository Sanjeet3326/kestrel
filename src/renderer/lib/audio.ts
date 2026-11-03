// Audio capture + utterance segmentation. Each detected utterance becomes a standalone webm/opus blob for transcription.
import { Vad, type CutEvent, type VadOptions } from '@shared/vad';
import type { Speaker } from '@shared/types';
import { api } from './api';

export const MIME = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
const FRAME_MS = 50;

export interface SegmentInfo { reason: string; start?: number | null; end?: number }
export interface LevelInfo { rms: number; threshold: number; voiced: boolean }
export interface RecorderOptions {
  label: Speaker;
  onSegment(blob: Blob, label: Speaker, info: SegmentInfo): void;
  onLevel?(level: number, info: LevelInfo): void;
  onEnded?(label: Speaker, why?: 'muted'): void;
  vad?: Partial<VadOptions>;
  /** false = voice detection and levels only, no utterance recording (live streaming transcription mode). */
  record?: boolean;
}

type TaggedRecorder = MediaRecorder & { _keep?: boolean; _info?: SegmentInfo };

export class SegmentRecorder {
  stream: MediaStream;
  readonly vad: Vad;
  running = false;
  reconnecting = false;
  segments = 0;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> = new Float32Array(2048);
  private timer: ReturnType<typeof setInterval> | null = null;
  private rec: TaggedRecorder | null = null;

  constructor(stream: MediaStream, private readonly o: RecorderOptions) {
    this.stream = stream;
    this.vad = new Vad({ frameMs: FRAME_MS, ...(o.vad ?? {}) });
  }

  async start(): Promise<void> {
    this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') await this.ctx.resume(); // a suspended context would read silence forever
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    src.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.running = true;
    this.stream.getAudioTracks().forEach((t) => {
      t.onended = () => { if (this.running) this.o.onEnded?.(this.o.label); };
      t.onmute = () => { if (this.running) this.o.onEnded?.(this.o.label, 'muted'); };
    });
    this.newRecorder();
    this.timer = setInterval(() => this.tick(), FRAME_MS);
  }

  private newRecorder() {
    if (this.o.record === false) return;
    const rec = new MediaRecorder(this.stream, { mimeType: MIME, audioBitsPerSecond: 64000 }) as TaggedRecorder;
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    rec.onstop = () => {
      if (rec._keep && chunks.length) {
        this.segments++;
        this.o.onSegment(new Blob(chunks, { type: 'audio/webm' }), this.o.label, rec._info ?? { reason: 'unknown' });
      }
    };
    rec.start();
    this.rec = rec;
  }

  private cut(keep: boolean, info: SegmentInfo) {
    if (this.o.record === false) return;
    const old = this.rec;
    if (!old) return;
    old._keep = keep;
    old._info = info;
    if (this.running) this.newRecorder(); // start the next segment before stopping: no audio gap between them
    if (old.state !== 'inactive') old.stop();
  }

  /** Close the utterance in progress now (e.g. user pressed "answer"). */
  flush() {
    if (this.running && this.vad.hasSpeech()) {
      const span = this.vad.span();
      this.vad.reset(performance.now());
      this.cut(true, { reason: 'flush', ...span });
    }
  }

  isSpeaking() { return this.running && this.vad.isSpeaking(performance.now()); }
  quietMs() { return performance.now() - this.vad.lastVoice; }
  totalSpeechMs() { return this.vad.totalSpeechMs; }

  private tick() {
    if (!this.ctx || !this.analyser) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    const ev: CutEvent | null = this.vad.feed(rms, performance.now());
    this.o.onLevel?.(Math.min(1, rms * 12), { rms, threshold: this.vad.threshold(), voiced: this.vad.voiced });
    if (ev) this.cut(ev.keep, ev);
  }

  /** Switch to a new stream (after a device dropped) without losing the utterance in progress. */
  async swap(stream: MediaStream): Promise<void> {
    if (this.running) {
      this.running = false;
      if (this.timer) clearInterval(this.timer);
      this.cut(this.vad.hasSpeech(), { reason: 'swap', ...this.vad.span() });
      this.stream.getTracks().forEach((t) => { t.onended = null; t.onmute = null; t.stop(); });
      void this.ctx?.close();
    }
    this.stream = stream;
    this.vad.reset(performance.now());
    await this.start();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.cut(this.vad.hasSpeech(), { reason: 'stop', ...this.vad.span() });
    this.stream.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
  }
}

// Automated tests on macOS: Chromium can't play a file as its fake microphone there, so the test fixture is
// decoded and played into a MediaStream instead. Enabled only by the test harness (?fakeAudio=1).
const fakeAudio = new URLSearchParams(location.search).get('fakeAudio') === '1';
let fixtureBytes: Promise<ArrayBuffer> | null = null;
async function fixtureStream(): Promise<MediaStream> {
  fixtureBytes ??= api.invoke('e2e:fixture');
  const ctx = new AudioContext();
  const buffer = await ctx.decodeAudioData((await fixtureBytes).slice(0));
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  src.start(); // plays once from the start, like Chromium's %noloop fake file
  return dest.stream;
}

// Your microphone: browser echo cancellation + noise suppression + auto gain (clean voice, levels normalised).
export function getMicStream(deviceId?: string): Promise<MediaStream> {
  if (fakeAudio) return fixtureStream();
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    },
  });
}

// Their audio: raw (no processing) so the call audio is not distorted or ducked.
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
export async function getThemStream(source: string): Promise<MediaStream> {
  if (fakeAudio) return fixtureStream();
  if (source && source !== 'system') {
    return navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: source }, ...RAW } });
  }
  const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { ...RAW, suppressLocalAudioPlayback: false } as MediaTrackConstraints });
  s.getVideoTracks().forEach((t) => t.stop());
  const audio = s.getAudioTracks();
  if (!audio.length) {
    throw new Error('No system audio was shared. On macOS turn on audio in the picker, or choose a virtual device (e.g. BlackHole) as "Their audio".');
  }
  return new MediaStream(audio);
}

export interface InputDevice { id: string; label: string }
export async function listInputs(): Promise<InputDevice[]> {
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch { /* no permission yet */ }
  const devs = await navigator.mediaDevices.enumerateDevices();
  return devs.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' }));
}

/** Push-to-record helper used by mock interviews. */
export async function recordOnce(deviceId?: string): Promise<{ stop(): Promise<Blob> }> {
  const stream = await getMicStream(deviceId);
  const rec = new MediaRecorder(stream, { mimeType: MIME });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.start();
  return {
    stop: () => new Promise((resolve) => {
      rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); resolve(new Blob(chunks, { type: 'audio/webm' })); };
      rec.stop();
    }),
  };
}
