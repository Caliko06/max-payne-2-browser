// Browser audio: an AudioWorklet plays the PCM ring that host/dsound.c's mixer thread fills in the shared heap.
// Ring header (u32 words, host/dsound.c ring_hdr): [0] frames written (mixer), [1] frames taken (here),
// [2] ring address (bytes), [3] ring size in stereo float frames, [4] frames of silence played (underruns),
// [5] resyncs, [6] peak level (0..32767) since web/telemetry.js last cleared it, [7] samples the mixer saturated at full scale (written by host/dsound.c emit, never cleared), [8] frames a resync skipped (audio dropped here), [9] frames the mixer overwrote before this page took them (written by emit). The mixer keeps ~2048 frames (46 ms) ahead of the wall clock; the worklet keeps its own fill
// between LOW and HIGH frames and jumps to the target when it drifts out (audio clock vs wall clock).
'use strict';
const WORKLET = `
class RingPlayer extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const { sab, hdr, ring, size, target, high, ratio } = o.processorOptions;
    this.ratio = ratio || 1; this.frac = 0;       // mixer frames per output frame (44100 / device rate)
    this.h = new Uint32Array(sab, hdr, 12);
    this.r = new Float32Array(sab, ring, 2 * size);
    this.size = size; this.target = target; this.high = high; this.synced = false; this.quiet = 0; this.ramp = 1;
  }
  process(_, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const L = out[0], R = out[1] || null, n = L.length, h = this.h;
    const w = Atomics.load(h, 0);
    let t = Atomics.load(h, 1);
    if (!w) { L.fill(0); if (R) R.fill(0); return true; }          // the game has not opened DirectSound yet
    let fill = w - t;
    if (!this.synced || fill > this.high || fill < -this.size) {          // first block, or the clocks drifted apart
      if (this.synced) { Atomics.add(h, 5, 1); if (fill > this.high) Atomics.add(h, 8, fill - this.target); }
      t = Math.max(0, w - this.target); this.frac = 0; fill = this.target; this.synced = true;
      this.ramp = 0;                                          // 3 ms fade: the jump is a step, not a click
    }
    let peak = 0, sil = 0;
    // Dynamic Rate Control (RetroArch/Dolphin technique): nudge resampling ratio by at most +-0.4% (<7 cents, inaudible)
    // whenever fill drifts >256 frames from target, preventing CoreAudio/monotonic clock skew from ever causing resync skips.
    let effRatio = this.ratio;
    const err = fill - this.target;
    if (err > 256 || err < -256) {
      const nudge = Math.max(-0.004, Math.min(0.004, err * 1.5e-5));
      effRatio = this.ratio * (1 + nudge);
    }
    for (let k = 0; k < n; k++, t++) {
      let lv, rv;
      if (effRatio !== 1 && t + 1 < w) {           // device rate != 44100 or DRC active: linear interpolation between t and t+1
        const i = 2 * (t % this.size), j = 2 * ((t + 1) % this.size), f = this.frac;
        lv = this.r[i] + (this.r[j] - this.r[i]) * f; rv = this.r[i + 1] + (this.r[j + 1] - this.r[i + 1]) * f;
        const a = f + effRatio, s = Math.floor(a); this.frac = a - s; t += s - 1;   // loop adds the last 1
      } else if (t < w) {
        const i = 2 * (t % this.size); lv = this.r[i]; rv = this.r[i + 1];
      } else {
        L[k] = 0; if (R) R[k] = 0; sil++; t = w - 1; continue;    // underrun: silence, wait for the mixer
      }
      if (this.ramp < 1) { this.ramp = Math.min(1, this.ramp + 1 / 128); lv *= this.ramp; rv *= this.ramp; }
      if (R) { L[k] = lv; R[k] = rv; } else { L[k] = 0.5 * (lv + rv); }
      const m = Math.max(Math.abs(lv), Math.abs(rv)) * 32767 | 0;
      if (m > peak) peak = m;
    }
    if (sil) Atomics.add(h, 4, sil);
    Atomics.store(h, 1, t);
    if (peak > Atomics.load(h, 6)) Atomics.store(h, 6, peak);
    return true;
  }
}
registerProcessor('mp-ring', RingPlayer);
`;

