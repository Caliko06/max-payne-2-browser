// A player's session in the MP2 web build, headless (headless Chrome, Playwright from this repo's node_modules), one persistent
// profile per tag so OPFS saves and settings survive reloads the way they do in a real browser.
// Usage: node web/player.mjs <url> <script file> [tag]       KEEP=1 keeps the profile from an earlier run (default: fresh)
// Script: one step per line, '#' comments. Console -> build/logs/player_<tag>.log, shots -> build/shots/player_<tag>_NN_<name>.png.
//   wait <ms> | key <Key> [hold ms] | down <Key> | up <Key> | type <text>
//   click <x> <y> [left|right]   (game pixels, 1024x768) | mouse <left|right> [hold ms] (at the canvas centre)
//   look <dx> <dy>               (DirectInput counts into web/input.js's ring)
//   shot <name> | reload | goto <url> | until <regex> <ms> (a console line from now on) | mode <menu|novel|game> <ms>
//   control <ms>                 (skip graphic novel and opening cutscene until the player has control, play.mjs logic)
//   eval <js>                    (page.evaluate, awaited; result logged as [eval])
//   state | opfs                 (log the guest mode state / the OPFS save/ listing)
//   read <hex va> [dwords]       (guest memory as u32 and f32)       quit   (serve mode: close the browser and exit)
// WARM SESSION (boot once, then every experiment costs what it does, not a boot): script = serve:<port>
//   node web/player.mjs '<url>' serve:5390 [tag] &      then   curl -s 127.0.0.1:5390 --data-binary $'control 150000\nshot a'
//   Each POST runs its steps in the same page and answers with what they said. Browser caches are dropped on exit; saves stay.
// Guest state (rn_telem.guest_mem): theApp 0x556738, mode switch [+0xa8], active mode [switch+0x19], next [switch+0x1d];
// vtables 0x4e9c34 MP_MenuMode, 0x4eea24 MP_GraphicNovelMode, 0x4ed024 MP_GameMode (web/play.mjs).
import { createRequire } from 'node:module';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gateStop } from './gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, scriptPath, tag = 'p'] = process.argv.slice(2);
const profile = `build/chrome-player-${tag}`;
if (!process.env.KEEP) rmSync(profile, { recursive: true, force: true });
// PHONE=1: a Pixel 7 in landscape (web/phone.mjs's android profile), so the page picks the phone build (device, compact memory).
const PHONE = process.env.PHONE ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2.625,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' } : {};
const [vw, vh] = (process.env.VIEW || (PHONE.isMobile ? '915x412' : '1100x980')).split('x').map(Number);   // VIEW=1440x900: also the "screen" the page sizes the game to
const ctx = await chromium.launchPersistentContext(profile, {
  ...PHONE, headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: { width: vw, height: vh }, screen: { width: vw, height: vh },
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [], t0 = Date.now();
const T = () => ((Date.now() - t0) / 1000).toFixed(1);
const said = [];
const note = s => lines.push(`${T()} ${s}`);
const say = s => { note(s); said.push(`${T()} ${s}`); console.log(`${T()} ${s}`); };
let crashed = false;
page.on('console', m => { const s = m.text(); note(s); if (gateStop.test(s)) { say('[player] ERROR LINE ' + s.slice(0, 200)); crashed = true; } });   // the guest is gone: end every wait now
page.on('pageerror', e => say('[player] pageerror: ' + e.message));
page.on('crash', () => { crashed = true; say('[player] page crashed'); });
const save = () => writeFileSync(`build/logs/player_${tag}.log`, lines.join('\n') + '\n');
const wait = ms => page.waitForTimeout(ms);
let n = 0;
async function shot(what) {
  const p = `build/shots/player_${tag}_${String(++n).padStart(2, '0')}_${what}.png`;
  await page.locator('#screen').screenshot({ path: p }).catch(e => say('[player] shot failed ' + e.message));
  say(`[player] shot ${p}`); save();
}
const readState = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  if (!gmem || M.HEAPU8[(gmem + 0x400000) >>> 0] !== 0x4d) return null;
  const H = M.HEAPU8, dv = new DataView(H.buffer);
  const u8 = va => H[(gmem + va) >>> 0], u32 = va => dv.getUint32((gmem + va) >>> 0, true), f32 = va => dv.getFloat32((gmem + va) >>> 0, true);
  const ms = u32(0x00556738 + 0xa8);
  if (!ms) return { mode: 'boot' };
  const active = u32(ms + 0x19), next = u32(ms + 0x1d);
  if (!active) return { mode: 'none', next };
  const vt = u32(active);
  if (vt === 0x004eea24) return { mode: 'novel', next, autoplay: u8(active + 0x130), escRel: u8(active + 0x135),
    cx: u32(active + 0x107) ? f32(u32(active + 0x107) + 0x1a0) : -1, cy: u32(active + 0x107) ? f32(u32(active + 0x107) + 0x1a4) : -1 };
  if (vt === 0x004ed024) {
    const cam = u32(active + 0xaa);
    return { mode: 'game', next, pend: u8(active + 0xe8), camState: cam ? u32(cam + 0x61) : 0, camPath: u8(0x121a7aa0),
      skipping: u8(active + 0x1344), skipBlock: f32(active + 0x134c), ctrlFree: u8(active + 0x124c) };
  }
  if (vt === 0x004e9c34) return { mode: 'menu', next };
  return { mode: '0x' + vt.toString(16), next };
}).catch(() => null);
const clearSkipBlock = () => page.evaluate(() => {
  const M = window.RN_M, H = M.HEAPU8, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, dv = new DataView(H.buffer);
  const u32 = va => dv.getUint32((gmem + va) >>> 0, true);
  const ms = u32(0x00556738 + 0xa8), active = ms && u32(ms + 0x19);
  if (active && u32(active) === 0x004ed024) dv.setFloat32((gmem + active + 0x134c) >>> 0, 0, true);
}).catch(() => {});
const nudge = (dx, dy) => page.evaluate(([dx, dy]) => { const M = window.RN_M, b = M._rn_input_ring() >>> 2; Atomics.add(M.HEAP32, b + 2, dx); Atomics.add(M.HEAP32, b + 3, dy); }, [dx, dy]);

