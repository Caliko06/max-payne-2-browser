// Headless play of a level in the MP2 web build (headless Chrome only, Playwright from this repo's node_modules): real key and
// mouse events into web/input.js, the way a player's would arrive. Console -> build/logs/web_play_<tag>.log, canvas
// shots -> build/shots/play_<tag>_NN_<what>.png.
// Usage: node web/play.mjs <url with ?level=...> [seconds] [tag]
// Script: read the game's live mode/novel/cutscene state from guest RAM (rn_telem.guest_mem), skip any graphic novel
// via its own Escape key (or cursor click fallback), skip/wait any opening cutscene via Space, then walk (W),
// strafe (A, D), look (mouse), fire (left button), bullet time (right button), shootdodge (Shift+D), a shot after each.
// FIGHT_S=<s>: at control, a firefight of that many seconds instead (fire, look sweeps, bullet time, shootdodge) with frame
// times measured on the page: build/perf/fight_<tag>.json (screen frames shown, game Presents, rAF, the host's per-frame
// wait split). PROF=1 adds a CDP CPU profile of the page and every worker over the same window (top self time per thread).
import { createRequire } from 'node:module';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { join } from 'node:path';
import * as rec from './rec_tap.mjs';
import { gateStop } from './gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, secs = '600', tag = 'l03'] = process.argv.slice(2);
const profile = process.env.PROFILE || `build/chrome-web-play-${process.pid}`;   // PROFILE=<dir>: a run over an existing profile
if (!process.env.PROFILE) rmSync(profile, { recursive: true, force: true });
const launch = {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
    ...(process.env.JSFLAGS ? ['--js-flags=' + process.env.JSFLAGS] : []),
    ...(process.env.RN_CHROME_ARGS || '').split(/\s+(?=--)/).filter(Boolean)],   // e.g. '--host-resolver-rules=MAP maxpayne2.cc <ip>'   // JSFLAGS="--no-wasm-dynamic-tiering": V8 flags
};
// A recording run keeps nothing on disk (no profile, no 150 MB of cache): the context is incognito.
const browser = process.env.REC ? await chromium.launch(launch) : null;
const ctx = browser ? await browser.newContext({ viewport: { width: 1100, height: 980 } })
  : await chromium.launchPersistentContext(profile, { ...launch, viewport: { width: 1100, height: 980 } });
