// Deterministic stand-ins for AI and speech-to-text, used only by automated end-to-end tests (KESTREL_E2E=1).
// Exposed on globalThis.__kestrelFakes so a test can inspect calls and reset the transcript script.
import type { AiBackend } from './ai';

export interface Fakes {
  llmCalls: { question: string; system: string }[];
  notices: string[];
  sttCalls: number;
  script: string[];
  reset(): void;
}

const SCRIPT = [
  'So, tell me about...',
  'A time you handled a production outage at work.',
  'Okay, great.',
  'How would you design a rate limiter for a public API?',
];

export function installFakes(ai: AiBackend): Fakes {
  const f: Fakes = {
    llmCalls: [], notices: [], sttCalls: 0, script: [...SCRIPT],
    reset() { f.sttCalls = 0; f.llmCalls.length = 0; f.notices.length = 0; },
  };
  (globalThis as unknown as { __kestrelFakes: Fakes }).__kestrelFakes = f;

  ai.transcribe = async () => {
    const text = f.script[f.sttCalls % f.script.length];
    f.sttCalls++;
    return text;
  };

  ai.streamChat = async ({ system, messages, onDelta }) => {
    const content = messages[messages.length - 1]?.content ?? '';
    const question = content.match(/"""([\s\S]*?)"""/)?.[1] ?? content.slice(0, 60);
    f.llmCalls.push({ question, system });
    const text = /Reply with exactly: OK/.test(system) ? 'OK' : '**Token bucket per API key in Redis.**\n- Refill at a fixed rate\n- 429 with Retry-After when empty';
    onDelta?.(text);
    return text;
  };

  const json = (content: string): unknown => {
    if (content.includes('STAR interview stories')) {
      return { stories: [
        { title: 'Payments outage at Foo', situation: 'Our payments API went down on Black Friday.', task: 'I was the on-call lead.', action: 'I failed over the database and coordinated the rollback.', result: 'Restored in 40 minutes, [add: revenue protected].', skills: ['incident response', 'PostgreSQL'] },
        { title: 'Mentoring two juniors', situation: 'Two new hires struggled with our Kafka setup.', task: 'Get them productive.', action: 'Weekly pairing and a runbook.', result: 'Both shipped features within a month.', skills: ['mentoring'] },
      ] };
    }
    if (content.includes('Prepare me for an interview')) {
      return { questions: [
        { question: 'Describe a time you handled a production outage', category: 'behavioral', why: 'On-call is part of the role', story: 'Payments outage at Foo', answer: '**I led the recovery of a payments outage at Foo on Black Friday.** As on-call lead I failed over the database and coordinated the rollback; we were back in 40 minutes.' },
        { question: 'Tell me about yourself', category: 'intro', why: 'Always asked', story: '', answer: "I'm a backend engineer focused on reliability." },
        { question: 'Why do you want to work at Acme?', category: 'company', why: 'Motivation check', story: '', answer: 'I like Acme because [add: what draws you].' },
      ] };
    }
    if (content.includes('interview questions for the position')) return { questions: ['Tell me about yourself', 'Describe a production outage you handled'] };
    if (content.includes("Evaluate the candidate's answer")) return { score: 7, strengths: ['Clear structure'], improvements: ['Add a metric'], betterAnswer: 'I led the payments recovery…' };
    if (content.includes('like an ATS plus a recruiter')) return { overall: 72, verdict: 'Solid match', fixes: ['Mention Kubernetes'], rewrittenSummary: 'Backend engineer focused on reliability.' };
    return { summary: 'Discussed outages and rate limiting.', keyPoints: ['Payments outage'], actionItems: [], questionsAsked: ['How would you design a rate limiter?'], feedback: 'Clear answers.' };
  };
  ai.completeJson = async <T,>({ messages }: { messages: { content: string }[] }) => json(messages[messages.length - 1]?.content ?? '') as T;
  return f;
}
