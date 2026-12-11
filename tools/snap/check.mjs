// tools/snap: web/check.mjs ending on CHECK_UNTIL=<regex> (default frame landmark 100). Headless check of the MP2 web build in Chrome for Testing
// (`CHROME_PATH`, else Playwright's own), Playwright from this repo's node_modules. Console -> build/snap/web_console_${tag}.log, canvas -> build/snap/web_<tag>.png.
// Usage: node web/check.mjs [url] [seconds] [tag]   (default http://127.0.0.1:5281/ 240 menu). Ends early once
// "d3d8 Present 100" and "landmark 004028a0 call 100" are both in the console.
import { createRequire } from 'node:module';
import { writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, secs = "60", tag = "snap"] = process.argv.slice(2);
const profile = `build/snap/chrome-${process.pid}`;   // one per run: two runs never share (or delete) a profile
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'],
  viewport: { width: 1100, height: 980 },
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [], t0 = Date.now();
let done = false;
const note = s => { lines.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${s}`); };
page.on('console', m => {
  const s = m.text();
  note(s);
  if (new RegExp(process.env.CHECK_UNTIL || "landmark 004028a0 call 100\\b").test(s)) done = true;
  if (/^STOP|Aborted\(|RuntimeError/.test(s)) { note('[check] stop line seen'); done = true; }
});
page.on('pageerror', e => note('pageerror: ' + e.message));
page.on('crash', () => { note('[check] page crashed'); done = true; });
await page.goto(url);
const end = Date.now() + +secs * 1000;
while (!done && Date.now() < end) await page.waitForTimeout(1000);
if (done) await page.waitForTimeout(1500);       // a few more presented frames on screen
// The sound ring (host/dsound.c ring_hdr): frames mixed, frames the worklet took, silence it played, peak level.
const ring = await page.evaluate(() => { const M = window.RN_M, h = M._rn_audio_ring() >>> 2; return { mixed: M.HEAPU32[h], taken: M.HEAPU32[h + 1], silence: M.HEAPU32[h + 4], peak: M.HEAPU32[h + 6] }; }).catch(e => ({ err: e.message }));
note('[check] audio ring ' + JSON.stringify(ring));
// CHECK_KEYS="Down,Enter:20000": keys pressed in order once the menu is up (optional :ms wait after each), then more frames.
let nk = 0;
for (const k of (process.env.CHECK_KEYS || '').split(',').filter(Boolean)) {
  const [key, ms = '1500'] = k.split(':');
  await page.keyboard.press(key === 'Down' ? 'ArrowDown' : key === 'Up' ? 'ArrowUp' : key, { delay: 120 }).catch(e => note('[check] key ' + e.message));
  note('[check] key ' + key);
  await page.waitForTimeout(+ms);
  await page.locator('#screen').screenshot({ path: `build/snap/web_${tag}_k${++nk}.png` }).catch(() => {});
}
const shot = `build/snap/web_${tag}.png`;
await page.locator('#screen').screenshot({ path: shot }).catch(e => note('[check] screenshot failed: ' + e.message));
const nav = await page.evaluate(() => ({ gpu: !!navigator.gpu, gpu_js: !!navigator.gpu_js, coi: crossOriginIsolated })).catch(() => ({}));
note(`[check] ${JSON.stringify(nav)} done=${done} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
writeFileSync(`build/snap/web_console_${tag}.log`, lines.join('\n') + '\n');
await ctx.close();
rmSync(profile, { recursive: true, force: true });
const dll = lines.filter(l => /DllMain \S+ -> TRUE/.test(l)).length;
const lm = lines.filter(l => /landmark 004028a0/.test(l)).pop() || '';
const pr = lines.filter(l => /d3d8 Present \d+/.test(l)).pop() || '';
console.log(`DllMain TRUE lines: ${dll}\nframe: ${lm}\npresent: ${pr}\nshot: ${shot}\nconsole: build/snap/web_console_${tag}.log (${lines.length} lines)`);