const page = ctx.pages()[0] || await ctx.newPage();
const FIGHT_S = +(process.env.FIGHT_S || 0), PROF = process.env.PROF === '1';
if (FIGHT_S) {
  // The packets web/gpu.js runs (onPacket) and the frames the screen takes (RN_PACE.shown per animation frame), only while
  // __F.on; at each Present packet the host's running totals (rn_telem, host/host.h Telem: 10 doubles, then u32s).
  // FIGHT_CHEAT=0 skips this route: its route.fetch runs in Node, which a stale system DNS entry can send elsewhere (live site).
  if (process.env.FIGHT_CHEAT !== '0') await page.route(u => ['/', '/index.html'].includes(new URL(u).pathname), async route => {
    const resp = await route.fetch();
    // The fight keeps going: the console lines of MP2_Data.ras's God and InfiniteAmmo aliases, once the level is live
    // (RN_JUMP @game, host/win32_mp2.c). FIGHT_CHEAT=0: the player as the level gives him.
    // Sent again 3 and 10 s later: a level can make its player after the load (01_Survival kept dying in 2 of 3 runs with
    // one send, build/logs/air/web_play_ab0_s01_1.log).
    const lines = '|player->C_SetImmortal(true);' +
      'beretta coltcommando deserteagle dragunov grenade ingram kalashnikov molotov mp5 sawedshotgun sniper striker'.split(' ')
        .map(w => `|player->C_SetInfiniteAmmo(${w},true);`).join('');
    // Then immortality every 4 s for 2 minutes: a level script can clear it (13_Construction_Site_C: Mona died with the 3 sends).
    const cheat = process.env.FIGHT_CHEAT === '0' ? '' : `|@game|@w:300${lines}|@w:3000${lines}|@w:7000${lines}` +
      '|@w:4000|player->C_SetImmortal(true);'.repeat(30);
    // The page calls window.__pkt for every packet it runs (web/index.html startGpu's onPacket); the fight below reads
    // the timings from it. (It used to be a string patch of index.html, which silently broke when that line changed.)
    const html = (await resp.text()).replace('x_modeswitch->s_modeswitch(game);`', 'x_modeswitch->s_modeswitch(game);' + cheat + '`');
    await route.fulfill({ response: resp, body: html });
  });
  await page.addInitScript(() => {
    const F = window.__F = { on: false, pk: [], raf: [], tel: [], lt: [] };
    // Page main-thread tasks over 20 ms (a late rAF with no long task here is the browser/compositor, not page JS).
    try { new PerformanceObserver(l => { if (F.on) for (const e of l.getEntries()) F.lt.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: false }); } catch (e) {}
    window.__pkt = (pk, t, ms) => {
      if (!F.on) return;
      F.pk.push([t, ms, pk.present, pk.draws, pk.kb, pk.texKb, pk.pipes, pk.passes]);
      if (!pk.present) return;
      const M = window.RN_M, b = M._rn_telem_addr() >>> 0, D = b >>> 3, W = (b + 80) >>> 2;
      F.tel.push([t, ...Array.from(M.HEAPF64.subarray(D, D + 10)), M.HEAPU32[W + 6]]);
    };
    const raf = t => { if (F.on && globalThis.RN_PACE) F.raf.push([t, RN_PACE.shown, RN_PACE.dropped]); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
  });
}
// CDP sessions on every worker (Emscripten pthreads), attached before they start, for PROF=1.
const cdp = PROF ? await ctx.newCDPSession(page) : null, workers = new Map(), pend = new Map();
let msgId = 1;
const toWorker = (sessionId, method, params = {}) => new Promise((ok, no) => {
  const id = msgId++;
  pend.set(id, { ok, no });
  cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(no);
  setTimeout(() => { if (pend.delete(id)) no(new Error('timeout ' + method)); }, 15000);
});
if (cdp) {
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const m = JSON.parse(message), p = m.id && pend.get(m.id);
    if (p) { pend.delete(m.id); m.error ? p.no(new Error(m.error.message)) : p.ok(m.result); }
  });
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => { if (/worker/.test(targetInfo.type)) workers.set(sessionId, targetInfo.url); });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
}
// REC=build/audio/x.wav: also record the page's audio output (web/rec_tap.mjs), mark every action on the recording's clock
// (x.marks.json, tools/audio_events.py), and run a sound block
// first: ambience alone, footsteps, bullet time on and off, three shots, bullet time on, two shots in it, off.
const REC = process.env.REC || '';
if (REC) await rec.tap(page);
const marks = [];
const mark = async what => { const t = REC ? await rec.now(page) : -1; marks.push([what, +t.toFixed(3)]); note(`[play] mark ${what} rec ${t.toFixed(3)}`); };
const lines = [], t0 = Date.now();
const T = () => ((Date.now() - t0) / 1000).toFixed(1);
let stop = false, ldbAt = 0, backAt = 0, loadDone = 0, presents = 0, eye = '';
const note = s => lines.push(`${T()} ${s}`);
page.on('console', m => {
  const s = m.text();
  note(s);
  if (/opens .*\.ldb/i.test(s) && !ldbAt) ldbAt = Date.now();   // the open, not the startup probes of every .ldb
  if (/^level load: done/.test(s)) loadDone = Date.now();         // host/d3d8.c, from the game's own pending-load field
  const e = / eye \(([^)]*)\)/.exec(s); if (e) eye = e[1];
  const p = /^d3d8 Present (\d+)/.exec(s); if (p) { presents = +p[1]; if (ldbAt && !backAt && Date.now() - ldbAt > 3000) backAt = Date.now(); }
  if (gateStop.test(s)) { note('[play] stop line seen'); stop = true; }
});
page.on('pageerror', e => { note('pageerror: ' + e.message); stop = true; });
page.on('crash', () => { note('[play] page crashed'); stop = true; });
const save = () => writeFileSync(`build/logs/web_play_${tag}.log`, lines.join('\n') + '\n');
let n = 0;
async function shot(what) {
  const p = `build/shots/play_${tag}_${String(++n).padStart(2, '0')}_${what}.png`;
  await page.locator('#screen').screenshot({ path: p }).catch(e => note('[play] shot failed ' + e.message));
  note(`[play] shot ${p} (present ${presents})`);
  console.log(`${T()} s  ${p}  present ${presents}`);
  save();
}
const wait = ms => page.waitForTimeout(ms);
await page.goto(url, { timeout: 120000 });   // a cold live (R2) page can pass 30 s before its load event
// movementX the page sees: web/input.js turns it into DirectInput counts.
await page.evaluate(() => { window.__mv = 0; document.getElementById('screen').addEventListener('mousemove', e => { window.__mv += Math.abs(e.movementX || 0); }); });
const end = Date.now() + +secs * 1000;
// Read the game's live mode, graphic novel, and camera-path/cutscene state from guest RAM (rn_telem.guest_mem):
//   theApp = 0x00556738, modeSwitch = [theApp + 0xa8], activeMode = [modeSwitch + 0x19], nextMode = [modeSwitch + 0x1d]
//   vtables: 0x004e9c34 MP_MenuMode, 0x004eea24 MP_GraphicNovelMode, 0x004ed024 MP_GameMode
//   MP_GraphicNovelMode: +0x130 autoplay, +0x135 escReleased, +0x107 ui -> +0x1a0/+0x1a4 cursor (640x480)
//   MP_GameMode: +0xaa X_CameraImplementation -> +0x61 camPathState (0 or 4 = free), +0x1344 skippingCutscene,
//                +0x134c skipStartBlock, +0x124c ctrlFree; 0x121a7aa0 X_Crosshair::s_bCameraPathRunning.
const readState = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  if (!gmem || M.HEAPU8[(gmem + 0x400000) >>> 0] !== 0x4d || M.HEAPU8[(gmem + 0x400001) >>> 0] !== 0x5a) return null;
  const H = M.HEAPU8;
  const u8 = va => H[(gmem + va) >>> 0];
  const u32 = va => { const p = (gmem + va) >>> 0; return (H[p] | (H[p + 1] << 8) | (H[p + 2] << 16) | (H[p + 3] << 24)) >>> 0; };
  const f32 = va => new DataView(H.buffer, (gmem + va) >>> 0, 4).getFloat32(0, true);
  const ms = u32(0x00556738 + 0xa8);
  if (!ms) return { mode: 'boot' };
  const active = u32(ms + 0x19), next = u32(ms + 0x1d);
  if (!active) return { mode: 'none', next };
  const vt = u32(active);
  if (vt === 0x004eea24) {
    const ui = u32(active + 0x107);
    return { mode: 'novel', next, autoplay: u8(active + 0x130), escRel: u8(active + 0x135), cx: ui ? f32(ui + 0x1a0) : -1, cy: ui ? f32(ui + 0x1a4) : -1 };
  }
  if (vt === 0x004ed024) {
    const cam = u32(active + 0xaa);
    return {
      mode: 'game', next,
      camState: cam ? u32(cam + 0x61) : 0,
      camPath: u8(0x121a7aa0),
      skipping: u8(active + 0x1344),
      skipBlock: f32(active + 0x134c),
      ctrlFree: u8(active + 0x124c),
    };
  }
  if (vt === 0x004e9c34) return { mode: 'menu', next };
  return { mode: '0x' + vt.toString(16), next };
}).catch(() => null);