// Graphic novel: Esc pauses autoplay, a second Esc leaves to the game (web/play.mjs skipNovel, without the cursor fallback).
async function skipNovel(end) {
  let st = await readState();
  for (let attempt = 0; attempt < 6 && st && st.mode === 'novel' && Date.now() < end; attempt++) {
    if (st.next) { await wait(500); st = await readState(); continue; }
    if (st.autoplay) {
      for (let k = 0; k < 20 && st && st.mode === 'novel' && !st.escRel; k++) { await wait(100); st = await readState(); }
      await page.keyboard.press('Escape', { delay: 120 });
      for (let k = 0; k < 30; k++) { await wait(100); st = await readState(); if (!st || st.mode !== 'novel' || (!st.autoplay && st.escRel)) break; }
    }
    if (!st || st.mode !== 'novel' || st.next) continue;
    await page.keyboard.press('Escape', { delay: 120 });
    for (let k = 0; k < 40; k++) { await wait(100); st = await readState(); if (!st || st.mode !== 'novel' || st.next) break; }
    note(`[player] novel after exit Esc (try ${attempt}): ${JSON.stringify(st)}`);
  }
}
// Until the game mode has the player in control for 2 s (no camera path, no cutscene skip running), skipping on the way.
async function control(ms) {
  const end = Date.now() + ms;
  let freeSince = 0, lastSpace = 0, sawNovel = false, sawCut = false;
  while (Date.now() < end && !crashed) {
    const st = await readState();
    if (st && st.mode === 'novel') { if (!sawNovel) { sawNovel = true; await shot('novel'); } freeSince = 0; await skipNovel(end); continue; }
    const inCut = st && st.mode === 'game' && (st.camPath || (st.camState !== 0 && st.camState !== 4) || st.skipping);
    if (inCut) {
      if (!sawCut) { sawCut = true; await shot('cutscene'); }
      freeSince = 0;
      if (!st.skipping && st.skipBlock > 0.05) await clearSkipBlock();
      if (!st.skipping && Date.now() - lastSpace > 1500) { lastSpace = Date.now(); await page.keyboard.press('Space', { delay: 120 }); note('[player] cutscene Space ' + JSON.stringify(st)); }
      await wait(500);
    } else if (st && st.mode === 'game' && !st.next && !st.pend) {
      if (!freeSince) freeSince = Date.now();
      if (Date.now() - freeSince >= 2000) { say(`[player] control ready (novel ${sawNovel}, cutscene ${sawCut}) ${JSON.stringify(st)}`); return true; }
      await wait(300);
    } else { freeSince = 0; await wait(400); }
  }
  say('[player] control TIMEOUT ' + JSON.stringify(await readState()));
  return false;
}

await page.goto(url);
const box = async () => page.locator('#screen').boundingBox();
const quit = async () => { say(`[player] done after ${T()} s`); save(); await ctx.close();
  // Code and HTTP cache are 264 of a profile's 290 MB and filled the disk; OPFS (saves, snapshot) stays for KEEP=1.
  for (const d of ['Default/Code Cache', 'Default/Cache']) rmSync(join(profile, d), { recursive: true, force: true }); };
