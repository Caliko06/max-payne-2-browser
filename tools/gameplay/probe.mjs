// Gameplay probe for the MP2 web build: drives one level in headless Chrome (headless Chrome, muted) with the player's own
// inputs and records what the game itself holds in guest RAM: player, every character (position, health, dead, drawn,
// weapon, clip), the mode's X_TimeUpdate clock, and the level state. Plans are code, one per system (--plan).
// Usage: node tools/gameplay/probe.mjs --plan ai --url "http://127.0.0.1:5395/?level=01_Survival" [--secs 60]
//        [--out build/gameplay/<tag>] [--god 1]
// Out: <out>/run.log (driver + page console), <out>/state.tsv (one row per sample), <out>/report.json, <out>/NN_*.png.
// Guest layout: MP2 v1.01 preferred bases; every offset cited where ghost.mjs proved it or with the function that proves it.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const opt = { plan: 'ai', url: '', secs: 60, out: '', god: 1, ckpt: 'start', win: 35, mut: '' };
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
opt.secs = +opt.secs; opt.god = +opt.god; opt.win = +opt.win;
const LEVEL = (new URL(opt.url).searchParams.get('level') || 'level').replace(/[^\w]/g, '');
if (!opt.url) { console.error('--url needs http://127.0.0.1:<port>/?level=<name>'); process.exit(2); }
opt.out ||= `build/gameplay/${LEVEL}_${opt.plan}_${Date.now().toString(36)}`;
fs.mkdirSync(opt.out, { recursive: true });

const T0 = Date.now(), T = () => (Date.now() - T0) / 1000;
const logf = fs.openSync(path.join(opt.out, 'run.log'), 'w');
const say = s => { const l = `${T().toFixed(1)} ${s}`; console.log(l); fs.writeSync(logf, l + '\n'); };
const tsv = fs.openSync(path.join(opt.out, 'states.tsv'), 'w');
fs.writeSync(tsv, 't\tmark\tmode\tscale\tscaledAbs\trealAbs\tscaledDt\trealDt\tframe\t' +
  'px\tpy\tpz\thp\tweapon\tclip0\tclip1\tpdead\tbt\tpitch\troom\t' +
  'foes\tvisible\tpockets\tfoeState\n');

// Guest RAM (proofs in ghost.mjs MEM unless marked):
//   theApp 0x556738, [+0xa8] mode switch, [+0x19] active mode; vtables game 0x4ed024, novel 0x4eea24, menu 0x4e9c34.
//   X_ModeBase::accessTimeUpdate 0x11a0d640 returns this+0x72; X_TimeUpdate fields (X_HelpersMFC.dll getters):
//     +4 scaled dt (getRelativeTime 0x10e01450), +8 scaled absolute (getAbsoluteTime 0x10e01460),
//     +0xc scaler (getTimeScaler 0x10e01480), +0x10 real dt (getRelativeTimeUnscaled 0x10e01490),
//     +0x14 real absolute (getAbsoluteTimeUnscaled 0x10e014a0), +0x18 frame (getFrame 0x10e014b0).
//   X_Character: +0x1e2 X_CharacterProperties; +0x92 current weapon id (getCurrentWeapon 0x12055a00) => C+0x274;
//     +0xdc usingBulletTime => C+0x2be? (getter 0x12055fa0 reads +0xdb); ghost uses 0x2bd. Read both.
//   X_CharacterProperties::getWeaponArsenal? X_Character +0x2dc is the arsenal (getAmmoInClips 0x1200df40 reads
//   *(C+0x2dc); X_WeaponArsenal::getAmmoInClips 0x120799d0 sums inventory[0].+0x13c and inventory[1].+0x13c; inventory
//   array pointer at arsenal+8, stride 0x1fc (X_WeaponArsenal::setActiveWeapon 0x1207a940).
const MEM = `({
  app: 0x556738, vtGame: 0x4ed024, vtNovel: 0x4eea24, vtMenu: 0x4e9c34,
  pending: 0xe8, pendLevel: 0x128, levelDB: 0x160, cam: 0xaa, camPath: 0x121a7aa0, skipBlock: 0x134c,
  playerW: 0x10a8, chars: 0x10c4,
  room: 0x34, rot: 0x38, pos: 0x5c, name: 0x94, rendered: 0x90, frameStamp: 0x1141a440,
  health: 0x28a, dead: 0x15c, hidden: 0x15d, weapon: 0x274, bt: 0x2bd, bt2: 0x2be, pitch: 0x1f0,
  arsenal: 0x2dc, invAmmo: 0x13c, invStride: 0x1fc,
  timeUpdate: 0x72
})`;

// --mut <list>: deliberate faults for the oracle's proofs that a verdict can fail (hp reads the y coordinate as health, clip and nodead read a wrong offset; nofire drops the
// fire button; nan, floor, freeze, gate corrupt the trace or the log). Empty = the real run.
const MUT = new Set(opt.mut.split(',').filter(Boolean));
const MEM_USED = MEM.replace(MUT.has('hp') ? 'health: 0x28a' : '\0', 'health: 0x60').replace(MUT.has('clip') ? 'invAmmo: 0x13c' : '\0', 'invAmmo: 0x140').replace(MUT.has('nodead') ? 'dead: 0x15c' : '\0', 'dead: 0x15e');

const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-background-networking'],
});
const ctx = await browser.newContext({ viewport: { width: 1100, height: 980 } });
const page = await ctx.newPage();
let stopped = '';
const pageLog = [];   // [t, line]: the oracle's gate verdict reads the page log of each window
page.on('console', m => { const s = m.text(); pageLog.push([T(), s]); fs.writeSync(logf, `${T().toFixed(1)} | ${s}\n`); if (/^STOP|Aborted\(|RuntimeError/.test(s)) stopped = s; });
page.on('pageerror', e => { pageLog.push([T(), 'pageerror: ' + e.message]); say('pageerror ' + e.message); stopped = 'pageerror'; });
page.on('crash', () => { pageLog.push([T(), 'pageerror: page crashed']); say('page crashed'); stopped = 'crash'; });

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
    const u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, i32 = a => ok(a) ? dv.getInt32(g + a, true) : 0,
      f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0, u8 = a => ok(a) ? H[g + a] : 0;
    const str = a => { const len = u32(a + 0x14), cap = u32(a + 0x18); if (!ok(a) || len > 120) return ''; const p = cap >= 16 ? u32(a + 4) : a + 4; let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(u8(p + i)); return s; };
    const v3 = a => [f32(a), f32(a + 4), f32(a + 8)];
    return { u32, i32, f32, u8, str, v3 };
  };
  const modeOf = m => { const ms = m.u32(MEM.app + 0xa8), act = ms ? m.u32(ms + 0x19) : 0; return { act, vt: act ? m.u32(act) : 0 }; };
  G.read = () => {
    const m = ctx(); if (!m) return null;
    const { act, vt } = modeOf(m);
    const s = { mode: vt === MEM.vtGame ? 'game' : vt === MEM.vtNovel ? 'novel' : vt === MEM.vtMenu ? 'menu' : vt ? 'x' + vt.toString(16) : 'none' };
    if (vt === MEM.vtNovel) { s.autoplay = m.u8(act + 0x130); s.escRel = m.u8(act + 0x135); return s; }
    if (vt !== MEM.vtGame) return s;
    const gm = act;
    s.pending = m.u32(gm + MEM.pending); s.pendLevel = s.pending ? m.str(gm + MEM.pendLevel) : '';
    const db = m.u32(gm + MEM.levelDB); s.ldb = db ? m.str(db + 0x54) : '';
    const cam = m.u32(gm + MEM.cam); s.camState = cam ? m.u32(cam + 0x61) : 0; s.camPath = m.u8(MEM.camPath);
    s.skipBlock = m.f32(gm + MEM.skipBlock);
    const tu = gm + MEM.timeUpdate;   // X_ModeBase::accessTimeUpdate 0x11a0d640
    s.tu = { scale: m.f32(tu + 0xc), scaledAbs: m.f32(tu + 8), realAbs: m.f32(tu + 0x14), scaledDt: m.f32(tu + 4), realDt: m.f32(tu + 0x10), frame: m.u32(tu + 0x18) };
    const stamp = m.u32(MEM.frameStamp);
    const clip = C => { const a = m.u32(C + MEM.arsenal), inv = a ? m.u32(a + 8) : 0; return inv ? [m.i32(inv + MEM.invAmmo), m.i32(inv + MEM.invStride + MEM.invAmmo)] : [-1, -1]; };
    const ch = C => { const cl = clip(C); return { C, name: m.str(C + MEM.name), pos: m.v3(C + MEM.pos), hp: m.f32(C + MEM.health), dead: m.u8(C + MEM.dead), hidden: m.u8(C + MEM.hidden),
      room: m.u32(C + MEM.room), vis: m.u32(C + MEM.rendered) === stamp, weapon: m.i32(C + MEM.weapon), clip0: cl[0], clip1: cl[1], bt: m.u8(C + MEM.bt), bt2: m.u8(C + MEM.bt2),
      sec: m.i32(C + 0x27c), secUse: m.i32(C + 0x280), melee: m.i32(C + 0x284),
      fwd: (r => [r[6], r[7], r[8]])([...Array(9).keys()].map(i => m.f32(C + MEM.rot + 4 * i))) }; };
    const pw = m.u32(gm + MEM.playerW), P = pw ? m.u32(pw + 4) : 0;
    if (P) { s.p = ch(P); const r = [...Array(9).keys()].map(i => m.f32(P + MEM.rot + 4 * i)); s.p.fwd = [r[6], r[7], r[8]]; s.p.right = [r[0], r[1], r[2]];
      s.p.pitch = m.f32(P + MEM.pitch);
      s.p.imm = [m.u8(P + 0x229), m.u8(P + 0x346)];   // flags player->C_SetImmortal toggles (diffed with --plan immortal: 0 mortal, 1 immortal)
      const ar = m.u32(P + MEM.arsenal), po = ar ? m.u32(ar + 0xc) : 0;
      if (po) { s.p.pockets = []; for (let i = 0; i < 40; i++) { const a = po + i * 0x1e, n = m.i32(a), r2 = m.i32(a + 8), f = m.u8(a + 0xc); if (n || r2 || f) s.p.pockets.push([i, n, r2, f]); } } }
    s.en = [];
    for (let n = m.u32(gm + MEM.chars), k = 0; n && m.u32(n + 4) && k < 256; n = m.u32(n + 4), k++) { const C = m.u32(n + 0xc); if (C && C !== P) s.en.push(ch(C)); }
    return s;
  };
  // The AI network and the rooms, once per level (ghost.mjs: AI system vtable 0x4f0c04, nodes vector [S+0x11]..[S+0x15],
  // node +0xc index, +0x35 pos, +0x41 room; room container [R+0x18], object list [R+0x1c], object name +0x64, pos +0x2c).
  G.nav = () => {
    const m = ctx(); if (!m) return null;
    const { act, vt } = modeOf(m); if (vt !== MEM.vtGame) return null;
    const M = window.RN_M, g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, lim = Math.min(0x7ff00000, M.HEAPU8.length - g - 64);
    let S = 0;
    for (let a = 0x14000000; a < lim && !S; a += 4) if (m.u32(a) === 0x4f0c04 && m.u32(a + 0x11) && m.u32(a + 0x15) > m.u32(a + 0x11)) S = a;
    if (!S) return null;
    const nodes = [];
    for (let p = m.u32(S + 0x11), e = m.u32(S + 0x15); p < e && nodes.length < 20000; p += 4) {
      const N = m.u32(p), nb = [];
      for (let q = m.u32(N + 0x49), qe = m.u32(N + 0x4d); q && q < qe && nb.length < 64; q += 4) nb.push(m.u32(q));
      nodes.push({ i: m.u32(N + 0xc), pos: m.v3(N + 0x35), room: m.u32(N + 0x41), nb });
    }
    const pw = m.u32(act + MEM.playerW), P = pw ? m.u32(pw + 4) : 0, R0 = P ? m.u32(P + MEM.room) : 0, K = R0 ? m.u32(R0 + 0x18) : 0;
    const rooms = [];
    for (let p = m.u32(K + 4), e = m.u32(K + 8); K && p < e; p += 4) {
      const R = m.u32(p), lr = m.u32(R + 0x14), ex = [];
      for (let q = m.u32(R + 8), qe = m.u32(R + 0xc); q && q < qe; q += 4) { const X = m.u32(q), LE = m.u32(X + 0x24); ex.push({ c: m.v3(X + 0x10), r: m.f32(X + 0x1c), to: LE ? m.u8(LE + 0x2e) | (m.u8(LE + 0x2f) << 8) : -1 }); }
      const obj = [];
      for (let n = m.u32(R + 0x1c), k = 0; n && k < 4000; n = m.u32(n), k++) { const o = m.u32(n + 8); if (!o) continue; const nm = m.str(o + 0x64); if (nm) obj.push({ name: nm, pos: m.v3(o + 0x2c) }); }
      rooms.push({ R, name: lr ? m.str(lr + 4) : '', min: m.v3(R + 0x38), max: m.v3(R + 0x44), ex, obj });
    }
    return { S, nodes, rooms };
  };
  G.raw = (a, n) => { const m = ctx(); return m ? Array.from({ length: n }, (_, i) => m.u8(a + i)) : null; };   // guest bytes, for diffing a struct
  G.script = line => window.rnScript?.(line);
  window.GP = G;
}, MEM_USED);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = () => page.evaluate(() => window.GP.read()).catch(() => null);
const DIK = { ESC: 0x01, TAB: 0x0f, R: 0x13, E: 0x12, W: 0x11, A: 0x1e, S: 0x1f, D: 0x20, SPACE: 0x39, LSHIFT: 0x2a, F: 0x21, G: 0x22,
  K1: 0x02, K2: 0x03, K3: 0x04, K4: 0x05, K5: 0x06, K6: 0x07, K7: 0x08, K8: 0x09, K9: 0x0a, K0: 0x0b };
