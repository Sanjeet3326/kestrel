/**
 * The typed contract between the UI (renderer) and the main process.
 * `Invokes` are request/response calls; `Events` are pushed from main to the UI; `Sends` are fire-and-forget to main.
 * The preload script implements `KestrelApi` from these maps, and the main process registers a handler per channel,
 * so a mismatch on either side is a compile error.
 */
import type { HotkeyMap } from './hotkeys';
import type { KeywordReport } from './ats';
import type {
  AtsReview, ConnectionInfo, MockFeedback, Notes, PrepPack, PrepSummary, Profile, Session, SessionCtx,
  SessionRow, Settings, Story, TranscriptLine,
} from './types';

export interface FailedHotkey { action: string; accel: string; label: string }
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Invokes {
  'settings:get': { args: []; result: Settings };
  'settings:save': { args: [patch: Partial<Settings>]; result: Settings };
  'connection:describe': { args: []; result: ConnectionInfo };
  'connection:test': { args: []; result: { reply: string; ms: number; label: string; model: string } };
  'hotkeys:check': { args: [map: Partial<HotkeyMap>]; result: Record<string, string> };

  'profile:get': { args: []; result: Profile };
  'profile:save': { args: [p: Partial<Profile>]; result: Profile };
  'resume:import': { args: []; result: string | null };

  'audio:transcribe': { args: [a: { audio: ArrayBuffer; mimeType: string; language?: string; prompt?: string }]; result: string };
  'answer:start': { args: [a: { reqId: string; ctx: SessionCtx; question: string; transcript: Pick<TranscriptLine, 'speaker' | 'text'>[]; label?: string }]; result: string };
  'answer:prepared': { args: [a: { reqId: string; label: string; text: string }]; result: string };
  'screen:analyze': { args: [a: { reqId: string; ctx: SessionCtx; transcript: Pick<TranscriptLine, 'speaker' | 'text'>[]; note?: string }]; result: string };
  'llm:cancel': { args: [reqId: string]; result: boolean };

  'session:summarize': { args: [s: Session]; result: Notes };
  'sessions:list': { args: []; result: SessionRow[] };
  'sessions:get': { args: [id: string]; result: Session | null };
  'sessions:save': { args: [s: Session]; result: Session };
  'sessions:autosave': { args: [s: Session]; result: boolean };
  'sessions:delete': { args: [id: string]; result: boolean };
  'sessions:export': { args: [a: { name: string; markdown: string }]; result: string | false };

  'stories:get': { args: []; result: Story[] };
  'stories:save': { args: [list: Story[]]; result: Story[] };
  'stories:fromResume': { args: []; result: Story[] };
  'prep:list': { args: []; result: PrepSummary[] };
  'prep:get': { args: [id: string]; result: PrepPack | null };
  'prep:save': { args: [p: PrepPack]; result: PrepPack };
  'prep:delete': { args: [id: string]; result: boolean };
  'prep:generate': { args: [a: { company: string; role: string; jd: string; count: number }]; result: PrepPack };

  'mock:questions': { args: [a: { role: string; company: string; jd: string; count: number; kind: string }]; result: { questions: string[] } };
  'mock:feedback': { args: [a: { role: string; question: string; answer: string }]; result: MockFeedback };
  'ats:score': { args: [a: { jd: string }]; result: { keywordReport: KeywordReport; review: AtsReview | null } };

  'window:mode': { args: [mode: 'live' | 'normal']; result: { failedHotkeys?: FailedHotkey[] } };
  'overlay:notice': { args: [a: { text: string; isError: boolean }]; result: void };
  'overlay:resetLayouts': { args: []; result: boolean };
  'overlay:getBounds': { args: []; result: Bounds | undefined };
  /** The panel asks for its state once its listeners are attached (pushing on page load could arrive too early). */
  'overlay:ready': { args: []; result: { config: OverlayConfig; transcript: TranscriptSnapshot | null; view: PanelView } };
  'permissions:check': { args: []; result: { mic: string; screen: string } };

  'diagnostics:get': { args: []; result: string };
  'diagnostics:openLogs': { args: []; result: void };
  'crash:status': { args: []; result: { available: boolean; enabled: boolean; active: boolean } };
  'stt:open': { args: [a: { streamId: string; language?: string }]; result: boolean };
  /** Automated tests only: the WAV fixture played as the microphone where Chromium can't (macOS). */
  'e2e:fixture': { args: []; result: ArrayBuffer };
}

export interface Bounds { x: number; y: number; width: number; height: number }

export interface Sends {
  'overlay:setBounds': Bounds;
  'overlay:interactive': boolean;
  'overlay:commit': void;
  'overlay:arrange': boolean;
  'overlay:compact': boolean;
  'log': { level: LogLevel; message: string; stack?: string };
  'stt:audio': { streamId: string; data: ArrayBuffer };
  'stt:finalize': { streamId: string };
  'stt:close': { streamId: string };
  'overlay:caption': Caption;
  'overlay:transcript': TranscriptSnapshot;
  'overlay:view': PanelView | 'toggle';
}

export interface LlmDone { reqId: string; text?: string; aborted?: boolean; prepared?: boolean; firstTokenMs: number | null; totalMs: number }
export interface OverlayConfig { fontSize: number; compact: boolean; keys: Record<string, string>; greet: boolean }

export interface Caption { speaker: 'me' | 'them'; text: string; final: boolean }
/** What the answer panel shows: answers (default) or the live transcript. */
export type PanelView = 'answers' | 'transcript';
export interface PanelLine { id: string; speaker: 'me' | 'them'; text: string; partial: boolean; pending: boolean }
export interface TranscriptSnapshot { lines: PanelLine[] }

export interface Events {
  'stt:result': { streamId: string; text: string; isFinal: boolean; speechFinal: boolean; start: number; end: number };
  'stt:utteranceEnd': { streamId: string };
  'stt:closed': { streamId: string; error?: string };
  'ov:caption': Caption;
  'ov:transcript': TranscriptSnapshot;
  'ov:view': PanelView;
  'llm:delta': { reqId: string; text: string };
  'llm:done': LlmDone;
  'llm:error': { reqId: string; message: string };
  'hotkey': string;
  'ov:config': OverlayConfig;
  'ov:start': { reqId: string; label: string };
  'ov:delta': { reqId: string; text: string };
  'ov:done': LlmDone;
  'ov:error': { reqId: string; message: string };
  'ov:notice': { text: string; isError: boolean };
  'ov:key': string;
  'ov:arrange': boolean;
  'ov:compact': boolean;
}


/** What the preload exposes as `window.kestrel`: typed invoke / send / subscribe over the maps above. */
export interface KestrelApi {
  platform: string;
  invoke<K extends keyof Invokes>(channel: K, ...args: Invokes[K]['args']): Promise<Invokes[K]['result']>;
  send<K extends keyof Sends>(channel: K, data: Sends[K]): void;
  on<K extends keyof Events>(channel: K, cb: (data: Events[K]) => void): () => void;
}
