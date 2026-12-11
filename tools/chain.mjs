// Single-session campaign chain for Max Payne 2 (headless headless Chrome, Playwright from this repo's node_modules).
// Based on web/play.mjs (reference only; not modified).
// Boots once into 03_First_Hospital (with RN_HEAPPEAK=1) and chains level-to-level through 21_The_Manor_B
// without reloading the page, by enabling the game's -developer flag (0x00556853, MaxPayne2.exe 0x4042c0/0x41ec90),
// opening the in-game console (DIK_GRAVE 0x29), and typing each level's real end-of-level message batch from
// MP2_Init.ras/messagebatches.txt (maxpayne_gamemode->gm_sendmessagebatch(<level>_end);) so the game itself
// plays/skips its end graphic novel and loads the next level via its own scripts.
//
// Usage: node tools/chain.mjs <baseUrl> [tag] [count]
//   e.g. node tools/chain.mjs http://127.0.0.1:5311 chain 24
// Outputs:
//   build/logs/web_chain_<tag>.log
//   build/logs/chain_<tag>.tsv
//   build/shots/chain_<tag>_NN_<level>.png
import { createRequire } from 'node:module';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');

const CAMPAIGN = [
  { level: '03_First_Hospital',          ldb: '03_first_hospital.ldb',          endBatch: 'hospital_end' },
  { level: '04_Warehouse',               ldb: '04_warehouse.ldb',               endBatch: 'warehouse_end' },
  { level: '05_First_Vodka',             ldb: '05_first_vodka.ldb',             endBatch: 'first_vodka_end' },
  { level: '06_First_Dream',             ldb: '06_first_dream.ldb',             endBatch: 'first_dream_end' },
  { level: '07_Maxs_Apartment',          ldb: '07_maxs_apartment.ldb',          endBatch: 'maxs_apartment_end' },
  { level: '07_Maxs_Apartment_B',        ldb: '07_maxs_apartment_b.ldb',        endBatch: 'maxs_apartment_b_end' },
  { level: '08_First_Address_Unknown',   ldb: '08_first_address_unknown.ldb',   endBatch: 'first_address_unknown_end' },
  { level: '09_Upper_East_Side',         ldb: '09_upper_east_side.ldb',         endBatch: 'upper_east_side_end' },
  { level: '10_Police_Station',          ldb: '10_police_station.ldb',          endBatch: 'police_station_end' },
  { level: '11_Second_Address_Unknown',  ldb: '11_second_address_unknown.ldb',  endBatch: 'second_au_end' },
  { level: '12_Condemned_Building',      ldb: '12_condemned_building.ldb',      endBatch: 'condemned_building_end' },
  { level: '12_Condemned_Building_B',    ldb: '12_condemned_building_b.ldb',    endBatch: 'condemned_building_b_end' },
  { level: '13_Construction_Site',       ldb: '13_construction_site.ldb',       endBatch: 'construction_site_end' },
  { level: '13_Construction_Site_B',     ldb: '13_construction_site_b.ldb',     endBatch: 'construction_site_b_end' },
  { level: '13_Construction_Site_C',     ldb: '13_construction_site_c.ldb',     endBatch: 'construction_site_c_end' },
  { level: '14_Second_Dream',            ldb: '14_second_dream.ldb',            endBatch: 'second_dream_end' },
  { level: '15_Second_Hospital',         ldb: '15_second_hospital.ldb',         endBatch: 'second_hospital_end' },
  { level: '16_Second_Vodka',            ldb: '16_second_vodka.ldb',            endBatch: 'second_vodka_end' },
  { level: '17_Crackhouse',              ldb: '17_crackhouse.ldb',              endBatch: 'crackhouse_end' },
  { level: '18_Gognittis_Lot',           ldb: '18_gognittis_lot.ldb',           endBatch: 'gognittis_lot_end' },
  { level: '19_Third_Address_Unknown',   ldb: '19_third_address_unknown.ldb',   endBatch: 'third_au_end' },
  { level: '20_Third_Dream',             ldb: '20_third_dream.ldb',             endBatch: 'third_dream_end' },
  { level: '21_The_Manor',               ldb: '21_the_manor.ldb',               endBatch: 'manor_end' },
  { level: '21_The_Manor_B',             ldb: '21_the_manor_b.ldb',             endBatch: null },
];

