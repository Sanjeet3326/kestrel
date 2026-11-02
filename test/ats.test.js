const test = require('node:test');
const assert = require('node:assert');
const { scoreResume, extractKeywords } = require('../src/shared/ats');

test('keyword extraction keeps tech terms and repeated phrases', () => {
  const kw = extractKeywords('We need Go and Kafka. Kafka streams experience. C++ a plus. Distributed systems, distributed systems at scale.');
  assert.ok(kw.includes('kafka'));
  assert.ok(kw.includes('c++'));
  assert.ok(kw.includes('distributed systems'));
});

test('scores coverage', () => {
  const r = scoreResume('Kafka PostgreSQL Kubernetes Terraform', 'Built Kafka pipelines on Kubernetes.');
  assert.deepStrictEqual(r.matched.sort(), ['kafka', 'kubernetes']);
  assert.strictEqual(r.score, 50);
});
