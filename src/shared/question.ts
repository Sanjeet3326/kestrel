/** Question / intent detection, transcript clean-up, echo detection and prepared-answer matching. */

const INTERROGATIVES = new Set([
  'what', 'why', 'how', 'when', 'where', 'who', 'whom', 'whose', 'which',
  'can', 'could', 'would', 'will', 'should', 'do', 'does', 'did', 'is', 'are',
  'was', 'were', 'have', 'has', 'had', 'may', 'might', 'shall', "what's", "how's", "where's", "who's", "why's",
]);

// Imperative prompts interviewers / clients use instead of literal questions.
const PROMPT_PHRASES = [
  'tell me', 'walk me through', 'talk me through', 'take me through', 'describe', 'explain',
  'give me an example', 'give me a', 'share an example', 'share a time', 'talk about', 'help me understand',
  "i'd like to hear", 'i would like to hear', "i'd love to hear", "let's talk about", 'what about', 'how about',
  'design a', 'design an', 'implement', 'write a function', 'write a query', 'write code', 'solve',
  "let's say", 'suppose', 'imagine', 'go ahead and', "why don't you", 'elaborate', 'can you', 'could you', 'would you',
];

const FILLERS = new Set(['so', 'okay', 'ok', 'alright', 'right', 'well', 'and', 'um', 'uh', 'umm', 'hmm', 'great', 'cool',
  'perfect', 'now', 'next', 'yeah', 'yes', 'good', 'nice', 'awesome', 'sure', 'then', 'also', 'actually', 'basically']);

const HALLUCINATIONS = new Set([
  'thank you.', 'thank you', 'thanks for watching!', 'thanks for watching.', 'thank you for watching.',
  'you', 'bye.', 'bye', '.', 'subtitles by the amara.org community', 'please subscribe.', 'thank you so much.',
]);

export interface Detection { isQuestion: boolean; score: number; question: string }
export interface TimedText { start?: number | null; end?: number | null; text?: string }

export function normalize(text: unknown): string {
  return String(text ?? '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
}

export function splitSentences(text: unknown): string[] {
  return String(text ?? '').split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);
}

