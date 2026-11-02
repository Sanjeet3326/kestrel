// JSON-file persistence in the app's userData folder. API keys are encrypted with the OS keychain (safeStorage) when available.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SECRET_FIELDS = ['aiKey', 'sttKey'];

// Everything is free text: the user types the API name, key, model and (optional) base URL.
const DEFAULT_SETTINGS = {
  aiName: '', aiKey: '', aiModel: '', aiBaseUrl: '',
  sttSameAsAi: true, sttName: '', sttKey: '', sttModel: '', sttBaseUrl: '',
  effort: 'low',
  overlayOpacity: 0.92,
  overlayFontSize: 18,
  overlayCompact: false,
  overlayLayouts: {}, // per-monitor answer-panel position/size, relative to that monitor's work area
  hotkeys: {}, // overrides of src/shared/hotkeys.js DEFAULTS
  onboarded: undefined, // first-run wizard finished (existing installs with a key count as onboarded)
};

// Carry keys over from the first version (separate provider dropdown + per-provider keys).
function migrate(raw, dec) {
  if (raw.aiKey || !(raw.anthropicKey || raw.openaiKey || raw.googleKey)) return raw;
  const prov = raw.provider || 'anthropic';
  const key = { anthropic: raw.anthropicKey, openai: raw.openaiKey, google: raw.googleKey }[prov];
  const out = { ...raw, aiName: prov, aiKey: key || '', aiModel: raw.model || '' };
  if (raw.openaiKey && prov !== 'openai') Object.assign(out, { sttSameAsAi: false, sttName: 'openai', sttKey: raw.openaiKey, sttModel: raw.transcriptionModel || '' });
  ['anthropicKey', 'openaiKey', 'googleKey', 'provider', 'model', 'transcriptionModel', 'alwaysOnTop'].forEach((k) => delete out[k]);
  return out;
}

const DEFAULT_PROFILE = { name: '', headline: '', resume: '', skills: '' };

function createStore(baseDir, cipher) {
  const sessionsDir = path.join(baseDir, 'sessions');
  const prepDir = path.join(baseDir, 'prep');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(prepDir, { recursive: true });
  const file = (n) => path.join(baseDir, n);

  const readJson = (p, fallback) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
  };
  const writeJson = (p, data) => {
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, p);
  };

  const enc = (v) => (v && cipher ? 'enc:' + cipher.encrypt(v) : v);
  const dec = (v) => {
    if (typeof v !== 'string' || !v.startsWith('enc:')) return v;
    try { return cipher ? cipher.decrypt(v.slice(4)) : ''; } catch { return ''; }
  };

  function getSettings() {
    const disk = readJson(file('settings.json'), {});
    ['anthropicKey', 'openaiKey', 'googleKey'].forEach((k) => { if (disk[k]) disk[k] = dec(disk[k]); });
    const raw = { ...DEFAULT_SETTINGS, ...migrate(disk) };
    SECRET_FIELDS.forEach((k) => { raw[k] = dec(raw[k]) || ''; });
    if (raw.onboarded === undefined) raw.onboarded = !!raw.aiKey;
    return raw;
  }
  function saveSettings(patch) {
    const next = { ...getSettings(), ...patch };
    const disk = { ...next };
    SECRET_FIELDS.forEach((k) => { disk[k] = enc(next[k]); });
    // "onboarded" is derived unless explicitly set; don't freeze the derived value.
    if (patch.onboarded === undefined) disk.onboarded = readJson(file('settings.json'), {}).onboarded;
    writeJson(file('settings.json'), disk);
    return next;
  }

  const getProfile = () => ({ ...DEFAULT_PROFILE, ...readJson(file('profile.json'), {}) });
  const saveProfile = (p) => { const next = { ...getProfile(), ...p }; writeJson(file('profile.json'), next); return next; };

  const safeId = (id) => { if (!/^[a-z0-9-]+$/i.test(String(id))) throw new Error('Bad session id'); return id; };
  function saveSession(s) {
    const session = { ...s, id: s.id || crypto.randomUUID() };
    writeJson(path.join(sessionsDir, safeId(session.id) + '.json'), session);
    return session;
  }
  const getSession = (id) => readJson(path.join(sessionsDir, safeId(id) + '.json'), null);
  function listSessions() {
    return fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.json'))
      .map((f) => readJson(path.join(sessionsDir, f), null)).filter(Boolean)
      .map(({ id, title, company, role, mode, startedAt, endedAt, savedAt, status, summary, transcript }) =>
        ({ id, title, company, role, mode, startedAt, endedAt, savedAt, status: status || 'done', summary: summary?.summary || '', lines: (transcript || []).length }))
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  }
  const deleteSession = (id) => { fs.rmSync(path.join(sessionsDir, safeId(id) + '.json'), { force: true }); return true; };

  // Story bank: one list of STAR stories reused across every interview.
  const getStories = () => readJson(file('stories.json'), []);
  const saveStories = (list) => { writeJson(file('stories.json'), list); return list; };

  // Prep packs: likely questions + drafted answers for one specific interview.
  function savePrep(p) {
    const pack = { ...p, id: p.id || crypto.randomUUID(), updatedAt: Date.now() };
    writeJson(path.join(prepDir, safeId(pack.id) + '.json'), pack);
    return pack;
  }
  const getPrep = (id) => readJson(path.join(prepDir, safeId(id) + '.json'), null);
  function listPrep() {
    return fs.readdirSync(prepDir).filter((f) => f.endsWith('.json'))
      .map((f) => readJson(path.join(prepDir, f), null)).filter(Boolean)
      .map(({ id, company, role, createdAt, updatedAt, questions }) => ({
        id, company, role, createdAt, updatedAt,
        total: (questions || []).length, approved: (questions || []).filter((q) => q.approved).length,
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  const deletePrep = (id) => { fs.rmSync(path.join(prepDir, safeId(id) + '.json'), { force: true }); return true; };

  return {
    getSettings, saveSettings, getProfile, saveProfile, saveSession, getSession, listSessions, deleteSession,
    getStories, saveStories, savePrep, getPrep, listPrep, deletePrep,
  };
}

module.exports = { createStore, DEFAULT_SETTINGS };
