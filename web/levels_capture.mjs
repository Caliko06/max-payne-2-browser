// One browser run per level of levels.txt: start it with ?level=<section> (web/index.html -> RN_JUMP), let it run a few
// seconds into the level, and keep the console + the canvas. Everything web/levels.html shows comes from these files.
// Usage: node web/levels_capture.mjs [--url http://127.0.0.1:5296/] [--levels a,b | --levels all] [--secs 150]
//                                    [--conc 2] [--out build/levels] [--after 10]
// Writes <out>/<section>.{png,log,json} and <out>/summary.json (merged: only this run's levels are rewritten).
// headless Chrome only (Chrome for Testing (`CHROME_PATH`, else Playwright's own)); Playwright from this repo's node_modules.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const URL0 = arg('url', 'http://127.0.0.1:5296/');
const OUT = join(ROOT, arg('out', 'build/levels'));
const SECS = +arg('secs', 150);          // wall-clock cap per level
const AFTER = +arg('after', 10);         // seconds of level on screen before the shot (after the first level read)
const CONC = Math.max(1, +arg('conc', 2));
const LEVELS = arg('levels', 'all');
const TJUMP = +arg('t', 8);              // guest seconds before gm_init (web/index.html ?t=, default 14)

// levels.txt order, from the committed census the SWEEP lane writes (29 sections, 24 story + 5 survival).
const allLevels = () => readFileSync(join(ROOT, 'census/levels/sweep.tsv'), 'utf8').split('\n').slice(1)
  .map(l => l.split('\t')[0]).filter(Boolean);
const levels = LEVELS === 'all' ? allLevels() : LEVELS.split(',').map(s => s.trim()).filter(Boolean);
mkdirSync(OUT, { recursive: true });

