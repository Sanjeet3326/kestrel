// Forward UI errors and warnings to the main-process log file (and, if the user opted in, crash reporting).
import { api } from './api';

export function installErrorLogging(scope: string) {
  window.addEventListener('error', (e) => {
    api.send('log', { level: 'error', message: `${scope}: ${e.message}`, stack: e.error instanceof Error ? e.error.stack : `${e.filename}:${e.lineno}` });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    api.send('log', { level: 'error', message: `${scope}: unhandled rejection: ${r instanceof Error ? r.message : String(r)}`, stack: r instanceof Error ? r.stack : undefined });
  });
}

export const logInfo = (message: string) => api.send('log', { level: 'info', message });
export const logWarn = (message: string) => api.send('log', { level: 'warn', message });
