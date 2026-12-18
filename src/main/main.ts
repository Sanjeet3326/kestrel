import {
  app, BrowserWindow, ipcMain, globalShortcut, desktopCapturer, session, safeStorage, dialog, shell, systemPreferences, screen,
  type IpcMainInvokeEvent, type WebContents, type Display,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { createStore, type Store } from './store';
import { resolveConnection, type Connection } from './llm';
import { DEEPGRAM_DEFAULT_MODEL, DeepgramStream, listenUrl, transcribeDeepgram } from './deepgram';
import { ai, fakes } from './ai';
import * as prompts from './prompts';
import { readResume } from './resume';
import { createLogger, redact } from './logger';
import { initCrashReporting, crashReportingActive, reportError } from './crash';
import * as ats from '../shared/ats';
import * as Hotkeys from '../shared/hotkeys';
import type { Bounds, Events, FailedHotkey, Invokes, PanelView, Sends, TranscriptSnapshot } from '../shared/ipc';
import type { Notes, OverlayLayout, PrepPack, SessionCtx, Story } from '../shared/types';

// ---------- startup: paths, build info, logging, opt-in crash reporting (must precede app 'ready') ----------
// Automated tests run with an isolated, throwaway data folder.
if (process.env.KESTREL_USER_DATA) app.setPath('userData', process.env.KESTREL_USER_DATA);
const isMac = process.platform === 'darwin';
const DEV_URL = process.env.KESTREL_DEV_URL;
const RENDERER_DIR = path.join(__dirname, '..', '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');

interface BuildInfo { version: string; commit: string; builtAt: string; sentryDsn: string }
function readBuildInfo(): BuildInfo {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build-info.json'), 'utf8')) as BuildInfo; } catch {
    return { version: app.getVersion(), commit: '', builtAt: '', sentryDsn: '' };
  }
}
const build = readBuildInfo();
const sentryDsn = process.env.KESTREL_SENTRY_DSN || build.sentryDsn;
const log = createLogger(app.getPath('userData'), { mirror: !!DEV_URL });

function crashOptIn(): boolean {
  try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')).crashReports === true; } catch { return false; }
}
initCrashReporting({ enabled: crashOptIn(), dsn: sentryDsn, release: `kestrel@${build.version}` });

log.info(`Kestrel ${build.version}${build.commit ? ' (' + build.commit + ')' : ''} starting · Electron ${process.versions.electron} · ${os.platform()} ${os.release()} ${os.arch()}${fakes ? ' · E2E FAKES' : ''}`);
process.on('uncaughtException', (err) => { log.error('uncaught exception', err); reportError(err, 'main'); });
process.on('unhandledRejection', (err) => { log.error('unhandled rejection', err); reportError(err, 'main'); });

let win: BrowserWindow | null = null; // main app window (setup, history, tools). Hidden during a live session.
let overlay: BrowserWindow | null = null; // answers-only window shown during a live session
let store: Store;
let liveSession = false;
let arranging = false;
let panelView: PanelView = 'answers'; // answers by default; the transcript records in the background either way
let lastTranscript: TranscriptSnapshot | null = null; // replayed if the panel reloads
let registered: string[] = []; // accelerators currently registered by us (live session)
let appHotkey: string | null = null; // the always-on "hide / show Kestrel" accelerator
let hiddenByHotkey: BrowserWindow[] | null = null; // windows hidden by that shortcut, restored on the next press
const inflight = new Map<string, AbortController>(); // reqId -> AbortController

// ---------- typed IPC helpers ----------
function handle<K extends keyof Invokes>(channel: K, fn: (e: IpcMainInvokeEvent, ...args: Invokes[K]['args']) => Invokes[K]['result'] | Promise<Invokes[K]['result']>) {
  ipcMain.handle(channel, async (e, ...args) => {
    try { return await fn(e, ...(args as Invokes[K]['args'])); } catch (err) {
      log.warn(`${channel} failed`, err instanceof Error ? err.message : err);
      throw err;
    }
  });
}
function listen<K extends keyof Sends>(channel: K, fn: (data: Sends[K]) => void) {
  ipcMain.on(channel, (_e, data: Sends[K]) => fn(data));
}
function emit<K extends keyof Events>(wc: WebContents | null | undefined, channel: K, data: Events[K]) {
  if (wc && !wc.isDestroyed()) wc.send(channel, data);
}
const toWin = <K extends keyof Events>(channel: K, data: Events[K]) => emit(win?.webContents, channel, data);
const toOverlay = <K extends keyof Events>(channel: K, data: Events[K]) => emit(overlay && !overlay.isDestroyed() ? overlay.webContents : null, channel, data);

