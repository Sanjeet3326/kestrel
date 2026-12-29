# Kestrel — real-time AI call copilot

Desktop app (Electron) for interviews, sales calls, client calls and meetings. It listens to both sides of the call,
transcribes them live, detects questions, and streams suggested answers grounded in your resume, the job description
and your own instructions. After the call it writes notes, action items and feedback.

[Setup](#run) · [Screenshots](#screenshots) · [Responsible use](#responsible-use)

![Kestrel setup wizard](docs/screenshots/setup-wizard.png)

## Features
| Area | What it does |
|---|---|
| Pre-call context | Profile + resume (PDF/TXT/MD import), company, position, language, answer style, 20,000-char instructions / JD field |
| Any AI API | Type the API name, key and model in Settings (no dropdowns). Built-in names: openai, anthropic/claude, google/gemini, groq, deepseek, openrouter, mistral, together, xai/grok, perplexity, fireworks, ollama, lm studio. Any other OpenAI-compatible API works if you add its base URL. Transcription can use the same API (OpenAI/Groq) or a separate one |
| Audio capture | **Them**: system audio (Windows loopback, macOS system picker) or any input device (BlackHole, PulseAudio "Monitor of…", Google Voice in a browser). **Me**: microphone with echo cancellation |
| Live pipeline | Voice-activity segmentation → speech-to-text (OpenAI `gpt-4o-transcribe`) → question detection → prompt assembly (context + resume + instructions + transcript tail) → streamed answer, typically a few seconds after the speaker stops |
| Live transcription | **Deepgram**: words appear as people speak (live captions under the answer), and each sentence is finalised the moment the speaker stops. Set Transcription to `deepgram` with your key (model blank = `nova-3`). Groq, OpenAI and any OpenAI-compatible service transcribe sentence by sentence instead. Captions can be switched off in Settings → Answer panel |
| Live transcript view | The transcript always records in the background. Press `Ctrl/⌘+Shift+L` to switch the answer panel to the live transcript (both sides; words stream in with Deepgram); press again for answers. Answers keep coming automatically, and while the transcript shows, a notice says when a new answer is ready |
| Answers-only mode | When a session starts the app hides. Only the answer text shows, dropping down from the top of the screen in a click-through panel that never takes focus. Text size and opacity are adjustable |
| Interview prep pack | Paste a job description: Kestrel predicts the 20–30 most likely questions and drafts answers from your resume and stories. You edit and approve them. Live, an approved answer appears **instantly** (no AI call) when its question is asked. Pick a pack on the New session page |
| Story bank | Your experiences as STAR stories (Situation, Task, Action, Result), drafted from your resume with `[add: …]` placeholders instead of invented facts. Only **approved** stories are used in live answers |
| Setup wizard | First run walks through: AI service → test → transcription → live audio check → resume → ready. Re-run it from Settings |
| Movable panel | Hover the grip (top-right) and drag, or press the *Move panel* hotkey for arrange mode (drag anywhere, resize from the corner). Compact mode shrinks text. Position and size are remembered **per monitor** |
| Crash-safe | The session autosaves every few seconds. If Kestrel or the computer crashes, the New session page offers **Resume session** (keeps recording into the same session) or **Save & write notes**. Dropped audio devices reconnect automatically |
| Hotkeys | Fully customisable in Settings (press the keys you want; conflicts and keys taken by other apps are flagged). Active **only during a live session**. Defaults: `Ctrl/⌘+G` answer · `Ctrl/⌘+K` analyse screen · `Ctrl/⌘+E` hide/show · `Ctrl/⌘+Shift+X` stop · `Ctrl/⌘+Shift+↑/↓` scroll · `Ctrl/⌘+Shift+←/→` previous/next · `Ctrl/⌘+Shift+M` move panel · `Ctrl/⌘+Shift+D` compact · `Ctrl/⌘+Shift+L` live transcript · `Ctrl/⌘+Shift+Q` end |
| Answers | Markdown with code blocks; system-design answers include Mermaid flowcharts rendered in-app |
| After the call | Summary, key points, action items, questions asked, interview feedback; full transcript + all suggestions; export to Markdown; regenerate notes |
| Prep tools | Mock interview (AI questions → answer by voice or text → score, strengths, improvements, stronger answer); resume ATS check (keyword coverage + AI review, fixes, tailored summary) |
| Languages | ~60 transcription/answer languages, or auto-detect |
| Privacy | Everything is stored locally in the app's data folder; API keys are encrypted with the OS keychain |

## Run
Requires Node.js 22+.
```bash
npm install
npm start
```
Then follow the setup wizard: type your AI service, key and model, test the connection, check your audio and add your resume.

For development with hot reload of the UI:
```bash
npm run dev
```

## How voice capture works (and how to get the best accuracy)
1. **Two separate streams.** "Them" is the call audio, captured raw with no processing so voices aren't distorted. "Me" is your mic, with echo cancellation, noise suppression and auto-gain.
2. **Voice detection** (`src/shared/vad.ts`) checks the level 20×/second against an **adaptive noise floor**, so quiet speakers and noisy rooms both work and constant fan/hum is ignored. Single clicks and key taps don't count as speech. An utterance ends after a 0.8 s pause. Long monologues are split at a breath after 20 s (hard limit 30 s), never mid-word unless forced.
3. **Transcription.** *Deepgram:* audio streams continuously over a secure WebSocket held by the app's main process, so your key never reaches the UI. Interim words show as live captions, and sentences close on Deepgram's end-of-speech signal. *Other services:* each utterance is sent as compressed audio to your speech-to-text API. It passes a hint made of your **profile skills** (so jargon like "Kubernetes" or "rate limiter" is spelled right) plus the recent conversation. 20 s timeout with automatic retries.
4. **Clean-up.** Drops known speech-to-text junk ("Thank you.", looping repeats) and **echo** (your mic hearing their voice), detected by timing and wording together.
5. **End-of-turn detection.** Before auto-answering, waits until they've actually stopped talking. If a sentence trails off ("So, tell me about…") it gives them up to 2.5 s to finish, then answers the whole question once. Filler like "Okay, great." doesn't trigger answers.
6. **Warnings** appear on the answer panel if their audio stops, your mic disconnects, nothing is heard from them for 45 s, or echo is detected.

**Tips:** wear headphones; pick the interview language rather than Auto (auto-detect can misfire on short clips); for mixed Hindi-English choose Auto; put technical terms in *Profile → Key skills*; run **Check your audio first** before every call.

## Build installers
```bash
npm run dist
```
Installers land in `release/`. They are unsigned: Windows shows an "unknown publisher" prompt and macOS needs right-click → Open the first time. Signing needs your own code-signing certificates.

## Quality checks
| Command | What it does |
|---|---|
| `npm run lint` | ESLint (TypeScript + React hooks rules) |
| `npm run typecheck` | Strict TypeScript for the main process, UI and tests |
| `npm test` | Unit tests (Vitest): question detection, voice detection, echo, hotkeys, prompts, storage, logging… |
| `npm run test:e2e` | Builds the app and drives it end to end with Playwright: setup wizard, prep pack, story bank, hotkeys, live session with a prepared answer and an AI answer, moving/compacting the panel, audio reconnect, crash and resume. AI and speech-to-text are replaced by deterministic fakes (`KESTREL_E2E=1`); audio comes from `e2e/fixtures/interviewer.wav`. On Linux without a display, prefix with `xvfb-run -a` |

**CI (GitHub Actions)**
- `CI`: lint, type check, unit tests and build on every push and pull request (Linux).
- `End-to-end`: the full app test on **Windows, macOS and Linux**, plus unsigned installers. It runs on version tags (`git tag v0.2.0 && git push --tags`) or manually from the Actions tab. It isn't run on every push, because macOS minutes count 10× against a private repo's free allowance.

## Logs, diagnostics and crash reports
- **Log file:** `<user data>/logs/kestrel.log`, rotated at 2 MB with 3 files kept. It records events, timings and errors only, **never transcripts, answers or resume text**, and masks anything that looks like an API key or token. Settings → *Open log folder*.
- **Copy diagnostics** (Settings) copies versions, OS, configuration (no secrets) and recent log lines, ready to paste into a bug report.
- **Crash reports (Sentry) are opt-in:** off by default, switched on in Settings → *Privacy & diagnostics*, and applied after a restart. Reports carry the error and app/OS versions only. Native memory dumps, screenshots, breadcrumbs, network details and usage sessions are disabled, and messages are redacted. To enable crash reporting in your builds, create a Sentry project (type *Electron*) and set its DSN as the `KESTREL_SENTRY_DSN` environment variable when building. In CI that's a repository secret with the same name. Without a DSN the switch shows "not configured".

## Project layout
```
src/main/       Electron main process (TypeScript): main.ts (windows, overlay, hotkeys, IPC), llm.ts (any AI API),
                transcribe.ts, deepgram.ts (live streaming), prompts.ts, store.ts (encrypted settings, sessions, prep, stories), logger.ts, crash.ts,
                ai.ts + fakes.ts (provider seam; deterministic fakes for tests)
src/preload/    preload.ts: the only bridge between the sandboxed UI and the main process
src/shared/     Framework-free logic shared by both sides: ipc.ts (typed contract), types.ts, question.ts,
                vad.ts (voice detection), stream.ts (live results -> sentences), hotkeys.ts, markdown.ts, ats.ts
src/renderer/   React UI (Vite): App.tsx, views/ (screens), components/, overlay/ (answer panel),
                lib/live.ts (live-session engine), lib/audio.ts (capture + segmentation), lib/streaming.ts (live transcription)
test/           Unit tests (Vitest)        e2e/  End-to-end test (Playwright) + audio fixture
.github/        CI workflows
```
**Security model:** every window runs sandboxed with context isolation and no Node.js access. The UI reaches the main process only through the typed IPC contract in `src/shared/ipc.ts`. Production pages ship a strict Content-Security-Policy. API keys are encrypted with the OS keychain.

## Responsible use
Tell other participants when you transcribe a call. Don't use Kestrel where assistance is not allowed (for example, proctored exams or interviews that forbid it). The answer panel is an ordinary window and shows up in screen shares.

## Screenshots

![Prep pack review](docs/screenshots/prep-pack.png)
![Story bank, hotkeys, crash recovery, movable answer panel](docs/screenshots/stories-hotkeys-recovery-panel.png)
![Live captions while they speak, then your prepared answer](docs/screenshots/live-captions.png)
![Live transcript view (Ctrl/⌘+Shift+L)](docs/screenshots/transcript-view.png)

## Development notes

**December 26, 2026** — I worked on the setup wizard, settings screen and Windows app icon in my local build. I also worked on tests for overlay windows and app resilience. These changes were still local when I wrote this note.
