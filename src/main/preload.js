const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const fn = (_e, data) => cb(data);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};
const call = (channel) => (arg) => ipcRenderer.invoke(channel, arg);

contextBridge.exposeInMainWorld('kestrel', {
  platform: process.platform,
  // settings & connection
  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  describeConnection: call('connection:describe'),
  testConnection: call('connection:test'),
  checkHotkeys: call('hotkeys:check'),
  // profile
  getProfile: call('profile:get'),
  saveProfile: call('profile:save'),
  importResume: call('resume:import'),
  // live
  transcribe: call('audio:transcribe'),
  startAnswer: call('answer:start'),
  showPrepared: call('answer:prepared'),
  analyzeScreen: call('screen:analyze'),
  cancel: call('llm:cancel'),
  setWindowMode: call('window:mode'),
  overlayNotice: (text, isError) => ipcRenderer.invoke('overlay:notice', { text, isError }),
  resetOverlayLayouts: call('overlay:resetLayouts'),
  checkPermissions: call('permissions:check'),
  // sessions
  summarize: call('session:summarize'),
  listSessions: call('sessions:list'),
  getSession: call('sessions:get'),
  saveSession: call('sessions:save'),
  autosaveSession: call('sessions:autosave'),
  deleteSession: call('sessions:delete'),
  exportSession: call('sessions:export'),
  // story bank & prep packs
  getStories: call('stories:get'),
  saveStories: call('stories:save'),
  storiesFromResume: call('stories:fromResume'),
  listPrep: call('prep:list'),
  getPrep: call('prep:get'),
  savePrep: call('prep:save'),
  deletePrep: call('prep:delete'),
  generatePrep: call('prep:generate'),
  // tools
  mockQuestions: call('mock:questions'),
  mockFeedback: call('mock:feedback'),
  atsScore: call('ats:score'),
  // events
  onDelta: on('llm:delta'),
  onDone: on('llm:done'),
  onError: on('llm:error'),
  onHotkey: on('hotkey'),
  // overlay window
  ov: {
    onConfig: on('ov:config'), onStart: on('ov:start'), onDelta: on('ov:delta'), onDone: on('ov:done'),
    onError: on('ov:error'), onNotice: on('ov:notice'), onKey: on('ov:key'), onArrange: on('ov:arrange'), onCompact: on('ov:compact'),
    getBounds: () => ipcRenderer.invoke('overlay:getBounds'),
    setBounds: (b) => ipcRenderer.send('overlay:setBounds', b),
    interactive: (onOff) => ipcRenderer.send('overlay:interactive', onOff),
    commit: () => ipcRenderer.send('overlay:commit'),
    arrange: (onOff) => ipcRenderer.send('overlay:arrange', onOff),
    compact: (onOff) => ipcRenderer.send('overlay:compact', onOff),
  },
});