const [baseUrl = 'http://127.0.0.1:5311', tag = 'run', countArg = String(CAMPAIGN.length)] = process.argv.slice(2);
const startIdx = +(process.env.START_IDX || 0);
const maxCount = Math.min(CAMPAIGN.length - startIdx, +countArg || CAMPAIGN.length);
const extraEnv = process.env.EXTRA_ENV ? ',' + process.env.EXTRA_ENV : '';
const extraQuery = process.env.EXTRA_QUERY ? '&' + process.env.EXTRA_QUERY.replace(/^[?&]+/, '') : '';
const startLevel = CAMPAIGN[startIdx].level;
const url = `${baseUrl.replace(/\/$/, '')}/?level=${startLevel}${extraQuery}&env=RN_HEAPPEAK=1${extraEnv}`;

mkdirSync('build/logs', { recursive: true });
mkdirSync('build/shots', { recursive: true });

const engine = process.env.ENGINE === 'webkit' ? 'webkit' : 'chromium';
const profile = `build/${engine}-web-chain-${process.pid}`;
rmSync(profile, { recursive: true, force: true });

const launch = engine === 'webkit'
  ? { headless: true }
  : {
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
      args: [
        '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
        '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync',
        '--disable-component-update', '--disable-background-networking',
      ],
    };

const isPhone = /device=phone/.test(extraQuery);
const ctxOpts = isPhone
  ? { ...launch, viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }
  : { ...launch, viewport: { width: 1100, height: 980 } };
const ctx = await (engine === 'webkit' ? webkit : chromium).launchPersistentContext(profile, ctxOpts);
const page = ctx.pages()[0] || await ctx.newPage();

const lines = [], tsvRows = ['nivel\testado\tsegundos\tevidencia'];
const t0 = Date.now();
const T = () => ((Date.now() - t0) / 1000).toFixed(1);
let stop = false, stopReason = '', presents = 0, loadDoneCount = 0, loadStartCount = 0;
let lastLoadLine = '', lastHeapPeak = '';
let creditsOpened = false, creditsClosed = false;
const note = s => lines.push(`${T()} ${s}`);