function loadPage(w: BrowserWindow, page: 'index' | 'overlay') {
  // Test hooks in the UI only under automated tests (fakeAudio: play the WAV fixture as the microphone).
  const query: Record<string, string> = fakes ? { e2e: '1', ...(process.env.KESTREL_E2E_AUDIO ? { fakeAudio: '1' } : {}) } : {};
  if (DEV_URL) {
    const url = new URL(`${page}.html`, DEV_URL);
    Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
    void w.loadURL(url.toString());
  } else void w.loadFile(path.join(RENDERER_DIR, `${page}.html`), { query });
}

function watchRenderer(w: BrowserWindow, name: string) {
  w.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    log.error(`${name} renderer gone: ${details.reason} (exit ${details.exitCode})`);
    reportError(new Error(`${name} renderer gone: ${details.reason}`), name);
  });
  w.webContents.on('unresponsive', () => log.warn(`${name} window unresponsive`));
}

// ---------- main window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 380,
    minHeight: 480,
    title: 'Kestrel',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep audio capture + voice detection running while the window is hidden
      autoplayPolicy: 'no-user-gesture-required', // audio analysis must start without a click
    },
  });
  loadPage(win, 'index');
  watchRenderer(win, 'app');
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; endLiveMode(); });
  // Crash safety: if the app page dies mid-session, tear down live mode and reload. The page finds the autosaved
  // session on start and offers to resume it.
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    endLiveMode();
    win?.webContents.reload();
    win?.show();
  });
}

// ---------- answers overlay ----------
const displayKey = (d: Display) => `${d.bounds.x},${d.bounds.y}:${d.size.width}x${d.size.height}`;

function defaultLayout(wa: Electron.Rectangle): OverlayLayout {
  const w = Math.min(820, wa.width - 40);
  return { dx: Math.round((wa.width - w) / 2), dy: 6, w, h: Math.round(wa.height * 0.55) };
}

function clampBounds(b: Bounds, wa: Electron.Rectangle): Bounds {
  const width = Math.max(320, Math.min(Math.round(b.width), wa.width));
  const height = Math.max(140, Math.min(Math.round(b.height), wa.height));
  const x = Math.min(Math.max(Math.round(b.x), wa.x), wa.x + wa.width - width);
  const y = Math.min(Math.max(Math.round(b.y), wa.y), wa.y + wa.height - height);
  return { x, y, width, height };
}

// Where the panel goes on this monitor: the position you left it at last time, or top-centre.
function layoutFor(display: Display): Bounds {
  const wa = display.workArea;
  const l = store.getSettings().overlayLayouts?.[displayKey(display)] ?? defaultLayout(wa);
  return clampBounds({ x: wa.x + l.dx, y: wa.y + l.dy, width: l.w, height: l.h }, wa);
}

function saveLayout() {
  if (!overlay || overlay.isDestroyed()) return;
  const b = overlay.getBounds();
  const d = screen.getDisplayMatching(b);
  const wa = d.workArea;
  const layouts = { ...(store.getSettings().overlayLayouts ?? {}) };
  layouts[displayKey(d)] = { dx: b.x - wa.x, dy: b.y - wa.y, w: b.width, h: b.height };
  store.saveSettings({ overlayLayouts: layouts });
}

function setPassThrough(on: boolean) {
  if (!overlay || overlay.isDestroyed()) return;
  // forward:true still delivers mouse-move, so hovering the grip can make the panel grabbable (Windows/macOS).
  if (on) overlay.setIgnoreMouseEvents(true, { forward: true });
  else overlay.setIgnoreMouseEvents(false);
}

