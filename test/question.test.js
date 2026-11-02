const test = require('node:test');
const assert = require('node:assert');
const { detectQuestion, isLikelyHallucination } = require('../src/shared/question');

test('detects explicit and implicit questions', () => {
  for (const q of [
    'Can you tell me about yourself?',
    'So, what made you leave your last job',
    'Tell me about a time you handled a conflict with a teammate.',
    'Okay great. Walk me through how you would design a URL shortener.',
    'We use Kafka heavily here. How would you guarantee exactly-once delivery?',
    'Have you worked with Kubernetes in production',
    'Design a rate limiter for our public API.',
  ]) assert.ok(detectQuestion(q).isQuestion, q);
});

test('ignores statements and filler', () => {
  for (const s of ['Okay, great.', 'Thanks for joining today.', 'Our team is about twelve engineers.', 'Yeah sure.', 'I see.'])
    assert.ok(!detectQuestion(s).isQuestion, s);
});

test('keeps setup context before the question', () => {
  const r = detectQuestion('We use Kafka heavily here. How would you guarantee exactly-once delivery?');
  assert.match(r.question, /Kafka/);
});

test('flags common STT hallucinations', () => {
  assert.ok(isLikelyHallucination('Thank you.'));
  assert.ok(isLikelyHallucination('   '));
  assert.ok(isLikelyHallucination('...'));
  assert.ok(!isLikelyHallucination('Thank you for having me, I am excited.'));
});

test('detects echoed text between mic and call audio', () => {
  const { overlap } = require('../src/shared/question');
  assert.ok(overlap('can you walk me through your last project', 'Thanks for joining. Can you walk me through your last project?') > 0.9);
  assert.ok(overlap('Sure, I led the payments migration at Foo.', 'Can you walk me through your last project?') < 0.3);
  assert.strictEqual(overlap('ok', 'ok sure'), 0);
});

test('drops looping repeats', () => {
  assert.ok(isLikelyHallucination('you you you you you you you you you you you you you'));
  assert.ok(!isLikelyHallucination('I think we should use a queue here because the writes are bursty and the consumers are slow'));
});

test('spots sentences that trail off mid-question', () => {
  const { looksIncomplete } = require('../src/shared/question');
  for (const t of ['So, tell me about', 'So tell me about...', 'How would you design a,', 'Walk me through your'])
    assert.ok(looksIncomplete(t), t);
  for (const t of ['Tell me about yourself.', 'How would you design a rate limiter?', 'Walk me through your last project.'])
    assert.ok(!looksIncomplete(t), t);
});

test('echo detection uses timing as well as words', () => {
  const { isEcho, timeOverlap } = require('../src/shared/question');
  const them = { start: 1000, end: 4000, text: 'A time you handled a production outage at work.' };
  assert.ok(isEcho({ start: 1050, end: 3900, text: 'A time you can build up reduction outages at work.' }, them)); // garbled but simultaneous
  assert.ok(isEcho({ start: 1100, end: 3950, text: '' }, them)); // still transcribing: timing alone
  assert.ok(!isEcho({ start: 5000, end: 9000, text: 'Sure. At Foo our payments API went down for an hour.' }, them)); // genuine reply
  assert.ok(!isEcho({ start: 3500, end: 9000, text: 'Yeah so the outage happened when our database failed over.' }, them)); // talks over the end
  assert.strictEqual(timeOverlap({ start: 0, end: 10 }, { start: 20, end: 30 }), 0);
});

test('matches live questions to prepared ones by meaning words', () => {
  const { questionSimilarity, matchPrepared } = require('../src/shared/question');
  assert.ok(questionSimilarity('Can you tell me a little about yourself?', 'Tell me about yourself') >= 0.6);
  assert.ok(questionSimilarity('Tell me about a time you dealt with a production outage.', 'Describe a time you handled a production outage') >= 0.6);
  assert.ok(questionSimilarity('How would you design a rate limiter?', 'How would you design a URL shortener?') < 0.5);
  assert.ok(questionSimilarity('Tell me about yourself', 'Tell me about your weaknesses') < 0.3);
  const items = [{ question: 'Tell me about yourself' }, { question: 'Why do you want to leave your current job?' }];
  assert.strictEqual(matchPrepared('Thanks for coming in. So, tell me a bit about yourself.', items).item, items[0]);
  assert.strictEqual(matchPrepared('How do you handle conflict with a teammate?', items), null);
});
