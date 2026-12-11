// Headless audio probe for the MP2 web build: boots a level, reaches control (skips the graphic novel and cutscene),
// then runs a step list and records what the page actually sends to the speakers (web/rec_tap.mjs). Steps run through
// window.rnScript (host/cheats.c CMD_LINE, the same path the developer console takes), so a sound can be asked for by
// its own name. Console -> build/logs/audio_probe_<tag>.log; recording -> build/audio/<tag>.wav (+ .marks.json).
// Usage: STEPS=<steps.json> node tools/audio_probe.mjs <url> <seconds> <tag>
// Steps: {"wait": ms} {"script": "line"} {"key": "Escape"} {"hold": {"key": "w", "ms": 800}} {"mark": "name"} {"shot": "name"}
// NOVEL=0/CUT=0 skip the skips; the level's own opening plays and the steps start after it.
import { createRequire } from 'node:module';
import { writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as rec from '../web/rec_tap.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, secs = '120', tag = 'probe'] = process.argv.slice(2);
const steps = process.env.STEPS ? JSON.parse(readFileSync(process.env.STEPS, 'utf8')) : [];
const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
mkdirSync('build/audio', { recursive: true }); mkdirSync('build/logs', { recursive: true }); mkdirSync('build/shots', { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 980 } });
const page = ctx.pages()[0] || await ctx.newPage();
await rec.tap(page);
const lines = [], t0 = Date.now(), T = () => ((Date.now() - t0) / 1000).toFixed(1);
const note = s => lines.push(`${T()} ${s}`);
page.on('console', m => note(m.text()));
page.on('pageerror', e => note('pageerror: ' + e.message));
const save = () => writeFileSync(`build/logs/audio_probe_${tag}.log`, lines.join('\n') + '\n');
const marks = [];
const mark = async what => { const t = await rec.now(page); marks.push([what, +t.toFixed(3)]); note(`[probe] mark ${what} rec ${t.toFixed(3)}`); };
const wait = ms => page.waitForTimeout(ms);
let n = 0;
const shot = async what => {
  const p = `build/shots/probe_${tag}_${String(++n).padStart(2, '0')}_${what}.png`;
  await page.locator('#screen').screenshot({ path: p }).catch(e => note('[probe] shot failed ' + e.message));
  note(`[probe] shot ${p}`);
};
const readState = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  if (!gmem) return null;
  const H = M.HEAPU8;
  const u8 = va => H[(gmem + va) >>> 0];
  const u32 = va => { const p = (gmem + va) >>> 0; return (H[p] | (H[p + 1] << 8) | (H[p + 2] << 16) | (H[p + 3] << 24)) >>> 0; };
  const ms = u32(0x00556738 + 0xa8);
  if (!ms) return { mode: 'boot' };
  const active = u32(ms + 0x19), next = u32(ms + 0x1d);
  if (!active) return { mode: 'none', next };
  const vt = u32(active);
  if (vt === 0x004eea24) return { mode: 'novel', next, autoplay: u8(active + 0x130) };
  if (vt === 0x004ed024) {
    const cam = u32(active + 0xaa);
    return { mode: 'game', next, camState: cam ? u32(cam + 0x61) : 0, camPath: u8(0x121a7aa0), skipping: u8(active + 0x1344), skipBlock: new DataView(H.buffer, (gmem + active + 0x134c) >>> 0, 4).getFloat32(0, true) };
  }
  if (vt === 0x004e9c34) return { mode: 'menu', next };
  return { mode: '0x' + vt.toString(16), next };
}).catch(() => null);
const ready = () => page.evaluate(() => typeof window.rnScript === 'function' && !!window.RN_M).catch(() => false);
await page.goto(url);
for (let k = 0; k < 120; k++) { if (await ready()) break; await wait(250); }
note(`[probe] bridge ${await ready() ? 'up' : 'NOT up'} at ${T()} s`);
const box = await page.locator('#screen').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy); await page.mouse.click(cx, cy); await wait(400);
// The level is up at the host's "level load: done" (host/d3d8.c reads the game's own pending-load field), never on a timer:
// before it, the mode can read as a stale game and the level's sound databases do not exist yet.
const MENU = process.env.MENU === '1';
const ALLOW_NOVEL = process.env.NOVEL !== '0', ALLOW_CUT = process.env.CUT !== '0';
const end = Date.now() + +secs * 1000;
if (MENU) {
  for (let k = 0; k < 240; k++) { const st = await readState(); if (st && st.mode === 'menu') break; await wait(250); }
  note(`[probe] menu up at ${T()} s`);
} else {
const loadDeadline = Date.now() + 90000;
while (Date.now() < loadDeadline && !lines.some(l => /^[0-9.]+ level load: done/.test(l))) await wait(250);
note(`[probe] level load ${lines.some(l => /level load: done/.test(l)) ? 'done' : 'NOT seen'} at ${T()} s`);
// Reach control: skip the novel (Escape twice) and any opening cutscene (Space once skippable), like web/play.mjs.
let freeSince = 0, lastSpace = 0;
for (let k = 0; k < 400 && Date.now() < end; k++) {
  const st = await readState();
  if (!st) { await wait(500); continue; }
  if (st.mode === 'novel' && ALLOW_NOVEL) {
    await page.keyboard.press('Escape', { delay: 100 }); await wait(250);
    const st2 = await readState();
    if (st2 && st2.mode === 'novel') { await page.keyboard.press('Escape', { delay: 100 }); await wait(250); }
    note('[probe] novel skip ' + JSON.stringify(st2));
    continue;
  }
  if (st.mode === 'game' && st.next) { await wait(300); continue; }
  const inCut = st.mode === 'game' && (st.camPath || (st.camState !== 0 && st.camState !== 4) || st.skipping);
  if (inCut && ALLOW_CUT) {
    freeSince = 0;
    if (!st.skipping && st.skipBlock > 0.05) await page.evaluate(() => {
      const M = window.RN_M, H = M.HEAPU8, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
      const u32 = va => new DataView(H.buffer, (gmem + va) >>> 0, 4).getUint32(0, true);
      const ms = u32(0x00556738 + 0xa8), active = ms && u32(ms + 0x19);
      if (active) new DataView(H.buffer, (gmem + active + 0x134c) >>> 0, 4).setFloat32(0, 0, true);
    }).catch(() => {});
    if (Date.now() - lastSpace > 1200) { lastSpace = Date.now(); await page.keyboard.press('Space', { delay: 100 }); note('[probe] cutscene Space ' + JSON.stringify(st)); }
    await wait(300);
    continue;
  }
  if (st.mode === 'game' && !st.next && !st.camPath && (st.camState === 0 || st.camState === 4)) {
    if (!freeSince) freeSince = Date.now();
    if (Date.now() - freeSince >= 1500) { note('[probe] control ' + JSON.stringify(st)); break; }
    await wait(200);
    continue;
  }
  if (!ALLOW_NOVEL && st.mode === 'novel') { note('[probe] waiting the novel out'); await wait(1000); continue; }
  freeSince = 0; await wait(300);
}
}
save();
// Run the steps.
for (const s of steps) {
  if (Date.now() > end) break;
  if (s.wait) await wait(s.wait);
  if (s.script) {
    const ok = await page.evaluate(t => window.rnScript ? window.rnScript(t) : false, s.script).catch(e => 'err ' + e.message);
    note(`[probe] script ${ok} ${s.script}`);
  }
  if (s.key) { await page.keyboard.press(s.key, { delay: 100 }); note(`[probe] key ${s.key}`); }
  if (s.mousemove) await page.evaluate(d => { const M = window.RN_M, b = M._rn_input_ring() >>> 2; Atomics.add(M.HEAP32, b + 2, d[0]); Atomics.add(M.HEAP32, b + 3, d[1]); }, s.mousemove);
  if (s.click) { await page.mouse.down({ button: s.click }); await wait(120); await page.mouse.up({ button: s.click }); note(`[probe] click ${s.click}`); }
  if (s.hold) { await page.keyboard.down(s.hold.key); await wait(s.hold.ms); await page.keyboard.up(s.hold.key); note(`[probe] hold ${s.hold.key} ${s.hold.ms}`); }
  if (s.mark) await mark(s.mark);
  if (s.shot) await shot(s.shot);
}
await wait(400);
await page.evaluate(() => window.RN_M && window.RN_M._rn_sound_report && window.RN_M._rn_sound_report()).catch(() => {});
await wait(300);
const r = await rec.dump(page, `build/audio/${tag}.wav`);
writeFileSync(`build/audio/${tag}.marks.json`, JSON.stringify(marks));
note(`[rec] build/audio/${tag}.wav ${r.seconds.toFixed(2)} s at ${r.rate} Hz, ${marks.length} marks`);
save();
console.log(`probe ${tag}: ${r.seconds.toFixed(2)} s, ${marks.length} marks, log build/logs/audio_probe_${tag}.log`);
await ctx.close(); await browser.close();