// No sound is never a stop: a browser without AudioWorklet, a refused worklet module or a context the browser will not make
// resolves null with one log line, and the game plays on mute (web/index.html).
async function startAudio(M, log) {
  const say = log || (() => {});
  const hdr = M._rn_audio_ring() >>> 0;                          // byte address of the header
  const H = new Uint32Array(M.HEAPU8.buffer, hdr, 12);
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx || typeof AudioWorkletNode === 'undefined') { say('audio off: no AudioWorklet in this browser'); return null; }
  // 44100 is a request: iOS Safari and Bluetooth outputs may keep 48000, the worklet resamples by ratio. A browser that
  // refuses the rate (NotSupportedError) gets the device's own.
  let ctx;
  try { ctx = new Ctx({ sampleRate: 44100, latencyHint: 'interactive' }); }
  catch (e) { say(`audio context at 44100 Hz refused (${e.name}), using the device rate`); try { ctx = new Ctx({ latencyHint: 'interactive' }); } catch (e2) { say(`audio off: ${e2.name}: ${e2.message}`); return null; } }
  if (!ctx.audioWorklet) { say('audio off: no audioWorklet (not a secure context?)'); ctx.close().catch(() => {}); return null; }
  // blob: worked in the maintainer's Safari 26.3 session (out/safari_1104); a data: URL is the fallback if a browser refuses it.
  const blobUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  let node;
  try {
    try { await ctx.audioWorklet.addModule(blobUrl); }
    catch (e) { say(`audio worklet blob: failed (${e.name}: ${e.message}), trying data:`); await ctx.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(WORKLET)); }
    const target = window.MP_DEVICE === 'desktop' ? 1024 : 1536;   // 23 ms desktop, 35 ms mobile jitter margin
    node = new AudioWorkletNode(ctx, 'mp-ring', {
      numberOfInputs: 0, outputChannelCount: [2],
      processorOptions: { sab: M.HEAPU8.buffer, hdr, ring: H[2], size: H[3], target, high: 6144, ratio: 44100 / ctx.sampleRate },
    });
    // maintainer 2026-12-05: the game sounded too loud at times. The whole mix plays 33% lower through one output gain; the game's
    // own volume settings still work on top of it.
    // host/dsound.c emit() saturates the ring at 1 / 0.67 (its OUT_GAIN), so this gain also is the mix's headroom.
    const out = ctx.createGain(); out.gain.value = 0.67;
    node.connect(out); out.connect(ctx.destination);
  } catch (e) { say(`audio off: worklet refused (${e.name}: ${e.message})`); ctx.close().catch(() => {}); return null; }
  finally { URL.revokeObjectURL(blobUrl); }
  say(`audio worklet up, context ${ctx.state} at ${ctx.sampleRate} Hz, ring ${H[3]} frames`);
  // Chrome starts a context suspended until a gesture; the first click or key on the page resumes it.
  // Safari and Chrome keep Web Audio silent until a click or key (the first menu is mute otherwise, 4.7 s lost in the maintainer's
  // Safari session): a small banner says so and goes away when the context runs. It never blocks the boot (headless gates).
  let note = null;
  const banner = on => {
    if (on && !note && document.body) {
      note = document.createElement('div'); note.textContent = window.MP_DEVICE === 'desktop' ? 'Click or press a key for sound' : 'Tap for sound';
      note.className = 'mp-notice'; note.setAttribute('role', 'status');
      document.body.appendChild(note);
    } else if (!on && note) { note.remove(); note = null; }
  };
  let armed = false;
  const UNLOCK = ['pointerdown', 'keydown', 'touchend'];
  const arm = on => {
    if (on === armed) return;
    armed = on;
    for (const ev of UNLOCK) (on ? addEventListener : removeEventListener)(ev, resume, true);
  };
  let statsTimer = 0;
  const syncState = () => {
    if (ctx.state === 'closed') { banner(false); arm(false); clearInterval(statsTimer); statsTimer = 0; return; }
    const need = ctx.state !== 'running';
    banner(need); arm(need);
  };
  const resume = () => {
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    ctx.resume().then(() => { say(`audio ${ctx.state} ${ctx.sampleRate} Hz`); syncState(); }).catch(() => {});
  };
  ctx.onstatechange = syncState;
  syncState();
  resume();
  let ticks = 0, lastBad = 0;
  statsTimer = setInterval(() => {                                            // the first minute every 5 s, then only when it got worse
    if (ctx.state === 'closed') { clearInterval(statsTimer); statsTimer = 0; return; }
    const sil = Atomics.load(H, 4), res = Atomics.load(H, 5), ov = Atomics.load(H, 9);
    const bad = sil + res + ov;
    if (ticks++ < 12 || bad !== lastBad) say(`audio ${ctx.state}: mixed ${Atomics.load(H, 0)} played ${Atomics.load(H, 1)} frames, silence ${sil}, resyncs ${res} (skipped ${Atomics.load(H, 8)}), overwritten ${ov}, peak ${Atomics.load(H, 6)}/32767, clipped ${Atomics.load(H, 7)}`);
    lastBad = bad;
  }, 5000);
  return { ctx, node };
}
window.startAudio = startAudio;
