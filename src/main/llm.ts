// Any-provider LLM layer. The user types a provider name, API key, model and (optionally) a base URL;
// we work out which wire protocol to speak: Anthropic, Google Gemini, or OpenAI-compatible (everything else).
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { GoogleGenAI as GoogleGenAIType } from '@google/genai' with { 'resolution-mode': 'import' };

// @google/genai ships a CommonJS build, but its type definitions are ESM-only; load the CJS build, type it from ESM.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GoogleGenAI } = require('@google/genai') as { GoogleGenAI: typeof GoogleGenAIType };
type GoogleGenAI = GoogleGenAIType;
import type { Effort } from '../shared/types';

export type ProviderKind = 'anthropic' | 'google' | 'openai';
interface Known { match: string[]; kind: ProviderKind; baseUrl?: string; model: string; stt?: string; keyless?: boolean }

// Known names -> protocol + default base URL + default models. Anything else needs a base URL (OpenAI-compatible).
export const KNOWN: Known[] = [
  { match: ['anthropic', 'claude'], kind: 'anthropic', model: 'claude-opus-5-5' },
  { match: ['google', 'gemini'], kind: 'google', model: 'gemini-2.5-flash' },
  { match: ['openai', 'chatgpt', 'gpt'], kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5', stt: 'gpt-4o-transcribe' },
  { match: ['groq'], kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', stt: 'whisper-large-v3-turbo' },
  { match: ['deepseek'], kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { match: ['openrouter'], kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-opus-5-5' },
  { match: ['mistral'], kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  { match: ['together'], kind: 'openai', baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  { match: ['xai', 'grok'], kind: 'openai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4' },
  { match: ['perplexity'], kind: 'openai', baseUrl: 'https://api.perplexity.ai', model: 'sonar-pro' },
  { match: ['fireworks'], kind: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1', model: '' },
  { match: ['ollama', 'local'], kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1', keyless: true },
  { match: ['lm studio', 'lmstudio'], kind: 'openai', baseUrl: 'http://localhost:1234/v1', model: '', keyless: true },
];

const KEY_PREFIXES: [string, string][] = [
  ['sk-ant-', 'anthropic'], ['AIza', 'google'], ['gsk_', 'groq'], ['sk-or-', 'openrouter'], ['xai-', 'xai'], ['pplx-', 'perplexity'],
];

export function findKnown(name: string | undefined): Known | null {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return null;
  return KNOWN.find((k) => k.match.some((m) => n.includes(m))) ?? null;
}

export interface Connection { kind: ProviderKind; apiKey: string; model: string; baseUrl?: string; label: string; sttModel?: string }

/** Turn what the user typed into a concrete connection. */
export function resolveConnection(c: { name?: string; apiKey?: string; model?: string; baseUrl?: string } = {}): Connection {
  const apiKey = String(c.apiKey || '').trim();
  const baseUrl = String(c.baseUrl || '').trim().replace(/\/+$/, '');
  let known = findKnown(c.name);
  if (!known && !baseUrl) {
    const byKey = KEY_PREFIXES.find(([p]) => apiKey.startsWith(p));
    known = findKnown(byKey ? byKey[1] : 'openai');
  }
  let kind: ProviderKind = known?.kind ?? 'openai';
  if (baseUrl) {
    if (/anthropic\.com/.test(baseUrl)) kind = 'anthropic';
    else if (/generativelanguage\.googleapis\.com/.test(baseUrl) && !/\/openai/.test(baseUrl)) kind = 'google';
    else kind = 'openai';
  }
  const model = String(c.model || '').trim() || known?.model || '';
  if (!model) throw new Error('Type a model name in Settings (e.g. gpt-5, claude-opus-5-5, llama-3.3-70b-versatile).');
  if (!apiKey && !known?.keyless) throw new Error('Add your API key in Settings.');
  return {
    kind, apiKey: apiKey || 'not-needed', model,
    baseUrl: kind === 'openai' ? baseUrl || known?.baseUrl || 'https://api.openai.com/v1' : baseUrl || undefined,
    label: String(c.name || '').trim() || known?.match[0] || kind,
    sttModel: known?.stt,
  };
}

type Client = Anthropic | OpenAI | GoogleGenAI;
const clients = new Map<string, Client>();
function client<T extends Client>(conn: Connection): T {
  const id = [conn.kind, conn.baseUrl, conn.apiKey].join('|');
  let c = clients.get(id);
  if (!c) {
    if (conn.kind === 'anthropic') c = new Anthropic({ apiKey: conn.apiKey, ...(conn.baseUrl ? { baseURL: conn.baseUrl } : {}) });
    else if (conn.kind === 'google') c = new GoogleGenAI({ apiKey: conn.apiKey });
    else c = new OpenAI({ apiKey: conn.apiKey, baseURL: conn.baseUrl });
    clients.set(id, c);
  }
  return c as T;
}

// Claude 5-generation models take output_config.effort; the newest Opus/Sonnet/Fable also accept server-side refusal fallbacks.
export const supportsEffort = (m: string) => /^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(m);
export const supportsFallback = (m: string) => /^claude-(opus-5-5|opus-5$|sonnet-5-5|fable-5-1)/.test(m);

export interface ChatMessage { role: 'user' | 'assistant'; content: string }
export interface ImageInput { mediaType: 'image/png' | 'image/jpeg'; data: string }
export interface StreamOptions {
  conn: Connection;
  system: string;
  messages: ChatMessage[];
  images?: ImageInput[]; // attached to the last user message
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  effort?: Effort;
  maxTokens?: number;
}

/** Stream a chat completion over any connection; resolves with the full text. */
export async function streamChat(o: StreamOptions): Promise<string> {
  if (o.conn.kind === 'anthropic') return streamAnthropic(o);
  if (o.conn.kind === 'google') return streamGoogle(o);
  return streamOpenAI(o);
}

async function streamAnthropic({ conn, system, messages, images = [], onDelta, signal, effort = 'low', maxTokens = 16000 }: StreamOptions): Promise<string> {
  const c = client<Anthropic>(conn);
  const msgs: Anthropic.MessageParam[] = messages.map((m, i) => (i !== messages.length - 1 || !images.length ? { role: m.role, content: m.content } : {
    role: m.role,
    content: [
      ...images.map((img): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
      { type: 'text', text: m.content },
    ],
  }));
  const params = {
    model: conn.model,
    max_tokens: maxTokens,
    system: [{ type: 'text' as const, text: system, cache_control: { type: 'ephemeral' as const } }], // stable per session -> cached
    messages: msgs,
    ...(supportsEffort(conn.model) ? { output_config: { effort } } : {}),
  };
  // Server-side fallbacks are newer than some SDK type definitions; the request shape is documented API.
  const stream = supportsFallback(conn.model)
    ? c.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming, { signal })
    : c.messages.stream(params as Anthropic.MessageStreamParams, { signal });
  let text = '';
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { text += ev.delta.text; onDelta?.(ev.delta.text); }
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') { const n = '\n\n_(The model declined to answer this one.)_'; onDelta?.(n); text += n; }
  return text;
}

async function streamOpenAI({ conn, system, messages, images = [], onDelta, signal }: StreamOptions): Promise<string> {
  const c = client<OpenAI>(conn);
  const msgs: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: system }, ...messages.map((m, i): OpenAI.Chat.ChatCompletionMessageParam => {
    if (i !== messages.length - 1 || !images.length) return m.role === 'user' ? { role: 'user', content: m.content } : { role: 'assistant', content: m.content };
    return {
      role: 'user',
      content: [
        { type: 'text', text: m.content },
        ...images.map((img) => ({ type: 'image_url' as const, image_url: { url: `data:${img.mediaType};base64,${img.data}` } })),
      ],
    };
  })];
  const stream = await c.chat.completions.create({ model: conn.model, messages: msgs, stream: true }, { signal });
  let text = '';
  for await (const chunk of stream) {
    const d = chunk.choices?.[0]?.delta?.content;
    if (d) { text += d; onDelta?.(d); }
  }
  return text;
}

async function streamGoogle({ conn, system, messages, images = [], onDelta, signal }: StreamOptions): Promise<string> {
  const ai = client<GoogleGenAI>(conn);
  const contents = messages.map((m, i) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...(i === messages.length - 1 ? images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.data } })) : []),
      { text: m.content },
    ],
  }));
  const res = await ai.models.generateContentStream({ model: conn.model, contents, config: { systemInstruction: system, abortSignal: signal } });
  let text = '';
  for await (const chunk of res) { const d = chunk.text; if (d) { text += d; onDelta?.(d); } }
  return text;
}

/** Pull the first JSON object out of a model reply (tolerates code fences / stray prose). */
export function parseJson<T = unknown>(text: string): T {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Model did not return JSON');
  return JSON.parse(s.slice(start, end + 1)) as T;
}

export async function completeJson<T = unknown>(o: StreamOptions): Promise<T> {
  return parseJson<T>(await streamChat({ ...o, onDelta: undefined }));
}
