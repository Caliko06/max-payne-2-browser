// Ghost driver for the MP2 web build: plays a story level in headless Chrome (headless Chrome, muted) from its start to its
// natural exit, with the player's own inputs only (keys, mouse counts, buttons into web/input.js's ring). No god mode,
// no RN_JUMP, no teleport, no console lines: it reads the game from guest RAM (MEM below, every offset with its proof)
// and presses what a player would press.
// Usage: node tools/ghost/ghost.mjs --url "http://127.0.0.1:<port>/?level=07_Maxs_Apartment_B" [--secs 900] [--out build/ghost/<tag>]
// Out: <out>/run.log (driver + page console), <out>/state.tsv (one row per 0.5 s), <out>/report.json, <out>/NN_<what>.png.
// The exit: the level's own end batch queues gm_init(<next>) -> MaxPayne_GameMode pendingLoad [GM+0xe8] = 1 with the next
// level's name at [GM+0x128] (docs/chain.md). That is the finish line; tools/ghost/exits.json names the next level.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildGraph, nearest, route, block, reach } from './nav.mjs';
// Playwright: this repo's node_modules (npm install).
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const opt = { url: '', secs: 900, out: '' };
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
opt.secs = +opt.secs;
const LEVEL = (new URL(opt.url).searchParams.get('level') || '').replace(/[^\w]/g, '');
if (!LEVEL) { console.error('--url needs ?level=<name>'); process.exit(2); }
opt.out ||= `build/ghost/${LEVEL}_${Date.now().toString(36)}`;
fs.mkdirSync(opt.out, { recursive: true });
const EXITS = (() => { try { return JSON.parse(fs.readFileSync(new URL('./exits.json', import.meta.url))); } catch { return {}; } })();
const NEXT = EXITS[LEVEL]?.next || '';
// Story milestones in order (tools/ghost/exits.json ff: the level's own cinematic triggers): navigation goals only.
const MILES = (EXITS[LEVEL]?.ff || []).map(f => f.t.replace(/\.[^.:]*$/, ''));

const T0 = Date.now(), T = () => (Date.now() - T0) / 1000;
const logf = fs.openSync(path.join(opt.out, 'run.log'), 'w');
const say = s => { const l = `${T().toFixed(1)} ${s}`; console.log(l); fs.writeSync(logf, l + '\n'); };
const tsv = fs.openSync(path.join(opt.out, 'state.tsv'), 'w');
fs.writeSync(tsv, 't\troom\tx\ty\tz\thp\tweapon\talive\tvisible\ttarget\tdoing\n');

// Guest RAM layout (MP2 v1.01, preferred image bases, census/images.json). Proofs: capstone on build/img.
const MEM = `({
  app: 0x556738,            // theApp; [app+0xa8] mode switch, [switch+0x19] active mode (web/play.mjs, host/d3d8.c level_loading)
  vtGame: 0x4ed024, vtNovel: 0x4eea24, vtMenu: 0x4e9c34,
  pending: 0xe8,            // MP_GameMode pendingLoad (0x4688cf): 1 new level, 2 saved game
  pendLevel: 0x128,         // std::string next level name (0x468952)
  levelDB: 0x160,           // X_SharedDBLevel*; +0x54 level filename (0x4674ef, X_SharedDBMFC 0x10c109c0)
  cam: 0xaa,                // X_CameraImplementation*; +0x61 path state (web/play.mjs)
  camPath: 0x121a7aa0,      // X_Crosshair::s_bCameraPathRunning (u8)
  skipBlock: 0x134c,        // f32 cutscene skip block (web/play.mjs)
  playerW: 0x10a8,          // [GM+0x10a8]+4 = the player's X_Character (0x451a1b..0x451a21 compares the list entry to it)
  chars: 0x10c4,            // character list: node = [GM+0x10c4]; while [node+4]: X_Character [node+0xc], node = [node+4] (0x4518f1..0x451a42)
  // X_Character (X_GameObjectsMFC.dll): X_LevelRuntimeObjectBase at +0x30 (0x451913 passes C+0x30 to isRenderedThisFrame)
  room: 0x34,               // [B+4] getCurrentRoom 0x11401440
  rot: 0x38,                // B+8 3x3 rotation, row 2 = forward (measured: W moved along it), row 0 = right
  pos: 0x5c,                // B+0x2c getPosition 0x11401aa0 (feet)
  name: 0x94,               // B+0x64 std::string getName 0x11401420
  rendered: 0x90,           // B+0x60 frame stamp == [0x1141a440]: isRenderedThisFrame 0x114014b0
  frameStamp: 0x1141a440,
  health: 0x28a,            // f32 [C+0x1e2+0xa8]: getHealth 0x1200de10 -> 0x12055c80
  dead: 0x15c,              // u8 isCharacterDead 0x1200e230
  hidden: 0x15d,            // u8 isHidden 0x1200d7a0
  weapon: 0x274,            // [C+0x1e2+0x92] getCurrentPrimaryWeaponID 0x1200def0 -> 0x12055a00
  bt: 0x2bd,                // u8 [C+0x1e2+0xdb] X_CharacterProperties::usingBulletTime 0x12055fa0
  pitch: 0x1f0,             // f32 aim pitch, radians, + = down (moves 6.4e-3 per mouse count; = [[C+0x354]+0x14], getAimSetupObject 0x1200d7b0)
  ai: 0x4f0c04,             // AI system vtable (ctor 0x4af260); nodes vector [S+0x11]..[S+0x15] (0x4aeed5)
  // AI node (ctor template 0x5595c0, filled by 0x46b1e0 from X_LevelWaypoint i): index u32 +0xc, 4x3 matrix at +0x11
  // (translation +0x35), room +0x41 (getRoom of the waypoint's room index), neighbour indices vector +0x49..+0x4d (0x4bb340)
  nIdx: 0xc, nPos: 0x35, nRoom: 0x41, nNb: 0x49,
  // X_LevelRuntimeRoom (X_LevelRuntimeMFC.dll): exits vector [R+8]..[R+0xc] (0x11405460), X_LevelRoom [R+0x14] name +4
  // (0x11404d70 -> 0x1120bed0), room container [R+0x18] rooms [K+4]..[K+8] (0x11408600), bbox min +0x38 max +0x44.
  // X_LevelRuntimeExit: centre +0x10 (0x11409920), radius +0x1c, X_LevelExit [X+0x24] destination room index u16 +0x2e.
})`;

