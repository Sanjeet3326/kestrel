// Single entry point for every AI / speech-to-text call, so automated tests can swap in deterministic fakes
// (KESTREL_E2E=1) without API keys or network. Production always uses the real providers.
import * as llm from './llm';
import { transcribe } from './transcribe';
import { installFakes } from './fakes';

export const ai = {
  streamChat: llm.streamChat,
  completeJson: llm.completeJson as <T>(o: llm.StreamOptions) => Promise<T>,
  transcribe,
};
export type AiBackend = typeof ai;

export const fakes = process.env.KESTREL_E2E === '1' ? installFakes(ai) : null;
