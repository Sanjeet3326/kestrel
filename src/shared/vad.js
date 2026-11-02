/*
 * Voice-activity detection state machine (pure, testable). Fed one RMS level per frame; decides where utterances end.
 *  - Adaptive noise floor: the speech threshold follows the room / line noise, so quiet speakers and noisy rooms both work.
 *  - Sustained-energy check: single clicks / key taps don't count as speech.
 *  - Utterance ends after a pause; long monologues are split at the next short gap (never mid-word unless forced).
 * UMD: used by the renderer and by Node tests.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Vad = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULTS = {
    frameMs: 50,
    minThreshold: 0.006, // never treat anything quieter than this as speech
    floorMult: 3.2, // speech must be this many times louder than the noise floor (quiet line)
    noisyFloor: 0.01, // above this noise level...
    noisyMult: 2.2, // ...require less headroom, or speech over a loud fan would be missed
    initialFloor: 0.004,
    minRunFrames: 2, // energy must last >= 2 frames (100 ms) to count
    minSpeechMs: 300, // utterances with less voiced audio are dropped
    silenceMs: 800, // pause that ends an utterance
    softMaxMs: 20000, // after this, cut at the next short gap
    softGapMs: 150,
    hardMaxMs: 30000, // absolute cut
    idleResetMs: 8000, // restart recording during long silence (keeps uploads small)
    stuckMs: 4000, // continuously "voiced" this long without a gap = stationary noise: adapt fast
  };

  class Vad {
    constructor(opts) {
      this.o = { ...DEFAULTS, ...opts };
      this.floor = this.o.initialFloor;
      this.run = 0;
      this.voicedRunMs = 0;
      this.totalSpeechMs = 0;
      this.voiced = false;
      this.lastVoice = -Infinity;
      this.reset(0);
    }

    // Starts a new utterance. lastVoice is deliberately kept: "how long since they last spoke" must survive cuts.
    reset(now) {
      this.segStart = now;
      this.speechMs = 0;
      this.firstVoice = null; // when speech started in this utterance
    }

    threshold() {
      const mult = this.floor > this.o.noisyFloor ? this.o.noisyMult : this.o.floorMult;
      return Math.max(this.o.minThreshold, this.floor * mult);
    }

    /** @returns {null | {keep:boolean, reason:string}} an event when the current utterance should be closed */
    feed(rms, now) {
      const o = this.o;
      const loud = rms > this.threshold();
      // Noise floor: fall quickly, rise slowly; rise faster if "speech" never pauses (fan, hum, music bed).
      if (!loud) {
        this.floor = rms < this.floor ? this.floor * 0.85 + rms * 0.15 : this.floor * 0.98 + rms * 0.02;
        this.voicedRunMs = 0;
      } else {
        this.voicedRunMs += o.frameMs;
        const rate = this.voicedRunMs > o.stuckMs ? 0.02 : 0.0005;
        this.floor = this.floor * (1 - rate) + rms * rate;
      }
      this.floor = Math.max(this.floor, 0.0005);

      this.run = loud ? this.run + 1 : 0;
      this.voiced = this.run >= o.minRunFrames;
      if (this.voiced) {
        const add = this.run === o.minRunFrames ? o.frameMs * o.minRunFrames : o.frameMs; // credit the frames that started the run
        this.speechMs += add;
        this.totalSpeechMs += add;
        if (this.firstVoice === null) this.firstVoice = now - (add - o.frameMs);
        this.lastVoice = now;
      }

      const had = this.speechMs >= o.minSpeechMs;
      const age = now - this.segStart;
      const quiet = now - this.lastVoice;
      let ev = null;
      const span = { start: this.firstVoice, end: this.lastVoice };
      if (had && quiet > o.silenceMs) ev = { keep: true, reason: 'pause' };
      else if (had && age > o.softMaxMs && quiet >= o.softGapMs) ev = { keep: true, reason: 'soft-max' };
      else if (had && age > o.hardMaxMs) ev = { keep: true, reason: 'hard-max' };
      else if (!had && age > o.idleResetMs) ev = { keep: false, reason: 'idle' };
      if (ev) { if (ev.keep) Object.assign(ev, span); this.reset(now); }
      return ev;
    }

    /** True while the person is talking or within the end-of-utterance pause. */
    isSpeaking(now) { return now - this.lastVoice <= this.o.silenceMs; }

    /** Is there enough speech in the open utterance to be worth sending? */
    hasSpeech() { return this.speechMs >= this.o.minSpeechMs; }

    /** Speech span of the open utterance (for a manual cut). */
    span() { return { start: this.firstVoice, end: this.lastVoice }; }
  }

  return { Vad, DEFAULTS };
});