function stripFillers(sentence: string): string {
  const ws = normalize(sentence).replace(/^[^a-z0-9']+/, '').split(' ');
  while (ws.length > 1 && FILLERS.has(ws[0].replace(/[^a-z']/g, ''))) ws.shift();
  return ws.join(' ');
}

export function scoreSentence(sentence: string): number {
  const s = stripFillers(sentence);
  const ws = s.split(' ').filter(Boolean);
  if (!ws.length) return 0;
  let score = 0;
  if (/\?\s*$/.test(s)) score = Math.max(score, 1);
  const first = ws[0].replace(/[^a-z']/g, '');
  if (INTERROGATIVES.has(first) && ws.length >= 3) score = Math.max(score, 0.7);
  for (const p of PROMPT_PHRASES) {
    if (s.startsWith(p)) { score = Math.max(score, 0.8); break; }
    if (s.includes(' ' + p + ' ')) score = Math.max(score, 0.6);
  }
  return score;
}

/**
 * Decide whether a chunk of the other party's speech is a question / prompt the user should answer.
 * `question` is the text span starting up to two sentences before the best-scoring one (setup context).
 */
export function detectQuestion(text: string, threshold = 0.6): Detection {
  const sentences = splitSentences(text);
  const none: Detection = { isQuestion: false, score: 0, question: '' };
  if (!sentences.length) return none;
  const total = normalize(text).split(' ').length;
  if (total < 3 && !/\?\s*$/.test(text)) return none;
  let best = 0;
  let bestIdx = -1;
  sentences.forEach((s, i) => {
    const sc = scoreSentence(s);
    if (sc >= best && sc > 0) { best = sc; bestIdx = i; }
  });
  if (bestIdx < 0) return none;
  const startIdx = Math.max(0, bestIdx - 2);
  return { isQuestion: best >= threshold, score: best, question: sentences.slice(startIdx).join(' ') };
}

/** Speech-to-text models sometimes emit stock phrases or looping repeats on silence/noise; drop them. */
export function isLikelyHallucination(text: string): boolean {
  const t = normalize(text);
  if (!t) return true;
  if (!/[a-z0-9À-￿]/i.test(t)) return true;
  if (HALLUCINATIONS.has(t)) return true;
  const ws = t.split(' ');
  if (ws.length >= 12 && new Set(ws).size / ws.length < 0.25) return true; // "you you you you ..." loops
  return false;
}

const words = (t: unknown): string[] => normalize(t).replace(/[^\p{L}\p{N}' ]/gu, ' ').split(' ').filter((w) => w.length > 1);

/** How much of the shorter text is contained in the longer one (0..1). */
export function overlap(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (A.length < 3 || B.length < 3) return 0;
  const [small, big] = A.length <= B.length ? [A, new Set(B)] : [B, new Set(A)];
  return small.filter((w) => big.has(w)).length / small.length;
}

export const wordCount = (t: string): number => words(t).length;

/** Fraction of the shorter time span [start,end] covered by the other one (0..1). */
export function timeOverlap(a: TimedText | null | undefined, b: TimedText | null | undefined): number {
  if (!a || !b || a.start == null || b.start == null || a.end == null || b.end == null) return 0;
  const inter = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const shorter = Math.min(a.end - a.start, b.end - b.start);
  return inter > 0 && shorter > 0 ? Math.min(1, inter / shorter) : 0;
}

/**
 * Is `me` a microphone echo of `them` (your mic hearing their voice from your speakers)? Echo is simultaneous
 * with the original and has similar words, though mic processing often garbles it.
 */
export function isEcho(me: TimedText, them: TimedText): boolean {
  const t = timeOverlap(me, them);
  if (t >= 0.8) return true; // fully simultaneous: echo even if the words came out garbled
  const w = me.text && them.text ? overlap(me.text, them.text) : 0;
  return (t >= 0.4 && w >= 0.35) || w >= 0.75;
}

// Words a sentence almost never ends on: if the speaker stopped here, they are probably mid-thought.
const DANGLING = new Set(['about', 'of', 'the', 'a', 'an', 'to', 'for', 'with', 'and', 'or', 'but', 'your', 'my', 'our',
  'their', 'how', 'what', 'why', 'when', 'where', 'which', 'me', 'like', 'in', 'on', 'at', 'from', 'into', 'is', 'are',
  'was', 'would', 'could', 'can', 'so', 'because', 'if', 'that', 'this', 'some', 'any', 'between', 'through', 'um', 'uh']);

/** True when the text trails off ("So, tell me about...", "How would you design a,") rather than ending a thought. */
export function looksIncomplete(text: string): boolean {
  const t = normalize(text);
  if (!t || /\?\s*$/.test(t)) return false;
  if (/(\.\.\.|…|,|-|—)\s*$/.test(t)) return true;
  const last = (t.replace(/[.!;:]+\s*$/, '').split(' ').pop() ?? '').replace(/[^a-z']/g, '');
  return DANGLING.has(last);
}

// ---- Matching a live question to a prepared one ----
const FUNCTION_WORDS = new Set(('a an the to of in on for and or but is are was were be been being you your yours me my mine i we us our ' +
  'it its this that these those with at as by from can could would will shall should do does did done so ok okay please tell ' +
  'about some any have has had give share walk through talk describe explain what how why when where which who whom little bit ' +
  "just really maybe kind sort like there here then now also more most very let lets let's go ahead us them they their").split(' '));

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

const contentWords = (t: string): Set<string> => new Set(words(t).filter((w) => !FUNCTION_WORDS.has(w)).map(stem));

/** 0..1 similarity of two questions by their meaningful words (Dice coefficient). */
export function questionSimilarity(a: string, b: string): number {
  const A = contentWords(a);
  const B = contentWords(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((w) => { if (B.has(w)) inter++; });
  return (2 * inter) / (A.size + B.size);
}

/** Best prepared question for what was just asked, or null below the threshold. */
export function matchPrepared<T extends { question: string }>(asked: string, items: readonly T[], threshold = 0.6): { item: T; score: number } | null {
  const sentences = splitSentences(asked);
  const candidates = [asked, sentences[sentences.length - 1] || asked];
  let best: { item: T; score: number } | null = null;
  for (const item of items) {
    const score = Math.max(...candidates.map((c) => questionSimilarity(c, item.question)));
    if (!best || score > best.score) best = { item, score };
  }
  return best && best.score >= threshold ? best : null;
}
