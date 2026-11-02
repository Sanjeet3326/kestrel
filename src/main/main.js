const {
  app, BrowserWindow, ipcMain, globalShortcut, desktopCapturer, session, safeStorage, dialog, shell, systemPreferences, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createStore } = require('./store');
const llm = require('./llm');
const { transcribe } = require('./transcribe');
const prompts = require('./prompts');
const { readResume } = require('./resume');
const ats = require('../shared/ats');
const Hotkeys = require('../shared/hotkeys');

let win = null; // main app window (setup, history, tools). Hidden during a live session.
let overlay = null; // answers-only window shown during a live session
let store = null;
let liveSession = false;
let arranging = false;
let registered = []; // accelerators currently registered by us
const inflight = new Map(); // reqId -> AbortController
const isMac = process.platform === 'darwin';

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
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep audio capture + VAD timers running while the window is hidden
      autoplayPolicy: 'no-user-gesture-required', // audio analysis must start without a click
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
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
function displayKey(d) { return `${d.bounds.x},${d.bounds.y}:${d.size.width}x${d.size.height}`; }

function defaultLayout(wa) {
  const w = Math.min(820, wa.width - 40);
  return { dx: Math.round((wa.width - w) / 2), dy: 6, w, h: Math.round(wa.height * 0.55) };
}

function clampBounds(b, wa) {
  const w = Math.max(320, Math.min(Math.round(b.width), wa.width));
  const h = Math.max(140, Math.min(Math.round(b.height), wa.height));
  const x = Math.min(Math.max(Math.round(b.x), wa.x), wa.x + wa.width - w);
  const y = Math.min(Math.max(Math.round(b.y), wa.y), wa.y + wa.height - h);
  return { x, y, width: w, height: h };
}

// Where the panel goes on this monitor: the position you left it at last time, or top-centre.
function layoutFor(display) {
  const wa = display.workArea;
  const saved = (store.getSettings().overlayLayouts || {})[displayKey(display)];
  const l = saved || defaultLayout(wa);
  return clampBounds({ x: wa.x + l.dx, y: wa.y + l.dy, width: l.w, height: l.h }, wa);
}

function saveLayout() {
  if (!overlay || overlay.isDestroyed()) return;
  const b = overlay.getBounds();
  const d = screen.getDisplayMatching(b);
  const wa = d.workArea;
  const layouts = { ...(store.getSettings().overlayLayouts || {}) };
  layouts[displayKey(d)] = { dx: b.x - wa.x, dy: b.y - wa.y, w: b.width, h: b.height };
  store.saveSettings({ overlayLayouts: layouts });
}

function setPassThrough(on) {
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
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  overlay.setAlwaysOnTop(true, 'floating');
  setPassThrough(true);
  overlay.setOpacity(Number(s.overlayOpacity) || 1);
  overlay.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
  overlay.webContents.once('did-finish-load', () => sendOverlayConfig(true));
  overlay.webContents.on('render-process-gone', () => { if (liveSession) setTimeout(openOverlay, 300); });
  overlay.on('closed', () => { overlay = null; });
  arranging = false;
}

function sendOverlayConfig(greet) {
  const s = store.getSettings();
  const keys = Hotkeys.resolve(s.hotkeys);
  const labels = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, Hotkeys.format(v, isMac)]));
  toOverlay('ov:config', { fontSize: Number(s.overlayFontSize) || 18, compact: !!s.overlayCompact, keys: labels, greet: !!greet });
}

function closeOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.close();
  overlay = null;
  arranging = false;
}

function toOverlay(channel, data) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send(channel, data);
}

function setArranging(on) {
  if (!overlay || overlay.isDestroyed()) return;
  arranging = on;
  if (on && !overlay.isVisible()) overlay.showInactive();
  setPassThrough(!on);
  toOverlay('ov:arrange', on);
  if (!on) saveLayout();
}

function setCompact(on) {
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
      const streams = { video: sources[0] };
      if (process.platform === 'win32') streams.audio = 'loopback';
      callback(streams);
    } catch {
      callback({});
    }
  }, { useSystemPicker: true });
}

// ---------- hotkeys (registered only during a live session) ----------
function registerSessionHotkeys() {
  unregisterSessionHotkeys();
  const keys = Hotkeys.resolve(store.getSettings().hotkeys);
  const failed = [];
  for (const [action, accel] of Object.entries(keys)) {
    let ok = false;
    try { ok = globalShortcut.register(accel, () => onHotkey(action)); } catch { ok = false; }
    if (ok) registered.push(accel); else failed.push({ action, accel: Hotkeys.format(accel, isMac), label: Hotkeys.label(action) });
  }
  return failed;
}

function unregisterSessionHotkeys() {
  registered.forEach((a) => { try { globalShortcut.unregister(a); } catch {} });
  registered = [];
}