function openOverlay() {
  closeOverlay();
  const s = store.getSettings();
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  overlay = new BrowserWindow({
    ...layoutFor(display),
    frame: false,
    transparent: true,
    resizable: false, // resized by our own grip (transparent windows have no native resize edges on Windows)
    movable: false,
    focusable: false, // never steals focus from the call
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  overlay.setAlwaysOnTop(true, 'floating');
  setPassThrough(true);
  overlay.setOpacity(Number(s.overlayOpacity) || 1);
  loadPage(overlay, 'overlay');
  watchRenderer(overlay, 'overlay');
  overlay.webContents.on('render-process-gone', () => { if (liveSession) setTimeout(openOverlay, 300); });
  overlay.on('closed', () => { overlay = null; });
  arranging = false;
}

function overlayConfig(greet: boolean) {
  const s = store.getSettings();
  const keys = Hotkeys.resolve(s.hotkeys);
  const labels = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, Hotkeys.format(v, isMac)]));
  return { fontSize: Number(s.overlayFontSize) || 18, compact: !!s.overlayCompact, keys: labels, greet };
}
const sendOverlayConfig = (greet: boolean) => toOverlay('ov:config', overlayConfig(greet));

function closeOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.close();
  overlay = null;
  arranging = false;
}

function setArranging(on: boolean) {
  if (!overlay || overlay.isDestroyed()) return;
  arranging = on;
  if (on && !overlay.isVisible()) overlay.showInactive();
  setPassThrough(!on);
  toOverlay('ov:arrange', on);
  if (!on) saveLayout();
}

function setPanelView(v: PanelView | 'toggle') {
  panelView = v === 'toggle' ? (panelView === 'answers' ? 'transcript' : 'answers') : v;
  if (overlay && !overlay.isDestroyed() && !overlay.isVisible()) overlay.showInactive();
  toOverlay('ov:view', panelView);
}

function setCompact(on: boolean) {
  store.saveSettings({ overlayCompact: on });
  toOverlay('ov:compact', on);
}

// ---------- system audio ----------
// getDisplayMedia(): Windows -> WASAPI loopback; macOS 14+ -> the OS picker (enable audio there);
// elsewhere the renderer uses an input device (BlackHole on macOS, "Monitor of ..." on Linux/PulseAudio).
function setupDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      callback(process.platform === 'win32' ? { video: sources[0], audio: 'loopback' } : { video: sources[0] });
    } catch (err) {
      log.warn('display media request failed', err);
      callback({});
    }
  }, { useSystemPicker: true });
}

// ---------- hotkeys (registered only during a live session) ----------
function registerSessionHotkeys(): FailedHotkey[] {
  unregisterSessionHotkeys();
  const keys = Hotkeys.resolve(store.getSettings().hotkeys);
  const failed: FailedHotkey[] = [];
  for (const [action, accel] of Object.entries(keys)) {
    if (Hotkeys.ALWAYS_ON.includes(action as Hotkeys.HotkeyAction)) continue;
    let ok = false;
    try { ok = globalShortcut.register(accel, () => onHotkey(action)); } catch { ok = false; }
    if (ok) registered.push(accel); else failed.push({ action, accel: Hotkeys.format(accel, isMac), label: Hotkeys.label(action) });
  }
  if (failed.length) log.warn(`hotkeys unavailable: ${failed.map((f) => f.accel).join(', ')}`);
  return failed;
}

function unregisterSessionHotkeys() {
  registered.forEach((a) => { try { globalShortcut.unregister(a); } catch { /* already gone */ } });
  registered = [];
}

// ---------- always-on shortcut: hide the whole app / bring it back ----------
function registerAppHotkey(): FailedHotkey | null {
  if (appHotkey) { try { globalShortcut.unregister(appHotkey); } catch { /* gone */ } appHotkey = null; }
  const accel = Hotkeys.resolve(store.getSettings().hotkeys)['toggle-app'];
  let ok = false;
  try { ok = globalShortcut.register(accel, toggleApp); } catch { ok = false; }
  if (ok) { appHotkey = accel; return null; }
  log.warn(`hide/show shortcut unavailable: ${accel}`);
  return { action: 'toggle-app', accel: Hotkeys.format(accel, isMac), label: Hotkeys.label('toggle-app') };
}

function toggleApp() {
  const alive = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed();
  const showing = [win, overlay].filter(alive).filter((w) => w.isVisible() && !w.isMinimized());
  if (showing.length) {
    hiddenByHotkey = showing;
    showing.forEach((w) => w.hide());
    log.info('hidden with shortcut');
    return;
  }
  // Bring back what the shortcut hid; if nothing (or it's gone), bring the main window to the front.
  const back = (hiddenByHotkey ?? []).filter(alive);
  hiddenByHotkey = null;
  if (!back.length && alive(win)) back.push(win);
  for (const w of back) {
    if (w.isMinimized()) w.restore();
    if (w === overlay) w.showInactive(); else { w.show(); w.focus(); }
  }
  log.info('shown with shortcut');
}

