// Typed access to the main process (window.kestrel is provided by the preload script).
import type { KestrelApi } from '@shared/ipc';

declare global {
  interface Window { kestrel: KestrelApi }
}

export const api = window.kestrel;
export const isMac = api.platform === 'darwin';
/** True when the app runs under automated end-to-end tests (main loads pages with ?e2e=1). */
export const isE2E = new URLSearchParams(location.search).get('e2e') === '1';

/** Readable message from an IPC error ("Error invoking remote method 'x': Error: msg" -> "msg"). */
export function errMsg(e: unknown): string {
  return String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export const uid = () => crypto.randomUUID();
