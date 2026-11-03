import { test } from 'vitest';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger, redact } from '../src/main/logger';

test('redacts API keys and tokens in any provider format', () => {
  const s = redact('keys sk-ant-api03-ABCDEFGHIJKL sk-proj-abcdefghijk gsk_1234567890abcdef AIzaSyA1234567890abcdefghij xai-ABCDEFGH1234 Bearer eyJhbGciOi.abc api_key=supersecret123 "x-api-key": "k-123456789"');
  for (const secret of ['ABCDEFGHIJKL', 'abcdefghijk', '1234567890abcdef', 'SyA1234567890', 'ABCDEFGH1234', 'eyJhbGciOi', 'supersecret123', 'k-123456789']) {
    assert.ok(!s.includes(secret), `leaked ${secret}: ${s}`);
  }
  assert.match(s, /sk-ant-•••/);
});

test('writes levelled lines, rotates large files, and tails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klog-'));
  const log = createLogger(dir, { minLevel: 'info' });
  log.debug('hidden');
  log.info('hello');
  log.error('boom', new Error('bad key sk-ant-SECRETSECRET'));
  const text = log.tail(10);
  assert.ok(!text.includes('hidden'));
  assert.match(text, /INFO  hello/);
  assert.match(text, /ERROR boom Error: bad key sk-ant-•••/);
  fs.appendFileSync(log.file, 'x'.repeat(2.1 * 1024 * 1024));
  log.info('after rotate');
  assert.ok(fs.existsSync(path.join(log.dir, 'kestrel.1.log')));
  assert.match(fs.readFileSync(log.file, 'utf8'), /after rotate/);
});