function onHotkey(action) {
  if (action === 'toggle-visibility') {
    const target = overlay && !overlay.isDestroyed() ? overlay : win;
    if (!target) return;
    if (target.isVisible()) target.hide(); else target.showInactive();
    return;
  }
  if (action === 'arrange') return setArranging(!arranging);
  if (action === 'compact') return setCompact(!store.getSettings().overlayCompact);
  if (['scroll-up', 'scroll-down', 'prev', 'next'].includes(action)) return toOverlay('ov:key', action);
  win?.webContents.send('hotkey', action);
}

function startLiveMode() {
  liveSession = true;
  openOverlay();
  const failed = registerSessionHotkeys();
  win?.hide();
  return { failedHotkeys: failed };
}

function endLiveMode() {
  liveSession = false;
  unregisterSessionHotkeys();
  closeOverlay();
}

// ---------- AI connections (all typed in by the user) ----------
function aiConn() {
  const s = store.getSettings();
  return llm.resolveConnection({ name: s.aiName, apiKey: s.aiKey, model: s.aiModel, baseUrl: s.aiBaseUrl });
}

function sttConn() {
  const s = store.getSettings();
  const src = s.sttSameAsAi
    ? { name: s.aiName, apiKey: s.aiKey, baseUrl: s.aiBaseUrl, model: '' }
    : { name: s.sttName, apiKey: s.sttKey, baseUrl: s.sttBaseUrl, model: s.sttModel };
  const c = llm.resolveConnection({ ...src, model: src.model || 'auto' });
  if (c.kind !== 'openai') {
    throw new Error(`"${c.label}" can't transcribe audio. In Settings → Transcription, enter an API that can (for example OpenAI or Groq).`);
  }
  return { ...c, model: src.model || c.sttModel || 'whisper-1' };
}

/** Story bank + the selected prep pack, for live prompts. */
function prepFor(ctx) {
  const stories = store.getStories();
  const pack = ctx?.prepId ? store.getPrep(ctx.prepId) : null;
  return { stories, questions: pack?.questions || [] };
}

// Stream an LLM reply to the main window (history) and to the overlay (what the user actually sees).
function streamToRenderer(reqId, label, opts) {
  const ac = new AbortController();
  inflight.set(reqId, ac);
  const started = Date.now();
  let firstTokenMs = null;
  toOverlay('ov:start', { reqId, label });
  llm.streamChat({
    ...opts,
    signal: ac.signal,
    onDelta: (text) => {
      if (firstTokenMs === null) firstTokenMs = Date.now() - started;
      win?.webContents.send('llm:delta', { reqId, text });
      toOverlay('ov:delta', { reqId, text });
    },
  }).then((full) => {
    const d = { reqId, text: full, firstTokenMs, totalMs: Date.now() - started };
    win?.webContents.send('llm:done', d);
    toOverlay('ov:done', d);
  }).catch((err) => {
    if (ac.signal.aborted) {
      const d = { reqId, aborted: true, firstTokenMs, totalMs: Date.now() - started };
      win?.webContents.send('llm:done', d);
      toOverlay('ov:done', d);
    } else {
      const d = { reqId, message: err?.message || String(err) };
      win?.webContents.send('llm:error', d);
      toOverlay('ov:error', d);
    }
  }).finally(() => inflight.delete(reqId));
  return reqId;
}

async function captureScreenPng() {
  const hidden = [win, overlay].filter((w) => w && !w.isDestroyed() && w.isVisible());
  hidden.forEach((w) => w.hide()); // keep Kestrel itself out of the screenshot
  await new Promise((r) => setTimeout(r, 180));
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const sf = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ['screen'], thumbnailSize: { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) },
    });
    const src = sources.find((x) => String(x.display_id) === String(display.id)) || sources[0];
    if (!src) throw new Error('No screen source available (grant Screen Recording permission).');
    let img = src.thumbnail;
    if (img.getSize().width > 2000) img = img.resize({ width: 2000 });
    return img.toPNG().toString('base64');
  } finally {
    hidden.forEach((w) => w.showInactive());
  }
}

const newId = () => crypto.randomUUID();
const asList = (x) => (Array.isArray(x) ? x : []);
const clean = (v) => String(v ?? '').trim();

