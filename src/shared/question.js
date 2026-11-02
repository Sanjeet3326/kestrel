/* Question / intent detection for live transcript text. UMD: works in Node (tests, main) and the renderer. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.QuestionDetector = factory();
})(typeof self !== 'undefined' ? self : this, function () {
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
    "let's say", 'suppose', 'imagine', 'go ahead and', 'why don\'t you', 'elaborate', 'can you', 'could you', 'would you',
  ];

  const FILLERS = new Set(['so', 'okay', 'ok', 'alright', 'right', 'well', 'and', 'um', 'uh', 'umm', 'hmm', 'great', 'cool',
    'perfect', 'now', 'next', 'yeah', 'yes', 'good', 'nice', 'awesome', 'sure', 'then', 'also', 'actually', 'basically']);

  const HALLUCINATIONS = new Set([
    'thank you.', 'thank you', 'thanks for watching!', 'thanks for watching.', 'thank you for watching.',
    'you', 'bye.', 'bye', '.', 'subtitles by the amara.org community', 'please subscribe.', 'thank you so much.',
  ]);

  function normalize(text) {
    return String(text || '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  }

  function splitSentences(text) {
    return String(text || '').split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);
  }

  function stripFillers(sentence) {
    const words = normalize(sentence).replace(/^[^a-z0-9']+/, '').split(' ');
    while (words.length > 1 && FILLERS.has(words[0].replace(/[^a-z']/g, ''))) words.shift();
    return words.join(' ');
  }

  function scoreSentence(sentence) {
    const s = stripFillers(sentence);
    const words = s.split(' ').filter(Boolean);
    if (!words.length) return 0;
    let score = 0;
    if (/\?\s*$/.test(s)) score = Math.max(score, 1);
    const first = words[0].replace(/[^a-z']/g, '');
    if (INTERROGATIVES.has(first) && words.length >= 3) score = Math.max(score, 0.7);
    for (const p of PROMPT_PHRASES) {
      if (s.startsWith(p)) { score = Math.max(score, 0.8); break; }
      if (s.includes(' ' + p + ' ')) score = Math.max(score, 0.6);
    }
    return score;
  }

  /**
   * Decide whether a chunk of the other party's speech is a question / prompt the user should answer.
   * Returns { isQuestion, score, question } where `question` is the text span starting at the best sentence.
   */
  function detectQuestion(text, threshold = 0.6) {
    const sentences = splitSentences(text);
    if (!sentences.length) return { isQuestion: false, score: 0, question: '' };
    const total = normalize(text).split(' ').length;
    if (total < 3 && !/\?\s*$/.test(text)) return { isQuestion: false, score: 0, question: '' };
    let best = 0;
    let bestIdx = -1;
    sentences.forEach((s, i) => {
      const sc = scoreSentence(s);
      if (sc >= best && sc > 0) { best = sc; bestIdx = i; }
    });
    if (bestIdx < 0) return { isQuestion: false, score: 0, question: '' };
    // Include preceding sentence(s) as setup context ("We use Kafka heavily. How would you scale it?").
    const startIdx = Math.max(0, bestIdx - 2);
    return { isQuestion: best >= threshold, score: best, question: sentences.slice(startIdx).join(' ') };
  }

  /** Speech-to-text models sometimes emit stock phrases on silence/noise; drop them. */
  function isLikelyHallucination(text) {
    const t = normalize(text);
    if (!t) return true;
    if (!/[a-z0-9À-￿]/i.test(t)) return true;
    if (HALLUCINATIONS.has(t)) return true;
    const ws = t.split(' ');
    if (ws.length >= 12 && new Set(ws).size / ws.length < 0.25) return true; // "you you you you ..." loops
    return false;
  }

  const words = (t) => normalize(t).replace(/[^\p{L}\p{N}' ]/gu, ' ').split(' ').filter((w) => w.length > 1);

  /**
   * How much of the shorter text is contained in the longer one (0..1). Used to spot echo: your microphone
   * picking up the other person's voice from your speakers.
   */
  function overlap(a, b) {
    const A = words(a);
    const B = words(b);
    if (A.length < 3 || B.length < 3) return 0;
    const [small, big] = A.length <= B.length ? [A, new Set(B)] : [B, new Set(A)];
    return small.filter((w) => big.has(w)).length / small.length;
  }

  const wordCount = (t) => words(t).length;

  /** Fraction of the shorter time span [start,end] covered by the other one (0..1). */
  function timeOverlap(a, b) {
    if (!a || !b || a.start == null || b.start == null) return 0;
    const inter = Math.min(a.end, b.end) - Math.max(a.start, b.start);
    const shorter = Math.min(a.end - a.start, b.end - b.start);
    return inter > 0 && shorter > 0 ? Math.min(1, inter / shorter) : 0;
  }

  /**
   * Is one of these a microphone echo of the other? Echo is simultaneous with the original and has similar words,
   * though mic processing often garbles it. Real conversation is rarely both at once.
   */
  function isEcho(me, them) {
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
  function looksIncomplete(text) {
    const t = normalize(text);
    if (!t || /\?\s*$/.test(t)) return false;
    if (/(\.\.\.|…|,|-|—)\s*$/.test(t)) return true;
    const last = t.replace(/[.!;:]+\s*$/, '').split(' ').pop().replace(/[^a-z']/g, '');
    return DANGLING.has(last);
  }

  // ---- Matching a live question to a prepared one ----
  const FUNCTION_WORDS = new Set(('a an the to of in on for and or but is are was were be been being you your yours me my mine i we us our ' +
    'it its this that these those with at as by from can could would will shall should do does did done so ok okay please tell ' +
    'about some any have has had give share walk through talk describe explain what how why when where which who whom little bit ' +
    'just really maybe kind sort like there here then now also more most very let lets let\'s go ahead us them they their').split(' '));

  function stem(w) {
    if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
    if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
  }

  function contentWords(t) { return new Set(words(t).filter((w) => !FUNCTION_WORDS.has(w)).map(stem)); }

  /** 0..1 similarity of two questions by their meaningful words (Dice coefficient). */
  function questionSimilarity(a, b) {
    const A = contentWords(a);
    const B = contentWords(b);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    A.forEach((w) => { if (B.has(w)) inter++; });
    return (2 * inter) / (A.size + B.size);
  }

  /** Best prepared question for what was just asked: { item, score } or null below the threshold. */
  function matchPrepared(asked, items, threshold = 0.6) {
    const sentences = splitSentences(asked);
    const candidates = [asked, sentences[sentences.length - 1] || asked];
    let best = null;
    for (const item of items || []) {
      const score = Math.max(...candidates.map((c) => questionSimilarity(c, item.question)));
      if (!best || score > best.score) best = { item, score };
    }
    return best && best.score >= threshold ? best : null;
  }

  return {
    detectQuestion, isLikelyHallucination, splitSentences, scoreSentence, normalize, overlap, wordCount, looksIncomplete,
    timeOverlap, isEcho, questionSimilarity, matchPrepared,
  };
});