function onHotkey(action: string) {
  if (action === 'toggle-visibility') {
    const target = overlay && !overlay.isDestroyed() ? overlay : win;
    if (!target) return;
    if (target.isVisible()) target.hide(); else target.showInactive();
    return;
  }
  if (action === 'arrange') return setArranging(!arranging);
  if (action === 'compact') return setCompact(!store.getSettings().overlayCompact);
  if (action === 'transcript') return setPanelView('toggle');
  if (['scroll-up', 'scroll-down', 'prev', 'next'].includes(action)) return toOverlay('ov:key', action);
  toWin('hotkey', action);
}

function startLiveMode() {
  liveSession = true;
  panelView = 'answers';
  openOverlay();
  const failed = registerSessionHotkeys();
  win?.hide();
  log.info('live session started');
  return { failedHotkeys: failed };
}

// ---------- live streaming transcription (Deepgram) ----------
const sttStreams = new Map<string, DeepgramStream>();
function closeAllStreams() { sttStreams.forEach((s) => s.close()); sttStreams.clear(); }

function endLiveMode() {
  if (liveSession) log.info('live session ended');
  closeAllStreams();
  liveSession = false;
  lastTranscript = null;
  panelView = 'answers';
  unregisterSessionHotkeys();
  closeOverlay();
}

// ---------- AI connections (all typed in by the user) ----------
function aiConn(): Connection {
  const s = store.getSettings();
  if (isDeepgram(s.aiName, s.aiBaseUrl)) throw new Error('Deepgram only transcribes speech. For answers, enter another service (e.g. groq) and put Deepgram under Transcription.');
  return resolveConnection({ name: s.aiName, apiKey: s.aiKey, model: s.aiModel, baseUrl: s.aiBaseUrl });
}

const isDeepgram = (name?: string, baseUrl?: string) => /deepgram/i.test(name ?? '') || /deepgram\.com/i.test(baseUrl ?? '');

/** Deepgram: live word-by-word transcription (and one-shot clips). Transcription only, never answers. */
interface DeepgramConn { kind: 'deepgram'; label: string; apiKey: string; model: string; baseUrl?: string; streaming: true }
type SttConn = (Connection & { streaming?: false }) | DeepgramConn;

function sttConn(): SttConn {
  const s = store.getSettings();
  const src = s.sttSameAsAi
    ? { name: s.aiName, apiKey: s.aiKey, baseUrl: s.aiBaseUrl, model: '' }
    : { name: s.sttName, apiKey: s.sttKey, baseUrl: s.sttBaseUrl, model: s.sttModel };
  if (isDeepgram(src.name, src.baseUrl)) {
    if (!src.apiKey.trim()) throw new Error('Add your Deepgram API key in Settings → Transcription.');
    return { kind: 'deepgram', label: 'deepgram', apiKey: src.apiKey.trim(), model: src.model.trim() || DEEPGRAM_DEFAULT_MODEL, baseUrl: src.baseUrl.trim() || undefined, streaming: true };
  }
  const c = resolveConnection({ ...src, model: src.model || 'auto' });
  if (c.kind !== 'openai') {
    throw new Error(`"${c.label}" can't transcribe audio. In Settings → Transcription, enter an API that can (for example OpenAI or Groq).`);
  }
  return { ...c, model: src.model || c.sttModel || 'whisper-1' };
}

/** Story bank + the selected prep pack, for live prompts. */
function prepFor(ctx: Partial<SessionCtx>) {
  const pack = ctx?.prepId ? store.getPrep(ctx.prepId) : null;
  return { stories: store.getStories(), questions: pack?.questions ?? [] };
}

