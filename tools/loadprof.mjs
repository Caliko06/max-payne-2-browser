#!/usr/bin/env node
// CPU profile of a level load in the web build: CDP sampling profiler on the page and every Emscripten worker, from the
// RN_JUMP gm_init line until the guest's active mode is the graphic novel or the game (web/play.mjs readState).
// Usage: node tools/loadprof.mjs <url with ?level=...> [tag=load] [timeoutSecs=180]
// Out: build/perf/load_<tag>.txt (timeline + top self time per thread and in all), build/perf/load_<tag>.<thread>.cpuprofile
// Build with `RN_PROF=1 python3 tools/recomp/build.py web` so wasm frames keep their names (f_<guest VA> = lifted code).
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, tag = 'load', timeoutS = '180'] = process.argv.slice(2);
mkdirSync('build/perf', { recursive: true });
const profile = `build/perf/chrome-load-${process.pid}`;
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: { width: 1100, height: 980 },
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const workers = new Map(), pending = new Map();
let msgId = 1;
const toWorker = (sessionId, method, params = {}) => new Promise((resolve, reject) => {
  const id = msgId++;
  pending.set(id, { resolve, reject });
  setTimeout(() => pending.delete(id) && reject(new Error('timeout ' + method)), 30000);
  cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
});
cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
  const m = JSON.parse(message), p = pending.get(m.id);
  if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
});
cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
  if (/worker/.test(targetInfo.type)) workers.set(sessionId, targetInfo.url);
});
await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });

const t0 = Date.now(), T = () => (Date.now() - t0) / 1000;
const tl = [];
let jumpAt = 0, lastReadAt = 0, saveAt = 0, doneAt = 0, stop = false;
page.on('console', m => {
  const s = m.text();
  if (/^RN_JUMP: sent 'maxpayne_gamemode/.test(s) && !jumpAt) { jumpAt = T(); tl.push(`${jumpAt.toFixed(2)} jump`); }
  if (/files: level read/.test(s)) lastReadAt = T();
  if (/^\[saves\] put .*savegame\d+\.mp2s \d+ bytes/.test(s) && !saveAt) { saveAt = T(); tl.push(`${saveAt.toFixed(2)} autosave`); }
  if (/^level load: /.test(s)) { tl.push(`${T().toFixed(2)} ${s}`); if (/done/.test(s)) doneAt = T(); }
  if (/^STOP|Aborted\(|RuntimeError/.test(s)) { tl.push(`${T().toFixed(2)} ${s}`); stop = true; }
});
const mode = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, H = M.HEAPU8;
  if (!g || H[(g + 0x400000) >>> 0] !== 0x4d) return null;
  const u32 = va => { const p = (g + va) >>> 0; return (H[p] | (H[p + 1] << 8) | (H[p + 2] << 16) | (H[p + 3] << 24)) >>> 0; };
  const ms = u32(0x00556738 + 0xa8), act = ms && u32(ms + 0x19), vt = act && u32(act);
  return vt === 0x004eea24 ? 'novel' : vt === 0x004ed024 ? 'game' : vt === 0x004e9c34 ? 'menu' : 'other';
}).catch(() => null);

await page.goto(url);
const end = Date.now() + +timeoutS * 1000;
while (!jumpAt && !stop && Date.now() < end) await page.waitForTimeout(50);
const profs = [['page', null], ...[...workers].map(([sid, u], i) => [`w${i}`, sid])];
const send = (sid, m, p) => sid ? toWorker(sid, m, p) : cdp.send(m, p);
const live = [];
for (const [name, sid] of profs) {
  try { await send(sid, 'Profiler.enable'); await send(sid, 'Profiler.setSamplingInterval', { interval: 1000 }); await send(sid, 'Profiler.start'); live.push([name, sid]); } catch {}
}
tl.push(`${T().toFixed(2)} profiling ${live.length} threads`);
// The level is up at host/d3d8.c's "level load: done" line (the first Present after the game mode's load call), or, in a
// build without it, at the page's autosave upload or the graphic novel mode.
while (!stop && !doneAt && !saveAt && Date.now() < end) {
  if (await mode() === 'novel') { tl.push(`${T().toFixed(2)} mode novel`); break; }
  await page.waitForTimeout(100);
}
tl.push(`${lastReadAt.toFixed(2)} last level read`);
const all = new Map(), out = [];
for (const [name, sid] of live) {
  let r; try { r = await send(sid, 'Profiler.stop'); } catch (e) { out.push(`${name}: ${e.message}`); continue; }
  const p = r.profile;
  writeFileSync(`build/perf/load_${tag}.${name}.cpuprofile`, JSON.stringify(p));
  const byId = new Map(p.nodes.map(n => [n.id, n])), self = new Map();
  let total = 0;
  p.samples.forEach((id, i) => {
    const n = byId.get(id), dt = (p.timeDeltas[i] || 0) / 1000, fn = n.callFrame.functionName || `(${n.callFrame.url.split('/').pop()})`;
    // Waits (futex, Atomics.wait) are blocked time, not CPU: counted apart, like (idle).
    if (/^\((idle|program|garbage collector)\)$|futex_wait|^emscripten_futex_wait|Atomics/.test(fn)) { self.set('(idle)', (self.get('(idle)') || 0) + dt); return; }
    total += dt; self.set(fn, (self.get(fn) || 0) + dt);
    if (fn !== '(idle)') all.set(fn, (all.get(fn) || 0) + dt);
  });
  if (total < 50) continue;
  out.push(`== ${name} busy ${total.toFixed(0)} ms (idle ${(self.get('(idle)') || 0).toFixed(0)} ms)`);
  for (const [fn, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) out.push(`${ms.toFixed(0).padStart(7)} ms ${(100 * ms / total).toFixed(1).padStart(5)}%  ${fn}`);
}
const sum = [...all.values()].reduce((a, b) => a + b, 0);
out.push(`== all threads busy ${sum.toFixed(0)} ms`);
for (const [fn, ms] of [...all].sort((a, b) => b[1] - a[1]).slice(0, 40)) out.push(`${ms.toFixed(0).padStart(7)} ms ${(100 * ms / sum).toFixed(1).padStart(5)}%  ${fn}`);
const txt = [`url ${url}`, ...tl, ...out].join('\n') + '\n';
writeFileSync(`build/perf/load_${tag}.txt`, txt);
console.log(txt);
await ctx.close();
rmSync(profile, { recursive: true, force: true });
