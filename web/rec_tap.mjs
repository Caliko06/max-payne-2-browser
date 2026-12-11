// In-page recording of what the page sends to the speakers (Chrome runs with --mute-audio, so the tap is the only ear):
// every node connected to ctx.destination is also fed to a recorder AudioWorklet (after web/audio.js's 0.67 output gain).
// tap(page) before goto; now(page) = seconds of audio recorded so far (the context clock, for event marks);
// dump(page, out) writes out.wav (16-bit stereo) and returns { seconds, rate }.
// Console lines that name a sound (dsound voice/Play/Stop/SetFrequency) are stamped with the same clock in window.__rec.cl.
import { writeFileSync } from 'node:fs';

export async function tap(page) {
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
    const R = window.__rec = { chunks: [], rate: 0, t0: 0, ctx: null, ct0: 0, cl: [] };
    R.now = () => R.ctx ? R.ctx.currentTime - R.ct0 : -1;
    const log = console.log;
    console.log = function (s, ...a) {
      if (R.ctx && typeof s === 'string' && /dsound(:| cue| voice| channels)/.test(s)) R.cl.push([+R.now().toFixed(3), s]);
      return log.call(this, s, ...a);
    };
    const orig = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (dst, ...a) {
      const r = orig.call(this, dst, ...a);
      if (dst instanceof AudioDestinationNode && !this.__tapped) {
        this.__tapped = true;
        const c = this.context, src = this;
        c.audioWorklet.addModule(URL.createObjectURL(new Blob([REC], { type: 'text/javascript' }))).then(() => {
          const rec = new AudioWorkletNode(c, 'mp-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
          const mute = c.createGain(); mute.gain.value = 0;              // keeps the recorder pulled by the graph, adds nothing
          orig.call(src, rec); orig.call(rec, mute); orig.call(mute, c.destination);
          R.rate = c.sampleRate; R.t0 = performance.now(); R.ctx = c; R.ct0 = c.currentTime;
          rec.port.onmessage = e => R.chunks.push(e.data);
          console.log(`[rec] recording the output at ${c.sampleRate} Hz`);
        });
      }
      return r;
    };
  });
}

export const now = page => page.evaluate(() => window.__rec ? window.__rec.now() : -1).catch(() => -1);

export async function dump(page, out) {
  const meta = await page.evaluate(() => ({ rate: window.__rec.rate, n: window.__rec.chunks.length }));
  const parts = [];
  for (let k = 0; k < meta.n; k += 32) {                 // 16-bit pieces in base64 keep evaluate's payload small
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
  const cl = await page.evaluate(() => window.__rec.cl);
  writeFileSync(out.replace(/\.wav$/, '') + '.sounds.txt', cl.map(([t, s]) => `${t.toFixed(3)} ${s}`).join('\n') + '\n');
  return { seconds: pcm.length / 4 / rate, rate };
}
