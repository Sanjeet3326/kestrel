// Full user journey through the real app: setup wizard, story bank + prep pack, custom hotkeys, live session with
// an instant prepared answer and an AI answer, movable/compact answer panel remembered per monitor, audio reconnect,
// crash recovery and resume.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KestrelApi } from '../src/shared/ipc';

declare global { interface Window { kestrel: KestrelApi } }

const ROOT = path.resolve(__dirname, '..');
const WAV = path.join(ROOT, 'e2e', 'fixtures', 'interviewer.wav');
const isMac = process.platform === 'darwin';
// Play the fixture from inside the app instead of through Chromium's fake mic: required on macOS, optional elsewhere.
const appPlaysFixture = isMac || process.env.E2E_FIXTURE_AUDIO === '1';

interface Fakes { llmCalls: { question: string; system: string }[]; notices: string[]; sttCalls: number; reset(): void }
interface WinInfo { url: string; visible: boolean; bounds: { x: number; y: number; width: number; height: number } }

let app: ElectronApplication;
let userData: string;
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(userData, rel), 'utf8'));

async function windows(): Promise<WinInfo[]> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({
    url: w.webContents.getURL(), visible: w.isVisible(), bounds: w.getBounds(),
  })));
}
const overlayInfo = async () => (await windows()).find((w) => w.url.includes('overlay.html'));
const mainInfo = async () => (await windows()).find((w) => w.url.includes('index.html'));
const fakes = <T>(fn: (f: Fakes) => T) => app.evaluate((_e, src) => {
  const f = (globalThis as unknown as { __kestrelFakes: Fakes }).__kestrelFakes;
  return new Function('f', `return (${src})(f)`)(f) as T;
}, fn.toString());

async function mainPage(): Promise<Page> {
  for (let i = 0; i < 80; i++) {
    const p = app.windows().find((w) => w.url().includes('index.html'));
    if (p) { try { await p.evaluate(() => 1); return p; } catch { /* reloading */ } }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('main window not found');
}
/** Run JS in the main app window via the main process (survives renderer crashes, unlike Page handles). */
async function mainJs<T>(code: string): Promise<T> {
  return app.evaluate(({ BrowserWindow }, c) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'));
    return w ? w.webContents.executeJavaScript(c) : Promise.reject(new Error('no main window'));
  }, code) as Promise<T>;
}
async function overlayPage(): Promise<Page> {
  await expect.poll(() => app.windows().some((w) => w.url().includes('overlay.html'))).toBe(true);
  return app.windows().find((w) => w.url().includes('overlay.html'))!;
}

