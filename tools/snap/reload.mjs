// The page's own boot snapshot (web/index.html, docs/snapshot.md), end to end in one persistent headless profile:
// load 1 boots, reaches the menu and stores the snapshot in OPFS ("[snap] stored"); load 2 (a reload) must restore it
// ("snap: first restored frame") and put a frame on screen, with 0 STOP / RuntimeError / pageerror over both loads.
// Usage: node tools/snap/reload.mjs <url> [tag]     PROFILE=<dir> keeps that profile (else a fresh one, removed).
// Prints the page times (seconds since navigation) to the menu on each load; console -> build/snap/reload_<tag>.log,
// the restored menu -> build/snap/reload_<tag>.png. Exit 1 on any failure. Chrome for Testing via Chrome for Testing (`CHROME_PATH`, else Playwright's own).
import { createRequire } from 'node:module';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gateStop } from '../../web/gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, tag = 'snap'] = process.argv.slice(2);
mkdirSync('build/snap', { recursive: true });
const profile = process.env.PROFILE || `build/snap/chrome-reload-${process.pid}`;
if (!process.env.PROFILE) rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'],
  viewport: { width: 1100, height: 980 },
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [];
let t0 = 0, load = 0, errors = 0, seen = {};
page.on('console', m => {
  const s = m.text(), t = (Date.now() - t0) / 1000;
  lines.push(`${load} ${t.toFixed(2)} ${s}`);
  if (gateStop.test(s)) errors++;
  for (const [k, re] of Object.entries(pats)) if (!seen[k] && re.test(s)) seen[k] = t;
});
page.on('pageerror', e => { lines.push(`${load} pageerror: ${e.message}`); errors++; });
const pats = { menu: /^snap: menu active/, stored: /^\[snap\] stored \d/, restoring: /^\[snap\] restoring/, restored: /^snap: first restored frame/,
  frame: /^\[gpu\] first frame on screen/ };
async function run(until, secs) {
  load++; seen = {}; t0 = Date.now();
  if (load === 1) await page.goto(url); else await page.reload();
  const end = Date.now() + secs * 1000;
  while (!until() && errors === 0 && Date.now() < end) await page.waitForTimeout(100);
  return { ...seen };
}
// A profile that already holds a snapshot restores on load 1: then that is the "first" time reported, and load 2 too.
const a = await run(() => seen.stored || (seen.restored && seen.frame), 240);
const b = await run(() => seen.restored && seen.frame, 60);
if (b.restored) await page.waitForTimeout(1500);
const shot = `build/snap/reload_${tag}.png`;
await page.locator('#screen').screenshot({ path: shot }).catch(e => lines.push('screenshot failed: ' + e.message));
writeFileSync(`build/snap/reload_${tag}.log`, lines.join('\n') + '\n');
await ctx.close();
if (!process.env.PROFILE) rmSync(profile, { recursive: true, force: true });
const menu = x => x.restored ? Math.max(x.restored, x.frame || 0) : x.menu;
const f = v => v == null ? 'never' : v.toFixed(2) + ' s';
const ok = errors === 0 && (a.stored || a.restored) && b.restored && b.frame;
console.log(`load 1 (${a.restored ? 'restore' : 'boot'}): menu at ${f(menu(a))}${a.stored ? `, snapshot stored at ${f(a.stored)}` : ''}\n` +
  `load 2 (${b.restored ? 'restore' : 'boot'}): menu at ${f(menu(b))} (snapshot read ${f(b.restoring)}, restored frame ${f(b.restored)}, frame on screen ${f(b.frame)})\n` +
  `errors ${errors}; shot ${shot}; console build/snap/reload_${tag}.log\n${ok ? 'RELOAD OK' : 'RELOAD FAIL'}`);
process.exit(ok ? 0 : 1);