async function run(step) {
  const [op, ...a] = step.split(/\s+/);
  note('[step] ' + step);
  if (op === 'wait') await wait(+a[0]);
  else if (op === 'key') { await page.keyboard.down(a[0]); await wait(+(a[1] || 120)); await page.keyboard.up(a[0]); }
  else if (op === 'down') await page.keyboard.down(a[0]);
  else if (op === 'up') await page.keyboard.up(a[0]);
  else if (op === 'type') { for (const ch of step.slice(5)) { await page.keyboard.press(ch === ' ' ? 'Space' : ch, { delay: 60 }); await wait(60); } }
  else if (op === 'click') { const b = await box(); await page.mouse.click(b.x + b.width * +a[0] / 1024, b.y + b.height * +a[1] / 768, { button: a[2] || 'left', delay: 120 }); }
  else if (op === 'mouse') { const b = await box(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down({ button: a[0] }); await wait(+(a[1] || 150)); await page.mouse.up({ button: a[0] }); }
  else if (op === 'look') await nudge(+a[0], +a[1]);
  else if (op === 'shot') await shot(a[0]);
  else if (op === 'reload') { crashed = false; await page.reload(); }
  else if (op === 'goto') { crashed = false; await page.goto(a[0]); }
  else if (op === 'until') {
    const re = new RegExp(a[0]), from = lines.length, end = Date.now() + +a[1];
    while (Date.now() < end && !lines.slice(from).some(l => re.test(l)) && !crashed) await wait(250);
    say(`[player] until /${a[0]}/ ${lines.slice(from).some(l => re.test(l)) ? 'matched' : 'TIMEOUT'} at ${T()} s`);
  } else if (op === 'mode') {
    const end = Date.now() + +a[1]; let st;
    while (Date.now() < end && !crashed) { st = await readState(); if (st && st.mode === a[0] && !st.next && !st.pend) break; await wait(250); }
    say(`[player] mode ${a[0]} ${st && st.mode === a[0] ? 'reached' : 'TIMEOUT'} ${JSON.stringify(st)}`);
  } else if (op === 'control') await control(+a[0]);
  else if (op === 'eval') { const r = await page.evaluate(step.slice(5)).catch(e => 'ERR ' + e.message); say('[eval] ' + (typeof r === 'string' ? r : JSON.stringify(r))); }
  else if (op === 'state') say('[player] state ' + JSON.stringify(await readState()));
  else if (op === 'opfs') say('[player] opfs ' + await page.evaluate(async () => {
    const out = [];
    const walk = async (d, pre) => { for await (const [k, h] of d.entries()) { if (h.kind === 'directory') await walk(h, pre + k + '/'); else out.push(pre + k + ' ' + (await h.getFile()).size); } };
    await walk(await navigator.storage.getDirectory(), ''); return out.join('; ');
  }).catch(e => 'error ' + e.message));
  else if (op === 'read') say(`[read] ${a[0]}: ` + await page.evaluate(([va, n]) => {
    const M = window.RN_M, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, dv = new DataView(M.HEAPU8.buffer);
    return Array.from({ length: n }, (_, i) => { const at = (gmem + va + 4 * i) >>> 0; return dv.getUint32(at, true).toString(16).padStart(8, '0') + '(' + +dv.getFloat32(at, true).toPrecision(5) + ')'; }).join(' ');
  }, [parseInt(a[0], 16), +(a[1] || 4)]).catch(e => 'ERR ' + e.message));
  else say('[player] unknown step ' + step);
  save();
}
const parse = text => text.split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
if (scriptPath.startsWith('serve:')) {
  const { createServer } = await import('node:http');
  let queue = Promise.resolve();
  createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      queue = queue.then(async () => {
        const from = said.length, t = Date.now();
        for (const step of parse(body)) {
          if (step === 'quit') { await quit(); res.end(said.slice(from).join('\n') + '\n', () => process.exit(0)); return; }
          if (crashed && !/^(reload|goto|shot|state)\b/.test(step)) { say('[player] the game stopped: send reload or goto'); break; }
          await run(step).catch(e => say(`[player] ${step}: ${e.message}`));
        }
        res.end(said.slice(from).join('\n') + `\n(${((Date.now() - t) / 1000).toFixed(2)} s)\n`);
      }).catch(e => res.end('error ' + e.message + '\n'));
    });
  }).listen(+scriptPath.slice(6), '127.0.0.1', () => say(`[player] warm session on 127.0.0.1:${scriptPath.slice(6)}`));
} else {
  for (const step of parse(readFileSync(scriptPath, 'utf8'))) { if (crashed) break; await run(step); }
  await quit();
}
