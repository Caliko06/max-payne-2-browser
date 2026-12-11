// Records what the page sends to the speakers: every node web/audio.js connects to ctx.destination is also fed to a
// recorder AudioWorklet, so the WAV holds the AudioWorklet output after the output gain (what the maintainer hears).
// Headless Chrome (Chrome for Testing (`CHROME_PATH`, else Playwright's own)), Playwright from this repo's node_modules, like web/check.mjs.
// Usage: node web/audio_rec.mjs <url> <seconds> <out.wav>   -> out.wav (16-bit stereo at the context rate) + out.log
// The recording starts when the context runs; the log has the page console (sound ring stats, dsound lines).
import { createRequire } from 'node:module';
import { writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, secs = '60', out = 'build/audio/web.wav'] = process.argv.slice(2);
const profile = `build/chrome-audio-rec-${process.pid}`;
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  viewport: { width: 1100, height: 980 },
});
const page = ctx.pages()[0] || await ctx.newPage();
await page.addInitScript(() => {
  const REC = `class Rec extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(2 * 16384); this.n = 0; }
    process(inputs, outputs) {
      const i = inputs[0], L = i && i[0], R = i && (i[1] || i[0]);
      const n = outputs[0][0].length;
      for (let k = 0; k < n; k++) { this.buf[2 * this.n] = L ? L[k] : 0; this.buf[2 * this.n + 1] = R ? R[k] : 0; this.n++; }
      if (this.n === 16384) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(2 * 16384); this.n = 0; }
      return true;
    }
  }
  registerProcessor('mp-rec', Rec);`;
  window.__rec = { chunks: [], rate: 0, t0: 0 };
  const orig = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dst, ...a) {
    const r = orig.call(this, dst, ...a);
    if (dst instanceof AudioDestinationNode && !this.__tapped) {
      this.__tapped = true;
      const c = this.context, src = this;
      c.audioWorklet.addModule(URL.createObjectURL(new Blob([REC], { type: 'text/javascript' }))).then(() => {
        const rec = new AudioWorkletNode(c, 'mp-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
        const mute = c.createGain(); mute.gain.value = 0;                  // keeps the recorder pulled by the graph, adds nothing
        orig.call(src, rec); orig.call(rec, mute); orig.call(mute, c.destination);
        window.__rec.rate = c.sampleRate; window.__rec.t0 = performance.now();
        rec.port.onmessage = e => window.__rec.chunks.push(e.data);
        console.log(`[rec] recording the output at ${c.sampleRate} Hz`);
      });
    }
    return r;
  };
});
const lines = [], t0 = Date.now();
page.on('console', m => lines.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${m.text()}`));
page.on('pageerror', e => lines.push('pageerror: ' + e.message));
await page.goto(url);
const end = Date.now() + +secs * 1000;
while (Date.now() < end) await page.waitForTimeout(1000);
await page.evaluate(() => window.RN_M && window.RN_M._rn_sound_report && window.RN_M._rn_sound_report()).catch(() => {});
await page.waitForTimeout(300);
// Pull the PCM out in 16-bit pieces (base64 keeps evaluate's payload small).
const meta = await page.evaluate(() => ({ rate: window.__rec.rate, n: window.__rec.chunks.length, startMs: window.__rec.t0 }));
const parts = [];
for (let k = 0; k < meta.n; k += 32) {
  const b64 = await page.evaluate(([a, b]) => {
    const ch = window.__rec.chunks.slice(a, b), len = ch.reduce((s, c) => s + c.length, 0), i16 = new Int16Array(len);
    let o = 0;
    for (const c of ch) for (let j = 0; j < c.length; j++) { const v = Math.max(-1, Math.min(1, c[j])); i16[o++] = v < 0 ? v * 32768 : v * 32767; }
    let s = ''; const u8 = new Uint8Array(i16.buffer);
    for (let j = 0; j < u8.length; j += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(j, j + 0x8000));
    return btoa(s);
  }, [k, k + 32]);
  parts.push(Buffer.from(b64, 'base64'));
}
const pcm = Buffer.concat(parts), rate = meta.rate || 44100;
const h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 4, 28); h.writeUInt16LE(4, 32);
h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
writeFileSync(out, Buffer.concat([h, pcm]));
lines.push(`[rec] ${(pcm.length / 4 / rate).toFixed(2)} s recorded at ${rate} Hz, started ${(meta.startMs / 1000).toFixed(1)} s after navigation`);
writeFileSync(out.replace(/\.wav$/, '') + '.log', lines.join('\n') + '\n');
await ctx.close();
rmSync(profile, { recursive: true, force: true });
console.log(lines.filter(l => /\[rec\]|audio (worklet|running|suspended)|STOP/.test(l)).slice(-6).join('\n'));
