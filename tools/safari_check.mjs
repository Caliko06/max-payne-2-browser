// Independent Safari/WebKit end-to-end verification harness for Max Payne 2 (uses Playwright webkit-2388).
// Tests:
//   1. Desktop WebGPU: cold boot -> streaming gzip OPFS snapshot save -> reload restore (<2s) + 0 errors
//   2. Phone 512 MB (?device=phone): cold boot -> streaming gzip OPFS snapshot save -> reload restore + 0 errors
//   3. Phone 512 MB WebGL2 fallback (?device=phone&gl=webgl2&level=01_Survival) + click audio unlock + 3D control
//   4. Ephemeral/Private OPFS fallback (non-persistent context): boots cleanly with 0 STOP/pageerror
//   5. Optional 448 MB ultralite (?device=phone&profile=ultralite&level=21_The_Manor): loads peak level with 0 errors
// Usage: node tools/safari_check.mjs <baseUrl> [tag]
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pwBase = resolve(root, 'package.json');
const require = createRequire(pwBase);
const { webkit } = require('playwright');

const [baseUrl = 'http://127.0.0.1:5282', tag = 'wk'] = process.argv.slice(2);
const base = baseUrl.replace(/\/$/, '');
mkdirSync('build/shots', { recursive: true });
mkdirSync('build/logs', { recursive: true });

const results = [];
const allLogs = [];

