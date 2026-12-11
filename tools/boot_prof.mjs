#!/usr/bin/env node
// Boot CPU profile of the web build: CDP Profiler on the page and every worker from its first instruction (auto-attach
// paused, start, resume), until the menu's 25th camera frame or a timeout. Prints, per thread, self time by function in
// a page-time window [from, to] (s since navigation), so a boot stretch can be pinned on the functions that fill it.
// Usage: node tools/boot_prof.mjs <url> [from=4.6] [to=11.6] [tag=boot] [maxSecs=40]
// Build with RN_PROF=1 python3 tools/recomp/build.py web for function names (f_<guest VA> are lifted functions).
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, from = '4.6', to = '11.6', tag = 'boot', maxSecs = '40'] = process.argv.slice(2);
mkdirSync('build/perf', { recursive: true });
const dir = `build/perf/chrome-${tag}-${process.pid}`;
rmSync(dir, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(dir, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: { width: 1100, height: 980 },
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
let t0 = 0, done = false;
const lines = [], T = () => ((Date.now() - t0) / 1000).toFixed(2);
page.on('console', m => { const s = m.text(); lines.push(`${T()} ${s}`); if (/^cam: frame 25 /.test(s)) done = true; });
const workers = new Map(), pending = new Map();
let mid = 1;
const send = (sessionId, method, params = {}) => new Promise((resolve, reject) => {
  const id = mid++;
  pending.set(id, { resolve, reject });
  cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
});
cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
  const m = JSON.parse(message);
  const p = m.id && pending.get(m.id);
  if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
});
cdp.on('Target.attachedToTarget', async ({ sessionId, targetInfo }) => {
  const w = { url: targetInfo.url, at: (Date.now() - t0) / 1000 };
  workers.set(sessionId, w);
  try {
    await send(sessionId, 'Profiler.enable');
    await send(sessionId, 'Profiler.setSamplingInterval', { interval: 250 });
    await send(sessionId, 'Profiler.start');
    w.wall0 = Date.now();
  } catch (e) { w.err = e.message; }
  send(sessionId, 'Runtime.runIfWaitingForDebugger').catch(() => {});
});
await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
await cdp.send('Profiler.start');
t0 = Date.now();
await page.goto(url);
while (!done && Date.now() - t0 < +maxSecs * 1000) await page.waitForTimeout(250);
const stopAt = (Date.now() - t0) / 1000;
lines.push(`${T()} [boot_prof] stop (menu frame 25 seen: ${done})`);
const profs = [['page', await cdp.send('Profiler.stop').then(r => r.profile)]];
for (const [sid, w] of workers) {
  if (w.err) continue;
  const r = await send(sid, 'Profiler.stop').catch(() => null);
  if (r) profs.push([`w${profs.length}`, r.profile]);
}
writeFileSync(`build/logs/boot_prof_${tag}.log`, lines.join('\n') + '\n');
// The profile's clock (startTime, µs) is monotonic, not wall: anchor each profile's end at stopAt (page time).
const lo = +from, hi = +to, out = [`window ${lo}-${hi} s page time; stop at ${stopAt.toFixed(2)} s`];
for (const [name, p] of profs) {
  writeFileSync(`build/perf/boot_${tag}.${name}.cpuprofile`, JSON.stringify(p));
  const nodes = new Map(p.nodes.map(n => [n.id, n]));
  const endUs = p.endTime;
  const self = new Map();
  let t = p.startTime, total = 0, busy = 0;
  for (let i = 0; i < p.samples.length; i++) {
    t += p.timeDeltas[i];
    const pt = stopAt - (endUs - t) / 1e6;
    if (pt < lo || pt > hi) continue;
    const dt = (p.timeDeltas[i + 1] ?? 0) / 1e3;
    const cf = nodes.get(p.samples[i]).callFrame;
    const k = cf.functionName || `(${cf.url.split('/').pop() || 'native'})`;
    self.set(k, (self.get(k) || 0) + dt);
    total += dt;
    if (!/^\((idle|program|garbage collector)\)$/.test(k)) busy += dt;
  }
  if (total < 50) continue;
  out.push(`--- ${name}: ${total.toFixed(0)} ms sampled, ${busy.toFixed(0)} ms busy`);
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25))
    out.push(`${v.toFixed(0).padStart(7)} ms ${(100 * v / total).toFixed(1).padStart(5)}%  ${k}`);
}
writeFileSync(`build/perf/boot_${tag}.txt`, out.join('\n') + '\n');
console.log(out.join('\n'));
await ctx.close();
rmSync(dir, { recursive: true, force: true });