const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-background-networking'],
});
const ctx = await browser.newContext({ viewport: { width: 1100, height: 980 } });
const page = await ctx.newPage();
let stopped = '';
// SIGTERM/SIGINT end the run like the time limit (report, shot, browser closed), so a stop never leaves a Chrome behind.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopped = 'signal ' + sig; });
page.on('console', m => { const s = m.text(); fs.writeSync(logf, `${T().toFixed(1)} | ${s}\n`); if (/^STOP|Aborted\(|RuntimeError/.test(s)) stopped = s; });
page.on('pageerror', e => { say('pageerror ' + e.message); stopped = 'pageerror'; });
page.on('crash', () => { say('page crashed'); stopped = 'crash'; });
await page.addInitScript(mem => {
  const MEM = (0, eval)(mem);
  const G = {};
  const ctx = () => {
    const M = window.RN_M;
    if (!M || !M._rn_telem_addr) return null;
    const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
    if (!g) return null;
    const dv = new DataView(M.HEAPU8.buffer), H = M.HEAPU8, lim = H.length - g - 64;
    const ok = a => a >= 0x10000 && a < lim;
    const u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0, u8 = a => ok(a) ? H[g + a] : 0;
    const str = a => { const len = u32(a + 0x14), cap = u32(a + 0x18); if (!ok(a) || len > 120) return ''; const p = cap >= 16 ? u32(a + 4) : a + 4; let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(u8(p + i)); return s; };
    const v3 = a => [f32(a), f32(a + 4), f32(a + 8)];
    return { u32, f32, u8, str, v3 };
  };
  const gameMode = m => {
    const ms = m.u32(MEM.app + 0xa8), act = ms ? m.u32(ms + 0x19) : 0;
    return { act, vt: act ? m.u32(act) : 0 };
  };
  G.read = () => {
    const m = ctx(); if (!m) return null;
    const { act, vt } = gameMode(m);
    const s = { mode: vt === MEM.vtGame ? 'game' : vt === MEM.vtNovel ? 'novel' : vt === MEM.vtMenu ? 'menu' : vt ? 'x' + vt.toString(16) : 'none' };
    if (vt === MEM.vtNovel) { const ui = m.u32(act + 0x107); s.autoplay = m.u8(act + 0x130); s.escRel = m.u8(act + 0x135); s.cx = ui ? m.f32(ui + 0x1a0) : -1; s.cy = ui ? m.f32(ui + 0x1a4) : -1; }
    if (vt !== MEM.vtGame) return s;
    const gm = act;
    s.pending = m.u32(gm + MEM.pending); s.pendLevel = s.pending ? m.str(gm + MEM.pendLevel) : '';
    const db = m.u32(gm + MEM.levelDB); s.ldb = db ? m.str(db + 0x54) : '';
    const cam = m.u32(gm + MEM.cam); s.camState = cam ? m.u32(cam + 0x61) : 0; s.camPath = m.u8(MEM.camPath);
    s.skipBlock = m.f32(gm + MEM.skipBlock);
    const stamp = m.u32(MEM.frameStamp);
    const ch = C => ({ C, name: m.str(C + MEM.name), pos: m.v3(C + MEM.pos), hp: m.f32(C + MEM.health), dead: m.u8(C + MEM.dead), hidden: m.u8(C + MEM.hidden),
      room: m.u32(C + MEM.room), vis: m.u32(C + MEM.rendered) === stamp });
    const pw = m.u32(gm + MEM.playerW), P = pw ? m.u32(pw + 4) : 0;
    if (P) { s.p = ch(P); const r = [...Array(9).keys()].map(i => m.f32(P + MEM.rot + 4 * i)); s.p.fwd = [r[6], r[7], r[8]]; s.p.right = [r[0], r[1], r[2]];
      s.p.pitch = m.f32(P + MEM.pitch); s.p.weapon = m.u32(P + MEM.weapon) | 0; s.p.bt = m.u8(P + MEM.bt); }
    s.en = [];
    for (let n = m.u32(gm + MEM.chars), k = 0; n && m.u32(n + 4) && k < 256; n = m.u32(n + 4), k++) { const C = m.u32(n + 0xc); if (C && C !== P) s.en.push(ch(C)); }
    return s;
  };
  // The AI network and the rooms, once per level.
  G.nav = () => {
    const m = ctx(); if (!m) return null;
    const { act, vt } = gameMode(m); if (vt !== MEM.vtGame) return null;
    const M = window.RN_M, lim = Math.min(0x7ff00000, M.HEAPU8.length - (M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0) - 64);
    let S = 0;
    for (let a = 0x14000000; a < lim && !S; a += 4) if (m.u32(a) === MEM.ai && m.u32(a + 0x11) && m.u32(a + 0x15) > m.u32(a + 0x11)) S = a;
    if (!S) return null;
    const nodes = [];
    for (let p = m.u32(S + 0x11), e = m.u32(S + 0x15); p < e && nodes.length < 20000; p += 4) {
      const N = m.u32(p), nb = [];
      for (let q = m.u32(N + MEM.nNb), qe = m.u32(N + MEM.nNb + 4); q && q < qe && nb.length < 64; q += 4) nb.push(m.u32(q));
      nodes.push({ i: m.u32(N + MEM.nIdx), pos: m.v3(N + MEM.nPos), room: m.u32(N + MEM.nRoom), nb });
    }
    const pw = m.u32(act + MEM.playerW), P = pw ? m.u32(pw + 4) : 0, R0 = P ? m.u32(P + MEM.room) : 0, K = R0 ? m.u32(R0 + 0x18) : 0;
    const rooms = [];
    for (let p = m.u32(K + 4), e = m.u32(K + 8); K && p < e; p += 4) {
      const R = m.u32(p), lr = m.u32(R + 0x14), ex = [];
      for (let q = m.u32(R + 8), qe = m.u32(R + 0xc); q && q < qe; q += 4) { const X = m.u32(q), LE = m.u32(X + 0x24); ex.push({ c: m.v3(X + 0x10), r: m.f32(X + 0x1c), to: LE ? m.u8(LE + 0x2e) | (m.u8(LE + 0x2f) << 8) : -1 }); }
      // Objects in the room (triggers, FSMs, waypoints...): list head [R+0x1c] (getFirstContainedObject 0x11404ce0), next = [node],
      // object = [node+8] (getNextContainedObject 0x11404cf0); X_LevelRuntimeObjectBase name +0x64, position +0x2c.
      const obj = [];
      for (let n = m.u32(R + 0x1c), k = 0; n && k < 4000; n = m.u32(n), k++) { const o = m.u32(n + 8); if (!o) continue; const nm = m.str(o + 0x64); if (nm) obj.push({ name: nm, pos: m.v3(o + 0x2c) }); }
      rooms.push({ R, name: lr ? m.str(lr + 4) : '', min: m.v3(R + 0x38), max: m.v3(R + 0x44), ex, obj });
    }
    return { S, nodes, rooms };
  };
  window.GHOST = G;
}, MEM);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = () => page.evaluate(() => window.GHOST.read()).catch(() => null);
const DIK = { ESC: 0x01, TAB: 0x0f, R: 0x13, E: 0x12, W: 0x11, A: 0x1e, S: 0x1f, D: 0x20, SPACE: 0x39, ENTER: 0x1c, LSHIFT: 0x2a, C: 0x2e, F5: 0x3f, K2: 0x03, K3: 0x04, K4: 0x05 };
const held = new Set();
const key = (d, down) => page.evaluate(([d, k]) => window.__mpInput?.key(d, k), [d, down]).catch(() => {});
async function hold(d, on) { if (on === held.has(d)) return; on ? held.add(d) : held.delete(d); await key(d, on); }
async function tap(d, ms = 120) { await key(d, true); await sleep(ms); await key(d, false); }
let fireOn = false;
const button = (b, down) => page.evaluate(([b, d]) => window.__mpInput?.button(b, d), [b, down]).catch(() => {});
async function fire(on) { if (on === fireOn) return; fireOn = on; await button(0, on); }
const move = (dx, dy) => page.evaluate(([x, y]) => window.__mpInput?.move(x, y), [dx, dy]).catch(() => {});
async function releaseAll() { for (const d of [...held]) await hold(d, false); await fire(false); }
let shotN = 0;
async function shot(what) {
  const p = path.join(opt.out, `${String(++shotN).padStart(2, '0')}_${what}.png`);
  await page.locator('#screen').screenshot({ path: p }).catch(e => say('shot failed ' + e.message));
  say(`shot ${p}`);
  return p;
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = v => Math.atan2(v[0], v[2]);
const dxz = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const d3h = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * 1.5, a[2] - b[2]);
const RAD_PER_COUNT_X = 6.30e-3, RAD_PER_COUNT_Y = 6.40e-3;   // measured: +300 counts turned 1.891 rad; +200 pitched 1.281
const NPC = /hooker|boozehound|e_dead|civil|npc|nurse|bum|cop|winterson|mona|vlad|vinnie/i;
const isFoe = e => !e.dead && !e.hidden && e.hp > 0 && !NPC.test(e.name);

// Aim at a point: yaw and pitch error to it from the player's eye, in radians.
const EYE_H = 1.45, CHEST_H = 1.25, AIM_DH = [0, 0.4, -0.5];
let aimH = 0;
function aimErr(s, tgt) {
  const p = s.p.pos, eye = [p[0], p[1] + EYE_H, p[2]], t = [tgt[0], tgt[1] + CHEST_H + AIM_DH[aimH], tgt[2]];
  const yawE = wrap(Math.atan2(t[0] - eye[0], t[2] - eye[2]) - yawOf(s.p.fwd));
  const want = Math.atan2(eye[1] - t[1], Math.max(Math.hypot(t[0] - eye[0], t[2] - eye[2]), 0.3));
  return [yawE, want - s.p.pitch];
}
async function aim(s, tgt, gain = 0.55, maxc = 220) {
  const [ye, pe] = aimErr(s, tgt);
  const cx = Math.max(-maxc, Math.min(maxc, ye / RAD_PER_COUNT_X * gain)), cy = Math.max(-maxc, Math.min(maxc, pe / RAD_PER_COUNT_Y * gain));
  if (Math.abs(cx) >= 1 || Math.abs(cy) >= 1) await move(Math.round(cx), Math.round(cy));
  return [ye, pe];
}
// Hold the move keys that push the player toward a point (world xz), whatever way he faces.
async function steer(s, tgt, on = true) {
  const v = [tgt[0] - s.p.pos[0], tgt[2] - s.p.pos[2]], l = Math.hypot(...v) || 1;
  const f = s.p.fwd, r = s.p.right;
  const cf = (v[0] * f[0] + v[1] * f[2]) / l, cr = (v[0] * r[0] + v[1] * r[2]) / l;
  await hold(DIK.W, on && cf > 0.38); await hold(DIK.S, on && cf < -0.38);
  await hold(DIK.D, on && cr > 0.38 * RIGHT); await hold(DIK.A, on && cr < -0.38 * RIGHT);
}
let RIGHT = 1;   // +1 when D moves along rotation row 0 (checked once at the first control)

// --- the run ---
const rep = { level: LEVEL, next: NEXT, url: opt.url, start: new Date().toISOString(), kills: 0, deaths: 0, painkillers: 0, hp: [], shots: [], events: [] };
const ev = (what, extra = {}) => { const e = { t: +T().toFixed(1), what, ...extra }; rep.events.push(e); say('EVENT ' + what + ' ' + JSON.stringify(extra)); };
const writeRep = () => fs.writeFileSync(path.join(opt.out, 'report.json'), JSON.stringify(rep, null, 1));

await page.goto(opt.url);
say(`page ${opt.url}, level ${LEVEL}, next ${NEXT || '?'}`);
let focused = false;
async function focus() { const b = await page.locator('#screen').boundingBox(); if (b) { await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); focused = true; } }

