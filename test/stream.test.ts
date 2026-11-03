import { test } from 'vitest';
import assert from 'node:assert';
import { UtteranceAssembler } from '../src/shared/stream';

const r = (text: string, isFinal = false, speechFinal = false, start = 0, end = 1) => ({ text, isFinal, speechFinal, start, end });

test('interim words show live; final + speech_final closes the utterance', () => {
  const a = new UtteranceAssembler();
  assert.deepStrictEqual(a.push(r('So tell', false, false, 0.2, 0.8)), { partial: 'So tell' });
  assert.deepStrictEqual(a.push(r('So tell me about', false, false, 0.2, 1.3)), { partial: 'So tell me about' });
  assert.deepStrictEqual(a.push(r('So, tell me about', true, false, 0.2, 1.4)), { partial: 'So, tell me about' });
  assert.deepStrictEqual(a.push(r('a time you', false, false, 1.5, 2.2)), { partial: 'So, tell me about a time you' });
  const u = a.push(r('a time you handled an outage.', true, true, 1.5, 3.1));
  assert.deepStrictEqual(u, { utterance: { text: 'So, tell me about a time you handled an outage.', start: 0.2, end: 3.1 } });
  assert.strictEqual(a.open, false);
});

test('utterance end closes on final words and drops unconfirmed interim words', () => {
  const a = new UtteranceAssembler();
  a.push(r('Okay, great.', true, false, 5, 6));
  a.push(r('and then'));
  assert.deepStrictEqual(a.utteranceEnd(), { utterance: { text: 'Okay, great.', start: 5, end: 6 } });
  assert.deepStrictEqual(a.utteranceEnd(), {});
});

test('empty finals do not create utterances', () => {
  const a = new UtteranceAssembler();
  assert.deepStrictEqual(a.push(r('', true, true)), {});
  assert.deepStrictEqual(a.push(r('')), {});
});
