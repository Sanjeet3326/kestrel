// Speech-to-text over any OpenAI-compatible transcription endpoint (OpenAI, Groq, a local Whisper server, ...).
const OpenAI = require('openai');
const OpenAICtor = OpenAI.default || OpenAI;

const cache = new Map();
function getClient(conn) {
  const id = conn.baseUrl + '|' + conn.apiKey;
  // Live use: fail fast and retry (SDK retries 408/429/5xx/network) instead of the default 10-minute timeout.
  if (!cache.has(id)) cache.set(id, new OpenAICtor({ apiKey: conn.apiKey, baseURL: conn.baseUrl, timeout: 20000, maxRetries: 2 }));
  return cache.get(id);
}

/**
 * @param {object} o
 * @param {Buffer} o.audio  webm/opus bytes of one utterance
 * @param {{apiKey:string, baseUrl:string, model:string}} o.conn
 * @param {string} [o.mimeType]
 * @param {string} [o.language] ISO-639-1 code, or 'auto'
 * @param {string} [o.prompt] recent conversation text (keeps names/terms consistent across segments)
 * @param {string} [o.vocabulary] names and jargon to spell correctly (skills, company, tech terms)
 */
async function transcribe({ audio, conn, mimeType = 'audio/webm', language, prompt, vocabulary }) {
  const c = getClient(conn);
  const file = await OpenAI.toFile(audio, 'segment.webm', { type: mimeType });
  const req = { file, model: conn.model };
  if (language && language !== 'auto') req.language = language;
  // Whisper-style prompts are ~224 tokens: vocabulary first (kept), then the most recent context.
  const hint = [String(vocabulary || '').slice(0, 300), String(prompt || '').slice(-500)].filter(Boolean).join('\n');
  if (hint) req.prompt = hint;
  const res = await c.audio.transcriptions.create(req);
  return (res.text || '').trim();
}

module.exports = { transcribe };