// MP_GameMode +0x134c skipStartBlock (f32), the active mode as readState finds it.
const clearSkipBlock = () => page.evaluate(() => {
  const M = window.RN_M, H = M.HEAPU8, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  const u32 = va => new DataView(H.buffer, (gmem + va) >>> 0, 4).getUint32(0, true);
  const ms = u32(0x00556738 + 0xa8), active = ms && u32(ms + 0x19);
  if (active && u32(active) === 0x004ed024) new DataView(H.buffer, (gmem + active + 0x134c) >>> 0, 4).setFloat32(0, 0, true);
}).catch(() => {});
const nudge = (dx, dy) => page.evaluate(([dx, dy]) => { const M = window.RN_M, b = M._rn_input_ring() >>> 2; Atomics.add(M.HEAP32, b + 2, dx); Atomics.add(M.HEAP32, b + 3, dy); }, [dx, dy]);

// 1. level loaded: the host's "level load: done" (builds before dea091b: the .ldb opened, frames presented again for 2 s),
// and the active mode is novel or game. The Present heuristic alone noticed the 03 load ~3 s late.
while (!stop && Date.now() < end) {
  if (loadDone || (backAt && Date.now() - backAt > 2000)) {
    const st = await readState();
    if (!st || st.mode === 'novel' || st.mode === 'game') break;
  }
  await wait(loadDone ? 100 : 500);
}
const box = await page.locator('#screen').boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.click(cx, cy);                                // focus (and audio resume)
await wait(500);