const key = (d, down) => page.evaluate(([d, k]) => window.__mpInput?.key(d, k), [d, down]).catch(() => {});
const button = (b, down) => page.evaluate(([b, d]) => window.__mpInput?.button(b, d), [b, down]).catch(() => {});
const move = (dx, dy) => page.evaluate(([x, y]) => window.__mpInput?.move(x, y), [dx, dy]).catch(() => {});
const script = line => page.evaluate(l => window.GP.script(l), line).catch(e => e.message);
const tap = async (d, ms = 100) => { await key(d, true); await sleep(ms); await key(d, false); };
async function hold(d, ms) { await key(d, true); await sleep(ms); await key(d, false); }
async function click(ms = 180) { await button(0, true); await sleep(ms); await button(0, false); }
let shotN = 0;
async function shot(what) {
  const p = path.join(opt.out, `${String(++shotN).padStart(2, '0')}_${what}.png`);
  await page.locator('#screen').screenshot({ path: p }).catch(e => say('shot failed ' + e.message));
  say(`shot ${p}`);
  return p;
}

const rep = { level: LEVEL, plan: opt.plan, url: opt.url, god: opt.god, start: new Date().toISOString(), events: [], reads: [], result: 'running' };
const writeRep = () => fs.writeFileSync(path.join(opt.out, 'report.json'), JSON.stringify(rep, null, 1));
const foesf = fs.openSync(path.join(opt.out, 'foes.tsv'), 'w');
fs.writeSync(foesf, 't\tmark\tC\tname\tx\ty\tz\thp\tdead\tvis\tweapon\tclip0\tclip1\troom\n');
const ev = (what, extra = {}) => { const e = { t: +T().toFixed(1), what, ...extra }; rep.events.push(e); say('EVENT ' + what + ' ' + JSON.stringify(extra)); };

// --- level bring-up: novel skip (Escape pauses autoplay then leaves), cutscene Space, control when the camera is free ---
await page.goto(opt.url);
say(`page ${opt.url}, plan ${opt.plan}`);
let focused = false;
async function focus() { const b = await page.locator('#screen').boundingBox(); if (b) { await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); focused = true; } }
async function skipNovel() {
  for (let i = 0; i < 8 && !stopped; i++) {
    const s = await read(); if (!s || s.mode !== 'novel') return;
    await page.keyboard.press('Escape', { delay: 120 });
    await sleep(900);
  }
}
// One settle loop: a level can show its graphic novel or an opening cutscene after the first game frame (11_Second_Address_Unknown),
// so control is 1.5 s of game mode with a player, no pending load and a free camera, not the first frame that has one.
let novelAt = 0, spaceAt = 0, freeSince = 0;
for (let i = 0; i < 900 && !stopped; i++) {
  const s = await read();
  if (!s || s.mode === 'none' || s.mode === 'menu' || s.mode.startsWith('x')) { freeSince = 0; await sleep(400); continue; }
  if (!focused) await focus();
  if (s.mode === 'novel') { freeSince = 0; if (Date.now() - novelAt > 1200) { novelAt = Date.now(); await skipNovel(); } else await sleep(200); continue; }
  if (s.pending) { freeSince = 0; await sleep(300); continue; }
  if (s.p && (s.camPath || (s.camState !== 0 && s.camState !== 4))) {
    freeSince = 0;
    if (Date.now() - spaceAt > 1500 && s.skipBlock <= 0.05) { spaceAt = Date.now(); await tap(DIK.SPACE); }
    await sleep(200); continue;
  }
  if (!s.p) { freeSince = 0; await sleep(200); continue; }
  if (!freeSince) freeSince = Date.now();
  else if (Date.now() - freeSince > 1500) break;
  await sleep(200);
}
const s0 = await read();
say('control: ' + JSON.stringify({ mode: s0?.mode, ldb: s0?.ldb, hp: s0?.p?.hp, tu: s0?.tu, foes: s0?.en?.length }));
rep.ldb = s0?.ldb;
if (opt.god) {
  const r = await page.evaluate(() => [window.rnCheat?.('god', true), window.rnCheat?.('ammo', true), window.rnCheatState?.()]).catch(e => [false, false, e.message]);
  say('cheats ' + JSON.stringify(r));
}

let mark = 'control';
let rec = (s) => {
  if (!s?.p || !s.tu) return;
  const foes = (s.en || []).filter(e => !e.hidden && e.hp > 0 && !e.dead);
  const row = `${T().toFixed(2)}\t${mark}\t${s.mode}\t${s.tu.scale.toFixed(4)}\t${s.tu.scaledAbs.toFixed(3)}\t${s.tu.realAbs.toFixed(3)}\t${s.tu.scaledDt.toFixed(4)}\t${s.tu.realDt.toFixed(4)}\t${s.tu.frame}\t` +
    `${s.p.pos.map(v => v.toFixed(2)).join('\t')}\t${s.p.hp.toFixed(1)}\t${s.p.weapon}\t${s.p.clip0}\t${s.p.clip1}\t${s.p.dead}\t${s.p.bt}\t${s.p.pitch.toFixed(3)}\t${s.p.room}\t` +
    `${foes.length}\t${foes.filter(e => e.vis).length}\t${JSON.stringify(s.p.pockets || [])}\t` +
    (s.en || []).filter(e => e.hp > 0 || !e.dead).map(e => `${e.name}:${e.hp.toFixed(0)}:${e.dead}:${e.vis ? 'v' : '-'}:${e.weapon}`).join(' ');
  fs.writeSync(tsv, row + '\n');
  for (const e of s.en || []) fs.writeSync(foesf, `${T().toFixed(2)}\t${mark}\t${e.C}\t${e.name}\t${e.pos.map(v => v.toFixed(2)).join('\t')}\t${e.hp.toFixed(1)}\t${e.dead}\t${e.vis ? 1 : 0}\t${e.weapon}\t${e.clip0}\t${e.clip1}\t${e.room}\n`);
};

