// Live (word-by-word) transcription with Deepgram, against a local fake Deepgram server speaking its streaming
// protocol: auth, audio streaming, interim + final results, live captions, prepared answer, AI answer, saved transcript.
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { KestrelApi } from '../src/shared/ipc';

declare global { interface Window { kestrel: KestrelApi } }

const ROOT = path.resolve(__dirname, '..');
const WAV = path.join(ROOT, 'e2e', 'fixtures', 'interviewer.wav');
const isMac = process.platform === 'darwin';
const appPlaysFixture = isMac || process.env.E2E_FIXTURE_AUDIO === '1';

interface Seen { protocols: string[]; urls: URL[]; audioBytes: number; control: string[] }
const seen: Seen = { protocols: [], urls: [], audioBytes: 0, control: [] };

/** Scripted Deepgram results, starting once audio arrives (ms after the first chunk). */
const SCRIPT: { at: number; text: string; final?: boolean; speech?: boolean; start: number; dur: number }[] = [
  { at: 300, text: 'So, tell me', start: 0.5, dur: 0.6 },
  { at: 800, text: 'So, tell me about a time', start: 0.5, dur: 1.2 },
  { at: 1300, text: 'So, tell me about a time', final: true, start: 0.5, dur: 1.2 },
  { at: 1900, text: 'you handled a production', start: 1.7, dur: 1.0 },
  { at: 2600, text: 'you handled a production outage at work.', final: true, speech: true, start: 1.7, dur: 1.6 },
  { at: 9000, text: 'How would you design', start: 9.0, dur: 0.8 },
  { at: 9600, text: 'How would you design a rate limiter for a public API?', final: true, speech: true, start: 9.0, dur: 2.2 },
];

let app: ElectronApplication;
let userData: string;
let server: http.Server;
let wss: WebSocketServer;
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(userData, rel), 'utf8'));

function startFakeDeepgram(): Promise<number> {
  server = http.createServer();
  wss = new WebSocketServer({ server, handleProtocols: (p) => (p.has('token') ? 'token' : false) });
  let connections = 0;
  wss.on('connection', (ws: WebSocket, req) => {
    connections++;
    seen.protocols.push(String(req.headers['sec-websocket-protocol']));
    seen.urls.push(new URL(req.url ?? '/', 'http://x'));
    let started = false;
    const timers: NodeJS.Timeout[] = [];
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        seen.audioBytes += (data as Buffer).length;
        if (!started && connections === 1) {
          started = true;
          for (const s of SCRIPT) {
            timers.push(setTimeout(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({
              type: 'Results', is_final: !!s.final, speech_final: !!s.speech, start: s.start, duration: s.dur,
              channel: { alternatives: [{ transcript: s.text }] },
            })), s.at));
          }
        }
      } else {
        const m = JSON.parse(data.toString());
        seen.control.push(m.type);
        if (m.type === 'CloseStream') ws.close(1000);
      }
    });
    ws.on('close', () => timers.forEach(clearTimeout));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
}

function seed(port: number) {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kestrel-dg-'));
  const w = (rel: string, data: unknown) => { fs.mkdirSync(path.dirname(path.join(userData, rel)), { recursive: true }); fs.writeFileSync(path.join(userData, rel), JSON.stringify(data)); };
  w('settings.json', {
    onboarded: true, aiName: 'groq', aiKey: 'gsk_test', aiModel: 'openai/gpt-oss-120b',
    sttSameAsAi: false, sttName: 'deepgram', sttKey: 'dg_test_key', sttModel: '', sttBaseUrl: `http://127.0.0.1:${port}`,
  });
  w('profile.json', { name: 'Test', headline: '', resume: 'Backend engineer at Foo. On-call lead for payments.', skills: 'rate limiter, Redis' });
  w('stories.json', [{ id: 's1', title: 'Payments outage at Foo', situation: 'Payments API down.', task: 'On-call lead.', action: 'Failed over the DB.', result: 'Back in 40 minutes.', skills: [], approved: true }]);
  w('prep/p1.json', { id: 'p1', company: 'Acme', role: 'SRE', jd: '', questions: [
    { id: 'q1', question: 'Describe a time you handled a production outage', category: 'behavioral', why: '', storyId: 's1', answer: '**I led the recovery of a payments outage at Foo.**', approved: true },
  ] });
}

