/**
 * Assembles a streaming speech-to-text feed (interim and final results, Deepgram-style) into utterances.
 *  - interim results update the live caption for the words being spoken now;
 *  - final results are appended to the utterance in progress;
 *  - an utterance closes on `speechFinal` (the service detected the end of speech) or on an explicit utterance end.
 * Times are seconds from the start of the audio stream.
 */

export interface StreamResult { text: string; isFinal: boolean; speechFinal: boolean; start: number; end: number }
export interface Utterance { text: string; start: number; end: number }
export interface AssemblerUpdate { partial?: string; utterance?: Utterance }

export class UtteranceAssembler {
  private finals: string[] = [];
  private interim = '';
  private start: number | null = null;
  private end = 0;

  /** The words heard so far in the open utterance (finalised + interim), or '' when nothing is open. */
  get current(): string { return [...this.finals, this.interim].filter(Boolean).join(' ').trim(); }
  get open(): boolean { return this.current.length > 0; }

  push(r: StreamResult): AssemblerUpdate {
    const text = r.text.trim();
    if (text) {
      if (this.start === null) this.start = r.start;
      this.end = Math.max(this.end, r.end);
    }
    if (r.isFinal) {
      if (text) this.finals.push(text);
      this.interim = '';
    } else {
      this.interim = text;
    }
    if (r.isFinal && r.speechFinal) {
      const u = this.close();
      return u ? { utterance: u } : {};
    }
    return this.open ? { partial: this.current } : {};
  }

  /** The service says the speaker finished (e.g. Deepgram's UtteranceEnd), or the app forces a cut. */
  utteranceEnd(): AssemblerUpdate {
    const u = this.close();
    return u ? { utterance: u } : {};
  }

  private close(): Utterance | null {
    // Interim words that never became final are dropped: a final result for them may still be in flight, and
    // committing a guess would duplicate words when it arrives.
    const text = this.finals.join(' ').trim();
    const u = text ? { text, start: this.start ?? this.end, end: this.end } : null;
    this.finals = [];
    this.interim = '';
    this.start = null;
    this.end = 0;
    return u;
  }
}