page.on('console', m => {
  const s = m.text();
  note(s);
  if (/^level load: start/.test(s)) loadStartCount++;
  if (/^level load: done/.test(s)) { loadDoneCount++; lastLoadLine = s; }
  if (/^heap peak:/.test(s)) lastHeapPeak = s;
  if (/^bink: BinkOpen.*credits/i.test(s)) creditsOpened = true;
  if (/^bink: BinkClose/.test(s) && creditsOpened) creditsClosed = true;
  const p = /^d3d8 Present (\d+)/.exec(s);
  if (p) presents = +p[1];
  if (/^STOP|Aborted\(|RuntimeError/.test(s)) {
    note('[chain] stop line seen');
    stop = true;
    stopReason = s;
  }
});
page.on('pageerror', e => { note('pageerror: ' + e.message); stop = true; stopReason = 'pageerror: ' + e.message; });
page.on('crash', () => { note('[chain] page crashed'); stop = true; stopReason = 'page crashed'; });

const logPath = `build/logs/web_chain_${tag}.log`;
const tsvPath = `build/logs/chain_${tag}.tsv`;
const save = () => {
  writeFileSync(logPath, lines.join('\n') + '\n');
  writeFileSync(tsvPath, tsvRows.join('\n') + '\n');
};
const wait = ms => page.waitForTimeout(ms);

async function shot(name) {
  const p = `build/shots/chain_${tag}_${name}.png`;
  await page.locator('#screen').screenshot({ path: p }).catch(e => note('[chain] shot failed ' + e.message));
  note(`[chain] shot ${p} (present ${presents})`);
  console.log(`${T()} s  ${p}  present ${presents}`);
  save();
  return p;
}

// Guest RAM inspection (see docs/chain.md for full disassembly proofs & pitfalls):
//   theApp = /* 0x00556738 */, modeSwitch = [theApp + 0xa8]
//   activeMode = [modeSwitch + 0x19], nextMode = [modeSwitch + 0x1d]
//   consoleMode = [modeSwitch + 0x90] /* MaxPayne2.exe 0x418caa */,
//   consoleState = [consoleMode + 0x98] /* X_ModesMFC 0x11a0dca0 getState, 0x11a0dc90 isActive: != 0 */
//   DAT_00556853 = -developer flag /* MaxPayne2.exe 0x404348 / 0x4044e0 / 0x41ec90 */
//   MP_GameMode (vtable /* 0x004ed024 */):
//     +0xe8 pendingLoad /* 0x4688cf */ (1=new level, 2=save, 0=idle)
//     +0x128 pendingLevel std::string /* 0x468952 */
//     +0x160 X_SharedDBLevel* /* 0x4674ef */ -> +0x54 std::string levelFilename /* X_SharedDBMFC 0x10c109c0 */
//     +0xaa X_CameraImplementation -> +0x61 camPathState (0 or 4 = free)
//     +0x1344 skippingCutscene, +0x134c skipStartBlock (f32), +0x124c ctrlFree
//   /* 0x121a7aa0 */ X_Crosshair::s_bCameraPathRunning
const readState = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  if (!gmem || M.HEAPU8[(gmem + 0x400000) >>> 0] !== 0x4d || M.HEAPU8[(gmem + 0x400001) >>> 0] !== 0x5a) return null;
  const H = M.HEAPU8;
  const u8 = va => H[(gmem + va) >>> 0];
  const u32 = va => { const p = (gmem + va) >>> 0; return (H[p] | (H[p + 1] << 8) | (H[p + 2] << 16) | (H[p + 3] << 24)) >>> 0; };
  const f32 = va => new DataView(H.buffer, (gmem + va) >>> 0, 4).getFloat32(0, true);
  const stdStr = va => {
    if (!va || va < 0x10000) return '';
    const len = u32(va + 0x14), cap = u32(va + 0x18);
    if (len > 256 || cap > 4096) return '';
    const src = cap >= 16 ? u32(va + 0x04) : (va + 0x04);
    if (!src || src < 0x10000) return '';
    let s = '';
    for (let i = 0; i < len; i++) {
      const c = u8(src + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const ms = u32(0x00556738 + 0xa8);
  if (!ms) return { mode: 'boot' };
  const active = u32(ms + 0x19), next = u32(ms + 0x1d);
  const con = u32(ms + 0x90);
  const conState = con ? u32(con + 0x98) : 0;
  const dev = u8(0x00556853);
  if (!active) return { mode: 'none', next, conState, dev };
  const vt = u32(active);
  if (vt === 0x004eea24) {
    const ui = u32(active + 0x107);
    return {
      mode: 'novel', next, conState, dev,
      autoplay: u8(active + 0x130), escRel: u8(active + 0x135),
      cx: ui ? f32(ui + 0x1a0) : -1, cy: ui ? f32(ui + 0x1a4) : -1,
    };
  }
  if (vt === 0x004ed024) {
    const cam = u32(active + 0xaa);
    const lvlPtr = u32(active + 0x160);
    const levelFile = lvlPtr ? stdStr(lvlPtr + 0x54) : '';
    const pendingLevel = stdStr(active + 0x128);
    return {
      mode: 'game', next, conState, dev,
      pendingLoad: u32(active + 0xe8),
      pendingLevel,
      levelFile,
      camState: cam ? u32(cam + 0x61) : 0,
      camPath: u8(0x121a7aa0),
      skipping: u8(active + 0x1344),
      skipBlock: f32(active + 0x134c),
      ctrlFree: u8(active + 0x124c),
      dead: u8(active + 0x12d1),
    };
  }
  if (vt === 0x004e9c34) return { mode: 'menu', next, conState, dev };
  return { mode: '0x' + vt.toString(16), next, conState, dev };
}).catch(() => null);

const clearSkipBlock = () => page.evaluate(() => {
  const M = window.RN_M, H = M.HEAPU8, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  const u32 = va => new DataView(H.buffer, (gmem + va) >>> 0, 4).getUint32(0, true);
  const ms = u32(0x00556738 + 0xa8), active = ms && u32(ms + 0x19);
  if (active && u32(active) === 0x004ed024) new DataView(H.buffer, (gmem + active + 0x134c) >>> 0, 4).setFloat32(0, 0, true);
}).catch(() => {});

const enableDevFlag = () => page.evaluate(() => {
  const M = window.RN_M, gmem = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
  M.HEAPU8[(gmem + 0x00556853) >>> 0] = 1;
});

const nudge = (dx, dy) => page.evaluate(([dx, dy]) => {
  const M = window.RN_M, b = M._rn_input_ring() >>> 2;
  Atomics.add(M.HEAP32, b + 2, dx); Atomics.add(M.HEAP32, b + 3, dy);
}, [dx, dy]);

// Direct DIK event injection into the shared input ring (host/input.c): bypasses web/input.js Mac remaps
// (Backquote -> F3, Minus -> F4) so real DIK_GRAVE (0x29), DIK_MINUS (0x0c), etc. reach DirectInput & WM_CHAR.
const ringKey = (dik, down) => page.evaluate(([dik, down]) => {
  const M = window.RN_M, b = M._rn_input_ring() >>> 2, H = M.HEAP32;
  const head = Atomics.load(H, b), tail = Atomics.load(H, b + 1);
  if (head - tail >= 1024) return false;
  H[b + 8 + (head % 1024)] = (down ? 0x100 : 0) | (dik & 0xff);
  Atomics.store(H, b, head + 1);
  return true;
}, [dik, down]);

async function tapDik(dik, holdMs = 50) {
  await ringKey(dik, true);
  await wait(holdMs);
  await ringKey(dik, false);
}

// US keyboard DIK map matching host/input.c:13-30
const CHAR_DIK = {
  '1': [0x02, 0], '2': [0x03, 0], '3': [0x04, 0], '4': [0x05, 0], '5': [0x06, 0],
  '6': [0x07, 0], '7': [0x08, 0], '8': [0x09, 0], '9': [0x0a, 0], '0': [0x0b, 0],
  '(': [0x0a, 1], ')': [0x0b, 1], '-': [0x0c, 0], '_': [0x0c, 1], '=': [0x0d, 0], '+': [0x0d, 1],
  'q': [0x10, 0], 'w': [0x11, 0], 'e': [0x12, 0], 'r': [0x13, 0], 't': [0x14, 0],
  'y': [0x15, 0], 'u': [0x16, 0], 'i': [0x17, 0], 'o': [0x18, 0], 'p': [0x19, 0],
  'a': [0x1e, 0], 's': [0x1f, 0], 'd': [0x20, 0], 'f': [0x21, 0], 'g': [0x22, 0],
  'h': [0x23, 0], 'j': [0x24, 0], 'k': [0x25, 0], 'l': [0x26, 0], ';': [0x27, 0], ':': [0x27, 1],
  'z': [0x2c, 0], 'x': [0x2d, 0], 'c': [0x2e, 0], 'v': [0x2f, 0], 'b': [0x30, 0],
  'n': [0x31, 0], 'm': [0x32, 0], ',': [0x33, 0], '<': [0x33, 1], '.': [0x34, 0], '>': [0x34, 1],
  '/': [0x35, 0], ' ': [0x39, 0], '"': [0x28, 1], "'": [0x28, 0], '\\': [0x2b, 0],
};

async function typeConsoleText(str) {
  let shiftDown = false;
  for (const ch of str) {
    const low = ch.toLowerCase();
    let entry = CHAR_DIK[ch];
    if (!entry && CHAR_DIK[low]) entry = [CHAR_DIK[low][0], ch !== low ? 1 : 0];
    if (!entry) throw new Error('unmapped char: ' + ch);
    const [dik, needShift] = entry;
    if (needShift && !shiftDown) { await ringKey(0x2a, true); shiftDown = true; await wait(20); }
    else if (!needShift && shiftDown) { await ringKey(0x2a, false); shiftDown = false; await wait(20); }
    await ringKey(dik, true);
    await wait(20);
    await ringKey(dik, false);
    await wait(20);
  }
  if (shiftDown) { await ringKey(0x2a, false); await wait(20); }
}

async function closeConsole(deadline) {
  let st = await readState();
  for (let tries = 0; tries < 6 && st && st.conState !== 0 && !stop && Date.now() < deadline; tries++) {
    // Do not queue toggle keys while a level load is running (guest thread blocked in FUN_004688b0).
    if (st.pendingLoad) {
      await wait(300);
      st = await readState();
      continue;
    }
    await tapDik(0x29, 60);
    for (let k = 0; k < 20 && Date.now() < deadline; k++) {
      await wait(100);
      st = await readState();
      if (!st || st.conState === 0) return true;
      if (st.pendingLoad) break;
    }
  }
  return !st || st.conState === 0;
}

async function sendConsoleCommand(cmd, deadline, debugShotTag = '') {
  await enableDevFlag();
  let st = await readState();
  // X_OverlaidModeBase::isActive checks [con+0x98] != 0; interactive console open = 1 (0 = closed, 2 = passive).
  for (let tries = 0; tries < 5 && (!st || st.conState === 0) && !stop && Date.now() < deadline; tries++) {
    await tapDik(0x29, 60);
    for (let k = 0; k < 30 && Date.now() < deadline; k++) {
      await wait(100);
      st = await readState();
      if (st && st.conState !== 0) break;
    }
  }
  if (!st || st.conState === 0) {
    note(`[chain] console failed to open: ${JSON.stringify(st)}`);
    return false;
  }
  note(`[chain] console open (state=${st.conState}), typing: ${cmd}`);
  await wait(200);
  await typeConsoleText(cmd);
  await wait(120);
  if (debugShotTag) await shot(debugShotTag);
  await tapDik(0x1c, 60); // Enter
  await wait(250);
  await closeConsole(deadline);
  note(`[chain] console command sent & closed: ${cmd}`);
  return true;
}

async function skipNovel(deadline) {
  let st = await readState();
  if (!st || st.mode !== 'novel') return false;
  note('[chain] novel state ' + JSON.stringify(st));
  await closeConsole(deadline);
  for (let attempt = 0; attempt < 8 && !stop && Date.now() < deadline; attempt++) {
    st = await readState();
    if (!st || st.mode !== 'novel') break;
    if (st.conState) { await closeConsole(deadline); continue; }
    if (st.next) { await wait(300); continue; }
    if (st.autoplay) {
      for (let k = 0; k < 20 && st && st.mode === 'novel' && !st.escRel; k++) { await wait(100); st = await readState(); }
      if (!st || st.mode !== 'novel') break;
      await tapDik(0x01, 100);
      for (let k = 0; k < 16; k++) {
        await wait(100);
        st = await readState();
        if (!st || st.mode !== 'novel' || (!st.autoplay && st.escRel)) break;
      }
      note('[chain] novel after pause Esc: ' + JSON.stringify(st));
    }
    if (!st || st.mode !== 'novel') break;
    if (st.next) { await wait(300); continue; }
    if (attempt < 5) {
      await tapDik(0x01, 100);
      for (let k = 0; k < 22; k++) {
        await wait(100);
        st = await readState();
        if (!st || st.mode !== 'novel' || st.next) break;
      }
      note(`[chain] novel after exit Esc (try ${attempt}): ${JSON.stringify(st)}`);
    } else {
      for (let step = 0; step < 5; step++) {
        st = await readState();
        if (!st || st.mode !== 'novel' || st.cx < 0) break;
        const dx = Math.round(455 - st.cx), dy = Math.round(445 - st.cy);
        if (Math.hypot(dx, dy) < 8) break;
        await nudge(dx, dy); await wait(400);
      }
      await page.mouse.down({ button: 'left' }); await wait(150); await page.mouse.up({ button: 'left' });
      for (let k = 0; k < 40; k++) {
        await wait(100);
        st = await readState();
        if (!st || st.mode !== 'novel' || st.next) break;
      }
      note(`[chain] novel after cursor click (try ${attempt}): ${JSON.stringify(st)}`);
    }
  }
  for (let k = 0; k < 100 && !stop && Date.now() < deadline; k++) {
    st = await readState();
    if (!st || (st.mode === 'game' && !st.next)) break;
    await wait(100);
  }
  return true;
}

async function waitForControl(expectedLdb, deadline, steadyMs = 1500) {
  let freeSince = 0, lastSpace = 0;
  while (!stop && Date.now() < deadline) {
    const st = await readState();
    if (!st) { await wait(300); continue; }
    if (st.conState) { await closeConsole(deadline); continue; }
    if (st.mode === 'novel') {
      freeSince = 0;
      await skipNovel(deadline);
      continue;
    }
    if (st.mode === 'game') {
      if (st.pendingLoad) { freeSince = 0; await wait(300); continue; }
      const curLdb = (st.levelFile || '').toLowerCase();
      if (expectedLdb && curLdb !== expectedLdb) {
        freeSince = 0;
        await wait(250);
        continue;
      }
      const inCut = st.camPath || (st.camState !== 0 && st.camState !== 4) || st.skipping;
      if (inCut) {
        freeSince = 0;
        if (!st.skipping && st.skipBlock > 0.05) await clearSkipBlock();
        if (!st.skipping && Date.now() - lastSpace > 1200) {
          lastSpace = Date.now();
          await tapDik(0x39, 100); // Space
          note('[chain] cutscene Space ' + JSON.stringify(st));
        }
        await wait(350);
      } else if (!st.next) {
        if (!freeSince) freeSince = Date.now();
        if (Date.now() - freeSince >= steadyMs) {
          note('[chain] control ready ' + JSON.stringify(st));
          return st;
        }
        await wait(250);
      } else {
        freeSince = 0;
        await wait(250);
      }
    } else {
      freeSince = 0;
      await wait(300);
    }
  }
  return null;
}

try {
  console.log(`[chain] goto ${url} (${maxCount} levels starting at ${startLevel})`);
  note(`[chain] start url=${url} count=${maxCount}`);
  await page.goto(url);
  const bootEnd = Date.now() + 180_000;

  // Wait for initial level load
  while (!stop && Date.now() < bootEnd) {
    if (loadDoneCount >= 1) {
      const st = await readState();
      if (st && (st.mode === 'novel' || st.mode === 'game')) break;
    }
    await wait(200);
  }
  if (stop) throw new Error('Stopped during initial boot: ' + stopReason);

  const box = await page.locator('#screen').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await wait(300);

  // Reach control in the starting level
  const firstEntry = CAMPAIGN[startIdx];
  const st0 = await waitForControl(firstEntry.ldb, Date.now() + 120_000, 1500);
  if (!st0) throw new Error(`Failed to reach control in ${firstEntry.level}`);
  const shot0 = await shot(`${String(startIdx + 1).padStart(2, '0')}_${firstEntry.level}`);
  tsvRows.push(`${firstEntry.level}\tok (inicio)\t${T()}\t${shot0}; ${lastLoadLine}; ${lastHeapPeak || 'no heap peak'}`);
  save();

  // Chain each transition i -> i+1
  for (let k = 0; k < maxCount - 1 && !stop; k++) {
    const cur = CAMPAIGN[startIdx + k];
    const nxt = CAMPAIGN[startIdx + k + 1];
    const stepT0 = Date.now();
    const deadline = Date.now() + 240_000;

    const cmd = `maxpayne_gamemode->gm_sendmessagebatch(${cur.endBatch});`;
    console.log(`[chain] ${T()} s  transition ${cur.level} -> ${nxt.level} via ${cur.endBatch}`);
    note(`[chain] === TRANSITION ${cur.level} -> ${nxt.level} (batch ${cur.endBatch}) ===`);

    const debugConShot = (k === 0 && process.env.SHOT_CONSOLE === '1') ? '00_console_proof' : '';
    const sent = await sendConsoleCommand(cmd, deadline, debugConShot);
    if (!sent) {
      const dt = ((Date.now() - stepT0) / 1000).toFixed(1);
      tsvRows.push(`${cur.level}->${nxt.level}\tfalla\t${dt}\tconsole open failed`);
      save();
      throw new Error(`Console failed on ${cur.level}`);
    }

    // Wait for the game itself to finish any end graphic novel, load nxt.ldb (verified in guest RAM
    // via [MP_GameMode+0x160]+0x54 levelFile === nxt.ldb), skip nxt's begin graphic novel + opening cutscene,
    // and reach steady live control in nxt.
    const steadyMs = nxt.level === '21_The_Manor_B' ? 500 : 1000;
    const stNxt = await waitForControl(nxt.ldb, deadline, steadyMs);
    const dt = ((Date.now() - stepT0) / 1000).toFixed(1);
    if (!stNxt || stop) {
      const stFail = await readState();
      const errShot = await shot(`FAIL_${nxt.level}`);
      const reason = stop ? stopReason : `timeout reaching ${nxt.ldb} (st=${JSON.stringify(stFail)}, lastLoad=${lastLoadLine})`;
      note(`[chain] FAIL ${cur.level}->${nxt.level}: ${reason}`);
      tsvRows.push(`${cur.level}->${nxt.level}\tfalla\t${dt}\t${errShot}; ${reason}`);
      save();
      throw new Error(reason);
    }

    const shotN = await shot(`${String(startIdx + k + 2).padStart(2, '0')}_${nxt.level}`);
    const ev = `${shotN}; ldb=${stNxt.levelFile}; ${lastLoadLine}; ${lastHeapPeak || 'heap unchanged'}${stNxt.dead ? '; player dead' : ''}`;
    tsvRows.push(`${cur.level}->${nxt.level}\tok\t${dt}\t${ev}`);
    save();
    console.log(`[chain] OK ${cur.level} -> ${nxt.level} in ${dt} s (${stNxt.levelFile}) ${lastHeapPeak}`);
  }

  // Optional finale (opt-in WITH_CREDITS=1, unverified; see docs/chain.md):
  // fire 21_The_Manor_B's end_message_machine -> credits.bik -> menu
  if (!stop && startIdx + maxCount === CAMPAIGN.length && process.env.WITH_CREDITS === '1') {
    const endT0 = Date.now();
    const deadline = Date.now() + 90_000;
    note('[chain] === FINALE 21_The_Manor_B -> credits.bik -> menu ===');
    console.log(`[chain] ${T()} s  finale 21_The_Manor_B -> credits -> menu`);
    const sent = await sendConsoleCommand('::end_combat::end_message_machine->fsm_send(start_end_sequence);', deadline);
    if (sent) {
      while (!stop && !creditsOpened && Date.now() < deadline) await wait(250);
      if (creditsOpened) {
        await wait(1200);
        const crShot = await shot('25_credits');
        await tapDik(0x01, 120); // Esc to end credits and return to menu
        let inMenu = false;
        while (!stop && Date.now() < deadline) {
          const st = await readState();
          if (st && st.mode === 'menu') { inMenu = true; break; }
          if (!creditsClosed) await tapDik(0x01, 100);
          await wait(300);
        }
        const dt = ((Date.now() - endT0) / 1000).toFixed(1);
        const mShot = inMenu ? await shot('26_menu_after_credits') : '';
        tsvRows.push(`21_The_Manor_B->credits->menu\t${inMenu ? 'ok' : 'parcial'}\t${dt}\t${crShot}${mShot ? '; ' + mShot : ''}; creditsOpened=${creditsOpened}; creditsClosed=${creditsClosed}; ${lastHeapPeak}`);
        save();
        console.log(`[chain] FINALE ${inMenu ? 'OK' : 'PARTIAL'} in ${dt} s`);
      } else {
        const dt = ((Date.now() - endT0) / 1000).toFixed(1);
        note('[chain] finale did not open credits.bik within timeout');
        tsvRows.push(`21_The_Manor_B->credits->menu\tfalla\t${dt}\tcredits.bik not opened`);
        save();
      }
    }
  }

  note(`[chain] COMPLETED ${maxCount} levels in ${T()} s, stop=${stop}, loadDone=${loadDoneCount}`);
  console.log(`[chain] DONE ${maxCount} levels in ${T()} s  log=${logPath}  tsv=${tsvPath}`);
  save();
} catch (err) {
  note('[chain] ERROR: ' + (err?.stack || err));
  console.error('[chain] ERROR:', err?.message || err);
  save();
  process.exitCode = 1;
} finally {
  await ctx.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}