// Graphic novel: Escape pauses autoplay, a second Escape leaves to the game (web/play.mjs skipNovel, 0x485148..0x485459).
let novelT = 0;
async function novel(s) {
  if (Date.now() - novelT < 1200) return;
  novelT = Date.now();
  await tap(DIK.ESC, 120);
}

let g = null, rooms = null, roomName = new Map(), visited = new Set(), path0 = null, pi = 0, goalKey = '', lastProg = { t: Date.now(), d: Infinity }, stuckN = 0;
let target = null, targetT = 0, lastHpT = 0, strafeT = 0, strafeDir = 1, pkT = 0, rowT = 0, lastAlive = -1, deadSince = 0, saveT = 0, ctlSince = 0, spaceT = 0;
let onMsT = 0, segY = null, segI = -1, miles = [], mi = 0, lookAt = null, loading = false, deathKeyT = 0, pkNone = false, pkHp = 0, quietT = 0, savedAt = -1, btT = 0, goalT = 0;
let seen = new Map(), wpnI = 0;   // foe C -> {t, pos}: last time the renderer drew it
let lastHp = -1, hitT = Date.now(), fightShot = false, cutT = 0, checkedRight = false, enHp = new Map(), loot = [];
const kills = new Set();
const end = T0 + opt.secs * 1000;
let result = 'timeout';
while (Date.now() < end) {
  if (stopped) { result = 'stopped: ' + stopped; break; }
  const s = await read();
  if (!s || s.mode === 'none' || s.mode === 'menu' || s.mode.startsWith('x')) { await sleep(300); continue; }
  if (!focused) await focus();
  if (s.mode === 'novel') { await releaseAll(); await novel(s); await sleep(200); continue; }
  // The finish line: the level's end batch asked for the next level.
  if (s.pending) {
    if (s.pending === 1 && s.pendLevel && s.pendLevel.toLowerCase() !== LEVEL.toLowerCase()) {
      await releaseAll();
      ev('exit', { pendLevel: s.pendLevel, ldb: s.ldb });
      rep.shots.push(await shot('exit'));
      result = 'exit'; rep.exit = s.pendLevel; break;
    }
    if (s.pending === 2 && !loading) { loading = true; ev('save load', { deathsSoFar: rep.deaths }); }
    await releaseAll(); await sleep(300); continue;
  }
  if (loading) { loading = false; path0 = null; g && g.blocked.clear(); enHp.clear(); target = null; pkNone = false; ev('loaded', { hp: s.p?.hp }); }
  if (!s.p) { await sleep(200); continue; }
  // Death (checked before the camera test: the death camera is a camera path too).
  if (s.p.dead || s.p.hp <= 0) {
    await releaseAll();
    const now = Date.now();
    if (!deadSince) { deadSince = now; rep.deaths++; ev('death', { room: roomName.get(s.p.room), pos: s.p.pos.map(v => +v.toFixed(1)) }); rep.shots.push(await shot('death' + rep.deaths)); }
    if (now - deadSince > 6000 && now - deathKeyT > 3000) { deathKeyT = now; await tap(DIK.ENTER); await button(0, true); await sleep(80); await button(0, false); }
    await sleep(300); continue;
  }
  if (deadSince) { deadSince = 0; path0 = null; g && g.blocked.clear(); enHp.clear(); mi = 0; savedAt = -1; loot = []; seen.clear(); ev('alive again', { hp: s.p.hp }); }
  // Cutscene or camera path: the player has no control; skip it the way a player does (Space, once the skip block is over).
  if (s.camPath || (s.camState !== 0 && s.camState !== 4)) {
    await releaseAll();
    if (!cutT) { cutT = Date.now(); ev('cutscene', { room: roomName.get(s.p.room) });
      if (miles[mi] && dxz(miles[mi].pos, s.p.pos) < 8) { ev('milestone', { t: miles[mi].t, how: 'cutscene' }); mi++; rep.shots.push(await shot('milestone' + mi)); } }
    if (s.skipBlock <= 0.05 && Date.now() - spaceT > 1500) { spaceT = Date.now(); await tap(DIK.SPACE); }
    await sleep(200); continue;
  }
  cutT = 0;
  if (!g) {
    const nv = await page.evaluate(() => window.GHOST.nav()).catch(e => ({ err: e.message }));
    if (!nv || nv.err || !nv.nodes?.length) { say('nav not ready ' + JSON.stringify(nv)?.slice(0, 200)); await sleep(1000); continue; }
    g = buildGraph(nv.nodes); rooms = nv.rooms; roomName = new Map(rooms.map(r => [r.R, r.name]));
    for (const t of MILES) { for (const r of rooms) { const o = r.obj.find(x => x.name === t); if (o) miles.push({ t, pos: o.pos, room: r.R }); } }
    say(`milestones: ${miles.map(x => x.t + ' @' + x.pos.map(v => v.toFixed(1)) + ' ' + roomName.get(x.room)).join(', ') || 'none'} (of ${MILES.length}); objects ${rooms.reduce((a, r) => a + r.obj.length, 0)}`);
    nv.rooms.forEach(r => { r.objn = r.obj.length; delete r.obj; });
    fs.writeFileSync(path.join(opt.out, 'nav.json'), JSON.stringify(nv));
    const fo = s.en.filter(e => !NPC.test(e.name) && !e.dead);
    rep.enemiesTotal = fo.length; rep.enemyNames = fo.map(e => e.name);
    say(`nav: ${nv.nodes.length} nodes, ${rooms.length} rooms; player in ${roomName.get(s.p.room)} at ${s.p.pos.map(v => v.toFixed(2))}; foes ${fo.length}: ${fo.map(e => e.name + (e.hidden ? '(hidden)' : '')).join(' ')}`);
    rep.shots.push(await shot('start'));
    ctlSince = Date.now();
  }
  const now = Date.now();
  visited.add(s.p.room);
  // Kills: a foe that was alive and now is dead.
  for (const e of s.en) if (!NPC.test(e.name)) {
    if ((e.dead || e.hp <= 0) && enHp.has(e.C) && enHp.get(e.C) > 0) { kills.add(e.name); rep.killEvents = (rep.killEvents || 0) + 1; ev('kill', { name: e.name, dead: s.en.filter(x => !NPC.test(x.name) && (x.dead || x.hp <= 0)).length }); loot.push({ pos: e.pos, t: now }); pkNone = false; }
    enHp.set(e.C, e.dead ? 0 : e.hp);
  }
  if (s.p.hp !== lastHp) { if (lastHp > 0 && s.p.hp < lastHp) ev('hurt', { hp: +s.p.hp.toFixed(0), from: +lastHp.toFixed(0) }); lastHp = s.p.hp; }
  // Painkillers when hurt (Tab), not more than one per 3 s.
  if (pkT && now - pkT > 1200 && now - pkT < 1500 && s.p.hp <= pkHp) { pkNone = true; rep.painkillers--; ev('no painkillers'); pkT = now - 1500; }
  if (s.p.hp < 110 && !pkNone && now - pkT > 3000) { pkT = now; pkHp = s.p.hp; rep.painkillers++; await tap(DIK.TAB); ev('painkiller', { hp: +s.p.hp.toFixed(0) }); }

  // Targets: live foes the renderer drew this frame (portal-visible), nearest first.
  const vis = s.en.filter(e => isFoe(e) && e.vis && !(seen.get(e.C)?.ignore > now) && Math.hypot(e.pos[0] - s.p.pos[0], e.pos[1] - s.p.pos[1], e.pos[2] - s.p.pos[2]) < 35)
    .sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos));
  let doing = '';
  if (vis.length) {
    const e = vis.find(x => x.C === target?.C) || vis[0];
    if (target?.C !== e.C) { target = e; targetT = now; hitT = now; }
    const [ye, pe] = await aim(s, e.pos);
    const close = Math.abs(ye) < 0.07 + 0.5 / Math.max(dxz(e.pos, s.p.pos), 1) && Math.abs(pe) < 0.12;
    await fire(close);
    // Strafe side to side while shooting, closing in when far.
    if (now - strafeT > 900) { strafeT = now; strafeDir = -strafeDir; }
    const d = dxz(e.pos, s.p.pos);
    for (const x of vis) seen.set(x.C, { ...seen.get(x.C), t: now, pos: x.pos });
    // Close in when far, or when 3 s of fire did not hurt it (drawn is not in line of fire: a wall, a box, a floor;
    // a6 stood 780 s firing at a foe 20 m away that never lost hp). Back off when very close.
    const sw = seen.get(e.C);   // per foe, survives the target flickering out of view
    if (sw.dmgT === undefined || e.hp < sw.hp) sw.dmgT = now;
    sw.hp = e.hp;
    // 3 s of fire that does not hurt it: maybe the clip is dry (a7 ended on '9mm Pistol 0+0' and Melee), so take
    // another weapon (keys 4, 3, 2 = SMG, shotgun, handgun slots). 6 s: it is out of line of fire, though drawn
    // (a7: 740 s firing into a pillar). Stop shooting at it for 12 s and let the network walk to it.
    if (now - sw.dmgT > 3000 && now - (sw.wpnT || 0) > 3000) { sw.wpnT = now; const k = [DIK.K4, DIK.K3, DIK.K2][wpnI++ % 3]; await tap(k); ev('weapon key', { k, weapon: s.p.weapon }); }
    if (now - sw.dmgT > 6000) { sw.ignore = now + 12000; sw.dmgT = now; ev('out of line', { name: e.name, d: +d.toFixed(1) }); }
    await hold(DIK.W, d > 14 || now - sw.dmgT > 3000); await hold(DIK.S, d < 3);
    await hold(DIK.A, strafeDir < 0); await hold(DIK.D, strafeDir > 0);
    if (enHp.get(e.C) !== undefined && e.hp < (target.hp0 ?? e.hp + 1)) hitT = now;
    target.hp0 = e.hp;
    // Not hurting it for 2.5 s of firing: aim a bit higher or lower (the hit box is the mesh, the point is a guess).
    if (fireOn && now - hitT > 2500) { aimH = (aimH + 1) % 3; hitT = now; ev('aim adjust', { h: AIM_DH[aimH] }); }
    if (!s.p.bt && now - btT > 2500) { btT = now; await button(1, true); await sleep(60); await button(1, false); ev('bullet time', { foes: vis.length }); }
    quietT = now;
    if (!fightShot) { fightShot = true; rep.shots.push(await shot('fight')); }
    doing = `fight ${e.name} d ${d.toFixed(1)} ye ${ye.toFixed(2)} pe ${pe.toFixed(2)}${fireOn ? ' FIRE' : ''}`;
    path0 = null;
  } else {
    await fire(false); target = null;
    // Ambush: a foe drawn in the last 6 s is still alive but out of sight. Wait for it facing where it was,
    // instead of walking around the corner into it (a5: 19 deaths walking into the corridor02 trio).
    // Budget: 8 s of waiting per foe, then go and get it (a foe that flickers in and out of view would hold us forever).
    const lurk = s.en.filter(e => isFoe(e) && seen.has(e.C) && !(seen.get(e.C).ignore > now) && now - seen.get(e.C).t < 6000 && dxz(seen.get(e.C).pos, s.p.pos) < 30 && (seen.get(e.C).wait || 0) < 8000)
      .sort((a, b) => seen.get(b.C).t - seen.get(a.C).t);
    if (lurk.length && !(loot.length && pkNone && s.p.hp < 90)) {
      for (const d of [DIK.W, DIK.A, DIK.D]) await hold(d, false);
      await hold(DIK.S, s.p.hp < 90);
      await aim(s, seen.get(lurk[0].C).pos);
      const w = seen.get(lurk[0].C); w.wait = (w.wait || 0) + (now - (w.lastWait && now - w.lastWait < 1000 ? w.lastWait : now)); w.lastWait = now;
      path0 = null;
      doing = `ambush ${lurk[0].name} ${((now - seen.get(lurk[0].C).t) / 1000).toFixed(1)} s`;
    } else {
    if (s.p.bt && now - quietT > 1500 && now - btT > 1500) { btT = now; await button(1, true); await sleep(60); await button(1, false); }
    // Quick save (F5) once a fight is over and the player is in shape: a death then reloads here, not at the level start.
    const deadFoes = s.en.filter(x => !NPC.test(x.name) && (x.dead || x.hp <= 0)).length;
    if (quietT && now - quietT > 3000 && deadFoes > savedAt && s.p.hp > 100) { savedAt = deadFoes; await tap(DIK.F5); ev('quicksave', { hp: +s.p.hp.toFixed(0), dead: deadFoes }); }
    // Navigation goal: a foe that is awake somewhere (hunt), else fresh loot, else a room not visited yet, else the yard.
    const start = nearest(g, s.p.pos, s.p.room);
    const dist = reach(g, start);
    let goal = null, gk = '';
    // A foe the network cannot reach (the yard of 07_Maxs_Apartment_B is its own island): stand at the portal that looks
    // into its room, on the reachable side, and face it from there.
    const vantage = e => {
      const own = nearest(g, e.pos, e.room, n => n.room === e.room);
      if (own && dist.has(own.i)) return { n: own, look: false };
      let best = null;
      for (const r of rooms) for (const x of r.ex) if (r.R === e.room || rooms[x.to]?.R === e.room) {
        const side = r.R === e.room ? rooms[x.to]?.R : r.R;
        const n = nearest(g, x.c, side, m => m.room === side && dist.has(m.i));
        if (n && (!best || dist.get(n.i) < dist.get(best.i))) best = n;
      }
      return best && { n: best, look: true };
    };
    const foes = s.en.filter(isFoe).map(e => ({ e, ...vantage(e) })).filter(x => x.n).sort((a, b) => dist.get(a.n.i) - dist.get(b.n.i));
    loot = loot.filter(l => now - l.t < 60000 && dxz(l.pos, s.p.pos) > 0.6);
    const lt = loot.map(l => ({ l, n: nearest(g, l.pos, 0) })).filter(x => x.n && dist.has(x.n.i) && dist.get(x.n.i) < 25);
    lookAt = null;
    const ms = miles[mi], msn = ms && nearest(g, ms.pos, ms.room, n => n.room === ms.room && dist.has(n.i));
    // A milestone is done when its cinematic starts nearby (cutscene branch above), or after 8 s standing on its trigger.
    if (ms && dxz(ms.pos, s.p.pos) < 1.5 && Math.abs(ms.pos[1] - s.p.pos[1]) < 2.5) { if (!onMsT) onMsT = now; else if (now - onMsT > 8000) { ev('milestone', { t: ms.t, how: 'stood 8 s' }); mi++; onMsT = 0; } } else onMsT = 0;
    const near = loot.find(l => dxz(l.pos, s.p.pos) < 3 && Math.abs(l.pos[1] - s.p.pos[1]) < 1.5);
    if (near) {   // step onto the corpse: pickups are taken by walking over them
      near.nT = near.nT || now; if (now - near.nT > 3000) loot = loot.filter(l => l !== near);
      goal = null; path0 = null; await steer(s, near.pos); doing = 'onto loot';
    } else if (lt.length) {   // always: corpses drop the ammo and guns (a7 ran dry)
      goal = lt[0].n; gk = 'loot'; }
    else if (foes.length && !foes[0].look && dist.get(foes[0].n.i) < (ms ? 25 : 60)) { goal = foes[0].n; gk = 'foe ' + foes[0].e.name; }
    else if (ms && msn) { goal = msn; gk = 'milestone ' + ms.t; if (dxz(msn.pos, s.p.pos) < 1.0) { goal = null; await steer(s, ms.pos); doing = 'onto ' + ms.t; } }
    else if (foes.length && dist.get(foes[0].n.i) < 60) { goal = foes[0].n; gk = 'foe ' + foes[0].e.name; if (foes[0].look) lookAt = foes[0].e; }
    else if (lt.length) { goal = lt[0].n; gk = 'loot'; }
    else {
      const unv = g.nodes.filter(n => !visited.has(n.room) && dist.has(n.i)).sort((a, b) => dist.get(a.i) - dist.get(b.i));
      if (unv.length) { goal = unv[0]; gk = 'explore ' + roomName.get(goal.room); }
      else if (foes.length) { goal = foes[0].n; gk = 'foe ' + foes[0].e.name; if (foes[0].look) lookAt = foes[0].e; }
    }
    if (goal && gk !== goalKey && path0 && now - goalT < 3000) { goal = null; }
    if (goal && (gk !== goalKey || !path0)) { goalT = now; path0 = route(g, start, goal); pi = 0; goalKey = gk; lastProg = { t: now, d: Infinity }; if (path0) say(`route ${gk}: ${path0.length} nodes, ${path0.len.toFixed(0)} m, ${[...new Set(path0.map(n => roomName.get(n.room)))].join(' > ')}`); }
    if (path0 && pi < path0.length) {
      // Advance past reached nodes (and any node the next one is closer than).
      // Heights count: the flights of a stairwell are stacked, so a node above or below is not reached by being over it.
      const at = n => dxz(n.pos, s.p.pos) < 0.8 && Math.abs(n.pos[1] + 0.47 - s.p.pos[1]) < 1.6;
      while (pi < path0.length - 1 && (at(path0[pi]) || (d3h(path0[pi + 1].pos, s.p.pos) < d3h(path0[pi].pos, path0[pi + 1].pos) - 0.3 && Math.abs(path0[pi + 1].pos[1] + 0.47 - s.p.pos[1]) < 1.6))) { pi++; lastProg = { t: now, d: Infinity }; }
      const n = path0[pi], d = dxz(n.pos, s.p.pos);
      if (pi === path0.length - 1 && at(n) && lookAt) { path0 = null; await steer(s, s.p.pos, false); await aim(s, lookAt.pos, 0.4); doing = 'watch ' + gk; }
      else if (pi === path0.length - 1 && at(n)) { visited.add(n.room); if (gk === 'loot') loot = loot.filter(l => dxz(l.pos, n.pos) > 2); path0 = null; await steer(s, s.p.pos, false); doing = 'arrived ' + gk; }
      else {
        // Face where we go (look straight ahead, level), walk.
        const [ye] = aimErr(s, [n.pos[0], s.p.pos[1] - CHEST_H + EYE_H, n.pos[2]]);
        await move(Math.round(Math.max(-200, Math.min(200, ye / RAD_PER_COUNT_X * 0.6))), Math.round(Math.max(-200, Math.min(200, (0 - s.p.pitch) / RAD_PER_COUNT_Y * 0.5))));
        await steer(s, n.pos);
        const d3n = d3h(n.pos, s.p.pos);
        // Heading for a node below while climbing: the wrong flight. Block the link now and route again.
        if (segY === null || segI !== pi) { segY = s.p.pos[1]; segI = pi; }
        if (n.pos[1] + 0.47 < s.p.pos[1] - 1 && s.p.pos[1] > segY + 0.6 && pi > 0) {
          block(g, path0[pi - 1].i, n.i); ev('wrong flight', { from: path0[pi - 1].i, to: n.i, y: +s.p.pos[1].toFixed(1) }); path0 = null; segY = null; lastProg = { t: now, d: Infinity }; continue; }
        if (d3n < lastProg.d - 0.15) lastProg = { t: now, d: d3n };
        else if (now - lastProg.t > 2000 && now - lastProg.t < 2200) { await tap(DIK.SPACE); }
        else if (now - lastProg.t > 5000) {
          stuckN++; const a = path0[Math.max(0, pi - 1)], b = n;
          if (a && a !== b) block(g, a.i, b.i);
          else g.dead.add(b.i);   // the start node itself is out of reach (behind a wall or a shut door): never start from it again
          ev('stuck', { at: s.p.pos.map(v => +v.toFixed(1)), node: n.i, npos: n.pos.map(v => +v.toFixed(1)), from: a?.i, path: path0.map(x => x.i).join(','), pi, room: roomName.get(s.p.room), goal: gk });
          if (stuckN <= 6) rep.shots.push(await shot('stuck' + stuckN));
          path0 = null; lastProg = { t: now, d: Infinity };
        }
        doing = `walk ${gk} node ${pi}/${path0?.length ?? 0} d ${d.toFixed(1)}`;
      }
    } else if (!near) { await steer(s, s.p.pos, false); doing = 'idle ' + (gk || 'no goal'); if (!goal && now - lastProg.t > 20000) { g.blocked.clear(); g.dead.clear(); visited.clear(); visited.add(s.p.room); lastProg = { t: now, d: Infinity }; ev('reset blocks'); } }
    }
  }
  // Check once which way D strafes (row 0 = right in D3D's left-handed frame; confirm, the steering depends on it).
  if (!checkedRight && !vis.length) {
    checkedRight = true; await releaseAll();
    const a = (await read())?.p; await hold(DIK.D, true); await sleep(500); await hold(DIK.D, false); await sleep(300); const b = (await read())?.p;
    if (a && b) { const dx = b.pos[0] - a.pos[0], dz = b.pos[2] - a.pos[2]; const c = dx * a.right[0] + dz * a.right[2]; RIGHT = c >= 0 ? 1 : -1; say(`strafe check: D moved ${Math.hypot(dx, dz).toFixed(2)} m, along row 0 ${c.toFixed(2)} -> RIGHT ${RIGHT}`); }
  }
  if (now - rowT > 500) {
    rowT = now;
    const alive = s.en.filter(isFoe).length;
    rep.hp.push([+T().toFixed(1), +s.p.hp.toFixed(1)]);
    rep.deadFoes = s.en.filter(x => !NPC.test(x.name) && (x.dead || x.hp <= 0)).length;
    fs.writeSync(tsv, `${T().toFixed(1)}\t${roomName.get(s.p.room) || s.p.room.toString(16)}\t${s.p.pos.map(v => v.toFixed(2)).join('\t')}\t${s.p.hp.toFixed(1)}\t${s.p.weapon}\t${alive}\t${vis.length}\t${target?.name || ''}\t${doing}\n`);
    if (alive !== lastAlive) { lastAlive = alive; }
    writeRep();
  }
  await sleep(40);
}
await releaseAll();
rep.result = result; rep.secs = +T().toFixed(1); rep.kills = rep.deadFoes;
if (result !== 'exit') rep.shots.push(await shot('end'));
writeRep();
say(`done: ${result} in ${rep.secs} s, foes dead ${rep.kills}/${rep.enemiesTotal} (kill events ${rep.killEvents || 0}), deaths ${rep.deaths}, painkillers ${rep.painkillers}`);
await browser.close();
process.exit(result === 'exit' ? 0 : 1);