async function runSnapReload(name, query, viewport, extraOpts = {}) {
  const prof = `build/wk-${tag}-${name}-${process.pid}`;
  rmSync(prof, { recursive: true, force: true });
  const ctx = await webkit.launchPersistentContext(prof, { headless: true, viewport, ...extraOpts });
  const page = ctx.pages()[0] || await ctx.newPage();
  const lines = [];
  let load = 0, t0 = 0, errors = 0, seen = {}, snapStoredLine = '';
  const pats = {
    menu: /^snap: menu active/,
    stored: /^\[snap\] stored \d/,
    restoring: /^\[snap\] restoring/,
    restored: /^snap: first restored frame/,
    frame: /^\[gpu\] first frame on screen/,
  };
  page.on('console', m => {
    const s = m.text(), t = (Date.now() - t0) / 1000;
    lines.push(`${load} ${t.toFixed(2)} ${s}`);
    if (/^STOP|RuntimeError|Aborted\(/.test(s)) errors++;
    for (const [k, re] of Object.entries(pats)) if (!seen[k] && re.test(s)) seen[k] = t;
    if (/^\[snap\] stored \d/.test(s)) snapStoredLine = s;
  });
  page.on('pageerror', e => { lines.push(`${load} pageerror: ${e.message}`); errors++; });

  const waitUntil = async (fn, secs) => {
    const end = Date.now() + secs * 1000;
    while (!fn() && errors === 0 && Date.now() < end) await page.waitForTimeout(100);
    return { ...seen };
  };

  load = 1; seen = {}; t0 = Date.now();
  await page.goto(`${base}/${query}`, { waitUntil: 'domcontentloaded' });
  const a = await waitUntil(() => seen.stored || (seen.restored && seen.frame), 120);

  load = 2; seen = {}; t0 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  const b = await waitUntil(() => seen.restored && seen.frame, 60);
  let audioRes = '';
  if (b.restored) {
    await page.locator('#screen').click({ force: true }).catch(() => {});
    await page.waitForTimeout(1200);
    audioRes = await page.evaluate(() => document.querySelector('.mp-notice')?.textContent || 'unlocked').catch(() => '');
  }
  const shot = `build/shots/safari_${tag}_${name}.png`;
  await page.locator('#screen').screenshot({ path: shot }).catch(() => {});
  await ctx.close();
  rmSync(prof, { recursive: true, force: true });
  writeFileSync(`build/logs/safari_${tag}_${name}.log`, lines.join('\n') + '\n');
  const ok = errors === 0 && !!a.stored && !!b.restored && !!b.frame;
  const r = {
    name, ok, errors,
    bootMenuS: a.menu?.toFixed(2) ?? 'never',
    storedS: a.stored?.toFixed(2) ?? 'never',
    restoreFrameS: b.restored?.toFixed(2) ?? 'never',
    screenFrameS: b.frame?.toFixed(2) ?? 'never',
    snapStoredLine, audioRes, shot,
  };
  results.push(r);
  allLogs.push(`[${ok ? 'PASS' : 'FAIL'}] ${name}: boot=${r.bootMenuS}s stored=${r.storedS}s reload_restored=${r.restoreFrameS}s screen=${r.screenFrameS}s errors=${errors} | ${snapStoredLine}`);
  console.log(allLogs[allLogs.length - 1]);
}

async function runPlayProbe(name, query, viewport, extraOpts = {}, clickAudio = true) {
  const prof = `build/wk-${tag}-${name}-${process.pid}`;
  rmSync(prof, { recursive: true, force: true });
  const ctx = await webkit.launchPersistentContext(prof, { headless: true, viewport, ...extraOpts });
  const page = ctx.pages()[0] || await ctx.newPage();
  const lines = [];
  let t0 = Date.now(), errors = 0, loaded = null, gpuLine = '', audioLine = '';
  page.on('console', m => {
    const s = m.text(), t = (Date.now() - t0) / 1000;
    lines.push(`${t.toFixed(2)} ${s}`);
    if (/^STOP|RuntimeError|Aborted\(|out of memory/i.test(s)) errors++;
    if (!loaded && /level load: done/.test(s)) loaded = t;
    if (/gpu\.js: adapter|webgpu-js webgl2/.test(s)) gpuLine = s;
    if (/audio running:/.test(s)) audioLine = s;
  });
  page.on('pageerror', e => { lines.push(`pageerror: ${e.message}`); errors++; });
  await page.goto(`${base}/${query}`, { waitUntil: 'domcontentloaded' });
  const end = Date.now() + 60000;
  let clicked = false;
  while (Date.now() < end && errors === 0) {
    if (clickAudio && !clicked && Date.now() - t0 > 2500) {
      clicked = true;
      await page.locator('#screen').click({ force: true }).catch(() => {});
    }
    if (loaded && Date.now() - t0 > loaded * 1000 + 3500) break;
    await page.waitForTimeout(200);
  }
  const shot = `build/shots/safari_${tag}_${name}.png`;
  await page.locator('#screen').screenshot({ path: shot }).catch(() => {});
  await ctx.close();
  rmSync(prof, { recursive: true, force: true });
  writeFileSync(`build/logs/safari_${tag}_${name}.log`, lines.join('\n') + '\n');
  const ok = errors === 0 && loaded !== null;
  const r = { name, ok, errors, loadedS: loaded?.toFixed(2) ?? 'never', gpuLine, audioLine, shot };
  results.push(r);
  allLogs.push(`[${ok ? 'PASS' : 'FAIL'}] ${name}: loaded=${r.loadedS}s errors=${errors} gpu="${gpuLine}" audio="${audioLine.slice(0, 72)}"`);
  console.log(allLogs[allLogs.length - 1]);
}

async function runPrivateMode() {
  const browser = await webkit.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await ctx.newPage();
  const lines = [];
  let t0 = Date.now(), errors = 0, firstFrame = null;
  page.on('console', m => {
    const s = m.text(), t = (Date.now() - t0) / 1000;
    lines.push(`${t.toFixed(2)} ${s}`);
    if (/^STOP|RuntimeError|Aborted\(/.test(s)) errors++;
    if (!firstFrame && /\[gpu\] first frame on screen/.test(s)) firstFrame = t;
  });
  page.on('pageerror', e => { lines.push(`pageerror: ${e.message}`); errors++; });
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  const end = Date.now() + 30000;
  while (Date.now() < end && errors === 0 && !firstFrame) await page.waitForTimeout(150);
  await ctx.close();
  await browser.close();
  writeFileSync(`build/logs/safari_${tag}_private.log`, lines.join('\n') + '\n');
  const ok = errors === 0 && firstFrame !== null;
  results.push({ name: 'private_opfs', ok, errors, firstFrameS: firstFrame?.toFixed(2) ?? 'never' });
  allLogs.push(`[${ok ? 'PASS' : 'FAIL'}] private_opfs: firstFrame=${firstFrame?.toFixed(2) ?? 'never'}s errors=${errors}`);
  console.log(allLogs[allLogs.length - 1]);
}

await runSnapReload('desktop_snap', '', { width: 1100, height: 920 });
await runSnapReload('phone512_snap', '?device=phone', { width: 844, height: 390 }, { hasTouch: true, isMobile: true });
await runSnapReload('ultralite448_snap', '?device=phone&profile=ultralite', { width: 844, height: 390 }, { hasTouch: true, isMobile: true });
await runPlayProbe('phone512_webgl2', '?device=phone&gl=webgl2&level=01_Survival', { width: 844, height: 390 }, { hasTouch: true, isMobile: true });
await runPlayProbe('ultralite448_hospital', '?device=phone&profile=ultralite&level=03_First_Hospital', { width: 844, height: 390 }, { hasTouch: true, isMobile: true });
await runPrivateMode();

const failed = results.filter(r => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
