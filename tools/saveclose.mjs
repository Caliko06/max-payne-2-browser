// Does a quicksave (F5) made right before the tab closes survive? Headless headless Chrome, one fresh profile per trial.
// Usage: node tools/saveclose.mjs <base url, no query> <delay ms> <page|ctx|kill> [level]     (e.g. http://127.0.0.1:5421 200 kill)
//   boots <level> (default 03_First_Hospital) to player control, presses F5, closes the page after <delay> ms
//   (page = page.close(), ctx = graceful browser close, kill = SIGKILL of the profile's chrome, like a crash/hard close),
//   reopens the same profile at the plain page and reads OPFS save/ and the "[saves] OPFS:" boot line the game reads.
// PASS = a new savegameNNN.mp2s of the size the game wrote (bytes read from the writer: SAVE_BYTES, 706279 in L03) and no .mp-tmp.
// Exit 1 on FAIL. SKIP_FLUSH=1 mutates the page (MPSaves.save never reaches the worker) to prove the check can fail.
import { createRequire } from 'node:module';
import { rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [base, delayS = '200', how = 'page', level = '03_First_Hospital'] = process.argv.slice(2);
const delay = +delayS, profile = `build/chrome-saveclose-${how}-${delay}-${process.pid}`;
rmSync(profile, { recursive: true, force: true }); mkdirSync(profile, { recursive: true });
const launch = () => chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: { width: 1100, height: 980 },
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'] });
const wait = ms => new Promise(r => setTimeout(r, ms));
const listOpfs = page => page.evaluate(async () => {
  const out = [];
  const walk = async (d, pre) => { for await (const [k, h] of d.entries()) { if (h.kind === 'directory') await walk(h, pre + k + '/'); else out.push(pre + k + ' ' + (await h.getFile()).size); } };
  await walk(await navigator.storage.getDirectory(), ''); return out.filter(x => x.startsWith('save/')).sort();
});
// ---- session 1
let ctx = await launch(), page = ctx.pages()[0] || await ctx.newPage();
const log1 = []; let tPut = 0, tF5 = 0;
page.on('console', m => { const t = m.text(); log1.push(t); if (!tPut && tF5 && /^\[saves\] put .*mp2s \d/.test(t)) tPut = Date.now() - tF5; });
const state = () => page.evaluate(() => {
  const M = window.RN_M; if (!M || !M._rn_telem_addr) return null;
  const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0; if (!g || M.HEAPU8[(g + 0x400000) >>> 0] !== 0x4d) return null;
  const dv = new DataView(M.HEAPU8.buffer), u32 = va => dv.getUint32((g + va) >>> 0, true), ms = u32(0x00556738 + 0xa8);
  const a = ms && u32(ms + 0x19); if (!a) return null; const vt = u32(a);
  if (vt === 0x004eea24) return { mode: 'novel', next: u32(ms + 0x1d) };
  if (vt === 0x004ed024) { const cam = u32(a + 0xaa); return { mode: 'game', next: u32(ms + 0x1d), pend: M.HEAPU8[(g + a + 0xe8) >>> 0],
    cut: (cam && u32(cam + 0x61) !== 0 && u32(cam + 0x61) !== 4) || M.HEAPU8[(g + 0x121a7aa0) >>> 0] || M.HEAPU8[(g + a + 0x1344) >>> 0], free: M.HEAPU8[(g + a + 0x124c) >>> 0] }; }
  return { mode: 'other' };
}).catch(() => null);
await page.goto(`${base}/?level=${level}`);
let freeSince = 0, ok = false;
for (const end = Date.now() + 240000; Date.now() < end;) {
  const st = await state();
  if (st?.mode === 'novel') { await page.keyboard.press('Escape', { delay: 120 }); await wait(700); freeSince = 0; continue; }
  if (st?.mode === 'game' && st.cut) { await page.keyboard.press('Space', { delay: 120 }); await wait(1200); freeSince = 0; continue; }
  if (st?.mode === 'game' && !st.next && !st.pend) { freeSince ||= Date.now(); if (Date.now() - freeSince > 2000) { ok = true; break; } } else freeSince = 0;
  await wait(300);
}
if (!ok) { console.log('FAIL: never reached control'); await ctx.close(); process.exit(1); }
if (process.env.SKIP_FLUSH) await page.evaluate(() => { MPSaves.save = () => Promise.resolve(); });
const before = await listOpfs(page);
log1.length = 0;
const mainPid = how === 'kill' ? +execSync(`pgrep -f -- "--user-data-dir=${join(process.cwd(), profile)}" | while read p; do ps -o pid=,command= -p $p | grep -v -- "--type=" | awk '{print $1}'; done | head -1`).toString().trim() : 0;
await page.keyboard.press('F5', { delay: 120 });
tF5 = Date.now();
await wait(delay);
const saw = log1.filter(s => /\[saves\]|save/i.test(s)).slice(0, 6);
if (how === 'kill') process.kill(mainPid, 'SIGKILL');
else if (how === 'page') await page.close({ runBeforeUnload: false });
else await ctx.close();
console.log(`F5 -> first [saves] put at ${tPut || 'never'} ms; close ${how} after ${Date.now() - tF5} ms; page lines: ${JSON.stringify(saw)}`);
if (how !== 'kill') await ctx.close().catch(() => {});
await wait(1500);
// ---- session 2: a fresh page on the same profile
ctx = await launch(); page = ctx.pages()[0] || await ctx.newPage();
const log2 = []; page.on('console', m => log2.push(m.text()));
await page.goto(`${base}/`);
for (const end = Date.now() + 90000; Date.now() < end && !log2.some(s => /^\[saves\] (OPFS|server)/.test(s));) await wait(250);
const after = await listOpfs(page), boot = log2.find(s => /^\[saves\] OPFS/.test(s)) || '(no [saves] OPFS line)';
await ctx.close(); rmSync(profile, { recursive: true, force: true });
const saves = after.filter(x => /\.mp2s /.test(x)), tmp = after.filter(x => /mp-tmp/.test(x));
const fresh = saves.filter(x => !before.includes(x));
console.log('before:', before.join('; ')); console.log('after: ', after.join('; ')); console.log('game boot line:', boot);
const pass = fresh.length > 0 && !tmp.length && fresh.every(x => +x.split(' ').pop() > 600000);
console.log(`${pass ? 'PASS' : 'FAIL'} ${how} ${delay} ms: new saves ${JSON.stringify(fresh)} tmp ${JSON.stringify(tmp)}`);
process.exit(pass ? 0 : 1);
