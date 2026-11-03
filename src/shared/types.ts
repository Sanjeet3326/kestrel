/** Data shapes shared by the main process, preload and UI. */
import type { HotkeyAction } from './hotkeys';

export type Speaker = 'me' | 'them';
export type SessionMode = 'interview' | 'sales' | 'client' | 'meeting';
export type Effort = 'low' | 'medium' | 'high';

export interface OverlayLayout { dx: number; dy: number; w: number; h: number }

export interface Settings {
  aiName: string; aiKey: string; aiModel: string; aiBaseUrl: string;
  sttSameAsAi: boolean; sttName: string; sttKey: string; sttModel: string; sttBaseUrl: string;
  effort: Effort;
  overlayOpacity: number;
  overlayFontSize: number;
  overlayCompact: boolean;
  overlayCaptions: boolean;
  overlayLayouts: Record<string, OverlayLayout>;
  hotkeys: Partial<Record<HotkeyAction, string>>;
  onboarded: boolean;
  crashReports: boolean;
}

export interface Profile { name: string; headline: string; resume: string; skills: string }

export interface Story {
  id: string; title: string; situation: string; task: string; action: string; result: string;
  skills: string[]; approved: boolean; source?: 'resume' | 'manual'; createdAt?: number;
}

export type PrepCategory = 'intro' | 'behavioral' | 'technical' | 'role' | 'company' | 'situational' | 'closing';
export interface PrepQuestion {
  id: string; question: string; category: PrepCategory | string; why: string; storyId: string; answer: string; approved: boolean;
}
export interface PrepPack { id: string; company: string; role: string; jd: string; createdAt?: number; updatedAt?: number; questions: PrepQuestion[] }
export interface PrepSummary { id: string; company: string; role: string; createdAt?: number; updatedAt?: number; total: number; approved: number }

export interface SessionCtx {
  prepId: string; mode: SessionMode; company: string; role: string; language: string; style: 'concise' | 'detailed';
  instructions: string; useResume: boolean; autoAnswer: boolean; transcribeMe: boolean; themSource: string; micSource: string;
}

export interface TranscriptLine { speaker: Speaker; text: string; t: number }
export interface AnswerRecord {
  question: string; source: 'auto' | 'manual' | 'typed' | 'screen' | 'prepared'; t: number; answer: string;
  latencyMs?: number | null; preparedId?: string;
}
export interface Notes { summary: string; keyPoints: string[]; actionItems: string[]; questionsAsked: string[]; feedback: string }

export interface Session {
  id: string; title: string; company: string; role: string; mode: SessionMode; language: string; prepId?: string;
  provider?: string; model?: string; startedAt: number; endedAt?: number; savedAt?: number; status?: 'live' | 'done';
  ctx?: SessionCtx; transcript: TranscriptLine[]; answers: AnswerRecord[]; summary?: Notes | null;
}
export interface SessionRow {
  id: string; title: string; company: string; role: string; mode: SessionMode; startedAt: number; endedAt?: number; savedAt?: number;
  status: 'live' | 'done'; summary: string; lines: number;
}

export interface ConnectionStatus { ok: boolean; label?: string; model?: string; kind?: string; baseUrl?: string; error?: string; streaming?: boolean }
export interface ConnectionInfo { ai: ConnectionStatus; stt: ConnectionStatus }

export interface MockFeedback { score: number; strengths: string[]; improvements: string[]; betterAnswer: string }
export interface AtsReview { overall?: number; verdict?: string; fixes?: string[]; rewrittenSummary?: string; error?: string }