// Stream an LLM reply to the main window (history) and to the overlay (what the user actually sees).
function streamToRenderer(reqId: string, label: string, opts: Omit<Parameters<typeof ai.streamChat>[0], 'onDelta' | 'signal'>): string {
  const ac = new AbortController();
  inflight.set(reqId, ac);
  const started = Date.now();
  let firstTokenMs: number | null = null;
  toOverlay('ov:start', { reqId, label });
  ai.streamChat({
    ...opts,
    signal: ac.signal,
    onDelta: (text) => {
      if (firstTokenMs === null) firstTokenMs = Date.now() - started;
      toWin('llm:delta', { reqId, text });
      toOverlay('ov:delta', { reqId, text });
    },
  }).then((full) => {
    const d = { reqId, text: full, firstTokenMs, totalMs: Date.now() - started };
    log.info(`answer done · first words ${firstTokenMs ?? '-'}ms · total ${d.totalMs}ms · ${opts.conn.label}/${opts.conn.model}`);
    toWin('llm:done', d);
    toOverlay('ov:done', d);
  }).catch((err: unknown) => {
    if (ac.signal.aborted) {
      const d = { reqId, aborted: true, firstTokenMs, totalMs: Date.now() - started };
      toWin('llm:done', d);
      toOverlay('ov:done', d);
    } else {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`answer failed (${opts.conn.label}/${opts.conn.model})`, message);
      toWin('llm:error', { reqId, message });
      toOverlay('ov:error', { reqId, message });
    }
  }).finally(() => inflight.delete(reqId));
  return reqId;
}

async function captureScreenPng(): Promise<string> {
  const hidden = [win, overlay].filter((w): w is BrowserWindow => !!w && !w.isDestroyed() && w.isVisible());
  hidden.forEach((w) => w.hide()); // keep Kestrel itself out of the screenshot
  await new Promise((r) => setTimeout(r, 180));
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const sf = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ['screen'], thumbnailSize: { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) },
    });
    const src = sources.find((x) => String(x.display_id) === String(display.id)) ?? sources[0];
    if (!src) throw new Error('No screen source available (grant Screen Recording permission).');
    let img = src.thumbnail;
    if (img.getSize().width > 2000) img = img.resize({ width: 2000 });
    return img.toPNG().toString('base64');
  } finally {
    hidden.forEach((w) => w.showInactive());
  }
}

/** Plain-text report for bug reports: versions, configuration (no secrets), data counts and recent log lines. */
function diagnostics(): string {
  const s = store.getSettings();
  const conn = (() => { try { const c = aiConn(); return `${c.label} · ${c.model} · ${c.kind}`; } catch (e) { return `not set (${(e as Error).message})`; } })();
  const stt = (() => { try { const c = sttConn(); return `${c.label} · ${c.model}`; } catch (e) { return `not set (${(e as Error).message})`; } })();
  const custom = Object.keys(s.hotkeys ?? {}).length;
  return redact([
    'Kestrel diagnostics',
    `Version: ${build.version}${build.commit ? ' (' + build.commit + ')' : ''}${build.builtAt ? ' built ' + build.builtAt : ''}`,
    `Electron ${process.versions.electron} · Chrome ${process.versions.chrome} · Node ${process.versions.node}`,
    `OS: ${os.platform()} ${os.release()} ${os.arch()} · ${Math.round(os.totalmem() / 1e9)} GB RAM · ${screen.getAllDisplays().length} display(s)`,
    `AI: ${conn} · key ${s.aiKey ? 'set' : 'missing'}`,
    `Transcription: ${stt}${s.sttSameAsAi ? ' (same as AI)' : ''}`,
    `Setup done: ${s.onboarded} · crash reports: ${s.crashReports ? 'on' : 'off'}${crashReportingActive() ? ' (active)' : ''} · custom hotkeys: ${custom}`,
    `Data: ${store.listSessions().length} sessions · ${store.listPrep().length} prep packs · ${store.getStories().length} stories`,
    '',
    '--- Recent log (events and errors only; no transcripts or answers) ---',
    log.tail(200),
  ].join('\n'));
}

const newId = () => crypto.randomUUID();
const asList = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
const clean = (v: unknown) => String(v ?? '').trim();