// --- plans ---
// ai: stand where the level put the player, let the fight come to us; dump AI state, record movement/fire/deaths.
async function planAi() {
  const end = Date.now() + opt.secs * 1000;
  let last = null;
  while (Date.now() < end && !stopped) {
    const s = await read(); if (!s?.p || s.pending) { await sleep(300); continue; }
    rec(s);
    if (last) {
      for (const e of s.en || []) {
        const p = (last.en || []).find(x => x.C === e.C); if (!p) continue;
        if (p.vis !== e.vis) ev('drawn', { name: e.name, vis: e.vis });
        if (p.hp > e.hp) ev('foe hurt', { name: e.name, hp: +e.hp.toFixed(0), was: +p.hp.toFixed(0), by: 'player' });
        if (!p.dead && e.dead) ev('foe dead', { name: e.name, pos: e.pos.map(v => +v.toFixed(1)) });
        if (p.clip0 > e.clip0 && e.clip0 >= 0 && p.hp === e.hp) ev('foe fired', { name: e.name, clip: e.clip0, was: p.clip0 });
      }
      if (s.p.hp < last.p.hp) ev('player hurt', { hp: +s.p.hp.toFixed(1), was: +last.p.hp.toFixed(1) });
    }
    last = s;
    if (process.argv.includes('--walk')) {                          // 15_Second_Hospital: does a scripted armed foe react once the player walks up to it? (oracle FAIL diagnosis)
      const f = (s.en || []).filter(e => isFoe(e) && e.weapon !== 0 && e.vis).sort((x, y) => dxz(x.pos, s.p.pos) - dxz(y.pos, s.p.pos))[0];
      if (f) { await walkTo(f.pos, 1.5, 1500); ev('walk', { to: f.name, d: +dxz(f.pos, s.p.pos).toFixed(1) }); }
    }
    await sleep(100);
  }
  rep.result = 'observed';
}
// weapons: give all, switch each category and fire/reload; record ids and clip deltas.
async function planWeapons() {
  await script('coder');
  await sleep(1500);
  const out = [];
  for (const k of ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K0']) {
    mark = 'key ' + k;
    await tap(DIK[k]); await sleep(400);
    const a = await read();
    await click(200); await sleep(500);
    const b = await read();
    await tap(DIK.R); await sleep(1200);
    const c = await read();
    const row = { key: k, weapon: a?.p?.weapon, clipBefore: a?.p?.clip0, clipAfterFire: b?.p?.clip0, clipAfterReload: c?.p?.clip0, hp: a?.p?.hp };
    out.push(row); ev('weapon', row);
    await shot('weapon_' + k);
  }
  rep.weapons = out;
  rep.result = 'weapons';
}
// fight: aim at the nearest foe the renderer drew and shoot in bursts; corpse/ragdoll and cover movement show in foes.tsv.
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = v => Math.atan2(v[0], v[2]);
const dxz = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const RAD_X = 6.30e-3, RAD_Y = 6.40e-3;
const NPC = /hooker|boozehound|e_dead|civil|npc|nurse|bum|cop|officer|winterson|mona|vlad|vinnie|painkiller/i;
const isFoe = e => !e.dead && !e.hidden && e.hp > 0 && !NPC.test(e.name);
async function aimAt(s, tgt) {
  const p = s.p.pos, eye = [p[0], p[1] + 1.45, p[2]], t = [tgt[0], tgt[1] + 1.05, tgt[2]];
  const ye = wrap(Math.atan2(t[0] - eye[0], t[2] - eye[2]) - yawOf(s.p.fwd));
  const want = Math.atan2(eye[1] - t[1], Math.max(Math.hypot(t[0] - eye[0], t[2] - eye[2]), 0.3));
  const cx = Math.max(-200, Math.min(200, ye / RAD_X)), cy = Math.max(-200, Math.min(200, (want - s.p.pitch) / RAD_Y));
  if (Math.abs(cx) >= 1 || Math.abs(cy) >= 1) await move(Math.round(cx), Math.round(cy));
  return [ye, want - s.p.pitch];
}
async function planFight() {
  mark = 'fight';
  const end = Date.now() + opt.secs * 1000;
  let last = null, firing = false, target = null, seen = new Map(), hurtAt = 0;
  while (Date.now() < end && !stopped) {
    const s = await read(); if (!s?.p || s.pending) { await sleep(300); continue; }
    rec(s);
    const vis = (s.en || []).filter(e => isFoe(e) && (e.vis || (seen.get(e.C) && Date.now() - seen.get(e.C) < 800)))
      .sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos));
    for (const e of s.en || []) if (isFoe(e)) seen.set(e.C, Date.now());
    if (vis.length) {
      const e = vis.find(x => x.C === target?.C) || vis[0];
      if (target?.C !== e.C) { target = e; ev('target', { name: e.name, d: +dxz(e.pos, s.p.pos).toFixed(1), hp: +e.hp.toFixed(0) }); }
      const [ye, pe] = await aimAt(s, e.pos);
      const on = Math.abs(ye) < 0.09 && Math.abs(pe) < 0.15;
      if (on !== firing) { firing = on; await button(0, on); }
      if (on) { /* fire */ }
      if (s.p.hp < (last?.p?.hp ?? 999)) hurtAt = Date.now();
      if (last) for (const x of s.en || []) { const p = (last.en || []).find(y => y.C === x.C); if (p && x.hp < p.hp) ev('foe hurt', { name: x.name, hp: +x.hp.toFixed(0), was: +p.hp.toFixed(0) }); if (p && !p.dead && x.dead) ev('foe dead', { name: x.name, pos: x.pos.map(v => +v.toFixed(1)) }); }
    } else if (firing) { firing = false; await button(0, false); }
    last = s; await sleep(60);
  }
  if (firing) await button(0, false);
  rep.result = 'fight';
}
// walkTo: face a point (yaw only) and hold W until within `stop` m or `maxMs`; returns the distance reached.
async function walkTo(pt, stop = 2, maxMs = 8000) {
  const t0 = Date.now(); let d = 999;
  while (Date.now() - t0 < maxMs) {
    const s = await read(); if (!s?.p) break;
    d = dxz(pt, s.p.pos);
    if (d < stop) break;
    const ye = wrap(Math.atan2(pt[0] - s.p.pos[0], pt[2] - s.p.pos[2]) - yawOf(s.p.fwd));
    await move(Math.round(Math.max(-150, Math.min(150, ye / RAD_X * 0.7))), 0);
    await key(DIK.W, true); await sleep(120);
  }
  await key(DIK.W, false); return d;
}
// throw: close to 12 m of the nearest foe, press G (grenade) and watch the blast: foe hp drops, a shot of the explosion.
async function planThrow() {
  await script('coder'); await sleep(1200);
  let s = await read();
  const near = (s.en || []).filter(isFoe).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
  if (!near) { ev('no foe'); rep.result = 'throw'; return; }
  ev('throw target', { name: near.name, d: +dxz(near.pos, s.p.pos).toFixed(1) });
  const d = await walkTo(near.pos, 12, 5000);
  ev('at range', { d: +d.toFixed(1) });
  await aimAt(await read(), near.pos); await sleep(300);
  const before = (await read()).en.map(e => [e.C, e.name, e.hp]);
  mark = 'throw'; await tap(DIK.G, 150); await sleep(500); await shot('throw');
  for (let i = 0; i < 30; i++) {
    const n = await read(); if (!n) break;
    rec(n);
    for (const e of n.en) { const b = before.find(x => x[0] === e.C); if (b && e.hp < b[2] - 0.5) ev('blast damage', { name: e.name, hp: +e.hp.toFixed(0), was: +b[2].toFixed(0) }); }
    if (i === 8) await shot('throw_after');
    await sleep(100);
  }
  rep.result = 'throw';
}
// melee: walk into the nearest foe and press F until it loses health.
async function planMelee() {
  await script('coder'); await sleep(1200);
  let s = await read();
  const near = (s.en || []).filter(isFoe).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
  if (!near) { ev('no foe'); rep.result = 'melee'; return; }
  ev('melee target', { name: near.name, d: +dxz(near.pos, s.p.pos).toFixed(1) });
  const d = await walkTo(near.pos, 1.6, 8000);
  ev('at melee', { d: +d.toFixed(1) });
  const before = (await read()).en.map(e => [e.C, e.name, e.hp]);
  mark = 'melee';
  for (let i = 0; i < 6; i++) {
    const n = await read();
    const tgt = (n.en || []).filter(isFoe).sort((a, b) => dxz(a.pos, n.p.pos) - dxz(b.pos, n.p.pos))[0];
    if (tgt) await aimAt(n, tgt.pos);
    await tap(DIK.F, 120); await sleep(700); await shot('melee' + i);
    const m = await read();
    for (const e of m.en) { const b = before.find(x => x[0] === e.C); if (b && e.hp < b[2] - 0.5) ev('melee damage', { name: e.name, hp: +e.hp.toFixed(0), was: +b[2].toFixed(0) }); }
    rec(m);
  }
  rep.result = 'melee';
}
// arms: each primary weapon fires (clip drops) and reloads (clip refills).
async function planArms() {
  const names = 'beretta berettadual deserteagle deserteagledual sawedshotgun pumpshotgun striker ingram ingramdual mp5 kalashnikov coltcommando sniper dragunov'.split(' ');
  const out = [];
  for (const w of names) {
    mark = 'arms ' + w;
    await script(`player->c_removeallweaponsmelee(beretta); player->c_pickupweapon(${w}); player->c_pickupammo(${w},30);`); await sleep(1600);
    const a = await read();
    await click(220); await sleep(900);
    const b = await read();
    await tap(DIK.R); await sleep(1800);
    const c = await read();
    const row = { name: w, id: a?.p?.weapon, before: a?.p?.clip0, fired: b?.p?.clip0, reloaded: c?.p?.clip0, idFired: b?.p?.weapon, idReload: c?.p?.weapon };
    out.push(row); ev('arms', row);
    await shot('arms_' + w);
  }
  rep.arms = out; rep.result = 'arms';
}
// reload: fire a burst, then R, and sample the clip for 5 s (the reload may finish after the first read).
async function planReload() {
  const names = (process.env.WEAPONS || 'berettadual,mp5,coltcommando,striker').split(',');
  const out = [];
  for (const w of names) {
    await script('coder');
    await script(`player->c_removeallweaponsmelee(beretta); player->c_pickupweapon(${w}); player->c_pickupammo(${w},30); player->C_SetInfiniteAmmo(${w},false);`);
    await sleep(2500);
    const a = await read();
    mark = 'reload ' + w;
    await click(400); await sleep(900);
    const b = await read();
    await hold(DIK.R, 250); const samples = [];
    for (let i = 0; i < 25; i++) { await sleep(300); const s = await read(); samples.push(s?.p?.clip0); }
    const c = await read();
    out.push({ name: w, id: a?.p?.weapon, before: a?.p?.clip0, fired: b?.p?.clip0, after: c?.p?.clip0, samples });
    ev('reload', out.at(-1));
    await shot('reload_' + w);
  }
  rep.reload = out; rep.result = 'reload';
}
// reloadRaw: no coder, no infinite ammo: one weapon from the level's own rules; fire, R, sample.
async function planReloadRaw() {
  const names = (process.env.WEAPONS || 'mp5,coltcommando,pumpshotgun,beretta').split(',');
  const out = [];
  for (const w of names) {
    await script(`player->c_removeallweaponsmelee(beretta); player->c_pickupweapon(${w}); player->c_pickupammo(${w},60);`);
    await sleep(2200);
    const a = await read();
    mark = 'raw ' + w;
    await click(300); await sleep(800);
    const b = await read();
    await hold(DIK.R, 200);
    const samples = [];
    for (let i = 0; i < 25; i++) { await sleep(300); const s = await read(); samples.push(s?.p?.clip0); }
    const c = await read();
    out.push({ name: w, id: a?.p?.weapon, before: a?.p?.clip0, fired: b?.p?.clip0, after: c?.p?.clip0, samples });
    ev('reloadRaw', out.at(-1));
    await shot('raw_' + w);
  }
  rep.reloadRaw = out; rep.result = 'reloadRaw';
}
// pocket: give grenade/molotov/painkiller and watch which arsenal pocket changes when each is used.
async function planPocket() {
  const P = async () => (await read())?.p?.pockets || [];
  const base = await P(); ev('pockets base', { base });
  for (const w of ['grenade', 'molotov', 'painkiller']) {
    await script(`player->c_pickupweapon(${w}); player->c_pickupammo(${w},20);`); await sleep(1200);
    const a = await P(); ev('pockets give ' + w, { a });
    await tap(DIK.G, 150); await sleep(2500);
    const g = await P(); ev('pockets after G ' + w, { g });
    await tap(DIK.F, 150); await sleep(1200);
    const f = await P(); ev('pockets after F ' + w, { f });
    await shot('pocket_' + w);
  }
  rep.result = 'pocket';
}
// objs: dump the level's rooms and objects (a filter keeps the interesting ones), one shot per matching room.
async function planObjs() {
  const nv = await page.evaluate(() => { try { return window.GP.nav(); } catch (e) { return { err: e.message }; } }).catch(e => ({ err: e.message }));
  if (!nv || nv.err) { ev('nav failed', { err: nv?.err }); rep.result = 'objs'; return; }
  fs.writeFileSync(path.join(opt.out, 'nav.json'), JSON.stringify(nv));
  const re = new RegExp(process.env.OBJ_RE || 'door|elevator|lift|panel|button|switch|trigger|t_', 'i');
  for (const r of nv.rooms) {
    const hits = r.obj.filter(o => re.test(o.name));
    if (!hits.length) continue;
    ev('room objects', { room: r.name, n: r.obj.length, hits: hits.slice(0, 20).map(o => [o.name, o.pos.map(v => +v.toFixed(1))]) });
    const s = await read();
    if (s?.p) { const c = s.p.pos; if (Math.hypot(r.min[0] - c[0], r.min[2] - c[2]) < 30) await shot('room_' + (r.name || r.R).replace(/[^\w]/g, '').slice(0, 30)); }
  }
  rep.nav = { nodes: nv.nodes.length, rooms: nv.rooms.length };
  rep.result = 'objs';
}
// prop: shoot the nearest physics prop (barrel/box/crate) and watch its runtime position move or vanish, plus blast damage.
async function planProp() {
  await script('coder'); await sleep(1200);
  const nv0 = await page.evaluate(() => { try { return window.GP.nav(); } catch (e) { return { err: e.message }; } });
  if (!nv0 || nv0.err) { ev('nav failed', { err: nv0?.err }); rep.result = 'prop'; return; }
  const s0 = await read();
  const props = [];
  for (const r of nv0.rooms) for (const o of r.obj) if (process.env.PROP_RE ? new RegExp(process.env.PROP_RE, 'i').test(o.name) : /barrel|box|crate|bucket|chair|table/i.test(o.name)) props.push({ r: r.name, name: o.name, pos: o.pos });
  props.sort((a, b) => dxz(a.pos, s0.p.pos) - dxz(b.pos, s0.p.pos));
  ev('props', { n: props.length, near: props.slice(0, 8).map(p => [p.name, p.pos.map(v => +v.toFixed(1))]) });
  if (!props.length) { rep.result = 'prop'; return; }
  const prop = props[0];
  const d = await walkTo(prop.pos, 9, 7000);
  ev('prop chosen', { name: prop.name, room: prop.r, d: +d.toFixed(1) });
  await script('player->c_pickupweapon(coltcommando); player->c_pickupammo(coltcommando,60); player->C_SetInfiniteAmmo(coltcommando,true);');
  await sleep(1200);
  const hp0 = (await read()).en.map(e => [e.C, e.hp]);
  mark = 'prop_shoot';
  for (let i = 0; i < 8; i++) {
    const s = await read(); if (!s?.p) break;
    await aimAt(s, [prop.pos[0], prop.pos[1] + 0.3, prop.pos[2]]);
    await button(0, true); await sleep(250); await button(0, false);
    const nv = await page.evaluate(() => { try { return window.GP.nav(); } catch { return null; } });
    if (nv) { const o = nv.rooms.flatMap(r => r.obj).find(x => x.name === prop.name); ev('prop state', { i, found: !!o, pos: o?.pos.map(v => +v.toFixed(2)) }); if (!o) break; prop.pos = o.pos; }
    const n = await read();
    if (n) { rec(n); for (const e of n.en) { const b = hp0.find(x => x[0] === e.C); if (b && e.hp < b[1] - 0.5) ev('prop blast damage', { name: e.name, hp: +e.hp.toFixed(0), was: +b[1].toFixed(0) }); } }
    await sleep(250);
  }
  await shot('prop_end');
  rep.result = 'prop';
}
// sec: which secondary (grenade/molotov/melee) the player holds, and what each candidate input does to it.
async function planSec() {
  const names = (process.env.WEAPONS || 'grenade,molotov').split(',');
  for (const w of names) { await script(`player->c_pickupweapon(${w}); player->c_pickupammo(${w},20);`); await sleep(1000); }
  const base = await read();
  ev('sec base', { sec: base?.p?.sec, use: base?.p?.secUse, melee: base?.p?.melee, weapon: base?.p?.weapon });
  const keys = ['K1', 'K7', 'K8', 'K9', 'K0', 'G', 'T', 'Q', 'X', 'Z', 'B', 'N', 'M'];
  for (const k of keys) {
    if (!DIK[k]) continue;
    await tap(DIK[k], 120); await sleep(900);
    const s = await read();
    ev('sec key', { k, sec: s?.p?.sec, use: s?.p?.secUse, melee: s?.p?.melee, weapon: s?.p?.weapon });
  }
  // middle click and right click as candidate secondary/throw inputs
  for (const b of [2, 3]) { await button(b, true); await sleep(120); await button(b, false); await sleep(900); const s = await read(); ev('sec button', { b, sec: s?.p?.sec, use: s?.p?.secUse, weapon: s?.p?.weapon }); }
  await shot('sec_end');
  rep.result = 'sec';
}
// throw2: middle mouse picks the secondary (melee/grenade/molotov); F or fire throws it; watch foe health.
async function planThrow2() {
  await script('coder'); await sleep(1200);
  let s = await read();
  const near = (s.en || []).filter(isFoe).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
  if (!near) { ev('no foe'); rep.result = 'throw2'; return; }
  const d = await walkTo(near.pos, 12, 5000);
  ev('at range', { d: +d.toFixed(1) });
  await aimAt(await read(), near.pos); await sleep(300);
  const before = (await read()).en.map(e => [e.C, e.name, e.hp]);
  const hit = (n) => { for (const e of n.en) { const b = before.find(x => x[0] === e.C); if (b && e.hp < b[2] - 0.5) { ev('secondary damage', { name: e.name, hp: +e.hp.toFixed(0), was: +b[2].toFixed(0) }); b[2] = e.hp; } } };
  const st = async tag => { const n = await read(); rec(n); ev('secondary state', { tag, sec: n?.p?.sec, use: n?.p?.secUse, weapon: n?.p?.weapon, clip: n?.p?.clip0 }); return n; };
  mark = 'sec0'; await st('base');
  await button(2, true); await sleep(100); await button(2, false); await sleep(600); await st('after middle');
  mark = 'throwF'; await tap(DIK.F, 150); await sleep(2600); hit(await st('after F')); await shot('throw2_F');
  await button(2, true); await sleep(100); await button(2, false); await sleep(600); await st('after middle2');
  mark = 'throwL'; await click(180); await sleep(2600); hit(await st('after click')); await shot('throw2_L');
  // and again with the next secondary, F and click
  await button(2, true); await sleep(100); await button(2, false); await sleep(600); await st('after middle3');
  mark = 'throwF2'; await tap(DIK.F, 150); await sleep(2600); hit(await st('after F2')); await shot('throw2_F2');
  rep.result = 'throw2';
}
// secbar: slot 1 of the weapon bar holds the secondary (melee / grenade / molotov); confirm and read what it is.
async function planSecBar() {
  await script('coder'); await sleep(1200);
  const before = (await read()).en.map(e => [e.C, e.hp]);
  for (let i = 0; i < 6; i++) {
    mark = 'secbar ' + i;
    await tap(DIK.K1, 130); await sleep(350); await shot('bar1_' + i);
    await click(120); await sleep(800);
    const s = await read();
    ev('secbar', { i, sec: s?.p?.sec, use: s?.p?.secUse, melee: s?.p?.melee, weapon: s?.p?.weapon, clip: s?.p?.clip0 });
    await shot('secbar_' + i);
  }
  await button(2, true); await sleep(100); await button(2, false); await sleep(500);
  const s2 = await read(); ev('after middle', { sec: s2?.p?.sec, use: s2?.p?.secUse });
  await click(200); await sleep(2000);
  const s3 = await read(); rec(s3); ev('after fire', { sec: s3?.p?.sec, use: s3?.p?.secUse, weapon: s3?.p?.weapon, clip: s3?.p?.clip0 });
  for (const e of s3.en) { const b = before.find(x => x[0] === e.C); if (b && e.hp < b[1] - 0.5) ev('secbar damage', { name: e.name, hp: +e.hp.toFixed(0), was: +b[1].toFixed(0) }); }
  await shot('secbar_fire');
  rep.result = 'secbar';
}
// throw3: equip the secondary with slot 1, raise it, throw, near enemies; then try to cycle to the next item.
async function planThrow3() {
  await script('coder'); await sleep(1200);
  let s = await read();
  const near = (s.en || []).filter(isFoe).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
  if (!near) { ev('no foe'); rep.result = 'throw3'; return; }
  const d = await walkTo(near.pos, 12, 5000); ev('at range', { d: +d.toFixed(1) });
  await aimAt(await read(), near.pos); await sleep(300);
  const before = (await read()).en.map(e => [e.C, e.name, e.hp]);
  const hit = (n, tag) => { for (const e of n.en) { const b = before.find(x => x[0] === e.C); if (b && e.hp < b[2] - 0.5) { ev('secondary damage', { tag, name: e.name, hp: +e.hp.toFixed(0), was: +b[2].toFixed(0) }); b[2] = e.hp; } } };
  const throwOnce = async tag => {
    await tap(DIK.K1, 120); await sleep(350); await click(100); await sleep(700);
    await button(2, true); await sleep(100); await button(2, false); await sleep(400);
    const a = await read(); ev('equipped', { tag, sec: a?.p?.sec, use: a?.p?.secUse });
    mark = tag; await click(180); await shot(tag);
    for (let i = 0; i < 28; i++) { const n = await read(); if (!n) break; rec(n); hit(n, tag); await sleep(100); }
    await shot(tag + '_after');
  };
  await throwOnce('grenade');
  // Cycle inside slot: open the bar and press slot 1 again / wheel before confirming.
  await tap(DIK.K1, 120); await sleep(300); await tap(DIK.K1, 120); await sleep(300); await click(100); await sleep(700);
  let c = await read(); ev('cycle1', { sec: c?.p?.sec, use: c?.p?.secUse });
  await button(2, true); await sleep(100); await button(2, false); await sleep(400);
  mark = 'cycle1'; await click(180); await shot('cycle1');
  for (let i = 0; i < 28; i++) { const n = await read(); if (!n) break; rec(n); hit(n, 'cycle1'); await sleep(100); }
  await tap(DIK.K1, 120); await sleep(300);
  await page.evaluate(() => window.__mpInput?.wheel(-120)); await sleep(200);
  await click(100); await sleep(700);
  c = await read(); ev('cycle2', { sec: c?.p?.sec, use: c?.p?.secUse });
  rep.result = 'throw3';
}
// melee2: wait for a foe to close in (Survival enemies do), then F until it loses health.
async function planMelee2() {
  await script('coder'); await sleep(1000);
  const end = Date.now() + opt.secs * 1000;
  let phase = 'wait', closeT = 0, hits = 0;
  const hp = new Map();
  while (Date.now() < end && !stopped) {
    const s = await read(); if (!s?.p) { await sleep(300); continue; }
    rec(s);
    const foes = (s.en || []).filter(isFoe);
    for (const e of foes) hp.set(e.C, hp.has(e.C) ? Math.min(hp.get(e.C), e.hp) : e.hp);
    const near = foes.sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
    const d = near ? dxz(near.pos, s.p.pos) : 999;
    if (phase === 'wait') {
      if (d < 2.6) { phase = 'melee'; closeT = Date.now(); ev('melee range', { name: near.name, d: +d.toFixed(2) }); }
      else if (Date.now() % 8000 < 150) { mark = 'melee walk'; await walkTo(near?.pos || s.p.pos, 2.2, 1200); }
      await sleep(100); continue;
    }
    // in range: face it and swing
    await aimAt(s, near.pos);
    mark = 'melee ' + hits; await tap(DIK.F, 120); hits++;
    await sleep(900);
    const n = await read();
    if (n) { rec(n); for (const e of n.en) { const was = hp.get(e.C); if (was !== undefined && e.hp < was - 0.5) { ev('melee damage', { name: e.name, hp: +e.hp.toFixed(0), was: +was.toFixed(0) }); hp.set(e.C, e.hp); } } }
    if (hits >= 8 || Date.now() - closeT > 25000) { phase = 'wait'; hits = 0; ev('melee window over'); }
  }
  rep.result = 'melee2';
}
// con: the engine console (GetCoder's MPS_ConsoleModeToggle); typed commands there are the engine's own, not X_Message.
async function planCon() {
  const lines = (process.env.CON_LINES || 'AI_EnableVisualization(true)|AI_Dump').split('|');
  ev('console toggle', { ok: await script('MaxPayne_ModeSwitch->MPS_ConsoleModeToggle();') });
  await sleep(1200); await shot('console0');
  for (const line of lines) {
    await page.keyboard.type(line, { delay: 25 }); await sleep(200);
    await page.keyboard.press('Enter', { delay: 80 }); await sleep(1500);
    ev('console line', { line });
    await shot('console_' + line.replace(/\W+/g, '_').slice(0, 30));
  }
  const s = await read(); ev('console state', { mode: s?.mode, hp: s?.p?.hp });
  rep.result = 'con';
}
// killall: kill every foe through its own C_Kill script method and watch the level's kill-counter exit fire (pendingLoad).
async function planKill() {
  let s0 = null, foes = [];
  for (let i = 0; i < 160; i++) { s0 = await read(); foes = (s0?.en || []).filter(isFoe); if (foes.length) break; await sleep(250); }
  ev('foes', { n: foes.length, names: foes.map(e => e.name) });
  for (const e of foes) {
    const ok = await script(`${e.name}->C_Kill();`);
    if (!ok) ev('kill send failed', { name: e.name, ok });
    await sleep(250);
  }
  const t0 = Date.now(); let last = null;
  while (Date.now() - t0 < 90000 && !stopped) {
    const s = await read(); if (!s) { await sleep(300); continue; }
    rec(s);
    if (last) for (const e of s.en || []) { const p = (last.en || []).find(x => x.C === e.C); if (p && p.hp > e.hp) ev('foe hurt', { name: e.name, hp: +e.hp.toFixed(0), was: +p.hp.toFixed(0) }); if (p && !p.dead && e.dead) ev('foe dead', { name: e.name }); }
    if (s.pending) {
      await releaseAll();
      ev('pending', { pending: s.pending, pendLevel: s.pendLevel, ldb: s.ldb, after: +((Date.now() - t0) / 1000).toFixed(1) });
      rep.exit = { pending: s.pending, pendLevel: s.pendLevel, ldb: s.ldb };
      rep.shots.push(await shot('exit'));
      const NEXT = (s.pendLevel || '').replace(/\.ldb$/i, '');
      const end = Date.now() + 120000;
      while (Date.now() < end && !stopped) {
        const n = await read();
        const lv = (n?.ldb || '').replace(/\.ldb$/i, '').toLowerCase();
        if (n?.mode === 'game' && !n.pending && NEXT && lv === NEXT.toLowerCase()) { ev('next chapter', { ldb: n.ldb, after: +((Date.now() - end + 120000) / 1000).toFixed(1) }); rep.reached = NEXT; rep.shots.push(await shot('next')); break; }
        await sleep(500);
      }
      break;
    }
    if (!last || Date.now() - t0 < 3000 && !last.dead) last = s;
    if (!last) last = s;
    await sleep(250);
  }
  const end = await read();
  rep.deadFoes = (end?.en || []).filter(e => (e.dead || e.hp <= 0) && !NPC.test(e.name)).length;
  ev('summary', { deadFoes: rep.deadFoes, mode: end?.mode, ldb: end?.ldb, pending: end?.pending });
  rep.result = 'killall';
}
// trycmd: send script lines one by one and report whether the game survived each (an unknown method closes it).
async function planTry() {
  const lines = (process.env.CMDS || '').split('|').filter(Boolean);
  for (const line of lines) {
    const ok = await script(line); await sleep(900);
    const s = await read();
    ev('trycmd', { line, ok, alive: !!s, mode: s?.mode, stopped });
    if (stopped) break;
  }
  rep.result = 'trycmd';
}
// hearing: disable sight on every foe, then A/B a gunshot with hearing off/on and measure movement and turn.
async function planHearing() {
  let s = await read();
  const foes = (s.en || []).filter(isFoe);
  const names = foes.map(e => e.name);
  ev('hearing foes', { n: names.length });
  const all = line => Promise.all(names.map(n => script(`::${n.replace(/^::/, '')}.AI->${line};`)));
  const sample = async (tag, ms) => {
    const t0 = Date.now(), out = new Map();
    while (Date.now() - t0 < ms) {
      const n = await read(); if (!n) break; rec(n);
      for (const e of n.en || []) {
        if (!names.includes(e.name)) continue;
        const o = out.get(e.C) || { name: e.name, p0: e.pos, p: e.pos, yaw0: Math.atan2(e.fwd[0], e.fwd[2]), yaw: 0, d: 0, yawTot: 0 };
        const dx = dxz(e.pos, o.p); o.d += dx; o.p = e.pos; o.yaw = Math.atan2(e.fwd[0], e.fwd[2]); out.set(e.C, o);
      }
      await sleep(150);
    }
    const rows = [...out.values()].map(o => ({ name: o.name, moved: +dxz(o.p, o.p0).toFixed(2), path: +o.d.toFixed(2), yawDeg: +(wrap(o.yaw - o.yaw0) * 180 / Math.PI).toFixed(1) }))
      .sort((a, b) => b.path - a.path);
    ev('hearing ' + tag, { n: rows.length, moved: rows.filter(r => r.path > 0.3).length, top: rows.slice(0, 6) });
    return rows;
  };
  const sightOff = await all('AI_EnableSeeing(false)'); const hearOff = await all('AI_EnableHearing(false)');
  ev('senses off', { sightOff: sightOff.filter(Boolean).length, hearOff: hearOff.filter(Boolean).length });
  await sleep(6000);
  mark = 'quiet'; await sample('quiet', 5000);
  mark = 'hear_on'; const on = await all('AI_EnableHearing(true)'); ev('hearing on', { ok: on.filter(Boolean).length });
  await click(150); await sleep(400); await sample('shot_heard', 9000);
  mark = 'hear_off'; await all('AI_EnableHearing(false)'); await sleep(4000);
  await click(150); await sleep(400); await sample('shot_deaf', 9000);
  mark = 'all_on'; await all('AI_EnableSeeing(true)'); await all('AI_EnableHearing(true)'); await all('AI_EnablePerceiving(true)');
  rep.result = 'hearing';
}
// wmap: the weapon id each name has (give one at a time after removing all); clip after the pickup.
async function planWmap() {
  const names = 'beretta berettadual deserteagle deserteagledual sawedshotgun pumpshotgun striker ingram ingramdual mp5 kalashnikov coltcommando sniper dragunov grenade molotov painkiller'.split(' ');
  const out = [];
  for (const w of names) {
    mark = 'give ' + w;
    await script(`player->c_removeallweaponsmelee(beretta); player->c_pickupweapon(${w}); player->c_pickupammo(${w},20);`);
    await sleep(900);
    const s = await read();
    const row = { name: w, weapon: s?.p?.weapon, clip0: s?.p?.clip0, clip1: s?.p?.clip1, hp: s?.p?.hp };
    out.push(row); ev('wmap', row);
  }
  rep.wmap = out; rep.result = 'wmap';
}
// switch: number key opens the weapon bar, a click confirms; the wheel cycles. Read the id after each.
async function planSwitch() {
  await script('coder'); await sleep(1200);
  const out = [];
  for (const k of ['K2', 'K3', 'K4', 'K5', 'K6', 'K7']) {
    mark = 'switch ' + k;
    await tap(DIK[k], 130); await sleep(400);
    const before = await read();
    await shot('bar_' + k);
    await click(120); await sleep(900);
    const after = await read();
    out.push({ key: k, before: before?.p?.weapon, after: after?.p?.weapon, clip: after?.p?.clip0 });
    ev('switch', { key: k, before: before?.p?.weapon, after: after?.p?.weapon, clip: after?.p?.clip0 });
  }
  for (let i = 0; i < 8; i++) {
    mark = 'wheel ' + i;
    await page.evaluate(() => window.__mpInput?.wheel(-120));
    await sleep(800);
    const s = await read();
    out.push({ wheel: i, weapon: s?.p?.weapon, clip: s?.p?.clip0 });
    ev('wheel', { i, weapon: s?.p?.weapon, clip: s?.p?.clip0 });
  }
  rep.switch = out; rep.result = 'switch';
}
// keys: what each weapon key selects, and what a second press of the same key selects (cycle). Long settles, no fire.
async function planKeys() {
  await script('coder'); await sleep(1200);
  const out = [];
  for (const k of ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9']) {
    mark = 'keys ' + k;
    const seen = [];
    for (let n = 0; n < 2; n++) {
      await tap(DIK[k], 130);
      await sleep(2200);
      const s = await read();
      seen.push([s?.p?.weapon, s?.p?.clip0, s?.p?.clip1]);
    }
    out.push({ key: k, seen }); ev('keys', { key: k, seen });
  }
  // G: next weapon in the current slot; F: melee.
  await tap(DIK.G, 130); await sleep(2200); ev('key G', { weapon: (await read())?.p?.weapon });
  await tap(DIK.F, 130); await sleep(1000); ev('key F', { weapon: (await read())?.p?.weapon, clip: (await read())?.p?.clip0 });
  rep.keys = out; rep.result = 'keys';
}
// bt: bullet time and shoot-dodge; the mode's X_TimeUpdate (scale, scaled vs real) and the player flag.
async function planBt() {
  const samples = [];
  const sample = async (tag, ms = 1200) => { const t0 = Date.now(); let n = 0; while (Date.now() < t0 + ms) { const s = await read(); if (s?.tu) { rec(s); samples.push({ tag, t: T(), scale: s.tu.scale, sdt: s.tu.scaledDt, rdt: s.tu.realDt, bt: s.p?.bt, bt2: s.p?.bt2 }); n++; } await sleep(100); } return n; };
  mark = 'normal'; ev('bt sample normal', { n: await sample('normal') }); await shot('bt_off');
  mark = 'bt_on'; await button(1, true); await sleep(80); await button(1, false);
  ev('bt sample on', { n: await sample('on') }); await shot('bt_on');
  mark = 'bt_off'; await button(1, true); await sleep(80); await button(1, false); await sleep(800);
  ev('bt sample off', { n: await sample('off') }); await shot('bt_off2');
  // Shoot-dodge: Shift + D, sample while the dive runs.
  mark = 'dodge'; await key(DIK.LSHIFT, true); await key(DIK.D, true); await sleep(120);
  const p0 = (await read())?.p?.pos;
  await key(DIK.D, false); await key(DIK.LSHIFT, false);
  ev('dodge sample', { n: await sample('dodge', 1600), p0 });
  await shot('dodge');
  rep.bt = samples.filter((_, i) => i % 4 === 0);
  rep.result = 'bt';
}
// oracle: explicit PASS/FAIL per invariant from guest state, at chapter start and (ckpt mid) after MPFF.run to the midpoint milestone.
// Reaching the checkpoint may use MPFF (the level's own script); the window itself is player input only: aim at a foe read from RAM,
// mouse look, fire. Verdicts: tools/gameplay/oracle_checks.mjs (trace re-judged offline: node tools/gameplay/oracle_checks.mjs <oracle.json>).
const { judge } = await import('./oracle_checks.mjs'), { gateLines } = await import('../../web/gate.mjs');
const FIREARM_MIN = 1;
async function oracleSample(kind, tgt, on, btn, god) {
  const s = await read(); if (!s?.p || s.pending || s.mode !== 'game') return null;
  const m = e => ({ C: e.C, name: e.name, pos: e.pos, hp: e.hp, dead: e.dead, hidden: e.hidden, vis: e.vis, weapon: e.weapon, clip0: e.clip0, clip1: e.clip1, yaw: Math.atan2(e.fwd[0], e.fwd[2]) });
  const o = { t: +T().toFixed(3), ra: s.tu.realAbs, cp: s.camPath, pend: s.pending, ldb: s.ldb, god, kind, tgt, on, btn,
    p: { pos: s.p.pos, hp: s.p.hp, dead: s.p.dead, weapon: s.p.weapon, clip0: s.p.clip0, clip1: s.p.clip1, imm: s.p.imm }, en: s.en.map(m) };
  oracleSample.n = (oracleSample.n || 0) + 1;
  if (MUT.has('freeze')) {                                          // each foe stops moving, turning and firing from the moment it is in range
    oracleSample.f0 ||= new Map();
    for (const e of o.en) { const z = oracleSample.f0.get(e.C); if (z) { e.pos = z.pos; e.clip0 = z.clip0; e.yaw = z.yaw; } else if (e.vis && Math.hypot(e.pos[0] - o.p.pos[0], e.pos[2] - o.p.pos[2]) <= 30) oracleSample.f0.set(e.C, { pos: e.pos, clip0: e.clip0, yaw: e.yaw }); }
  }
  if (MUT.has('nan') && o.en[0]) o.en[0].pos = [NaN, o.en[0].pos[1], o.en[0].pos[2]];
  const fl = MUT.has('floor') && oracleSample.n > 150 && o.en.find(e => !e.dead && !e.hidden && e.hp > 0 && e.pos[1] > -50);
  if (fl) fl.pos = [fl.pos[0], fl.pos[1] - 500, fl.pos[2]];   // a foe that falls through the world after ~10 s
  return { o, s };
}
async function inControlNow(ms) {
  for (let since = 0, end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const r = await page.evaluate(() => { const x = window.MPFF?.read(); return x && { mode: x.mode, pend: x.pend, ctrl: x.ctrl, camPath: x.camPath, level: x.level }; }).catch(() => null);
    if (r && r.mode === 'game' && !r.pend && r.ctrl && !r.camPath) { if (!since) since = Date.now(); else if (Date.now() - since > 1500) return r; } else since = 0;
  }
  return null;
}
async function oracleWindow(ck, secs, carry) {
  const t0 = carry.tEnd ?? 0, S = [], notes = [];   // the gate log of a window starts where the last one ended (ffwd and waiting between are in it)
  if (ck === 'start') {                              // web/cheats.js sends the chapter loadout (resets the kit) once control is up: let it land first
    const w0 = Date.now(); while (Date.now() - w0 < 5000 && !pageLog.some(([t, l]) => /^loadout: .* sent/.test(l) && t >= T() - 30)) await sleep(200);
    const got = pageLog.some(([t, l]) => /^loadout: .* sent/.test(l)); notes.push(got ? 'loadout line seen' : 'no loadout line in 5 s'); await sleep(1800);
  } else { await page.evaluate(() => window.rnCheat?.('health')).catch(() => {}); await sleep(600); notes.push('full health before the window'); }
  for (let t = 0; t < 4; t++) {                      // the game's own immortal flag (C+0x346; C+0x229 flickers by itself in play) must read 0 before the window counts
    await script('player->C_SetImmortal(false);'); await sleep(700);
    const im = (await read())?.p?.imm; if (im && !im[1]) { notes.push('immortal flags 0 (confirmed)'); break; }
    if (t === 3) notes.push('immortal flags still ' + JSON.stringify(im));
  }
  let god = false, held = false, maxHp = 0, target = null, lastVis = T(), approach = 0, seen = new Map(), probed = false, injected = false;
  const setBtn = async d => { if (d !== held) { held = d; if (!MUT.has('nofire')) await button(0, d); } };
  const end = Date.now() + secs * 1000;
  let kind = 'idle', tStart = null;
  while (Date.now() < end && !stopped) {
    const r = await oracleSample(kind, 0, false, held, god);
    if (!r) { await sleep(200); continue; }
    const { o, s } = r;
    if (tStart === null) tStart = o.t;
    const el = o.t - tStart;
    maxHp = Math.max(maxHp, s.p.hp);
    // hp 0 under a camera path is the death cam (18_Gognittis_Lot: 250 -> 0 in 8-10 s idle, then cp 1 camState 3 until a key; docs/gameplay.md), so it ends the window like any death
    if (s.p.dead || s.p.hp <= 0) { notes.push('player died at ' + r1(el)); S.push(o); break; }
    if (!god && s.p.hp < Math.max(60, 0.25 * maxHp)) { god = true; await page.evaluate(() => window.rnCheat?.('god', true)); notes.push('god rescue at ' + r1(el) + 's hp ' + r1(s.p.hp)); }
    if (el < 2.0) { kind = 'idle'; }
    else if (!probed && o.cp) { kind = 'idle'; S.push(o); await sleep(150); continue; }   // a camera path (cutscene) owns the input: 21_The_Manor start ran the 0.8 s probe inside it (cp 1 from 11.6 to 19.2 s) and called the dead button a gun that does not fire
    else if (!probed && s.p.weapon === 0) { probed = true; notes.push('unarmed (weapon id 0): no fire probe'); continue; }
    else if (!probed) {                                               // fire probe: the player's own weapon into the air for 0.8 s
      if (!injected && !(s.p.clip0 > 0)) { injected = true; notes.push(`no loaded weapon (weapon ${s.p.weapon} clip ${s.p.clip0}): beretta given by script`); await script('player->c_pickupweapon(beretta); player->c_pickupammo(beretta,60);'); await sleep(1500); continue; }
      kind = 'probe'; o.btn = true; await setBtn(true); S.push(o); await sleep(800); await setBtn(false); probed = true; kind = 'fight'; continue;
    } else {
      kind = 'fight';
      if (s.p.weapon !== 0 && s.p.clip0 === 0 && Date.now() - (oracleWindow.rl || 0) > 2500) { oracleWindow.rl = Date.now(); await tap(DIK.R, 100); }   // the player's own reload key on an empty clip
      const foes = s.en.filter(e => isFoe(e));
      for (const e of foes) if (e.vis) seen.set(e.C, Date.now());
      const vis = foes.filter(e => Math.abs(e.pos[1] - s.p.pos[1]) < 3.5 && (e.vis || (seen.get(e.C) && Date.now() - seen.get(e.C) < 800))).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos));   // same floor: a shot at a foe a storey up hits the slab
      if (vis.length) {
        lastVis = T();
        const e = vis.find(x => x.C === target) || vis[0]; target = e.C;
        const [ye, pe] = await aimAt(s, e.pos);
        const on = Math.abs(ye) < 0.09 && Math.abs(pe) < 0.15;
        o.tgt = e.C; o.on = on; o.btn = on && s.p.weapon !== 0;
        await setBtn(o.btn);
        if (s.p.weapon === 0 && e.weapon !== 0 && dxz(e.pos, s.p.pos) > 0.9) await walkTo(e.pos, 0.9, 1000);   // unarmed: a scripted armed foe (15_Second_Hospital cleaner, 5.4 m) ignores a player who stands still and fires when he is within about 1 m (measured twice: stopped at 1.5 m for 30 s = silence; walked on to 1.0 m = 4 shots in 1 s, hp -17 each)
      } else {
        o.btn = false; await setBtn(false); target = null;
        const near = foes.sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
        if (near && T() - lastVis > 4 && approach < 12 && dxz(near.pos, s.p.pos) < 60) { const a0 = Date.now(); await walkTo(near.pos, 8, 1500); approach += (Date.now() - a0) / 1000; }
      }
    }
    S.push(o);
    await sleep(60);
  }
  await setBtn(false);
  for (const lg = Date.now() + 20000; Date.now() < lg && !stopped;) {      // linger (button up) while a foe at hp <= 0 has no dead flag yet
    const r = await oracleSample('linger', 0, false, false, god); if (!r) { await sleep(200); continue; }
    S.push(r.o); if (!r.o.en.some(e => e.hp <= 0 && !e.dead && !NPC.test(e.name) && S[0].en.find(x => x.C === e.C)?.hp > 0)) break; await sleep(100);
  }
  const shotPath = await shot(`oracle_${ck}`);
  const t1 = T();
  const log = pageLog.filter(([t]) => t >= t0 && t <= t1).map(x => x[1]);
  if (MUT.has('gate') && ck === 'start') log.push('JS error: oracle mutation (injected line)');
  const v = judge(S, log, carry);
  return { ck, ldb: S.at(-1)?.ldb, secs: +(t1 - t0).toFixed(1), notes, verdicts: v, shot: shotPath, foes: S.at(-1)?.en.filter(isFoe).length ?? 0, log: [...new Set([...gateLines(log.join('\n')), ...log.slice(0, 12)])], samples: S };
}
const r1 = x => Math.round(x * 10) / 10;
async function planOracle() {
  const cks = opt.ckpt.split(',').filter(Boolean), out = [];
  let carry = {}, ms = [];
  await script('player->C_SetImmortal(false);');
  if (!(await page.evaluate(() => window.rnCheat?.('god', false)).catch(() => false))) say('rnCheat god off not confirmed');
  const lvl = await page.evaluate(() => window.MPFF?.read()?.level).catch(() => null);
  ms = await page.evaluate(l => window.MPFF?.milestones(l) || [], lvl).catch(() => []);
  ev('oracle', { level: lvl, milestones: ms.length, ckpt: cks.join(','), mut: [...MUT].join(',') });
  for (const ck of cks) {
    if (ck === 'mid') {
      let idx = Math.floor(ms.length / 2);
      while (idx >= 0 && ms[idx]?.name === 'End of chapter') idx--;
      if (idx < 0 || !ms.length) { out.push({ ck, na: `no milestone before the chapter exit (milestones ${ms.length})`, step: -1 }); continue; }
      const st0 = await page.evaluate(() => window.MPFF.state.step);
      await page.evaluate(([l, i]) => { window.__ffp = window.MPFF.ready.then(() => window.MPFF.run(l, i)); }, [lvl, idx]);
      const f0 = Date.now(); let capped = false;
      for (;;) {
        await sleep(500);
        const st = await page.evaluate(() => ({ s: window.MPFF.state.state, step: window.MPFF.state.step, lv: window.MPFF.read()?.level })).catch(() => null);
        if (!st || stopped) break;
        if (st.s === 'idle') break;
        if (Date.now() - f0 > 260000) { capped = true; await page.evaluate(() => { window.MPFF.state.cancel = true; }); await sleep(3000); break; }
      }
      const st = await page.evaluate(() => ({ step: window.MPFF.state.step, lv: window.MPFF.read()?.level, mode: window.MPFF.read()?.mode })).catch(() => ({}));
      ev('ffwd', { to: idx, name: ms[idx].name, reached: st.step, level: st.lv, mode: st.mode, secs: +((Date.now() - f0) / 1000).toFixed(0), capped });
      if (st.lv !== lvl || st.mode !== 'game') { out.push({ ck, na: `ffwd left the level (${st.mode} ${st.lv})`, step: st.step }); continue; }
      if (capped || st.step < idx) { out.push({ ck, na: `ffwd stopped at step ${st.step} of ${idx} (${capped ? 'time cap' : 'no answer'})`, step: st.step }); continue; }
      if (!await inControlNow(60000)) { out.push({ ck, na: 'no player control after the milestone', step: st.step }); continue; }
      await script('player->C_SetImmortal(false);'); await sleep(500);
    }
    const w = await oracleWindow(ck, opt.win, carry);
    w.step = ck === 'mid' ? Math.max(0, Math.floor(ms.length / 2)) : -1;
    carry = { floor: w.verdicts.sanity.floor, tEnd: T() };
    out.push(w);
    ev('oracle window', { ck, verdicts: Object.fromEntries(Object.entries(w.verdicts).map(([k, x]) => [k, x.v])), notes: w.notes });
  }
  rep.level = lvl; rep.ms = ms.length; rep.checkpoints = out; rep.mut = [...MUT];
  fs.writeFileSync(path.join(opt.out, 'oracle.json'), JSON.stringify({ level: lvl, milestones: ms.length, mut: [...MUT], checkpoints: out }));
  rep.checkpoints = out.map(c => ({ ...c, samples: undefined, log: undefined }));
  rep.result = 'oracle';
}
// immortal: diff the player character struct around player->C_SetImmortal(true) / (false) to find the flag the script call writes.
// m1,m2 mortal 0.6 s apart; i1,i2 immortal; r1,r2 mortal again. An offset is a candidate when each pair is equal and mortal != immortal.
async function planImmortal() {
  const s0 = await read(); const C = s0.p.C, N = 0x700;
  await script('player->C_SetImmortal(false);'); await sleep(1500);
  const snap = async () => page.evaluate(([a, n]) => window.GP.raw(a, n), [C, N]);
  const m1 = await snap(); await sleep(600); const m2 = await snap();
  await script('player->C_SetImmortal(true);'); await sleep(1500);
  const i1 = await snap(); await sleep(600); const i2 = await snap();
  await script('player->C_SetImmortal(false);'); await sleep(1500);
  const r1 = await snap(); await sleep(600); const r2 = await snap();
  const cand = [];
  for (let o = 0; o < N; o++) if (m1[o] === m2[o] && i1[o] === i2[o] && r1[o] === r2[o] && m1[o] !== i1[o] && i1[o] !== r1[o]) cand.push({ off: '0x' + o.toString(16), mortal: m1[o], immortal: i1[o], again: r1[o] });
  const loose = []; for (let o = 0; o < N; o++) if (m1[o] !== i1[o] && i1[o] === i2[o] && r1[o] === m1[o]) loose.push('0x' + o.toString(16) + ':' + m1[o] + '>' + i1[o]);
  ev('immortal candidates', { C: '0x' + C.toString(16), cand, loose: loose.slice(0, 30) });
  rep.immortal = cand; rep.result = 'immortal';
}
// aim: at the oracle's mid checkpoint, shoot one foe from where Max stands and from further away, one round at a time, at several aim
// heights; log aim error, the aim point against the foe, clip and foe health before/after each round. Decides harness vs port for hit FAILs.
async function reachMid() {
  const lvl = await page.evaluate(() => window.MPFF?.read()?.level).catch(() => null);
  const ms = await page.evaluate(l => window.MPFF?.milestones(l) || [], lvl).catch(() => []);
  let idx = Math.floor(ms.length / 2); while (idx >= 0 && ms[idx]?.name === 'End of chapter') idx--;
  if (idx < 0) return { ok: false, why: 'no mid milestone' };
  await page.evaluate(([l, i]) => { window.__ffp = window.MPFF.ready.then(() => window.MPFF.run(l, i)); }, [lvl, idx]);
  for (const f0 = Date.now(); Date.now() - f0 < 260000;) { await sleep(500); const st = await page.evaluate(() => window.MPFF.state.state).catch(() => 'x'); if (st === 'idle') break; }
  if (!await inControlNow(60000)) return { ok: false, why: 'no control' };
  return { ok: true, lvl, idx };
}
async function planAim() {
  const r = process.env.AIM_START ? { ok: true, start: true } : await reachMid(); ev('mid', r); if (!r.ok) { rep.result = 'aim'; return; }
  await script('player->C_SetImmortal(false);'); await page.evaluate(() => window.rnCheat?.('health')); await page.evaluate(() => window.rnCheat?.('god', true));   // alive for the test; foe hp is what is measured
  await script('player->c_pickupammo(beretta,90);');
  const want = process.env.AIM_FOE || 'e02';
  const pick = s => (s.en || []).filter(e => e.hp > 0 && !e.dead && !e.hidden && e.name.endsWith(want)).sort((a, b) => dxz(a.pos, s.p.pos) - dxz(b.pos, s.p.pos))[0];
  let s = await read(), foe = pick(s);
  if (!foe) { ev('no foe', { want, foes: (s.en || []).map(e => e.name + ':' + e.hp) }); rep.result = 'aim'; return; }
  const C = foe.C, shots = [];
  ev('foe', { name: foe.name, pos: foe.pos.map(v => +v.toFixed(2)), hp: foe.hp, player: s.p.pos.map(v => +v.toFixed(2)), d: +dxz(foe.pos, s.p.pos).toFixed(2), dy: +(foe.pos[1] - s.p.pos[1]).toFixed(2) });
  await shot('aim_start');
  const shootAt = async (tag, h) => {
    let a;
    for (let i = 0; i < 14; i++) {                  // converge: aimAt adds 1.05 to the point's y, so pass foe.y + h - 1.05
      s = await read(); const f = s?.en.find(e => e.C === C); if (!f || !s.p) return null;
      a = await aimAt(s, [f.pos[0], f.pos[1] + h - 1.05, f.pos[2]]); await sleep(110);
      if (Math.abs(a[0]) < 0.02 && Math.abs(a[1]) < 0.02) break;
    }
    s = await read(); const f0 = s.en.find(e => e.C === C), c0 = s.p.clip0, hp0 = f0.hp;
    const eye = [s.p.pos[0], s.p.pos[1] + 1.45, s.p.pos[2]], dist = dxz(f0.pos, s.p.pos);
    const sNow = await read(), fN = sNow?.en.find(e => e.C === C), preMove = fN ? dxz(fN.pos, f0.pos) : -1;
    await click(150); let hp1 = hp0, c1 = c0;
    const sAft = await read(), fA = sAft?.en.find(e => e.C === C), moveAcross = fA && fN ? dxz(fA.pos, fN.pos) : -1;
    for (let i = 0; i < 12; i++) { await sleep(100); const n = await read(); const g = n?.en.find(e => e.C === C); if (g) hp1 = Math.min(hp1, g.hp); if (n?.p) c1 = n.p.clip0; }
    const row = { tag, h, dist: +dist.toFixed(2), dy: +(f0.pos[1] - s.p.pos[1]).toFixed(2), yawErr: +a[0].toFixed(3), pitchErr: +a[1].toFixed(3), pitch: +s.p.pitch.toFixed(3), eyeY: +eye[1].toFixed(2), aimY: +(f0.pos[1] + h).toFixed(2), vis: f0.vis, preMove: +preMove.toFixed(2), moveAcrossClick: +moveAcross.toFixed(2), clip: [c0, c1], hp: [hp0, hp1], hit: hp1 < hp0 };
    shots.push(row); ev('round', row); return row;
  };
  for (const h of [1.05, 0.5, 1.5, 0.2, 1.8, 1.05, 0.8, 1.3]) { const r = await shootAt('near', h); if (!r || r.hp[1] <= 0) break; }
  await shot('aim_near');
  // back off along the line away from the foe (player input: face away, hold W), then the same rounds from there
  s = await read(); const f1 = s?.en.find(e => e.C === C);
  if (f1 && f1.hp > 0) {
    const away = [s.p.pos[0] + (s.p.pos[0] - f1.pos[0]) * 6, s.p.pos[1], s.p.pos[2] + (s.p.pos[2] - f1.pos[2]) * 6];
    const d = await walkTo(away, 1, 6000); s = await read(); const f2 = s.en.find(e => e.C === C);
    ev('backed off', { distNow: f2 ? +dxz(f2.pos, s.p.pos).toFixed(2) : null, walkLeft: +d.toFixed(1) });
    for (const h of [1.05, 1.05, 0.5, 1.5]) { const r = await shootAt('far', h); if (!r || r.hp[1] <= 0) break; }
    await shot('aim_far');
  }
  rep.shots = shots; rep.result = 'aim';
}
// sniper (07_Maxs_Apartment): does the scripted sniper (weapon 13, never drawn) ever hurt a still, mortal Max? A: as the level leaves it.
// B: window blinds (::StartRoom::window_shield01::shield01..11) opened and hidden by the level's own script methods, so only geometry and character
// collision stand between the sniper's bullets and Max. Rounds = drops of the sniper's clip; hits = drops of Max's health.
async function planSniper() {
  await script('player->C_SetImmortal(false);');
  await page.evaluate(() => window.rnCheat?.('god', false)).catch(() => {});
  const win = async (tag, secs) => {
    const t0 = Date.now(); let rounds = 0, hpMin = 1e9, last = null, hp0 = null, n = 0, vis = 0, pos = null;
    while (Date.now() - t0 < secs * 1000 && !stopped) {
      const s = await read(); if (!s?.p) { await sleep(150); continue; }
      const f = (s.en || []).find(e => /sniper$/i.test(e.name));
      if (hp0 === null) hp0 = s.p.hp;
      hpMin = Math.min(hpMin, s.p.hp); pos = s.p.pos; n++;
      if (f) { if (f.vis) vis++; if (last !== null && f.clip0 < last) rounds += last - f.clip0; last = f.clip0; }
      await sleep(120);
    }
    const s = await read(); const f = (s?.en || []).find(e => /sniper$/i.test(e.name));
    ev('sniper ' + tag, { secs, samples: n, rounds, hp0, hpMin, pos, sniperClip: f?.clip0, sniperVis: vis, dist: f && pos ? +Math.hypot(f.pos[0] - pos[0], f.pos[2] - pos[2]).toFixed(1) : null, imm: s?.p?.imm });
    return { rounds, hp0, hpMin };
  };
  await win('asis', +opt.win);
  for (let i = 1; i <= 11; i++) await script(`::StartRoom::window_shield01::shield${String(i).padStart(2, '0')}->DO_Hide(1);`);
  await shot('blinds_hidden');
  await win('blinds_hidden', +opt.win);
  rep.result = 'sniper';
}
// killcam: planFight with an optional weapon (KC_WEAPON=sniper): does the port play the sniper bullet cam (camerapaths bullet_behind) or a last-foe cam? camPath/camState are logged by rec().
async function planKillcam() {
  if (process.env.KC_WEAPON) { const w = process.env.KC_WEAPON; await script(`player->c_removeallweaponsmelee(beretta); player->c_pickupweapon(${w}); player->c_pickupammo(${w},30); player->C_SetInfiniteAmmo(${w},true);`); await sleep(1500); }
  const rec0 = rec, cams = new Map();   // every distinct (camPath, camState, scale<0.9) seen, with its first time and count
  rec = s => { const k = `cp${s.camPath} cs${s.camState} slow${s.tu && s.tu.scale < 0.9 ? 1 : 0} w${s.p?.weapon}`; const c = cams.get(k) || { first: +T().toFixed(1), n: 0 }; c.n++; cams.set(k, c); rec0(s); };
  await planFight(); ev('camstates', Object.fromEntries(cams)); rep.result = 'killcam';
}
const plans = { killcam: planKillcam, sniper: planSniper, aim: planAim, immortal: planImmortal, oracle: planOracle, ai: planAi, fight: planFight, throw: planThrow, melee: planMelee, arms: planArms, reload: planReload, reloadRaw: planReloadRaw, pocket: planPocket, objs: planObjs, prop: planProp, sec: planSec, throw2: planThrow2, secbar: planSecBar, melee2: planMelee2, killall: planKill, trycmd: planTry, hearing: planHearing, con: planCon, throw3: planThrow3, weapons: planWeapons, wmap: planWmap, keys: planKeys, switch: planSwitch, bt: planBt };
if (!plans[opt.plan]) { say('unknown plan ' + opt.plan); process.exit(2); }
const t0 = Date.now();
await plans[opt.plan]();
if (!rep.result || rep.result === 'running') rep.result = 'done';
const last = await read();
if (last) rep.last = { ldb: last.ldb, hp: last.p?.hp, foes: (last.en || []).length };
rep.secs = +((Date.now() - t0) / 1000).toFixed(1);
writeRep();
await shot('end');
say(`done: ${rep.result} in ${rep.secs} s, events ${rep.events.length}; out ${opt.out}`);
await browser.close();
process.exit(stopped ? 1 : 0);
