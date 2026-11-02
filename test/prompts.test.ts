import { test } from 'vitest';
import assert from 'node:assert';
import * as p from '../src/main/prompts';
import { parseJson } from '../src/main/llm';
test('system prompt carries context and caps instructions at 20k chars', () => {
  const sys = p.answerSystem({ mode: 'interview', company: 'Acme', role: 'SRE', instructions: 'x'.repeat(25000), language: 'en' }, { resume: 'Did things at Foo' });
  assert.match(sys, /<company>\nAcme/);
  assert.match(sys, /<my_resume>\nDid things at Foo/);
  assert.strictEqual(sys.match(/<instructions_from_me>\n(x+)/)![1].length, 20000);
});

test('resume can be excluded', () => {
  assert.ok(!p.answerSystem({ useResume: false }, { resume: 'SECRET' }).includes('SECRET'));
});

test('transcript tail keeps most recent lines within budget', () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({ speaker: (i % 2 ? 'me' : 'them') as 'me' | 'them', text: 'line ' + i }));
  const t = p.formatTranscript(entries, 60);
  assert.match(t, /line 99$/);
  assert.ok(!t.includes('line 0\n'));
  assert.ok(t.length <= 60);
});

test('parseJson tolerates fences', () => {
  assert.deepStrictEqual(parseJson('```json\n{"a": [1]}\n```'), { a: [1] });
});

test('only approved stories and prepared answers reach live prompts', () => {
  const sys = p.answerSystem({ mode: 'interview' }, {}, {
    stories: [{ title: 'Payments outage', situation: 'S1', task: 'T1', action: 'A1', result: 'R1', approved: true }, { title: 'Draft story', approved: false }],
    questions: [{ question: 'Tell me about yourself', answer: 'I am a backend engineer.', approved: true }, { question: 'Unreviewed', answer: 'x' }],
  });
  assert.match(sys, /### Payments outage\nSituation: S1/);
  assert.ok(!sys.includes('Draft story'));
  assert.match(sys, /Q: Tell me about yourself\nA: I am a backend engineer\./);
  assert.ok(!sys.includes('Unreviewed'));
  assert.ok(!p.answerSystem({}, {}, {}).includes('<my_stories>'));
});

test('prep prompt carries JD, resume and story titles', () => {
  const u = p.prepQuestionsUser({ company: 'Acme', role: 'SRE', jd: 'Kubernetes on-call', count: 20 }, { resume: 'Ran k8s at Foo' }, [{ title: 'Payments outage', situation: 'DB failed' }]);
  assert.match(u, /20 questions/);
  assert.match(u, /Kubernetes on-call/);
  assert.match(u, /- Payments outage: DB failed/);
});
