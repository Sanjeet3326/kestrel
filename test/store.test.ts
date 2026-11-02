import { test } from 'vitest';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/main/store';
const cipher = { encrypt: (v: string) => Buffer.from(v).toString('base64'), decrypt: (v: string) => Buffer.from(v, 'base64').toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kestrel-'));

test('typed API settings: keys encrypted on disk; sessions round-trip', () => {
  const dir = tmp();
  const s = createStore(dir, cipher);
  s.saveSettings({ aiName: 'groq', aiKey: 'gsk_secret', aiModel: 'llama-3.3-70b-versatile' });
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('gsk_secret'));
  assert.strictEqual(s.getSettings().aiKey, 'gsk_secret');
  assert.strictEqual(s.getSettings().aiModel, 'llama-3.3-70b-versatile');
  const saved = s.saveSession({ title: 'T', startedAt: 1, transcript: [], answers: [], summary: { summary: 'hi' } as never });
  assert.strictEqual(s.listSessions()[0].summary, 'hi');
  assert.strictEqual(s.getSession(saved.id)!.title, 'T');
  assert.throws(() => s.getSession('../settings'));
  s.deleteSession(saved.id);
  assert.strictEqual(s.listSessions().length, 0);
});

test('migrates settings from the dropdown version', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    provider: 'anthropic', model: 'claude-opus-5-5', anthropicKey: 'enc:' + cipher.encrypt('sk-ant-1'), openaiKey: 'enc:' + cipher.encrypt('sk-oa'),
  }));
  const st = createStore(dir, cipher).getSettings();
  assert.strictEqual(st.aiName, 'anthropic');
  assert.strictEqual(st.aiKey, 'sk-ant-1');
  assert.strictEqual(st.aiModel, 'claude-opus-5-5');
  assert.strictEqual(st.sttSameAsAi, false);
  assert.strictEqual(st.sttKey, 'sk-oa');
});

test('stories, prep packs, onboarding flag and session status', () => {
  const dir = tmp();
  const s = createStore(dir, cipher);
  assert.strictEqual(s.getSettings().onboarded, false); // fresh install -> wizard
  s.saveSettings({ aiKey: 'k' });
  assert.strictEqual(s.getSettings().onboarded, true); // existing users with a key skip it
  s.saveSettings({ onboarded: false });
  assert.strictEqual(s.getSettings().onboarded, false); // explicit value wins

  s.saveStories([{ id: 'a', title: 'Outage', approved: true }] as never);
  assert.strictEqual(s.getStories()[0].title, 'Outage');

  const pack = s.savePrep({ company: 'Acme', role: 'SRE', questions: [{ question: 'Q1', approved: true }, { question: 'Q2' }] as never });
  assert.deepStrictEqual(s.listPrep()[0], { id: pack.id, company: 'Acme', role: 'SRE', createdAt: undefined, updatedAt: pack.updatedAt, total: 2, approved: 1 });
  assert.strictEqual(s.getPrep(pack.id)!.questions.length, 2);
  s.deletePrep(pack.id);
  assert.strictEqual(s.listPrep().length, 0);

  s.saveSession({ id: 'live-1', title: 'X', startedAt: 5, status: 'live', transcript: [{ speaker: 'them', text: 'hi', t: 0 }], answers: [] });
  const row = s.listSessions()[0];
  assert.deepStrictEqual([row.status, row.lines], ['live', 1]);
});
