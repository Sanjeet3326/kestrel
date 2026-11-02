// Rotating log file in <userData>/logs. Records events, counts and errors only: never transcripts, answers or resume
// text. Anything that looks like an API key or bearer token is masked before it is written.
import fs from 'node:fs';
import path from 'node:path';
import type { LogLevel } from '../shared/ipc';

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP_FILES = 3;
const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** Mask secrets in any text that might be logged or reported. */
export function redact(text: string): string {
  return String(text)
    .replace(/\b(sk-ant-|sk-or-|sk-proj-|sk-|gsk_|xai-|pplx-|fw_)[A-Za-z0-9_-]{6,}/g, '$1•••')
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, 'AIza•••')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1•••')
    .replace(/((?:api[_-]?key|x-api-key|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1•••');
}

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}${err.stack ? '\n' + err.stack.split('\n').slice(1, 8).join('\n') : ''}`;
  if (typeof err === 'string') return err;
  try { return JSON.stringify(err); } catch { return String(err); }
}

export interface Logger {
  dir: string;
  file: string;
  debug(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
  write(level: LogLevel, msg: string, extra?: unknown): void;
  tail(lines: number): string;
}

export function createLogger(baseDir: string, opts: { minLevel?: LogLevel; mirror?: boolean } = {}): Logger {
  const dir = path.join(baseDir, 'logs');
  const file = path.join(dir, 'kestrel.log');
  const minLevel = opts.minLevel ?? 'info';
  fs.mkdirSync(dir, { recursive: true });

  function rotate() {
    try {
      if (fs.statSync(file).size < MAX_BYTES) return;
    } catch { return; }
    for (let i = KEEP_FILES - 1; i >= 1; i--) {
      const from = i === 1 ? file : path.join(dir, `kestrel.${i - 1}.log`);
      const to = path.join(dir, `kestrel.${i}.log`);
      try { if (fs.existsSync(from)) fs.renameSync(from, to); } catch { /* best effort */ }
    }
  }

  function write(level: LogLevel, msg: string, extra?: unknown) {
    if (ORDER[level] < ORDER[minLevel]) return;
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${redact(msg)}${extra === undefined ? '' : ' ' + redact(describe(extra))}\n`;
    try { rotate(); fs.appendFileSync(file, line); } catch { /* never let logging crash the app */ }
    if (opts.mirror) process.stdout.write(line);
  }

  function tail(lines: number): string {
    try {
      const all = fs.readFileSync(file, 'utf8').split('\n');
      return all.slice(-lines - 1).join('\n').trim();
    } catch { return '(no log yet)'; }
  }

  return {
    dir, file, write, tail,
    debug: (m, e) => write('debug', m, e),
    info: (m, e) => write('info', m, e),
    warn: (m, e) => write('warn', m, e),
    error: (m, e) => write('error', m, e),
  };
}
