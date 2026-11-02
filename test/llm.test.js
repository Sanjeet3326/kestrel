const test = require('node:test');
const assert = require('node:assert');
const { resolveConnection } = require('../src/main/llm');

test('known names pick protocol and URL', () => {
  assert.strictEqual(resolveConnection({ name: 'Claude', apiKey: 'k', model: 'claude-sonnet-5-5' }).kind, 'anthropic');
  assert.strictEqual(resolveConnection({ name: 'gemini', apiKey: 'k', model: 'gemini-2.5-pro' }).kind, 'google');
  const g = resolveConnection({ name: 'Groq', apiKey: 'k', model: 'm' });
  assert.deepStrictEqual([g.kind, g.baseUrl, g.sttModel], ['openai', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo']);
  assert.strictEqual(resolveConnection({ name: 'DeepSeek', apiKey: 'k', model: 'deepseek-chat' }).baseUrl, 'https://api.deepseek.com/v1');
});

test('custom name + base URL is OpenAI-compatible; trailing slash trimmed', () => {
  const c = resolveConnection({ name: 'My Company LLM', apiKey: 'k', model: 'x', baseUrl: 'https://llm.corp.example/v1/' });
  assert.deepStrictEqual([c.kind, c.baseUrl, c.label], ['openai', 'https://llm.corp.example/v1', 'My Company LLM']);
});

test('blank name falls back to key prefix', () => {
  assert.strictEqual(resolveConnection({ apiKey: 'sk-ant-abc', model: 'claude-opus-5-5' }).kind, 'anthropic');
  assert.strictEqual(resolveConnection({ apiKey: 'AIzaXYZ', model: 'gemini-2.5-flash' }).kind, 'google');
  assert.strictEqual(resolveConnection({ apiKey: 'sk-or-1', model: 'a/b' }).baseUrl, 'https://openrouter.ai/api/v1');
});

test('defaults model for known APIs, requires key unless local', () => {
  assert.strictEqual(resolveConnection({ name: 'openai', apiKey: 'k' }).model, 'gpt-5');
  assert.throws(() => resolveConnection({ name: 'openai', model: 'gpt-5' }), /API key/);
  assert.strictEqual(resolveConnection({ name: 'ollama', model: 'llama3.1' }).baseUrl, 'http://localhost:11434/v1');
  assert.throws(() => resolveConnection({ name: 'something', apiKey: 'k', baseUrl: 'https://x.y/v1' }), /model/);
});