// 2. graphic novel skip: in MP_GraphicNovelMode (0x485148..0x485459), first Escape pauses autoplay (+0x130: 1 -> 0) and
// shows the bottom bar; second Escape presses and releases button 6 (IndicatorExitToGame -> 0x4814d0) back to the game.
// Fallback reads the live cursor (+0x107 -> +0x1a0/+0x1a4) and nudges it onto (455, 445) before left-clicking.
// NOVEL=0 forces no novel handling (Survival levels are detected automatically as mode === 'game').
const ALLOW_NOVEL = process.env.NOVEL !== '0';
async function skipNovel() {
  let st = await readState();
  if (!st || st.mode !== 'novel') return false;
  await shot('novel');
  note('[play] novel state ' + JSON.stringify(st));
  for (let attempt = 0; attempt < 6 && !stop && Date.now() < end; attempt++) {
    st = await readState();
    if (!st || st.mode !== 'novel') break;
    if (st.next) { await wait(500); continue; }
    if (st.autoplay) {
      for (let k = 0; k < 20 && st && st.mode === 'novel' && !st.escRel; k++) { await wait(100); st = await readState(); }
      if (!st || st.mode !== 'novel') break;
      await page.keyboard.press('Escape', { delay: 120 });
      for (let k = 0; k < 30; k++) { await wait(100); st = await readState(); if (!st || st.mode !== 'novel' || (!st.autoplay && st.escRel)) break; }
      note('[play] novel after pause Esc: ' + JSON.stringify(st));
    }
    if (!st || st.mode !== 'novel') break;
    if (st.next) { await wait(500); continue; }
    if (attempt < 3) {
      await page.keyboard.press('Escape', { delay: 120 });
      for (let k = 0; k < 40; k++) { await wait(100); st = await readState(); if (!st || st.mode !== 'novel' || st.next) break; }
      note(`[play] novel after exit Esc (try ${attempt}): ${JSON.stringify(st)}`);
    } else {
      for (let step = 0; step < 5; step++) {
        st = await readState();
        if (!st || st.mode !== 'novel' || st.cx < 0) break;
        const dx = Math.round(455 - st.cx), dy = Math.round(445 - st.cy);
        if (Math.hypot(dx, dy) < 8) break;
        await nudge(dx, dy); await wait(400);
      }
      await shot('cursor');
      await page.mouse.down({ button: 'left' }); await wait(150); await page.mouse.up({ button: 'left' });
      for (let k = 0; k < 40; k++) { await wait(100); st = await readState(); if (!st || st.mode !== 'novel' || st.next) break; }
      note(`[play] novel after cursor click (try ${attempt}): ${JSON.stringify(st)}`);
    }
  }
  for (let k = 0; k < 100 && !stop && Date.now() < end; k++) {
    st = await readState();
    if (!st || (st.mode === 'game' && !st.next)) break;
    await wait(100);
  }
  await shot('after_novel');
  return true;
}

