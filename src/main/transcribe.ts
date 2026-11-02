// Speech-to-text over any OpenAI-compatible transcription endpoint (OpenAI, Groq, a local Whisper server, ...).
import OpenAI, { toFile } from 'openai';

export interface SttConnection { apiKey: string; baseUrl?: string; model: string }

const cache = new Map<string, OpenAI>();
function getClient(conn: SttConnection): OpenAI {
  const id = `${conn.baseUrl}|${conn.apiKey}`;
  let c = cache.get(id);
  // Live use: fail fast and retry (SDK retries 408/429/5xx/network) instead of the default 10-minute timeout.
  if (!c) { c = new OpenAI({ apiKey: conn.apiKey, baseURL: conn.baseUrl, timeout: 20000, maxRetries: 2 }); cache.set(id, c); }
  return c;
}

export interface TranscribeArgs {
  audio: Buffer; // webm/opus bytes of one utterance
  conn: SttConnection;
  mimeType?: string;
  language?: string; // ISO-639-1 code, or 'auto'
  prompt?: string; // recent conversation text (keeps names/terms consistent across segments)
  vocabulary?: string; // names and jargon to spell correctly (skills, company, tech terms)
}

export async function transcribe({ audio, conn, mimeType = 'audio/webm', language, prompt, vocabulary }: TranscribeArgs): Promise<string> {
  const c = getClient(conn);
  const file = await toFile(audio, 'segment.webm', { type: mimeType });
  // Whisper-style prompts are ~224 tokens: vocabulary first (kept), then the most recent context.
  const hint = [String(vocabulary || '').slice(0, 300), String(prompt || '').slice(-500)].filter(Boolean).join('\n');
  const res = await c.audio.transcriptions.create({
    file, model: conn.model,
    ...(language && language !== 'auto' ? { language } : {}),
    ...(hint ? { prompt: hint } : {}),
  });
  return (res.text || '').trim();
}