// ---- the log, as the page saw it -------------------------------------------------------------------------------
const RE = {
  jump: /RN_JUMP: sent 'maxpayne_gamemode->gm_init\((\S+?)\);/,
  levelRead: /files: level read (\S+) off (\d+)/,
  present: /d3d8 Present (\d+): (\d+)x(\d+) at ([\d.]+) s/,
  cam: /cam: frame (\d+) at ([\d.]+) s view@\S+ eye \(([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\) fwd \(([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\)/,
  exception: /Exception:/,
  stop: /^(STOP |Aborted\(|RuntimeError|pageerror:|\[check\] stop)/,
};
function classify(sec, lines) {
  const r = { section: sec, url: null, jumpAt: null, levelReadAt: null, levelArchive: null, ldb: null,
    presentAtLoad: null, presents: 0, presentsAfterLoad: 0, camAfterLoad: 0, camLast: null,
    exception: null, stop: null, status: 'unknown', note: null, shot: null, shot2: null, lines: lines.length };
  const at = i => +lines[i].t;
  let iRead = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].s;
    if (r.jumpAt === null && RE.jump.test(s)) r.jumpAt = at(i);
    const mR = RE.levelRead.exec(s);
    if (mR && r.levelReadAt === null) { r.levelReadAt = at(i); iRead = i; r.levelArchive = mR[1].replace(/\\/g, '/').split('/').pop(); r.presentAtLoad = r.presents; }
    const mP = RE.present.exec(s); if (mP) r.presents = Math.max(r.presents, +mP[1]);
    const mC = RE.cam.exec(s); if (mC && iRead >= 0 && i > iRead) { r.camAfterLoad++; r.camLast = `eye (${mC[3]} ${mC[4]} ${mC[5]}) fwd (${mC[6]} ${mC[7]} ${mC[8]})`; }
    if (r.exception === null && RE.exception.test(s)) r.exception = lines.slice(i, i + 4).map(x => x.s).join(' | ').slice(0, 400);
    if (r.stop === null && RE.stop.test(s)) r.stop = s.slice(0, 300);
    const mL = /Invalid data read from an R_MemoryFile\("([^"]+)"\)/.exec(s); if (mL) r.ldb = mL[1];
  }
  if (r.presentAtLoad !== null) r.presentsAfterLoad = Math.max(0, r.presents - r.presentAtLoad);
  if (r.exception) r.status = 'error';
  else if (r.jumpAt === null) r.status = 'no-jump';
  else if (r.levelReadAt === null) r.status = 'no-level-read';
  else if (r.camAfterLoad > 0) r.status = '3d';
  else if (r.presentsAfterLoad > 0) r.status = 'graphic-novel';
  else r.status = 'loads';
  return r;
}

async function oneLevel(ctx, sec) {
  const page = await ctx.newPage();
  const lines = [], t0 = Date.now();
  const note = (s, cls = '') => lines.push({ t: +((Date.now() - t0) / 1000).toFixed(2), s, cls });
  page.on('console', m => {
    const s = m.text();
    const cls = RE.exception.test(s) || RE.stop.test(s) ? 'stop' : /^(RN_JUMP|files: level|d3d8 Present|cam:)/.test(s) ? 'key' : '';
    note(s, cls);
  });
  page.on('pageerror', e => note('pageerror: ' + e.message, 'stop'));
  page.on('crash', () => note('[check] page crashed', 'stop'));
  const url = URL0 + (URL0.includes('?') ? '&' : '?') + 'level=' + encodeURIComponent(sec) + '&t=' + TJUMP;
  const deadline = t0 + SECS * 1000;
  let shotA = null, shotB = null, terminal = false;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    while (Date.now() < deadline) {
      await page.waitForTimeout(500);
      const last = lines[lines.length - 1];
      if (lines.some(l => RE.stop.test(l.s)) || lines.some(l => RE.exception.test(l.s))) { terminal = true; break; }
      const jumped = lines.some(l => RE.jump.test(l.s));
      const read = jumped && lines.some(l => RE.levelRead.test(l.s));
      if (read) break;
      void last;
    }
    if (!terminal) {
      // The level data is being read: give the game its few seconds of level, then take the shot.
      await page.waitForTimeout(AFTER * 1000);
      shotA = join(OUT, sec + '.png');
      await page.locator('#screen').screenshot({ path: shotA, timeout: 20000 }).catch(e => note('shot A: ' + e.message, 'stop'));
      await page.waitForTimeout(4000);
      shotB = join(OUT, sec + '_t2.png');
      await page.locator('#screen').screenshot({ path: shotB, timeout: 20000 }).catch(e => note('shot B: ' + e.message, 'stop'));
    } else {
      shotA = join(OUT, sec + '.png');
      await page.locator('#screen').screenshot({ path: shotA, timeout: 20000 }).catch(e => note('shot: ' + e.message, 'stop'));
    }
  } catch (e) { note('runner: ' + e.message, 'stop'); }
  const r = classify(sec, lines);
  r.url = url; r.secs = +((Date.now() - t0) / 1000).toFixed(1);
  r.shot = shotA ? '/levels/' + sec + '.png' : null;
  r.shot2 = shotB ? '/levels/' + sec + '_t2.png' : null;
  writeFileSync(join(OUT, sec + '.log'), lines.map(l => `${l.t} ${l.s}`).join('\n') + '\n');
  writeFileSync(join(OUT, sec + '.json'), JSON.stringify(r, null, 1) + '\n');
  await page.close().catch(() => {});
  const tag = r.status + (r.ldb ? ' (' + r.ldb + ')' : '') + (r.exception ? ' ' + r.exception.slice(0, 90) : '');
  console.log(`${sec}\t${r.status}\tpresents+${r.presentsAfterLoad}\tcam+${r.camAfterLoad}\t${r.secs}s\t${tag}`);
  return r;
}

const profile = join(ROOT, `build/chrome-levels-${process.pid}`);
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  viewport: { width: 1100, height: 900 },
});
const results = [];
let next = 0;
await Promise.all(Array.from({ length: Math.min(CONC, levels.length) }, async () => {
  while (next < levels.length) { const sec = levels[next++]; results.push(await oneLevel(ctx, sec)); }
}));
await ctx.close().catch(() => {});
rmSync(profile, { recursive: true, force: true });

// summary.json: this run's levels merge into whatever earlier runs left (a level re-run replaces its row).
const sumPath = join(OUT, 'summary.json');
const prev = existsSync(sumPath) ? JSON.parse(readFileSync(sumPath, 'utf8')) : { levels: {} };
const merged = { url: URL0, at: new Date().toISOString(), levels: { ...prev.levels } };
for (const r of results) merged.levels[r.section] = r;
writeFileSync(sumPath, JSON.stringify(merged, null, 1) + '\n');
const by = {}; for (const r of results) by[r.status] = (by[r.status] || 0) + 1;
console.log('summary:', JSON.stringify(by), '->', sumPath);
