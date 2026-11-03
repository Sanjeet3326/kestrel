// Opt-in crash reporting (Sentry). Off unless the user enables it in Settings AND this build has a DSN.
// Privacy: no personal data is sent (the SDK default). No transcripts, answers, resumes, prompts or keys are ever attached. Native memory dumps, screenshots,
// network breadcrumbs, usage sessions and renderer preload injection are disabled; messages are redacted and truncated.
import * as Sentry from '@sentry/electron/main';
import { redact } from './logger';

const DROP = new Set(['ElectronMinidump', 'SentryMinidump', 'Screenshots', 'ElectronNet', 'MainProcessSession', 'BrowserWindowSession', 'PreloadInjection', 'RendererProfiling', 'StartupTracing']);
let active = false;

const clip = (s: string | undefined) => (s === undefined ? s : redact(s).slice(0, 500));

export function initCrashReporting(o: { enabled: boolean; dsn: string; release: string }): boolean {
  if (!o.enabled || !o.dsn) return false;
  Sentry.init({
    dsn: o.dsn,
    release: o.release,
    integrations: (defaults) => defaults.filter((i) => !DROP.has(i.name)),
    beforeBreadcrumb: () => null, // breadcrumbs can echo UI text or URLs: send none
    beforeSend(event) {
      delete event.user;
      delete event.request;
      delete event.extra;
      event.breadcrumbs = [];
      if (event.message) event.message = clip(event.message);
      for (const ex of event.exception?.values ?? []) ex.value = clip(ex.value);
      return event;
    },
  });
  active = true;
  return true;
}

export const crashReportingActive = () => active;

export function reportError(err: unknown, where: string): void {
  if (!active) return;
  const e = err instanceof Error ? err : new Error(redact(String(err)).slice(0, 500));
  Sentry.captureException(e, { tags: { where } });
}
