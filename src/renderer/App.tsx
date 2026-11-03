import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Hotkeys from '@shared/hotkeys';
import type { Session, SessionCtx, Settings } from '@shared/types';
import { api, errMsg, isE2E, isMac } from './lib/api';
import { LiveSession } from './lib/live';
import { AppContext, type AppState, type Route } from './context';
import { Home } from './views/Home';
import { LiveView } from './views/Live';
import { Sessions, SessionDetail } from './views/Sessions';
import { Mock } from './views/Mock';
import { Ats } from './views/Ats';
import { Profile } from './views/Profile';
import { SettingsView } from './views/Settings';
import { PrepList, PrepNew, PrepPackView } from './views/Prep';
import { Stories } from './views/Stories';
import { Wizard } from './views/Wizard';

const NAV: [Route['name'], string][] = [
  ['home', 'New session'], ['prep', 'Interview prep'], ['stories', 'Story bank'], ['sessions', 'Past sessions'],
  ['mock', 'Mock interview'], ['ats', 'Resume ATS check'], ['profile', 'Profile & resume'], ['settings', 'Settings'],
];
const SECTION: Partial<Record<Route['name'], Route['name']>> = { session: 'sessions', 'prep-new': 'prep', 'prep-pack': 'prep' };

interface Toast { text: string; isError: boolean; id: number }

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [toastMsg, setToast] = useState<Toast | null>(null);
  const [live, setLive] = useState<LiveSession | null>(null);
  const liveRef = useRef<LiveSession | null>(null);
  liveRef.current = live;

  const keys = useMemo(() => {
    const k = Hotkeys.resolve(settings?.hotkeys);
    return Object.fromEntries(Object.entries(k).map(([id, v]) => [id, Hotkeys.format(v, isMac)]));
  }, [settings?.hotkeys]);

  const toast = useCallback((text: string, isError = false) => {
    // The app window is hidden during a session, so notices also go to the answer panel.
    if (liveRef.current) void api.invoke('overlay:notice', { text, isError });
    setToast({ text, isError, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToast(null), toastMsg.isError ? 6000 : 2500);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const reloadSettings = useCallback(async () => { const s = await api.invoke('settings:get'); setSettings(s); return s; }, []);
  const saveSettings = useCallback(async (patch: Partial<Settings>) => { const s = await api.invoke('settings:save', patch); setSettings(s); return s; }, []);

  useEffect(() => {
    void reloadSettings().then((s) => setRoute(s.onboarded ? { name: 'home' } : { name: 'welcome' }));
  }, [reloadSettings]);

  const go = useCallback((r: Route) => {
    if (liveRef.current) { toast('End the live session first.'); return; }
    setRoute(r);
    document.querySelector('#view')?.scrollTo(0, 0);
  }, [toast]);

  const startLive = useCallback(async (ctx: SessionCtx, resume?: Session | null) => {
    const { session, failedHotkeys } = await LiveSession.start(ctx, { notify: (m, e) => toast(m, e), endKey: () => keys.end }, resume);
    setLive(session);
    if (failedHotkeys.length) {
      toast(`Some shortcuts are used by another app: ${failedHotkeys.map((f) => `${f.accel} (${f.label})`).join(', ')}. Change them in Settings.`, true);
    }
  }, [toast, keys.end]);

  const endLive = useCallback(async () => {
    const s = liveRef.current;
    if (!s) return;
    try {
      const id = await s.end();
      setLive(null);
      setRoute({ name: 'session', id });
    } catch (e) {
      setLive(null);
      toast(errMsg(e), true);
    }
  }, [toast]);

  // The "end session" hotkey arrives from the main process.
  useEffect(() => api.on('hotkey', (action) => { if (action === 'end') void endLive(); }), [endLive]);

  // Test hooks, only under automated end-to-end tests.
  useEffect(() => {
    if (!isE2E) return;
    (window as unknown as { __kestrel: object }).__kestrel = { go: (r: Route) => setRoute(r), live: () => liveRef.current };
  }, []);

  useEffect(() => {
    document.body.classList.toggle('live', !!live);
    document.body.classList.toggle('wizard', route.name === 'welcome' && !live);
  }, [live, route.name]);

  if (!settings) return null;
  const state: AppState = { settings, reloadSettings, saveSettings, route, go, toast, live, startLive, endLive, keys };
  const section = SECTION[route.name] ?? route.name;

  return (
    <AppContext.Provider value={state}>
      <div id="app">
        <nav id="sidebar">
          <div className="brand"><span className="logo">◆</span> Kestrel</div>
          {NAV.map(([name, label]) => (
            <button key={name} data-view={name} className={'nav' + (section === name ? ' active' : '')} onClick={() => go({ name } as Route)}>{label}</button>
          ))}
          <div className="hotkeys" id="sideHotkeys">
            <div className="muted" style={{ fontSize: 11 }}>During a session</div>
            {([['answer', 'Answer'], ['transcript', 'Live transcript'], ['screenshot', 'Analyze screen'], ['toggle-visibility', 'Show / hide'], ['arrange', 'Move panel'], ['end', 'End session']] as const).map(([id, l]) => (
              <div key={id}>{keys[id].split(isMac ? '' : '+').map((k, i) => <kbd key={i}>{k}</kbd>)} {l}</div>
            ))}
          </div>
        </nav>
        <main id="view">{live ? <LiveView session={live} /> : <Page route={route} />}</main>
      </div>
      {toastMsg && <div id="toast" key={toastMsg.id} className={'show' + (toastMsg.isError ? ' err' : '')}>{toastMsg.text}</div>}
    </AppContext.Provider>
  );
}

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'home': return <Home />;
    case 'sessions': return <Sessions />;
    case 'session': return <SessionDetail id={route.id} />;
    case 'mock': return <Mock />;
    case 'ats': return <Ats />;
    case 'profile': return <Profile />;
    case 'settings': return <SettingsView />;
    case 'prep': return <PrepList />;
    case 'prep-new': return <PrepNew />;
    case 'prep-pack': return <PrepPackView id={route.id} />;
    case 'stories': return <Stories />;
    case 'welcome': return <Wizard />;
  }
}
