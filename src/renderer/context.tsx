// App-wide state: settings, navigation, notifications and the live session.
import { createContext, useContext } from 'react';
import type { Settings, SessionCtx, Session } from '@shared/types';
import type { LiveSession } from './lib/live';

export type Route =
  | { name: 'home' } | { name: 'sessions' } | { name: 'session'; id: string } | { name: 'mock' } | { name: 'ats' }
  | { name: 'profile' } | { name: 'settings' } | { name: 'prep' } | { name: 'prep-new' } | { name: 'prep-pack'; id: string }
  | { name: 'stories' } | { name: 'welcome' };

export interface AppState {
  settings: Settings;
  reloadSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  route: Route;
  go(route: Route): void;
  toast(message: string, isError?: boolean): void;
  live: LiveSession | null;
  startLive(ctx: SessionCtx, resume?: Session | null): Promise<void>;
  endLive(): Promise<void>;
  keys: Record<string, string>; // formatted hotkey labels
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppContext);
  if (!v) throw new Error('useApp outside AppContext');
  return v;
}

/** Last-used New Session form values (per-user convenience, not critical state). */
export function lastSession(): Partial<SessionCtx> {
  try { return JSON.parse(localStorage.getItem('lastSession') || '{}') as Partial<SessionCtx>; } catch { return {}; }
}
export function saveLastSession(patch: Partial<SessionCtx>) {
  try { localStorage.setItem('lastSession', JSON.stringify({ ...lastSession(), ...patch })); } catch { /* storage unavailable */ }
}
