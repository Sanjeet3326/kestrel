// JSON-file persistence in the app's userData folder. API keys are encrypted with the OS keychain (safeStorage) when available.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { PrepPack, PrepSummary, Profile, Session, SessionRow, Settings, Story } from '../shared/types';

export interface Cipher { encrypt(v: string): string; decrypt(v: string): string }

const SECRET_FIELDS = ['aiKey', 'sttKey'] as const;

// Everything is free text: the user types the API name, key, model and (optional) base URL.
export const DEFAULT_SETTINGS: Omit<Settings, 'onboarded'> & { onboarded?: boolean } = {
  aiName: '', aiKey: '', aiModel: '', aiBaseUrl: '',
  sttSameAsAi: true, sttName: '', sttKey: '', sttModel: '', sttBaseUrl: '',
  effort: 'low',
  overlayOpacity: 0.92,
  overlayFontSize: 18,
  overlayCompact: false,
  overlayCaptions: true, // live captions line on the answer panel
  overlayLayouts: {}, // per-monitor answer-panel position/size, relative to that monitor's work area
  hotkeys: {}, // overrides of src/shared/hotkeys.ts DEFAULTS
  onboarded: undefined, // first-run wizard finished (existing installs with a key count as onboarded)
  crashReports: false, // opt-in only
};

type Raw = Record<string, unknown>;

// Carry keys over from the first version (separate provider dropdown + per-provider keys).
function migrate(raw: Raw): Raw {
  if (raw.aiKey || !(raw.anthropicKey || raw.openaiKey || raw.googleKey)) return raw;
  const prov = String(raw.provider || 'anthropic');
  const key = ({ anthropic: raw.anthropicKey, openai: raw.openaiKey, google: raw.googleKey } as Raw)[prov];
  const out: Raw = { ...raw, aiName: prov, aiKey: key || '', aiModel: raw.model || '' };
  if (raw.openaiKey && prov !== 'openai') Object.assign(out, { sttSameAsAi: false, sttName: 'openai', sttKey: raw.openaiKey, sttModel: raw.transcriptionModel || '' });
  ['anthropicKey', 'openaiKey', 'googleKey', 'provider', 'model', 'transcriptionModel', 'alwaysOnTop'].forEach((k) => delete out[k]);
  return out;
}

const DEFAULT_PROFILE: Profile = { name: '', headline: '', resume: '', skills: '' };

export function createStore(baseDir: string, cipher: Cipher | null) {
  const sessionsDir = path.join(baseDir, 'sessions');
  const prepDir = path.join(baseDir, 'prep');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(prepDir, { recursive: true });
  const file = (n: string) => path.join(baseDir, n);

  function readJson<T>(p: string, fallback: T): T {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return fallback; }
  }
  const writeJson = (p: string, data: unknown) => {
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, p); // atomic: a crash mid-write never leaves a half-written file
  };

  const enc = (v: unknown) => (v && cipher ? 'enc:' + cipher.encrypt(String(v)) : v);
  const dec = (v: unknown): unknown => {
    if (typeof v !== 'string' || !v.startsWith('enc:')) return v;
    try { return cipher ? cipher.decrypt(v.slice(4)) : ''; } catch { return ''; }
  };

  function getSettings(): Settings {
    const disk = readJson<Raw>(file('settings.json'), {});
    ['anthropicKey', 'openaiKey', 'googleKey'].forEach((k) => { if (disk[k]) disk[k] = dec(disk[k]); });
    const raw: Raw = { ...DEFAULT_SETTINGS, ...migrate(disk) };
    SECRET_FIELDS.forEach((k) => { raw[k] = dec(raw[k]) || ''; });
    if (raw.onboarded === undefined) raw.onboarded = !!raw.aiKey;
    return raw as unknown as Settings;
  }
  function saveSettings(patch: Partial<Settings>): Settings {
    const next: Settings = { ...getSettings(), ...patch };
    const disk: Raw = { ...next };
    SECRET_FIELDS.forEach((k) => { disk[k] = enc(next[k]); });
    // "onboarded" is derived unless explicitly set; don't freeze the derived value.
    if (patch.onboarded === undefined) disk.onboarded = readJson<Raw>(file('settings.json'), {}).onboarded;
    writeJson(file('settings.json'), disk);
    return next;
  }

  const getProfile = (): Profile => ({ ...DEFAULT_PROFILE, ...readJson<Partial<Profile>>(file('profile.json'), {}) });
  const saveProfile = (p: Partial<Profile>): Profile => { const next = { ...getProfile(), ...p }; writeJson(file('profile.json'), next); return next; };

  const safeId = (id: unknown): string => { if (!/^[a-z0-9-]+$/i.test(String(id))) throw new Error('Bad id'); return String(id); };

  function saveSession(s: Partial<Session>): Session {
    const session = { ...s, id: s.id || crypto.randomUUID() } as Session;
    writeJson(path.join(sessionsDir, safeId(session.id) + '.json'), session);
    return session;
  }
  const getSession = (id: string): Session | null => readJson<Session | null>(path.join(sessionsDir, safeId(id) + '.json'), null);
  function listSessions(): SessionRow[] {
    return fs.readdirSync(sessionsDir).filter((f) => f.endsWith('.json'))
      .map((f) => readJson<Session | null>(path.join(sessionsDir, f), null)).filter((s): s is Session => !!s)
      .map(({ id, title, company, role, mode, startedAt, endedAt, savedAt, status, summary, transcript }) => ({
        id, title, company, role, mode, startedAt, endedAt, savedAt, status: status || 'done',
        summary: summary?.summary || '', lines: (transcript || []).length,
      }))
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  }
  const deleteSession = (id: string) => { fs.rmSync(path.join(sessionsDir, safeId(id) + '.json'), { force: true }); return true; };

  // Story bank: one list of STAR stories reused across every interview.
  const getStories = (): Story[] => readJson<Story[]>(file('stories.json'), []);
  const saveStories = (list: Story[]): Story[] => { writeJson(file('stories.json'), list); return list; };

  // Prep packs: likely questions + drafted answers for one specific interview.
  function savePrep(p: Partial<PrepPack>): PrepPack {
    const pack = { ...p, id: p.id || crypto.randomUUID(), updatedAt: Date.now() } as PrepPack;
    writeJson(path.join(prepDir, safeId(pack.id) + '.json'), pack);
    return pack;
  }
  const getPrep = (id: string): PrepPack | null => readJson<PrepPack | null>(path.join(prepDir, safeId(id) + '.json'), null);
  function listPrep(): PrepSummary[] {
    return fs.readdirSync(prepDir).filter((f) => f.endsWith('.json'))
      .map((f) => readJson<PrepPack | null>(path.join(prepDir, f), null)).filter((p): p is PrepPack => !!p)
      .map(({ id, company, role, createdAt, updatedAt, questions }) => ({
        id, company, role, createdAt, updatedAt,
        total: (questions || []).length, approved: (questions || []).filter((q) => q.approved).length,
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  const deletePrep = (id: string) => { fs.rmSync(path.join(prepDir, safeId(id) + '.json'), { force: true }); return true; };

  return {
    baseDir, getSettings, saveSettings, getProfile, saveProfile, saveSession, getSession, listSessions, deleteSession,
    getStories, saveStories, savePrep, getPrep, listPrep, deletePrep,
  };
}

export type Store = ReturnType<typeof createStore>;
