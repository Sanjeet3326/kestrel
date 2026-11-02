/* Audio capture + utterance segmentation. Each detected utterance becomes a standalone webm/opus blob for transcription. */
(function () {
  const MIME = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const FRAME_MS = 50;

  class SegmentRecorder {
    /**
     * @param {MediaStream} stream audio-only stream
     * @param {object} opts { label, onSegment(blob, label, info), onLevel(level0to1, info), onEnded(label), vad: {...Vad options} }
     */
    constructor(stream, opts) {
      this.stream = stream;
      this.o = opts;
      this.vad = new Vad.Vad({ frameMs: FRAME_MS, ...(opts.vad || {}) });
      this.running = false;
      this.segments = 0;
      this.peak = 0;
    }

    async start() {
      this.ctx = new AudioContext();
      if (this.ctx.state === 'suspended') await this.ctx.resume(); // a suspended context would read silence forever
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      src.connect(this.analyser);
      this.buf = new Float32Array(this.analyser.fftSize);
      this.running = true;
      this.stream.getAudioTracks().forEach((t) => {
        t.onended = () => { if (this.running) this.o.onEnded?.(this.o.label); };
        t.onmute = () => { if (this.running) this.o.onEnded?.(this.o.label, 'muted'); };
      });
      this._newRecorder();
      this.timer = setInterval(() => this._tick(), FRAME_MS);
    }

    _newRecorder() {
      const rec = new MediaRecorder(this.stream, { mimeType: MIME, audioBitsPerSecond: 64000 });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        if (rec._keep && chunks.length) {
          this.segments++;
          this.o.onSegment(new Blob(chunks, { type: 'audio/webm' }), this.o.label, rec._info);
        }
      };
      rec.start();
      this.rec = rec;
    }

    _cut(keep, info) {
      const old = this.rec;
      old._keep = keep;
      old._info = info;
      if (this.running) this._newRecorder(); // start the next segment before stopping: no audio gap between them
      if (old.state !== 'inactive') old.stop();
    }

    /** Close the utterance in progress now (e.g. user pressed "answer"). */
    flush() {
      if (this.running && this.vad.hasSpeech()) { const span = this.vad.span(); this.vad.reset(performance.now()); this._cut(true, { reason: 'flush', ...span }); }
    }

    isSpeaking() { return this.running && this.vad.isSpeaking(performance.now()); }
    quietMs() { return performance.now() - this.vad.lastVoice; }
    totalSpeechMs() { return this.vad.totalSpeechMs; }

    _tick() {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.analyser.getFloatTimeDomainData(this.buf);
      let sum = 0;
      for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
      const rms = Math.sqrt(sum / this.buf.length);
      this.peak = Math.max(this.peak * 0.995, rms);
      const ev = this.vad.feed(rms, performance.now());
      this.o.onLevel?.(Math.min(1, rms * 12), { rms, threshold: this.vad.threshold(), voiced: this.vad.voiced });
      if (ev) this._cut(ev.keep, ev);
    }

    /** Switch to a new stream (after a device dropped) without losing the utterance in progress. */
    async swap(stream) {
      if (this.running) {
        this.running = false;
        clearInterval(this.timer);
        this._cut(this.vad.hasSpeech(), { reason: 'swap', ...this.vad.span() });
        this.stream.getTracks().forEach((t) => { t.onended = null; t.onmute = null; t.stop(); });
        this.ctx?.close();
      }
      this.stream = stream;
      this.vad.reset(performance.now());
      await this.start();
    }

    stop() {
      if (!this.running) return;
      this.running = false;
      clearInterval(this.timer);
      this._cut(this.vad.hasSpeech(), { reason: 'stop', ...this.vad.span() });
      this.stream.getTracks().forEach((t) => t.stop());
      this.ctx?.close();
    }
  }

  // Your microphone: browser echo cancellation + noise suppression + auto gain (clean voice, levels normalised).
  async function getMicStream(deviceId) {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      },
    });
  }

  // Their audio: raw (no processing) so the call audio is not distorted or ducked.
  const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  async function getThemStream(source) {
    if (source && source !== 'system') {
      return navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: source }, ...RAW } });
    }
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { ...RAW, suppressLocalAudioPlayback: false } });
    s.getVideoTracks().forEach((t) => t.stop());
    const audio = s.getAudioTracks();
    if (!audio.length) {
      throw new Error('No system audio was shared. On macOS turn on audio in the picker, or choose a virtual device (e.g. BlackHole) as "Their audio".');
    }
    return new MediaStream(audio);
  }

  async function listInputs() {
    try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch {}
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' }));
  }

  /** Push-to-record helper used by mock interviews. */
  async function recordOnce(deviceId) {
    const stream = await getMicStream(deviceId);
    const rec = new MediaRecorder(stream, { mimeType: MIME });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.start();
    return {
      stop: () => new Promise((resolve) => {
        rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); resolve(new Blob(chunks, { type: 'audio/webm' })); };
        rec.stop();
      }),
    };
  }

  window.KAudio = { SegmentRecorder, getMicStream, getThemStream, listInputs, recordOnce };
})();