test.beforeAll(async () => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kestrel-e2e-'));
  app = await electron.launch({
    args: [
      path.join(ROOT, 'dist/node/main/main.js'),
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${WAV}%noloop`,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    // On macOS the fake mic can't read files, so the app plays the fixture itself (see src/renderer/lib/audio.ts).
    env: { ...process.env, KESTREL_E2E: '1', KESTREL_USER_DATA: userData, ...(appPlaysFixture ? { KESTREL_E2E_AUDIO: WAV } : {}) },
  });
});

// On failure, attach what the app itself saw: its log file and the text on screen in every window.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  const logFile = path.join(userData, 'logs', 'kestrel.log');
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '(no log)';
  const screens = await app.evaluate(async ({ BrowserWindow }) => Promise.all(BrowserWindow.getAllWindows().map(async (w) => {
    const text = await w.webContents.executeJavaScript('document.body.innerText').catch((e: Error) => `(unreadable: ${e.message})`);
    return `--- ${w.webContents.getURL().split('/').pop()} (visible: ${w.isVisible()})\n${text}`;
  }))).catch((e: Error) => [`(could not read windows: ${e.message})`]);
  await info.attach('kestrel.log', { body: log, contentType: 'text/plain' });
  await info.attach('screens.txt', { body: screens.join('\n\n'), contentType: 'text/plain' });
  console.log(`\n===== kestrel.log =====\n${log}\n===== screens =====\n${screens.join('\n\n')}\n`);
});

test.afterAll(async () => {
  await app?.close();
  fs.rmSync(userData, { recursive: true, force: true });
});

/** Logs what the fake microphone actually delivers on this machine (helps diagnose CI-only audio problems). */
async function audioProbe(page: Page) {
  const os = await app.evaluate(({ systemPreferences }) => (process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('microphone') : 'n/a'));
  const r = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const track = stream.getAudioTracks()[0];
    const ctx = new AudioContext();
    await ctx.resume();
    const an = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let peak = 0;
    for (let i = 0; i < 30; i++) {
      await new Promise((res) => setTimeout(res, 100));
      an.getFloatTimeDomainData(buf);
      peak = Math.max(peak, Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length));
    }
    const out = { label: track.label, muted: track.muted, state: track.readyState, ctx: ctx.state, peakRms: Number(peak.toFixed(4)) };
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();
    return out;
  });
  console.log(`[audio probe] mic permission: ${os} · ${JSON.stringify(r)}`);
  return r;
}

test('full journey', async () => {
  const page = await mainPage();
  await audioProbe(page);
  page.on('dialog', (d) => void d.accept());
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await test.step('setup wizard', async () => {
    await expect(page.getByRole('heading', { name: 'Welcome to Kestrel' })).toBeVisible();
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.click('#wNext');
    await page.click('.chip[data-n="groq"]');
    await expect(page.locator('#aModel')).toHaveValue('openai/gpt-oss-120b');
    await page.fill('#aKey', 'gsk_test');
    await page.click('#aTest');
    await expect(page.locator('#aMsg')).toContainText('Connected');
    await page.click('#wNext');
    await expect(page.locator('.okbox')).toContainText('groq');
    await page.click('#wNext');
    await page.locator('#themSource').selectOption({ index: 1 });
    await page.click('#wCheck .ac-btn');
    await expect(page.locator('#wHeard')).toContainText('✓ Heard them', { timeout: 30_000 });
    await page.click('#wNext');
    await page.fill('#pResume', 'Backend engineer at Foo (2019-2025). On-call lead for payments. Mentored juniors. Kafka, PostgreSQL, Redis.');
    await page.fill('#pSkills', 'rate limiter, Redis, Kafka, PostgreSQL');
    await page.click('#wNext');
    await expect(page.getByRole('heading', { name: "You're ready" })).toBeVisible();
    await expect.poll(() => readJson('settings.json').onboarded).toBe(true);
    expect(readJson('profile.json').resume).toContain('On-call lead');
  });

  await test.step('story bank and prep pack', async () => {
    await page.click('#wSkip'); // "Build an interview prep pack"
    await page.fill('#pCompany', 'Acme');
    await page.fill('#pRole', 'Site Reliability Engineer');
    await page.fill('#pJd', 'On-call rotation. Design rate limiting for public APIs. PostgreSQL, Redis.');
    await expect(page.locator('#pStories')).toBeChecked();
    await page.click('#pGo');
    await expect(page.locator('#qaList .qa')).toHaveCount(3);
    await expect(page.locator('.qa .qa-story').first()).toContainText('Payments outage at Foo');
    await page.click('#approveAll');
    await expect.poll(() => {
      const f = fs.readdirSync(path.join(userData, 'prep'))[0];
      return f ? readJson('prep/' + f).questions.filter((q: { approved: boolean }) => q.approved).length : 0;
    }).toBe(2); // the answer with an [add: …] placeholder is skipped
    await page.click('[data-view=stories]');
    await expect(page.locator('.story')).toHaveCount(2);
    await page.locator('.story .st-ok').first().check(); // has a placeholder -> confirm dialog accepted
    await expect.poll(() => readJson('stories.json').filter((s: { approved: boolean }) => s.approved).length).toBe(1);
  });

  await test.step('custom hotkeys', async () => {
    await page.click('[data-view=settings]');
    await page.click('.hk[data-id="answer"]');
    await page.keyboard.press('ControlOrMeta+Alt+KeyA');
    await expect(page.locator('.hk[data-id="answer"]')).toHaveText(isMac ? '⌘⌥A' : 'Ctrl+Alt+A');
    await page.click('.hk[data-id="screenshot"]');
    await page.keyboard.press('ControlOrMeta+Alt+KeyA');
    await expect(page.locator('.hk-err[data-id="screenshot"]')).toContainText('Same as');
    await page.click('.hk[data-id="screenshot"]');
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.click('#sSave');
    await expect.poll(() => readJson('settings.json').hotkeys?.answer).toBe('CommandOrControl+Alt+A');
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+G'))).toBe(false);
  });

  await test.step('live session: prepared answer, AI answer, movable panel', async () => {
    await fakes((f) => f.reset());
    await page.click('[data-view=home]');
    await page.locator('#prepId').selectOption({ index: 1 });
    await expect(page.locator('#company')).toHaveValue('Acme');
    await page.locator('#themSource').selectOption({ index: 1 });
    await page.locator('#transcribeMe').uncheck();
    await page.click('#start');
    await expect.poll(async () => !!(await overlayInfo()) && !(await mainInfo())?.visible).toBe(true);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Alt+A') && !globalShortcut.isRegistered('CommandOrControl+G'))).toBe(true);

    const ov = await overlayPage();
    await expect(ov.locator('.panel .body')).toContainText('I led the recovery', { timeout: 40_000 });
    await expect(ov.locator('.meta')).toContainText('prepared');
    expect(await fakes((f) => f.llmCalls.filter((c) => /outage/i.test(c.question)).length)).toBe(0); // instant, no AI call

    // Live transcript view (sentence-by-sentence mode): toggle on, see what was said, toggle back.
    await ov.evaluate(() => window.kestrel.send('overlay:view', 'toggle'));
    await expect(ov.locator('.transcript-panel .tline.them').first()).toContainText('tell me about');
    await ov.evaluate(() => window.kestrel.send('overlay:view', 'toggle'));
    await expect(ov.locator('.panel .body')).toContainText('I led the recovery');

    await ov.evaluate(() => window.kestrel.send('overlay:arrange', true));
    await expect(ov.locator('body')).toHaveClass(/arranging/);
    await ov.evaluate(() => window.kestrel.send('overlay:setBounds', { x: 120, y: 240, width: 640, height: 320 }));
    await ov.evaluate(() => { window.kestrel.send('overlay:compact', true); window.kestrel.send('overlay:arrange', false); });
    await expect.poll(async () => (await overlayInfo())?.bounds).toMatchObject({ width: 640, height: 320 });
    await expect.poll(() => Object.values(readJson('settings.json').overlayLayouts ?? {})[0]).toMatchObject({ w: 640, h: 320 });
    await expect(ov.locator('body')).toHaveClass(/compact/);

    await expect.poll(() => fakes((f) => f.llmCalls.some((c) => /rate limiter/i.test(c.question))), { timeout: 40_000 }).toBe(true);
    const sys = await fakes((f) => f.llmCalls.find((c) => /rate limiter/i.test(c.question))!.system);
    expect(sys).toContain('### Payments outage at Foo');
    expect(sys).not.toContain('Mentoring two juniors'); // unapproved story
    expect(sys).toContain('Q: Tell me about yourself');
    expect(sys).not.toContain('[add: what draws you]'); // unapproved answer
  });

  await test.step('audio drop reconnects automatically', async () => {
    await page.evaluate(() => (window as unknown as { __kestrel: { live(): { simulateDrop(): void } } }).__kestrel.live().simulateDrop());
    await expect.poll(() => fakes((f) => f.notices.some((n) => /reconnected/i.test(n)))).toBe(true);
  });

  let sessionId = '';
  let linesBefore = 0;
  await test.step('crash recovery and resume', async () => {
    await expect.poll(() => {
      const live = fs.readdirSync(path.join(userData, 'sessions')).map((f) => readJson('sessions/' + f)).find((s) => s.status === 'live');
      if (live) { sessionId = live.id; linesBefore = live.transcript.length; }
      return linesBefore;
    }).toBeGreaterThanOrEqual(2);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))!.webContents.forcefullyCrashRenderer());
    await expect.poll(async () => !!(await overlayInfo())).toBe(false);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Alt+A'))).toBe(false);
    // The crashed page reloads in place; Playwright's handle to it is gone, so drive it through the main process.
    await expect.poll(() => mainJs<boolean>('!!document.querySelector(".recover")').catch(() => false), { timeout: 20_000 }).toBe(true);
    await mainJs('document.querySelector(".recover [data-act=resume]").click()');
    await expect.poll(async () => !!(await overlayInfo()) && !(await mainInfo())?.visible).toBe(true);
    await expect.poll(async () => (await overlayInfo())?.bounds).toMatchObject({ width: 640, height: 320 }); // remembered
    const ov2 = await overlayPage();
    await expect(ov2.locator('body')).toHaveClass(/compact/);
    // The transcript from before the crash is available in the transcript view after resuming.
    await ov2.evaluate(() => window.kestrel.send('overlay:view', 'toggle'));
    await expect(ov2.locator('.transcript-panel .tline.them').first()).toContainText('tell me about');
    await ov2.evaluate(() => window.kestrel.send('overlay:view', 'answers'));
  });

  await test.step('end session', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))!.webContents.send('hotkey', 'end'));
    await expect.poll(() => readJson(`sessions/${sessionId}.json`).status).toBe('done');
    const final = readJson(`sessions/${sessionId}.json`);
    expect(final.transcript.length).toBeGreaterThanOrEqual(linesBefore);
    expect(final.answers.some((a: { source: string }) => a.source === 'prepared')).toBe(true);
    await expect.poll(() => mainJs<string>('document.querySelector("h1")?.innerText ?? ""')).toBe('Acme · Site Reliability Engineer');
  });

  expect(errors).toEqual([]);
});
