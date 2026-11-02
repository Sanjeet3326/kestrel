// Prompt assembly: session context + resume + instructions + recent transcript -> model messages.
import type { KeywordReport } from '../shared/ats';
import type { PrepQuestion, Profile, Session, SessionCtx, Story, TranscriptLine } from '../shared/types';

type Ctx = Partial<SessionCtx>;
type Prof = Partial<Profile>;
type Line = Pick<TranscriptLine, 'speaker' | 'text'>;
export interface PrepContext { stories?: Partial<Story>[]; questions?: Partial<PrepQuestion>[] }
export const MAX_INSTRUCTIONS = 20000;
const TRANSCRIPT_TAIL_CHARS = 12000;

const MODE_ROLES: Record<string, string> = {
  interview: 'a job candidate in a live interview',
  sales: 'a salesperson on a live sales call',
  meeting: 'a participant in a live work meeting',
  client: 'a consultant on a live client call',
};

export function formatTranscript(entries: Line[] | undefined, maxChars = TRANSCRIPT_TAIL_CHARS): string {
  const lines = (entries || []).map((e) => `${e.speaker === 'me' ? 'Me' : 'Them'}: ${e.text}`);
  const out: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    size += lines[i].length + 1;
    if (size > maxChars) break;
    out.unshift(lines[i]);
  }
  return out.join('\n');
}

export function contextBlock(ctx: Ctx = {}, profile: Prof = {}): string {
  const parts: string[] = [];
  const add = (label: string, v: unknown) => { if (v && String(v).trim()) parts.push(`<${label}>\n${String(v).trim()}\n</${label}>`); };
  add('company', ctx.company);
  add('position', ctx.role);
  add('my_name', profile.name);
  add('my_headline', profile.headline);
  if (ctx.useResume !== false) add('my_resume', profile.resume);
  add('my_skills', profile.skills);
  add('instructions_from_me', String(ctx.instructions || '').slice(0, MAX_INSTRUCTIONS));
  return parts.join('\n\n');
}

export function formatStory(st: Partial<Story>): string {
  const tags = st.skills?.length ? ` [${st.skills.join(', ')}]` : '';
  return `### ${st.title}${tags}\nSituation: ${st.situation || ''}\nTask: ${st.task || ''}\nAction: ${st.action || ''}\nResult: ${st.result || ''}`;
}

/** Approved stories + approved prepared answers, as prompt blocks. Unapproved drafts are never used live. */
export function prepBlock(prep: PrepContext = {}): string {
  const stories = (prep.stories || []).filter((x) => x.approved);
  const qa = (prep.questions || []).filter((q) => q.approved && q.answer);
  const parts: string[] = [];
  if (stories.length) parts.push(`<my_stories>\nReal stories from my experience, reviewed by me. Prefer these for behavioral questions and keep their facts exactly.\n\n${stories.map(formatStory).join('\n\n')}\n</my_stories>`);
  if (qa.length) parts.push(`<my_prepared_answers>\nAnswers I prepared and approved. If the question matches one, adapt it and keep my wording.\n\n${qa.map((q) => `Q: ${q.question}\nA: ${q.answer}`).join('\n\n')}\n</my_prepared_answers>`);
  return parts.join('\n\n');
}

export function answerSystem(ctx: Ctx = {}, profile: Prof = {}, prep: PrepContext = {}): string {
  const who = MODE_ROLES[ctx.mode ?? ''] || MODE_ROLES.meeting;
  const lang = ctx.language && ctx.language !== 'auto' ? ctx.language : 'the same language the other person is speaking';
  const detail = ctx.style === 'detailed'
    ? 'Give a fuller answer: a one-line lead, then 4-7 bullets with specifics.'
    : 'Be brief: a one-line lead, then at most 3-4 short bullets.';
  return `You are a real-time assistant helping me, ${who}. You see a live transcript ("Them" is the other party, "Me" is me).
When asked, suggest what I could say next in response to the latest question or prompt from Them.

Rules:
- Write in first person, as words I can say out loud, natural and conversational. Answer in ${lang}.
- Ground answers in my resume and context below. Never invent employers, titles, metrics or projects that are not there; if my background lacks something, suggest an honest framing (adjacent experience, how I would learn it).
- ${detail}
- Start with the key point in **bold**. No preamble like "Great question".
- Behavioral questions: use a compact STAR structure drawn from my real experience.
- Coding questions: state the approach, time/space complexity, then a clean code block.
- System design questions: requirements, core components, data flow, scaling trade-offs, and a \`\`\`mermaid flowchart (graph TD).
- If the latest utterance is not really a question, give a short helpful talking point or follow-up question I could ask.

${contextBlock(ctx, profile)}

${prepBlock(prep)}`.trim();
}

export function answerUser({ question, transcript }: { question: string; transcript: Line[] }): string {
  const tail = formatTranscript(transcript);
  return `<transcript>\n${tail || '(empty)'}\n</transcript>\n\nRespond to this latest prompt from Them:\n"""${String(question || '').trim() || '(use the most recent thing Them said)'}"""`;
}

export function screenUser({ transcript, note }: { transcript: Line[]; note?: string }): string {
  return `This is a screenshot of my screen during the conversation. Identify the problem, question or diagram shown and help me respond.
- Coding problem: restate it in one line, give the approach, complexity, and a complete, correct solution in a code block (use the language shown on screen, else Python).
- Diagram / system design: explain it and what I should say; add a mermaid flowchart if useful.
- Anything else: summarise what matters and suggest what to say.
${note ? `\nMy note: ${note}\n` : ''}
<recent_transcript>\n${formatTranscript(transcript, 4000) || '(empty)'}\n</recent_transcript>`;
}