const initSt = await readState();
note('[play] loaded state ' + JSON.stringify(initSt));
if (ALLOW_NOVEL && initSt && initSt.mode === 'novel') {
  await skipNovel();
} else {
  await shot('loaded');
}

// 3. in-engine opening cutscene: read camState/camPath/skipping directly. Skippable cutscenes fast-forward on Space
// (0x42c737/0x42c7c2, DIK_SPACE = 0x39) once skipStartBlock <= 0. Wait until free of camera path for 2 s steady.
const cutCap = process.env.CUTSCENE_S !== undefined ? +process.env.CUTSCENE_S : 120;
const cutEnd = Date.now() + cutCap * 1000;
let freeSince = 0, lastSceneShot = 0, lastSpace = 0;
while (!stop && Date.now() < Math.min(end, cutEnd)) {
  const st = await readState();
  if (!st) break;
  if (ALLOW_NOVEL && st.mode === 'novel') { freeSince = 0; await skipNovel(); continue; }
  const inCut = st.mode === 'game' && (st.camPath || (st.camState !== 0 && st.camState !== 4) || st.skipping);
  if (inCut) {
    freeSince = 0;
    // The game refuses a skip for the cutscene's first 4 s (skipStartBlock counts down); a test run zeroes it (SKIPWAIT=1 waits).
    if (!st.skipping && st.skipBlock > 0.05 && process.env.SKIPWAIT !== '1') await clearSkipBlock();
    if (!st.skipping && (st.skipBlock <= 0.05 || process.env.SKIPWAIT !== '1') && Date.now() - lastSpace > 1500) {
      lastSpace = Date.now();
      await page.keyboard.press('Space', { delay: 120 });
      note('[play] cutscene Space ' + JSON.stringify(st));
    }
    if (Date.now() - lastSceneShot > 10000) { lastSceneShot = Date.now(); await shot('scene'); }
    await wait(500);
  } else if (st.mode === 'game' && !st.next) {
    if (!freeSince) freeSince = Date.now();
    if (Date.now() - freeSince >= 2000) { note('[play] control ready ' + JSON.stringify(st)); break; }
    await wait(400);
  } else {
    freeSince = 0;
    await wait(400);
  }
}
const eyeBefore = eye;
await shot('control');
if (process.env.WORLD_OUT) {   // dump MPFF.world (player + every named object with its position) for the route's trigger coordinates
  const w = await page.evaluate(() => window.MPFF.world(true));
  writeFileSync(process.env.WORLD_OUT, JSON.stringify(w)); note('[play] world ' + (w?.objs?.length) + ' objects, player ' + JSON.stringify(w?.pos));
  process.exit(0);
}
if (process.env.HINT_S) {   // idle at control: web/hint.js must show its caption (screenshot is the whole page, the caption is outside #screen)
  const end = Date.now() + 1000 * +process.env.HINT_S;
  // IMMORTAL=1: a chapter that opens in a firefight (11, 18) kills the idle player in under 45 s; the hint never shows to a dead player
  while (Date.now() < end && !(await page.evaluate(() => window.MPHint?.state === 'shown'))) {
    if (process.env.IMMORTAL === '1') await page.evaluate(() => window.rnScript?.('player->C_SetImmortal(true);')).catch(() => {});
    await wait(1000);
  }
  const hintInfo = JSON.stringify(await page.evaluate(() => { const { state, idle, passed, text, level, mark, target } = window.MPHint || {}; return { state, idle, passed, text, level, mark, target: target?.name, tpos: target?.pos, player: window.MPFF.world(false) }; }));
  note('[play] hint ' + hintInfo); console.log('[play] hint ' + hintInfo);
  await page.waitForTimeout(500); await page.screenshot({ path: `build/shots/play_${tag}_hint.png` });
  process.exit(0);
}
if (FIGHT_S) { await fight(); process.exit(0); }
// The firefight: a burst of fire, a look sweep through the input ring (DirectInput counts, as web/input.js adds them),
// bullet time every 5 s, a shootdodge every 7 s, forward/back steps so enemies engage. Measured from the first action.
async function fight() {
  const hold = async (key, ms) => { await page.keyboard.down(key); await wait(ms); await page.keyboard.up(key); };
  const profs = [];
  if (cdp) {
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start');
    profs.push(['page', null, '']);
    for (const [sid, url] of workers) {
      try { await toWorker(sid, 'Profiler.enable'); await toWorker(sid, 'Profiler.setSamplingInterval', { interval: 500 }); await toWorker(sid, 'Profiler.start'); profs.push(['w' + profs.length, sid, url]); }
      catch { /* a worker that ended */ }
    }
  }
  const load0 = loadavg()[0];
  await page.evaluate(() => { window.__F.on = true; });
  const tEnd = Date.now() + FIGHT_S * 1000;
  let k = 0, dir = 1;
  while (!stop && Date.now() < tEnd) {
    k++;
    await page.mouse.down({ button: 'left' }); await wait(90); await page.mouse.up({ button: 'left' });
    await page.evaluate(d => { const M = window.RN_M, b = M._rn_input_ring() >>> 2; Atomics.add(M.HEAP32, b + 2, d); }, dir * 40);
    if (k % 12 === 0) dir = -dir;
    if (k % 20 === 0) { await page.mouse.down({ button: 'right' }); await wait(100); await page.mouse.up({ button: 'right' }); }
    if (k % 28 === 14) { await page.keyboard.down('Shift'); await hold(dir > 0 ? 'd' : 'a', 500); await page.keyboard.up('Shift'); }
    if (k % 16 === 8) await hold(k % 32 === 8 ? 'w' : 's', 600);
    await wait(150);
  }
  const F = await page.evaluate(() => { window.__F.on = false; return window.__F; });
  const profOut = [];
  for (const [name, sid, url] of profs) {
    try {
      const { profile } = sid ? await toWorker(sid, 'Profiler.stop') : await cdp.send('Profiler.stop');
      mkdirSync('build/perf', { recursive: true });
      writeFileSync(`build/perf/fight_${tag}.${name}.cpuprofile`, JSON.stringify(profile));
      const hits = new Map(); let total = 0, idle = 0;
      for (const n of profile.nodes) {
        if (!n.hitCount) continue;
        total += n.hitCount;
        const f = n.callFrame.functionName || '(anon)';
        if (f === '(idle)' || f === '(program)' || f === '(garbage collector)') idle += f === '(idle)' ? n.hitCount : 0;
        const key = `${f} ${(n.callFrame.url || '').split('/').pop()}`;
        hits.set(key, (hits.get(key) || 0) + n.hitCount);
      }
      profOut.push({ name, url: url.split('/').pop(), total, busy: +(100 * (total - idle) / total).toFixed(1),
        top: [...hits].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([f, h]) => [+(100 * h / total).toFixed(1), f]) });
    } catch (e) { profOut.push({ name, err: e.message }); }
  }
  await shot('fight_end');
  const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2); };
  const stats = a => ({ n: a.length, p50: pct(a, .5), p95: pct(a, .95), p99: pct(a, .99), max: pct(a, 1), avg: a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : 0 });
  // Screen: the animation frames at which RN_PACE.shown moved; the time between two of them is a frame as the player sees it.
  const shownT = [], rafDt = [];
  let stale = 0;
  for (let i = 1; i < F.raf.length; i++) {
    rafDt.push(F.raf[i][0] - F.raf[i - 1][0]);
    if (F.raf[i][1] !== F.raf[i - 1][1]) shownT.push(F.raf[i][0]); else stale++;
  }
  const screen = shownT.slice(1).map((t, i) => t - shownT[i]);
  // Game: the time between two Present packets reaching the page, and what the game thread spent in each (rn_telem deltas).
  const pres = F.tel.slice(1).map((r, i) => {
    const p = F.tel[i], d = j => r[j] - p[j], dt = r[0] - p[0];
    const wait = d(1), gil = d(2), read = d(4), idle = d(5), vsync = d(8), gread = d(9), save = d(10);
    return { dt, wait, vsync, gil, read, idle, gread, game: dt - wait - vsync - gil - read - idle - gread - save, clock: r[11] - p[11] };
  });
  const col = k => pres.map(x => x[k]);
  // Page: per Present, the ms web/gpu.js spent running that frame's packets.
  const runPer = []; let acc = 0, draws = [], dacc = 0, kb = [], kacc = 0, pipes = 0, pipePer = [], pacc = 0;
  for (const r of F.pk) { acc += r[1]; dacc += r[3]; kacc += r[4] + r[5]; pipes += r[6]; pacc += r[6]; if (r[2]) { runPer.push(acc); draws.push(dacc); kb.push(kacc); pipePer.push(pacc); acc = dacc = kacc = pacc = 0; } }
  const span = shownT.length > 1 ? (shownT.at(-1) - shownT[0]) / 1000 : 0;
  const out = {
    tag, url, secs: FIGHT_S, actions: k,
    screen_fps: +(span ? (shownT.length - 1) / span : 0).toFixed(2), screen_ms: stats(screen), raf_ms: stats(rafDt), raf_without_new_frame: stale,
    present_ms: stats(col('dt')), game_ms: stats(col('game')), vsync_ms: stats(col('vsync')), gpuwait_ms: stats(col('wait')),
    gil_main_ms: stats(col('gil')), idle_main_ms: stats(col('idle')), read_ms: stats(col('read')), clock_calls: stats(col('clock')),
    page_run_ms: stats(runPer), draws: stats(draws), low_draw_frames: draws.filter(d => d < 50).length,   // a menu, not the fight upload_kb: stats(kb), new_pipelines: pipes, dropped: F.raf.length ? F.raf.at(-1)[2] - F.raf[0][2] : 0,
    prof: profOut,
  };
  mkdirSync('build/perf', { recursive: true });
  writeFileSync(`build/perf/fight_${tag}.json`, JSON.stringify(out, null, 1));
  // lt = page long tasks, rafGaps = animation frames later than 33 ms: [time, gap]; load = host load average before/after.
  const rafGaps = F.raf.slice(1).map((r, i) => [r[0], r[0] - F.raf[i][0]]).filter(g => g[1] > 33);
  writeFileSync(`build/perf/fight_${tag}.frames.json`, JSON.stringify({ shownT, pres, runPer, kb, pipePer, draws, lt: F.lt, rafGaps, load: [load0, loadavg()[0]] }));
  const s = x => `${x.p50}/${x.p95}/${x.p99} max ${x.max}`;
  console.log(`FIGHT ${tag}: screen ${out.screen_fps} fps, frame ms p50/p95/p99 ${s(out.screen_ms)}; present ${s(out.present_ms)}; game ${s(out.game_ms)}; ` +
    `vsync ${s(out.vsync_ms)}; gpuwait ${s(out.gpuwait_ms)}; page run ${s(out.page_run_ms)}; rAF ${s(out.raf_ms)}; draws p50 ${out.draws.p50}; pipes ${pipes}` +
    (out.low_draw_frames > draws.length / 20 ? `; INVALID: ${out.low_draw_frames} of ${draws.length} frames under 50 draws (menu)` : ''));
  for (const p of profOut) if (p.top) console.log(`PROF ${p.name} ${p.url} busy ${p.busy}%: ` + p.top.slice(0, 12).map(([h, f]) => `${h}% ${f}`).join(' | '));
  note(`[play] fight done ${JSON.stringify({ ...out, prof: undefined })}`);
  save();
  await ctx.close(); await browser?.close(); if (!process.env.PROFILE) rmSync(profile, { recursive: true, force: true });
}
// 4. walk forward, strafe, look, fire, bullet time, shootdodge
const hold = async (key, ms) => { await page.keyboard.down(key); await wait(ms); await page.keyboard.up(key); };
if (REC) {                       // the sound block, first, before enemies close in: each event alone, with silence around it
  const click = async (button = 'left') => { await page.mouse.down({ button }); await wait(120); await page.mouse.up({ button }); };
  await mark('idle'); await wait(4000);                          // ambience and music alone, nothing pressed
  await mark('steps'); await hold('s', 3000); await wait(1000);
  await mark('bt_quiet_on'); await click('right'); await wait(2500);     // the slow-down sounds with no gun in the mix
  await mark('bt_quiet_off'); await click('right'); await wait(2500);
  for (let k = 0; k < 3; k++) { await mark('fire'); await click(); await wait(2000); }
  await shot('fire3');
  await mark('bullettime_on'); await click('right'); await wait(2500);
  await shot('bt_on');
  for (let k = 0; k < 2; k++) { await mark('fire_bt'); await click(); await wait(1500); }
  await shot('bt_fire');
  await mark('bullettime_off'); await click('right'); await wait(2500);
}
await mark('walk'); await hold('w', +(process.env.WALK_MS || 2500)); await shot('walk_fwd');
await hold(process.env.STRAFE || 'a', +(process.env.STRAFE_MS || 1200)); await shot('strafe_left');
for (let k = 0; k < 20; k++) { await page.mouse.move(cx + 8 * (k + 1), cy); await wait(30); }
const mv = await page.evaluate(() => window.__mv);
note('[play] movementX seen by the page ' + mv);
// Headless Chrome may hand synthetic moves no movementX: then the same DirectInput counts go straight into the ring
// words web/input.js adds them to ([2] dx, [3] dy, host/input.c).
if (!mv) await page.evaluate(() => { const M = window.RN_M, b = M._rn_input_ring() >>> 2; for (let k = 0; k < 20; k++) Atomics.add(M.HEAP32, b + 2, 20); });
await wait(500);
await shot('look_right');
await mark('fire'); await page.mouse.down({ button: 'left' }); await wait(180); await shot('fire'); await page.mouse.up({ button: 'left' }); await wait(250);
await mark('bullettime'); await page.mouse.down({ button: 'right' }); await wait(150); await page.mouse.up({ button: 'right' }); await wait(400);
await shot('bullettime');
await mark('shootdodge'); await page.keyboard.down('Shift'); await hold('d', 600); await page.keyboard.up('Shift'); await wait(300);
await shot('shootdodge');
await hold('w', 2500); await shot('walk_fwd2');
if (REC) { await mark('tail'); await wait(+(process.env.TAIL_S || 12) * 1000); await shot('tail'); }   // room for music
note(`[play] eye before=${eyeBefore} after=${eye}`);
const nav = await page.evaluate(() => ({ gpu: !!navigator.gpu, coi: crossOriginIsolated, lock: !!document.pointerLockElement })).catch(() => ({}));
note(`[play] ${JSON.stringify(nav)} after ${T()} s`);
save();
if (REC) {
  const r = await rec.dump(page, REC);
  writeFileSync(REC.replace(/\.wav$/, '') + '.marks.json', JSON.stringify(marks));
  note(`[rec] ${REC}: ${r.seconds.toFixed(2)} s at ${r.rate} Hz, ${marks.length} marks`); save();
  console.log(`rec ${REC} ${r.seconds.toFixed(2)} s`);
}
await ctx.close();
await browser?.close();
if (!process.env.PROFILE) rmSync(profile, { recursive: true, force: true });
console.log(`log build/logs/web_play_${tag}.log (${lines.length} lines)`);
// A gate that cannot fail proves nothing: any web/gate.mjs line (STOP, Aborted, RuntimeError, JS or page error, ...) or a page crash exits 1.
if (stop) { console.log('FAIL: stop line or page crash'); process.exitCode = 1; }
