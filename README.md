# Kestrel — real-time AI call copilot

Desktop app (Electron) for interviews, sales calls, client calls and meetings. It listens to both sides of the call,
transcribes them live, detects questions, and streams suggested answers grounded in your resume, the job description
and your own instructions. After the call it writes notes, action items and feedback.

## Features
| Area | What it does |
|---|---|
| Pre-call context | Profile + resume (PDF/TXT/MD import), company, position, language, answer style, 20,000-char instructions / JD field |
| Any AI API | Type the API name, key and model in Settings (no dropdowns). Built-in names: openai, anthropic/claude, google/gemini, groq, deepseek, openrouter, mistral, together, xai/grok, perplexity, fireworks, ollama, lm studio. Any other OpenAI-compatible API works if you add its base URL. Transcription can use the same API (OpenAI/Groq) or a separate one |
| Audio capture | **Them**: system audio (Windows loopback, macOS system picker) or any input device (BlackHole, PulseAudio "Monitor of…", Google Voice in a browser). **Me**: microphone with echo cancellation |
| Live pipeline | Voice-activity segmentation → speech-to-text (OpenAI `gpt-4o-transcribe`) → question detection → prompt assembly (context + resume + instructions + transcript tail) → streamed answer, typically a few seconds after the speaker stops |
| Answers-only mode | When a session starts the app hides. Only the answer text shows, dropping down from the top of the screen in a click-through panel that never takes focus. Text size and opacity are adjustable |
| Interview prep pack | Paste a job description: Kestrel predicts the 20–30 most likely questions and drafts answers from your resume and stories. You edit and approve them. Live, an approved answer appears **instantly** (no AI call) when its question is asked. Pick a pack on the New session page |
| Story bank | Your experiences as STAR stories (Situation, Task, Action, Result), drafted from your resume with `[add: …]` placeholders instead of invented facts. Only **approved** stories are used in live answers |
| Setup wizard | First run walks through: AI service → test → transcription → live audio check → resume → ready. Re-run it from Settings |
| Movable panel | Hover the grip (top-right) and drag, or press the *Move panel* hotkey for arrange mode (drag anywhere, resize from the corner). Compact mode shrinks text. Position and size are remembered **per monitor** |
| Crash-safe | The session autosaves every few seconds. If Kestrel or the computer crashes, the New session page offers **Resume session** (keeps recording into the same session) or **Save & write notes**. Dropped audio devices reconnect automatically |
| Hotkeys | Fully customisable in Settings (press the keys you want; conflicts and keys taken by other apps are flagged). Active **only during a live session**. Defaults: `Ctrl/⌘+G` answer · `Ctrl/⌘+K` analyse screen · `Ctrl/⌘+E` hide/show · `Ctrl/⌘+Shift+X` stop · `Ctrl/⌘+Shift+↑/↓` scroll · `Ctrl/⌘+Shift+←/→` previous/next · `Ctrl/⌘+Shift+M` move panel · `Ctrl/⌘+Shift+D` compact · `Ctrl/⌘+Shift+Q` end |
| Answers | Markdown with code blocks; system-design answers include Mermaid flowcharts rendered in-app |
| After the call | Summary, key points, action items, questions asked, interview feedback; full transcript + all suggestions; export to Markdown; regenerate notes |
| Prep tools | Mock interview (AI questions → answer by voice or text → score, strengths, improvements, stronger answer); resume ATS check (keyword coverage + AI review, fixes, tailored summary) |
| Languages | ~60 transcription/answer languages, or auto-detect |
| Privacy | Everything is stored locally in the app's data folder; API keys are encrypted with the OS keychain |

## Run
```bash
npm install
npm start
```
Then open **Settings**, type your API name, key and model, and click **Test connection**. If your answer API can't transcribe audio (for example Claude or Gemini), untick "Use the same API" and enter an OpenAI or Groq key for transcription. Then fill in **Profile & resume**.

### System audio per OS
- **Windows**: "System audio" works out of the box (WASAPI loopback).
- **macOS 14+**: "System audio" opens the macOS picker. Choose a screen and enable audio. Or install [BlackHole](https://github.com/ExistentialAudio/BlackHole), set up a Multi-Output Device, and pick BlackHole as **Their audio**. Grant Microphone and Screen Recording permission.
- **Linux**: pick the `Monitor of <your output>` input as **Their audio**.
- Wear headphones if you transcribe your own mic, so their voice isn't captured twice.

## How voice capture works (and how to get the best accuracy)
1. **Two separate streams.** "Them" is the call audio, captured raw with no processing so voices aren't distorted. "Me" is your mic, with echo cancellation, noise suppression and auto-gain.
2. **Voice detection** (`src/shared/vad.js`) checks the level 20×/second against an **adaptive noise floor**, so quiet speakers and noisy rooms both work and constant fan/hum is ignored. Single clicks and key taps don't count as speech. An utterance ends after a 0.8 s pause. Long monologues are split at a breath after 20 s (hard limit 30 s), never mid-word unless forced.
3. **Transcription** sends each utterance as compressed audio to your speech-to-text API. It passes a hint made of your **profile skills** (so jargon like "Kubernetes" or "rate limiter" is spelled right) plus the recent conversation. 20 s timeout with automatic retries.
4. **Clean-up.** Drops known speech-to-text junk ("Thank you.", looping repeats) and **echo** (your mic hearing their voice), detected by timing and wording together.
5. **End-of-turn detection.** Before auto-answering, waits until they've actually stopped talking. If a sentence trails off ("So, tell me about…") it gives them up to 2.5 s to finish, then answers the whole question once. Filler like "Okay, great." doesn't trigger answers.
6. **Warnings** appear on the answer panel if their audio stops, your mic disconnects, nothing is heard from them for 45 s, or echo is detected.

**Tips:** wear headphones; pick the interview language rather than Auto (auto-detect can misfire on short clips); for mixed Hindi-English choose Auto; put technical terms in *Profile → Key skills*; run **Check your audio first** before every call.

## Build installers
```bash
npm run dist
```

## Tests
```bash
npm test
```

## Layout
```
src/main/      main.js (windows, hotkeys, IPC, screenshots), llm.js (providers), transcribe.js, prompts.js, store.js, resume.js
src/shared/    question.js (question detection, echo, prepared-answer matching), vad.js (voice detection), hotkeys.js,
               markdown.js (safe renderer), ats.js (keyword scoring)
src/renderer/  index.html, styles.css, audio.js (segment recorder), app.js (core, live session, settings, history),
               prep.js (prep packs + story bank), wizard.js (first-run setup), overlay.* (answer panel)
test/          node:test unit tests
```

## Responsible use
Tell other participants when you transcribe a call. Don't use Kestrel where assistance is not allowed (for example, proctored exams or interviews that forbid it). The answer panel is an ordinary window and shows up in screen shares.

## Screenshots
![Setup wizard](docs/screenshots/setup-wizard.png)
![Prep pack review](docs/screenshots/prep-pack.png)
![Story bank, hotkeys, crash recovery, movable answer panel](docs/screenshots/stories-hotkeys-recovery-panel.png)