test.beforeAll(async () => {
  const port = await startFakeDeepgram();
  seed(port);
  app = await electron.launch({
    args: [
      path.join(ROOT, 'dist/node/main/main.js'),
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${WAV}%noloop`,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    env: { ...process.env, KESTREL_E2E: '1', KESTREL_USER_DATA: userData, ...(appPlaysFixture ? { KESTREL_E2E_AUDIO: WAV } : {}) },
  });
});

test.afterAll(async () => {
  await app?.close();
  wss?.close();
  server?.close();
  fs.rmSync(userData, { recursive: true, force: true });
});

test('deepgram live transcription', async () => {
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.click('[data-view=settings]');
  await expect(page.locator('#connInfo')).toContainText('deepgram · nova-3');
  await expect(page.locator('#connInfo')).toContainText('live, word by word');
  await expect(page.locator('#captions')).toBeChecked();

  await page.click('[data-view=home]');
  await page.locator('#prepId').selectOption('p1');
  await page.locator('#themSource').selectOption({ index: 1 });
  await page.locator('#transcribeMe').uncheck();
  await page.click('#start');

  await expect.poll(() => app.windows().some((w) => w.url().includes('overlay.html'))).toBe(true);
  const ov = app.windows().find((w) => w.url().includes('overlay.html'))!;

  // Default view is answers only; the transcript records in the background.
  await expect(ov.locator('.transcript-panel')).toHaveCount(0);
  // Words appear live, before the sentence is finished.
  await expect(ov.locator('#caption.live')).toContainText('So, tell me about a time', { timeout: 15_000 });
  if (process.env.E2E_SHOTS) await ov.screenshot({ path: path.join(process.env.E2E_SHOTS, 'caption-live.png') });

  // Transcript hotkey: the panel switches to the live transcript, with the sentence still being spoken.
  await ov.evaluate(() => window.kestrel.send('overlay:view', 'toggle'));
  await expect(ov.locator('.transcript-panel .tline.them.partial')).toContainText('So, tell me about a time');
  await expect(ov.locator('#caption')).toHaveCount(0); // no duplicate caption while the transcript shows
  // The sentence finishes (no longer partial) and the prepared answer arrives without yanking the view away.
  await expect(ov.locator('.transcript-panel .tline.them:not(.partial)')).toContainText('you handled a production outage at work.', { timeout: 20_000 });
  await expect(ov.locator('#notice')).toContainText('New answer ready', { timeout: 20_000 });
  await expect(ov.locator('.transcript-panel')).toHaveCount(1);
  if (process.env.E2E_SHOTS) await ov.screenshot({ path: path.join(process.env.E2E_SHOTS, 'transcript-view.png') });
  // Press again: back to answers, where the prepared answer is waiting.
  await ov.evaluate(() => window.kestrel.send('overlay:view', 'toggle'));
  await expect(ov.locator('.transcript-panel')).toHaveCount(0);
  // The finished sentence matches an approved prepared answer: shown instantly.
  await expect(ov.locator('.panel .body')).toContainText('I led the recovery', { timeout: 20_000 });
  await expect(ov.locator('.meta')).toContainText('prepared');
  if (process.env.E2E_SHOTS) await ov.screenshot({ path: path.join(process.env.E2E_SHOTS, 'caption-answer.png') });
  // The next question goes to the AI.
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __kestrelFakes: { llmCalls: { question: string }[] } }).__kestrelFakes.llmCalls.some((c) => /rate limiter/i.test(c.question))), { timeout: 30_000 }).toBe(true);

  // What the fake Deepgram saw.
  expect(seen.protocols[0].split(',').map((x) => x.trim())).toEqual(['token', 'dg_test_key']); // key as subprotocol, not in URL
  const url = seen.urls[0];
  expect(url.pathname).toBe('/v1/listen');
  expect(url.searchParams.get('model')).toBe('nova-3');
  expect(url.searchParams.get('interim_results')).toBe('true');
  expect(url.searchParams.getAll('keyterm')).toEqual(['rate limiter', 'Redis']);
  expect(url.toString()).not.toContain('dg_test_key');
  expect(seen.audioBytes).toBeGreaterThan(1000);

  // End: stream closed cleanly; transcript has the finished sentences only (no partial fragments).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))!.webContents.send('hotkey', 'end'));
  await expect.poll(() => {
    const f = fs.readdirSync(path.join(userData, 'sessions'))[0];
    return f ? readJson('sessions/' + f).status : '';
  }, { timeout: 20_000 }).toBe('done');
  const session = readJson('sessions/' + fs.readdirSync(path.join(userData, 'sessions'))[0]);
  const lines = session.transcript.map((l: { text: string }) => l.text);
  expect(lines).toContain('So, tell me about a time you handled a production outage at work.');
  expect(lines).toContain('How would you design a rate limiter for a public API?');
  expect(lines.some((l: string) => l === 'So, tell me' || l === 'you handled a production')).toBe(false);
  await expect.poll(() => seen.control.includes('CloseStream')).toBe(true);
  expect(errors).toEqual([]);
});
