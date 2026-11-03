// Deepgram speech-to-text: live streaming over WebSocket (word-by-word results) and one-shot transcription of a clip.
// The API key never leaves the main process; the UI streams audio here over IPC.
import WebSocket from 'ws';
import type { StreamResult } from '../shared/stream';

export const DEEPGRAM_DEFAULT_MODEL = 'nova-3';
const DEFAULT_BASE = 'https://api.deepgram.com';

export interface DeepgramConnection { apiKey: string; model: string; baseUrl?: string }

/** Nova-3 understands mixed-language speech with language=multi; other models take a single language code. */
function languageParam(model: string, language?: string): string | null {
  if (!language || language === 'auto') return model.startsWith('nova-3') ? 'multi' : null;
  return language;
}

/** Up to 20 vocabulary terms (skills, company, jargon) to boost recognition. */
export function vocabularyTerms(vocabulary?: string): string[] {
  return [...new Set(String(vocabulary ?? '').split(/[,;\n]/).map((t) => t.trim()).filter((t) => t.length > 1 && t.length < 40))].slice(0, 20);
}

export function listenUrl(conn: DeepgramConnection, o: { live: boolean; language?: string; vocabulary?: string }): string {
  const base = (conn.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const url = new URL(base + '/v1/listen');
  if (o.live) url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  const p = url.searchParams;
  p.set('model', conn.model || DEEPGRAM_DEFAULT_MODEL);
  p.set('smart_format', 'true');
  p.set('punctuate', 'true');
  const lang = languageParam(conn.model, o.language);
  if (lang) p.set('language', lang);
  // Nova-3 takes "keyterm" prompts; older models take "keywords".
  const termKey = (conn.model || DEEPGRAM_DEFAULT_MODEL).startsWith('nova-3') ? 'keyterm' : 'keywords';
  for (const t of vocabularyTerms(o.vocabulary)) p.append(termKey, t);
  if (o.live) {
    p.set('interim_results', 'true');
    p.set('endpointing', '300'); // ms of silence before a result is marked speech_final
    p.set('utterance_end_ms', '1000'); // backstop end-of-utterance signal in noisy audio
    p.set('vad_events', 'true');
  }
  return url.toString();
}

interface DgAlternative { transcript?: string }
interface DgMessage {
  type?: string; is_final?: boolean; speech_final?: boolean; start?: number; duration?: number;
  channel?: { alternatives?: DgAlternative[] }; description?: string; message?: string;
}

/** Map one Deepgram streaming message to our result shape (null for messages that carry no transcript). */
export function parseMessage(raw: string): { result?: StreamResult; utteranceEnd?: boolean; error?: string } | null {
  let m: DgMessage;
  try { m = JSON.parse(raw) as DgMessage; } catch { return null; }
  if (m.type === 'Results') {
    const start = m.start ?? 0;
    return {
      result: {
        text: m.channel?.alternatives?.[0]?.transcript ?? '', isFinal: !!m.is_final, speechFinal: !!m.speech_final,
        start, end: start + (m.duration ?? 0),
      },
    };
  }
  if (m.type === 'UtteranceEnd') return { utteranceEnd: true };
  if (m.type === 'Error' || m.description) return { error: m.description || m.message || 'Deepgram error' };
  return null;
}

export interface StreamHandlers {
  onResult(r: StreamResult): void;
  onUtteranceEnd(): void;
  onClose(error?: string): void;
}

/** One live transcription stream (one per speaker). Audio chunks are webm/opus from MediaRecorder. */
export class DeepgramStream {
  private ws: WebSocket;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private lastSend = Date.now();
  private closedByUs = false;
  private closed = false;
  private queue: Buffer[] = [];

  constructor(url: string, apiKey: string, private readonly h: StreamHandlers) {
    // Browser-compatible auth: the key travels as a WebSocket subprotocol, so it never appears in the URL or logs.
    this.ws = new WebSocket(url, ['token', apiKey]);
    this.ws.on('open', () => {
      this.queue.forEach((b) => this.ws.send(b));
      this.queue = [];
      // Deepgram closes idle streams after ~10 s; KeepAlive bridges gaps when no audio is flowing.
      this.keepAlive = setInterval(() => { if (Date.now() - this.lastSend > 5000) this.sendJson({ type: 'KeepAlive' }); }, 3000);
    });
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const m = parseMessage(data.toString());
      if (m?.result) this.h.onResult(m.result);
      else if (m?.utteranceEnd) this.h.onUtteranceEnd();
      else if (m?.error) this.finish(m.error);
    });
    this.ws.on('unexpected-response', (_req, res) => {
      this.finish(res.statusCode === 401 || res.statusCode === 403 ? 'Deepgram rejected the API key.' : `Deepgram refused the connection (HTTP ${res.statusCode}).`);
    });
    this.ws.on('error', (err) => this.finish(err.message));
    this.ws.on('close', (code, reason) => this.finish(this.closedByUs || code === 1000 ? undefined : `Deepgram connection closed (${code}${reason.length ? ': ' + reason.toString() : ''})`));
  }

  /** Resolves once connected; rejects with a readable message on failure. */
  ready(timeoutMs = 10000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Could not reach Deepgram (timed out).')), timeoutMs);
      this.ws.once('open', () => { clearTimeout(t); resolve(); });
      const fail = (msg: string) => { clearTimeout(t); reject(new Error(msg)); };
      this.ws.once('unexpected-response', (_q, res) => fail(res.statusCode === 401 || res.statusCode === 403 ? 'Deepgram rejected the API key.' : `Deepgram refused the connection (HTTP ${res.statusCode}).`));
      this.ws.once('error', (e) => fail(e.message));
    });
  }

  send(chunk: Buffer) {
    if (this.closed) return;
    this.lastSend = Date.now();
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(chunk);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(chunk);
  }

  /** Ask Deepgram to finalise everything heard so far (used when the user presses "answer now"). */
  finalize() { this.sendJson({ type: 'Finalize' }); }

  close() {
    if (this.closed) return;
    this.closedByUs = true;
    this.sendJson({ type: 'CloseStream' });
    setTimeout(() => { if (this.ws.readyState !== WebSocket.CLOSED) this.ws.close(1000); }, 1500);
  }

  private sendJson(o: object) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)); }

  private finish(error?: string) {
    if (this.closed) return;
    this.closed = true;
    if (this.keepAlive) clearInterval(this.keepAlive);
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) { try { this.ws.terminate(); } catch { /* gone */ } }
    this.h.onClose(error);
  }
}

/** Transcribe one recorded clip (audio check, mock interviews) with Deepgram's pre-recorded endpoint. */
export async function transcribeDeepgram(o: {
  audio: Buffer; conn: DeepgramConnection; mimeType?: string; language?: string; vocabulary?: string; signal?: AbortSignal;
}): Promise<string> {
  const res = await fetch(listenUrl(o.conn, { live: false, language: o.language, vocabulary: o.vocabulary }), {
    method: 'POST',
    headers: { Authorization: `Token ${o.conn.apiKey}`, 'Content-Type': o.mimeType || 'audio/webm' },
    body: new Uint8Array(o.audio),
    signal: o.signal ?? AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Deepgram rejected the API key.');
  if (!res.ok) throw new Error(`Deepgram transcription failed (HTTP ${res.status}).`);
  const json = await res.json() as { results?: { channels?: { alternatives?: DgAlternative[] }[] } };
  return (json.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '').trim();
}
