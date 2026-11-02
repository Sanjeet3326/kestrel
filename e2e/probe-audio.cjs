// TEMPORARY diagnostic: which fake-microphone configuration delivers audio on this OS?
const { _electron } = require('@playwright/test');
const fs = require('fs'); const os = require('os'); const path = require('path');

function wav(file, rate, channels) {
  const secs = 4; const n = rate * secs; const data = Buffer.alloc(n * channels * 2);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), (i * channels + c) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
  return file;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const fixture = path.resolve(__dirname, 'fixtures/interviewer.wav');
  const variants = {
    'beep (no file)': [],
    'fixture 16k %noloop': [`--use-file-for-fake-audio-capture=${fixture}%noloop`],
    'fixture 16k (loop)': [`--use-file-for-fake-audio-capture=${fixture}`],
    'tone 48k mono': [`--use-file-for-fake-audio-capture=${wav(path.join(dir, 't48m.wav'), 48000, 1)}`],
    'tone 48k stereo': [`--use-file-for-fake-audio-capture=${wav(path.join(dir, 't48s.wav'), 48000, 2)}`],
  };
  for (const [name, extra] of Object.entries(variants)) {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-ud-'));
    const app = await _electron.launch({
      args: [path.resolve(__dirname, '../dist/node/main/main.js'), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...extra],
      env: { ...process.env, KESTREL_E2E: '1', KESTREL_USER_DATA: ud },
    });
    const page = await app.firstWindow();
    const r = await page.evaluate(async () => {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext(); await ctx.resume();
      const an = ctx.createAnalyser(); ctx.createMediaStreamSource(s).connect(an);
      const b = new Float32Array(an.fftSize); let peak = 0;
      for (let i = 0; i < 25; i++) { await new Promise((x) => setTimeout(x, 100)); an.getFloatTimeDomainData(b); peak = Math.max(peak, Math.sqrt(b.reduce((a, v) => a + v * v, 0) / b.length)); }
      return { peak: Number(peak.toFixed(4)), settings: s.getAudioTracks()[0].getSettings() };
    }).catch((e) => ({ error: e.message }));
    console.log(`[probe] ${name.padEnd(22)} ${JSON.stringify(r)}`);
    await app.close();
  }
})();