function ipc() {
  // settings / connection
  handle('settings:get', () => store.getSettings());
  handle('settings:save', (_e, patch) => {
    const s = store.saveSettings(patch);
    if (overlay && patch.overlayOpacity !== undefined) overlay.setOpacity(Number(patch.overlayOpacity) || 1);
    if (patch.hotkeys && liveSession) registerSessionHotkeys();
    if (patch.hotkeys) registerAppHotkey();
    if ((patch.hotkeys || patch.overlayFontSize) && overlay) sendOverlayConfig(false);
    if (patch.crashReports !== undefined) log.info(`crash reports ${patch.crashReports ? 'enabled' : 'disabled'} (applies after restart)`);
    return s;
  });
  handle('connection:describe', () => {
    const out: Invokes['connection:describe']['result'] = { ai: { ok: false }, stt: { ok: false } };
    try { const c = aiConn(); out.ai = { ok: true, label: c.label, model: c.model, kind: c.kind, baseUrl: c.baseUrl }; } catch (e) { out.ai = { ok: false, error: (e as Error).message }; }
    try { const c = sttConn(); out.stt = { ok: true, label: c.label, model: c.model, baseUrl: c.baseUrl, streaming: !!c.streaming }; } catch (e) { out.stt = { ok: false, error: (e as Error).message }; }
    return out;
  });
  handle('connection:test', async () => {
    const conn = aiConn();
    const t0 = Date.now();
    const text = await ai.streamChat({ conn, system: 'Reply with exactly: OK', messages: [{ role: 'user', content: 'Say OK' }], maxTokens: 2000 });
    log.info(`connection test ok · ${conn.label}/${conn.model} · ${Date.now() - t0}ms`);
    return { reply: text.trim().slice(0, 80), ms: Date.now() - t0, label: conn.label, model: conn.model };
  });

  // hotkeys: which of these can actually be registered (another app may already own one)?
  handle('hotkeys:check', (_e, map) => {
    const taken: Record<string, string> = {};
    for (const [action, accel] of Object.entries(map ?? {})) {
      if (!accel || registered.includes(accel) || accel === appHotkey) continue;
      try {
        if (globalShortcut.register(accel, () => {})) globalShortcut.unregister(accel);
        else taken[action] = 'Already used by another app';
      } catch { taken[action] = 'Not a valid shortcut'; }
    }
    return taken;
  });

  // profile / resume
  handle('profile:get', () => store.getProfile());
  handle('profile:save', (_e, p) => store.saveProfile(p));
  handle('resume:import', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Resume', extensions: ['pdf', 'txt', 'md'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readResume(r.filePaths[0]);
  });

  // live pipeline
  handle('audio:transcribe', async (_e, { audio, mimeType, language, prompt }) => {
    const p = store.getProfile();
    const vocabulary = [p.skills, p.headline].filter(Boolean).join(', ').replace(/\s+/g, ' ');
    const conn = sttConn();
    if (conn.kind === 'deepgram') return transcribeDeepgram({ audio: Buffer.from(audio), conn, mimeType, language, vocabulary });
    return ai.transcribe({ audio: Buffer.from(audio), conn, mimeType, language, prompt, vocabulary });
  });

  // Live streams: the UI sends webm/opus chunks from MediaRecorder; results stream back as stt:* events.
  handle('stt:open', async (e, { streamId, language }) => {
    const conn = sttConn();
    if (conn.kind !== 'deepgram') throw new Error('Live streaming needs Deepgram as the transcription service.');
    const p = store.getProfile();
    const vocabulary = [p.skills].filter(Boolean).join(', ');
    const wc = e.sender;
    sttStreams.get(streamId)?.close();
    const stream = new DeepgramStream(listenUrl(conn, { live: true, language, vocabulary }), conn.apiKey, {
      onResult: (r) => emit(wc, 'stt:result', { streamId, ...r }),
      onUtteranceEnd: () => emit(wc, 'stt:utteranceEnd', { streamId }),
      onClose: (error) => {
        if (sttStreams.get(streamId) === stream) sttStreams.delete(streamId);
        if (error) log.warn(`deepgram stream closed: ${error}`);
        emit(wc, 'stt:closed', { streamId, error });
      },
    });
    sttStreams.set(streamId, stream);
    await stream.ready();
    log.info(`deepgram stream open · ${conn.model} · language ${language || 'auto'}`);
    return true;
  });
  listen('stt:audio', ({ streamId, data }) => sttStreams.get(streamId)?.send(Buffer.from(data)));
  listen('stt:finalize', ({ streamId }) => sttStreams.get(streamId)?.finalize());
  listen('stt:close', ({ streamId }) => { sttStreams.get(streamId)?.close(); sttStreams.delete(streamId); });

  handle('answer:start', (_e, { reqId, ctx, question, transcript, label }) => streamToRenderer(reqId, label ?? question, {
    conn: aiConn(), effort: store.getSettings().effort,
    system: prompts.answerSystem(ctx, store.getProfile(), prepFor(ctx)),
    messages: [{ role: 'user', content: prompts.answerUser({ question, transcript }) }],
  }));

  // An approved prepared answer matched the question: show it instantly, no AI call.
  handle('answer:prepared', (_e, { reqId, label, text }) => {
    toOverlay('ov:start', { reqId, label });
    toOverlay('ov:delta', { reqId, text });
    toOverlay('ov:done', { reqId, text, prepared: true, firstTokenMs: 0, totalMs: 0 });
    log.info('prepared answer shown');
    return reqId;
  });

  handle('screen:analyze', async (_e, { reqId, ctx, transcript, note }) => {
    const conn = aiConn();
    const png = await captureScreenPng();
    return streamToRenderer(reqId, 'Screen', {
      conn, effort: store.getSettings().effort,
      system: prompts.answerSystem(ctx, store.getProfile(), prepFor(ctx)),
      messages: [{ role: 'user', content: prompts.screenUser({ transcript, note }) }],
      images: [{ mediaType: 'image/png', data: png }],
    });
  });

  handle('llm:cancel', (_e, reqId) => { inflight.get(reqId)?.abort(); return true; });

  const jsonCall = <T,>(content: string, system = 'Reply with JSON only.') =>
    ai.completeJson<T>({ conn: aiConn(), effort: 'medium', system, messages: [{ role: 'user', content }], maxTokens: 32000 });

  // sessions (+ crash-safe autosave)
  handle('session:summarize', (_e, sess) => jsonCall<Notes>(prompts.summaryUser(sess), prompts.summarySystem()));
  handle('sessions:list', () => store.listSessions());
  handle('sessions:get', (_e, id) => store.getSession(id));
  handle('sessions:save', (_e, sess) => store.saveSession(sess));
  handle('sessions:autosave', (_e, sess) => { store.saveSession({ ...sess, status: 'live', savedAt: Date.now() }); return true; });
  handle('sessions:delete', (_e, id) => store.deleteSession(id));
  handle('sessions:export', async (_e, { name, markdown }) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: name.replace(/[^\w.-]+/g, '_') + '.md' });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, markdown);
    return r.filePath;
  });

  // story bank
  handle('stories:get', () => store.getStories());
  handle('stories:save', (_e, list) => store.saveStories(asList<Story>(list)));
  handle('stories:fromResume', async () => {
    const profile = store.getProfile();
    if (!clean(profile.resume)) throw new Error('Add your resume in Profile first.');
    const existing = store.getStories();
    const { stories } = await jsonCall<{ stories: Partial<Story>[] }>(prompts.storiesFromResumeUser(profile, existing.map((x) => x.title)));
    const fresh: Story[] = asList<Partial<Story>>(stories).map((x) => ({
      id: newId(), title: clean(x.title) || 'Untitled story', situation: clean(x.situation), task: clean(x.task),
      action: clean(x.action), result: clean(x.result), skills: asList<string>(x.skills).map(clean).filter(Boolean),
      approved: false, source: 'resume', createdAt: Date.now(),
    }));
    const titles = new Set(existing.map((x) => x.title.toLowerCase()));
    log.info(`story bank: ${fresh.length} drafted from resume`);
    return store.saveStories([...existing, ...fresh.filter((x) => !titles.has(x.title.toLowerCase()))]);
  });

  // prep packs
  handle('prep:list', () => store.listPrep());
  handle('prep:get', (_e, id) => store.getPrep(id));
  handle('prep:save', (_e, pack) => store.savePrep(pack));
  handle('prep:delete', (_e, id) => store.deletePrep(id));
  handle('prep:generate', async (_e, { company, role, jd, count }) => {
    const profile = store.getProfile();
    if (!clean(profile.resume)) throw new Error('Add your resume in Profile first.');
    const stories = store.getStories();
    const n = Math.max(10, Math.min(40, Number(count) || 25));
    const { questions } = await jsonCall<{ questions: Record<string, string>[] }>(prompts.prepQuestionsUser({ company, role, jd, count: n }, profile, stories));
    const byTitle = new Map(stories.map((x) => [x.title.toLowerCase(), x.id]));
    const pack: Partial<PrepPack> = {
      company: clean(company), role: clean(role), jd: String(jd || ''), createdAt: Date.now(),
      questions: asList<Record<string, string>>(questions).map((q) => ({
        id: newId(), question: clean(q.question), category: clean(q.category) || 'role', why: clean(q.why),
        storyId: byTitle.get(clean(q.story).toLowerCase()) ?? '', answer: clean(q.answer), approved: false,
      })).filter((q) => q.question),
    };
    log.info(`prep pack generated: ${pack.questions?.length} questions`);
    return store.savePrep(pack);
  });

  // other tools
  handle('mock:questions', (_e, args) => jsonCall(prompts.mockQuestionsUser(args, store.getProfile())));
  handle('mock:feedback', (_e, args) => jsonCall(prompts.mockFeedbackUser(args, store.getProfile())));
  handle('ats:score', async (_e, { jd }) => {
    const resume = store.getProfile().resume;
    if (!resume.trim()) throw new Error('Add your resume in Profile first.');
    const keywordReport = ats.scoreResume(jd, resume);
    let review: Invokes['ats:score']['result']['review'] = null;
    try { review = await jsonCall(prompts.atsUser({ jd, resume, keywordReport })); } catch (e) { review = { error: (e as Error).message }; }
    return { keywordReport, review };
  });

  // window modes. 'live': hide the app, show only the answers overlay + enable hotkeys. 'normal': back to the app.
  handle('window:mode', (_e, mode) => {
    if (mode === 'live') return startLiveMode();
    endLiveMode();
    win?.show();
    win?.focus();
    return {};
  });
  listen('overlay:transcript', (t) => { lastTranscript = t; toOverlay('ov:transcript', t); });
  listen('overlay:view', (v) => setPanelView(v));
  listen('overlay:caption', (c) => { if (store.getSettings().overlayCaptions !== false) toOverlay('ov:caption', c); });
  handle('overlay:notice', (_e, { text, isError }) => {
    fakes?.notices.push(text);
    if (isError) log.warn(`notice: ${text}`);
    toOverlay('ov:notice', { text, isError });
  });
  handle('overlay:resetLayouts', () => { store.saveSettings({ overlayLayouts: {} }); return true; });
  handle('overlay:getBounds', () => overlay?.getBounds());
  handle('overlay:ready', () => ({ config: overlayConfig(true), transcript: lastTranscript, view: panelView }));

  // from the overlay: drag / resize / grip hover / arrange buttons
  listen('overlay:setBounds', (b) => {
    if (!overlay || overlay.isDestroyed()) return;
    const d = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + 20) });
    overlay.setBounds(clampBounds(b, d.workArea));
  });
  listen('overlay:interactive', (on) => { if (!arranging) setPassThrough(!on); });
  listen('overlay:commit', () => saveLayout());
  listen('overlay:arrange', (on) => setArranging(!!on));
  listen('overlay:compact', (on) => setCompact(!!on));

  // renderer logs & errors
  listen('log', ({ level, message, stack }) => {
    log.write(level, `[ui] ${message}`, stack);
    if (level === 'error') {
      const err = new Error(redact(message).slice(0, 500));
      if (stack) err.stack = redact(stack);
      reportError(err, 'renderer');
    }
  });

  if (fakes && process.env.KESTREL_E2E_AUDIO) {
    const wav = fs.readFileSync(process.env.KESTREL_E2E_AUDIO);
    handle('e2e:fixture', () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer);
  }
  handle('diagnostics:get', () => diagnostics());
  handle('diagnostics:openLogs', async () => { await shell.openPath(log.dir); });
  handle('crash:status', () => ({ available: !!sentryDsn, enabled: !!store.getSettings().crashReports, active: crashReportingActive() }));

  handle('permissions:check', async () => {
    if (!isMac) return { mic: 'granted', screen: 'granted' };
    if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') await systemPreferences.askForMediaAccess('microphone');
    return { mic: systemPreferences.getMediaAccessStatus('microphone'), screen: systemPreferences.getMediaAccessStatus('screen') };
  });
}

void app.whenReady().then(() => {
  const cipher = safeStorage.isEncryptionAvailable()
    ? {
      encrypt: (v: string) => safeStorage.encryptString(v).toString('base64'),
      decrypt: (v: string) => safeStorage.decryptString(Buffer.from(v, 'base64')),
    }
    : null;
  if (!cipher) log.warn('OS keychain unavailable: API keys are stored unencrypted');
  store = createStore(app.getPath('userData'), cipher);
  setupDisplayMedia();
  ipc();
  createWindow();
  registerAppHotkey();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') log.error(`child process gone: ${d.type} ${d.reason}`); });
app.on('will-quit', () => { globalShortcut.unregisterAll(); log.info('quit'); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