export function summarySystem(): string {
  return 'You turn call transcripts into concise, accurate notes. Only use facts present in the transcript. Reply with JSON only.';
}

export function summaryUser(session: Partial<Session>): string {
  const isInterview = session.mode === 'interview';
  return `Session: ${session.title || ''} | Company: ${session.company || '-'} | Position: ${session.role || '-'} | Type: ${session.mode}

<transcript>
${formatTranscript(session.transcript, 150000) || '(empty)'}
</transcript>

Return JSON with exactly these keys:
{
  "summary": "3-5 sentence overview",
  "keyPoints": ["..."],
  "actionItems": ["owner: task (deadline if mentioned)"],
  "questionsAsked": ["questions Them asked"],
  "feedback": ${isInterview ? '"2-4 sentences of constructive feedback on how I answered"' : '""'}
}`;
}

export function mockQuestionsUser({ role, company, jd, count, kind }: { role?: string; company?: string; jd?: string; count: number; kind?: string }, profile: Prof): string {
  return `Create ${count} ${kind || 'mixed behavioral and technical'} interview questions for the position below, ordered like a real interview (warm-up first).
<position>${role || ''}</position>\n<company>${company || ''}</company>
<job_description>\n${String(jd || '').slice(0, MAX_INSTRUCTIONS)}\n</job_description>
<candidate_resume>\n${profile.resume || '(none)'}\n</candidate_resume>
Reply with JSON only: {"questions": ["..."]}`;
}

export function mockFeedbackUser({ role, question, answer }: { role?: string; question: string; answer: string }, profile: Prof): string {
  return `You are an experienced interviewer for the position "${role || 'unspecified'}". Evaluate the candidate's answer.
<candidate_resume>\n${profile.resume || '(none)'}\n</candidate_resume>
<question>${question}</question>
<answer>${answer}</answer>
Reply with JSON only: {"score": 1-10, "strengths": ["..."], "improvements": ["..."], "betterAnswer": "a stronger answer in first person, grounded in the resume"}`;
}

export function atsUser({ jd, resume, keywordReport }: { jd: string; resume: string; keywordReport: KeywordReport }): string {
  return `Review this resume against the job description like an ATS plus a recruiter.
<job_description>\n${String(jd).slice(0, MAX_INSTRUCTIONS)}\n</job_description>
<resume>\n${resume}\n</resume>
Keyword scan: matched ${keywordReport.matched.length}, missing: ${keywordReport.missing.join(', ') || 'none'}.
Reply with JSON only: {"overall": 0-100, "verdict": "one sentence", "fixes": ["specific edits, most impactful first"], "rewrittenSummary": "a tailored 3-line professional summary using only true facts from the resume"}`;
}

export function storiesFromResumeUser(profile: Prof, existingTitles: string[] = []): string {
  return `Turn my resume into a bank of STAR interview stories (Situation, Task, Action, Result) that I can tell in interviews.

Rules:
- Use only facts that are in my resume. Never invent employers, numbers, tools or outcomes.
- Where a story needs a detail the resume does not have (a metric, a conflict, what I personally did), write a placeholder like [add: how many users were affected] so I can fill it in.
- 6-12 distinct stories covering different strengths: leadership, conflict, failure/learning, ownership, technical depth, impact, teamwork, ambiguity.
- Write in first person, plain spoken English. Each field 1-3 sentences.
${existingTitles.length ? `- I already have stories titled: ${existingTitles.join('; ')}. Do not duplicate them.\n` : ''}
<my_resume>
${profile.resume || '(empty)'}
</my_resume>
<my_skills>${profile.skills || ''}</my_skills>

Reply with JSON only:
{"stories": [{"title": "short memorable title", "situation": "...", "task": "...", "action": "...", "result": "...", "skills": ["leadership", "kafka"]}]}`;
}

export function prepQuestionsUser({ company, role, jd, count = 25 }: { company?: string; role?: string; jd?: string; count?: number }, profile: Prof, stories: Partial<Story>[] = []): string {
  const titles = stories.map((st) => `- ${st.title}: ${st.situation || ''} ${st.result || ''}`.slice(0, 220)).join('\n');
  return `Prepare me for an interview. Predict the ${count} questions I am most likely to be asked, most likely first, and draft my answer to each.

<company>${company || '(not given)'}</company>
<position>${role || '(not given)'}</position>
<job_description>
${String(jd || '').slice(0, MAX_INSTRUCTIONS) || '(not given)'}
</job_description>
<my_resume>
${profile.resume || '(empty)'}
</my_resume>
<my_story_bank>
${titles || '(none yet)'}
</my_story_bank>

Rules:
- Mix categories realistically for this role: intro, behavioral, technical, role-specific, company/motivation, situational, and questions I should ask them (category "closing").
- Base technical questions on the job description's actual requirements.
- Answers: first person, natural to say aloud, 60-140 words, grounded only in my resume and stories. For behavioral questions name the story you used in "story" (exact title from my story bank) and follow STAR. Use [add: ...] placeholders instead of inventing facts.
- "why": one short line on why this question is likely for this role.

Reply with JSON only:
{"questions": [{"question": "...", "category": "intro|behavioral|technical|role|company|situational|closing", "why": "...", "story": "story title or empty", "answer": "..."}]}`;
}