function ipc() {
  // settings / connection
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:save', (_e, patch) => {
    const s = store.saveSettings(patch);
    if (overlay && patch.overlayOpacity !== undefined) overlay.setOpacity(Number(patch.overlayOpacity) || 1);
    if (patch.hotkeys && liveSession) registerSessionHotkeys();
    if ((patch.hotkeys || patch.overlayFontSize) && overlay) sendOverlayConfig(false);
    return s;
  });
  ipcMain.handle('connection:describe', () => {
    const out = {};
    try { const c = aiConn(); out.ai = { ok: true, label: c.label, model: c.model, kind: c.kind, baseUrl: c.baseUrl }; } catch (e) { out.ai = { ok: false, error: e.message }; }
    try { const c = sttConn(); out.stt = { ok: true, label: c.label, model: c.model, baseUrl: c.baseUrl }; } catch (e) { out.stt = { ok: false, error: e.message }; }
    return out;
  });
  ipcMain.handle('connection:test', async () => {
    const conn = aiConn();
    const t0 = Date.now();
    const text = await llm.streamChat({ conn, system: 'Reply with exactly: OK', messages: [{ role: 'user', content: 'Say OK' }], maxTokens: 2000 });
    return { reply: text.trim().slice(0, 80), ms: Date.now() - t0, label: conn.label, model: conn.model };
  });

  // hotkeys: which of these can actually be registered (another app may already own one)?
  ipcMain.handle('hotkeys:check', (_e, map) => {
    const taken = {};
    for (const [action, accel] of Object.entries(map || {})) {
      if (registered.includes(accel)) continue;
      try {
        if (globalShortcut.register(accel, () => {})) globalShortcut.unregister(accel);
        else taken[action] = 'Already used by another app';
      } catch { taken[action] = 'Not a valid shortcut'; }
    }
    return taken;
  });

  // profile / resume
  ipcMain.handle('profile:get', () => store.getProfile());
  ipcMain.handle('profile:save', (_e, p) => store.saveProfile(p));
  ipcMain.handle('resume:import', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Resume', extensions: ['pdf', 'txt', 'md'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readResume(r.filePaths[0]);
  });

  // live pipeline
  ipcMain.handle('audio:transcribe', async (_e, { audio, mimeType, language, prompt }) => {
    const p = store.getProfile();
    const vocabulary = [p.skills, p.headline].filter(Boolean).join(', ').replace(/\s+/g, ' ');
    return transcribe({ audio: Buffer.from(audio), conn: sttConn(), mimeType, language, prompt, vocabulary });
  });

  ipcMain.handle('answer:start', (_e, { reqId, ctx, question, transcript, label }) => streamToRenderer(reqId, label ?? question, {
    conn: aiConn(), effort: store.getSettings().effort,
    system: prompts.answerSystem(ctx, store.getProfile(), prepFor(ctx)),
    messages: [{ role: 'user', content: prompts.answerUser({ question, transcript }) }],
  }));

  // An approved prepared answer matched the question: show it instantly, no AI call.
  ipcMain.handle('answer:prepared', (_e, { reqId, label, text }) => {
    toOverlay('ov:start', { reqId, label });
    toOverlay('ov:delta', { reqId, text });
    toOverlay('ov:done', { reqId, text, prepared: true, firstTokenMs: 0, totalMs: 0 });
    return reqId;
  });

  ipcMain.handle('screen:analyze', async (_e, { reqId, ctx, transcript, note }) => {
    const conn = aiConn();
    const png = await captureScreenPng();
    return streamToRenderer(reqId, 'Screen', {
      conn, effort: store.getSettings().effort,
      system: prompts.answerSystem(ctx, store.getProfile(), prepFor(ctx)),
      messages: [{ role: 'user', content: prompts.screenUser({ transcript, note }) }],
      images: [{ mediaType: 'image/png', data: png }],
    });
  });

  ipcMain.handle('llm:cancel', (_e, reqId) => { inflight.get(reqId)?.abort(); return true; });

  const jsonCall = (content, system = 'Reply with JSON only.', effort = 'medium') =>
    llm.completeJson({ conn: aiConn(), effort, system, messages: [{ role: 'user', content }], maxTokens: 32000 });

  // sessions (+ crash-safe autosave)
  ipcMain.handle('session:summarize', (_e, sess) => jsonCall(prompts.summaryUser(sess), prompts.summarySystem()));
  ipcMain.handle('sessions:list', () => store.listSessions());
  ipcMain.handle('sessions:get', (_e, id) => store.getSession(id));
  ipcMain.handle('sessions:save', (_e, sess) => store.saveSession(sess));
  ipcMain.handle('sessions:autosave', (_e, sess) => { store.saveSession({ ...sess, status: 'live', savedAt: Date.now() }); return true; });
  ipcMain.handle('sessions:delete', (_e, id) => store.deleteSession(id));
  ipcMain.handle('sessions:export', async (_e, { name, markdown }) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: name.replace(/[^\w.-]+/g, '_') + '.md' });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, markdown);
    return r.filePath;
  });

  // story bank
  ipcMain.handle('stories:get', () => store.getStories());
  ipcMain.handle('stories:save', (_e, list) => store.saveStories(asList(list)));
  ipcMain.handle('stories:fromResume', async () => {
    const profile = store.getProfile();
    if (!clean(profile.resume)) throw new Error('Add your resume in Profile first.');
    const existing = store.getStories();
    const { stories } = await jsonCall(prompts.storiesFromResumeUser(profile, existing.map((x) => x.title)));
    const fresh = asList(stories).map((x) => ({
      id: newId(), title: clean(x.title) || 'Untitled story', situation: clean(x.situation), task: clean(x.task),
      action: clean(x.action), result: clean(x.result), skills: asList(x.skills).map(clean).filter(Boolean),
      approved: false, source: 'resume', createdAt: Date.now(),
    }));
    const titles = new Set(existing.map((x) => x.title.toLowerCase()));
    return store.saveStories([...existing, ...fresh.filter((x) => !titles.has(x.title.toLowerCase()))]);
  });

  // prep packs
  ipcMain.handle('prep:list', () => store.listPrep());
  ipcMain.handle('prep:get', (_e, id) => store.getPrep(id));
  ipcMain.handle('prep:save', (_e, pack) => store.savePrep(pack));
  ipcMain.handle('prep:delete', (_e, id) => store.deletePrep(id));
  ipcMain.handle('prep:generate', async (_e, { company, role, jd, count }) => {
    const profile = store.getProfile();
    if (!clean(profile.resume)) throw new Error('Add your resume in Profile first.');
    const stories = store.getStories();
    const n = Math.max(10, Math.min(40, Number(count) || 25));
    const { questions } = await jsonCall(prompts.prepQuestionsUser({ company, role, jd, count: n }, profile, stories));
    const byTitle = new Map(stories.map((x) => [x.title.toLowerCase(), x.id]));
    return store.savePrep({
      company: clean(company), role: clean(role), jd: String(jd || ''), createdAt: Date.now(),
      questions: asList(questions).map((q) => ({
        id: newId(), question: clean(q.question), category: clean(q.category) || 'role', why: clean(q.why),
        storyId: byTitle.get(clean(q.story).toLowerCase()) || '', answer: clean(q.answer), approved: false,
      })).filter((q) => q.question),
    });
  });

  // other tools
  ipcMain.handle('mock:questions', (_e, args) => jsonCall(prompts.mockQuestionsUser(args, store.getProfile())));
  ipcMain.handle('mock:feedback', (_e, args) => jsonCall(prompts.mockFeedbackUser(args, store.getProfile())));
  ipcMain.handle('ats:score', async (_e, { jd }) => {
    const resume = store.getProfile().resume;
    if (!resume.trim()) throw new Error('Add your resume in Profile first.');
    const keywordReport = ats.scoreResume(jd, resume);
    let review = null;
    try { review = await jsonCall(prompts.atsUser({ jd, resume, keywordReport })); } catch (e) { review = { error: e.message }; }
    return { keywordReport, review };
  });

  // window modes. 'live': hide the app, show only the answers overlay + enable hotkeys. 'normal': back to the app.
  ipcMain.handle('window:mode', (_e, mode) => {
    if (mode === 'live') return startLiveMode();
    endLiveMode();
    win?.show();
    win?.focus();
    return {};
  });
  ipcMain.handle('overlay:notice', (_e, { text, isError }) => toOverlay('ov:notice', { text, isError }));
  ipcMain.handle('overlay:resetLayouts', () => { store.saveSettings({ overlayLayouts: {} }); return true; });

  // from the overlay: drag / resize / grip hover / arrange buttons
  ipcMain.handle('overlay:getBounds', () => overlay?.getBounds());
  ipcMain.on('overlay:setBounds', (_e, b) => {
    if (!overlay || overlay.isDestroyed()) return;
    const d = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + 20) });
    overlay.setBounds(clampBounds(b, d.workArea));
  });
  ipcMain.on('overlay:interactive', (_e, on) => { if (!arranging) setPassThrough(!on); });
  ipcMain.on('overlay:commit', () => saveLayout());
  ipcMain.on('overlay:arrange', (_e, on) => setArranging(!!on));
  ipcMain.on('overlay:compact', (_e, on) => setCompact(!!on));

  ipcMain.handle('permissions:check', async () => {
    if (!isMac) return { mic: 'granted', screen: 'granted' };
    if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') await systemPreferences.askForMediaAccess('microphone');
    return { mic: systemPreferences.getMediaAccessStatus('microphone'), screen: systemPreferences.getMediaAccessStatus('screen') };
  });
}

app.whenReady().then(() => {
  const cipher = safeStorage.isEncryptionAvailable()
    ? {
      encrypt: (v) => safeStorage.encryptString(v).toString('base64'),
      decrypt: (v) => safeStorage.decryptString(Buffer.from(v, 'base64')),
    }
    : null;
  store = createStore(app.getPath('userData'), cipher);
  setupDisplayMedia();
  ipc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
