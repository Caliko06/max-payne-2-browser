// Proof that each item of the in-game Cheats menu does what it says: boots a level, drives the pause menu with real keys, reads guest RAM.
// Usage: node tools/cheatfx.mjs <url ?level=..> <tag> <step>...   steps: wait:ms | key:Name | hold:Key:ms (DIK char keys, W A S D E R Space) | click | rd:<label> (print player state) |
//   menu:<n> (Escape, Down x7, Enter = the warning page 600, Enter = its 'I understand' item -> the list 601, Down x n, Enter, Escape back to
//   the game) | raw:<label> (dump player struct) | script:<line> | ctrl (wait for control) | pick:<i>,<j>.. (menu items by index) | reload[:<url>] (the page again, or url, same browser and saves)
// Out: build/logs/cheatfx_<tag>.log (console + [fx] rows), build/shots/cheatfx_<tag>_*.png. Guest layout: tools/gameplay/probe.mjs MEM.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gateStop } from '../web/gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, tag, ...steps] = process.argv.slice(2);
mkdirSync('build/logs', { recursive: true }); mkdirSync('build/shots', { recursive: true });
const profile = `build/chrome-fx-${process.pid}`; rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: { width: 1100, height: 840 },
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run', '--autoplay-policy=no-user-gesture-required'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [], t0 = Date.now(); let stop = false;
const note = s => { const l = `${((Date.now() - t0) / 1000).toFixed(1)} ${s}`; lines.push(l); if (s.startsWith('[fx]')) console.log(l); };
page.on('console', m => { const s = m.text(); note(s); if (gateStop.test(s)) stop = true; });
page.on('pageerror', e => { note('pageerror: ' + e.message); stop = true; });
await page.addInitScript(() => {
  window.FX = () => {
    const M = window.RN_M; if (!M || !M._rn_telem_addr) return null;
    const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0; if (!g) return null;
    const H = M.HEAPU8, dv = new DataView(H.buffer), lim = H.length - g - 64, ok = a => a >= 0x10000 && a < lim;
    const u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, i32 = a => ok(a) ? dv.getInt32(g + a, true) : 0, f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0, u8 = a => ok(a) ? H[g + a] : 0;
    const ms = u32(0x556738 + 0xa8); if (!ms) return { mode: 'boot' };
    const act = u32(ms + 0x19), vt = act ? u32(act) : 0;
    const mode = vt === 0x4ed024 ? 'game' : vt === 0x4e9c34 ? 'menu' : vt === 0x4eea24 ? 'novel' : 'other';
    // Menu page (host/cheats.c menu_poll): [mode+0xa9] page, +0xc id, +0x2e item count, +0x3a focused item.
    if (mode === 'menu') { const pg = u32(act + 0xa9); return { mode, id: pg ? u32(pg + 0xc) : 0, count: pg ? u8(pg + 0x2e) : 0, focus: pg ? u8(pg + 0x3a) : 0 }; }
    if (mode !== 'game') return { mode };
    const pw = u32(act + 0x10a8), P = pw ? u32(pw + 4) : 0, s = { mode, pend: u32(act + 0xe8), camPath: u8(0x121a7aa0), ctrl: u8(act + 0x124c) };
    if (!P) return s;
    const ar = u32(P + 0x2dc), inv = ar ? u32(ar + 8) : 0, po = ar ? u32(ar + 0xc) : 0, pockets = [];
    if (po) for (let i = 0; i < 15; i++) { const a = po + i * 0x1e, n = i32(a), r = i32(a + 8), f = u8(a + 0xc); if (n || r || f) pockets.push([i, n, r, f]); }
    Object.assign(s, { P, hp: +f32(P + 0x28a).toFixed(2), imm: [u8(P + 0x229), u8(P + 0x346)], weapon: i32(P + 0x274), clip: inv ? [i32(inv + 0x13c), i32(inv + 0x13c + 0x1fc)] : null,
      bt: [u8(P + 0x2bd), u8(P + 0x2be)], pos: [0x5c, 0x60, 0x64].map(o => +f32(P + o).toFixed(2)), pockets,
      tu: +f32(act + 0x72 + 0xc).toFixed(3), btm: +f32(act + 0x12fc).toFixed(3) });
    s.raw = n => Array.from({ length: n }, (_, i) => H[g + P + i]); s.rawg = n => Array.from({ length: n }, (_, i) => H[g + act + i]);
    return s;
  };
});
const rd = () => page.evaluate(() => { const s = window.FX(); if (s) delete s.raw; delete s.rawg; return s; }).catch(() => null);
const rawg = n => page.evaluate(n => window.FX()?.rawg(n), n).catch(() => null);
const raw = n => page.evaluate(n => window.FX()?.raw(n), n).catch(() => null);
const waitFor = async (pred, ms) => { const e = Date.now() + ms; while (Date.now() < e) { const s = await rd(); if (s && pred(s)) return s; await page.waitForTimeout(250); } return null; };
const KEYS = { W: 'w', A: 'a', S: 's', D: 'd', E: 'e', R: 'r', Space: ' ', F: 'f', G: 'g' };
const key = async (k, d = 120) => { await page.keyboard.press(k === 'Down' || k === 'Up' ? 'Arrow' + k : k, { delay: d }); await page.waitForTimeout(350); };
const shot = async w => { const p = `build/shots/cheatfx_${tag}_${w}.png`; await page.locator('#screen').screenshot({ path: p }); note('[fx] shot ' + p); };
await page.goto(url);
const box = await page.locator('#screen').boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
let prev = null, menuPass = 0;
for (const st of steps) {
  const [k, ...r] = st.split(':'), v = r.join(':');
  if (k === 'wait') await page.waitForTimeout(+v);
  else if (k === 'key') await key(v);
  else if (k === 'ctrl') { const s = await waitFor(s => s.mode === 'game' && s.P && !s.pend && s.ctrl && !s.camPath, 240000); note('[fx] control ' + JSON.stringify(s)); await page.waitForTimeout(1500); }
  else if (k === 'novel') { for (let i = 0; i < 20; i++) { const s = await rd(); if (s?.mode === 'game') break; await key('Escape'); await page.waitForTimeout(700); } }
  else if (k === 'hold') { const [kk, ms] = v.split(':'); await page.keyboard.down(KEYS[kk] || kk); await page.waitForTimeout(+ms); await page.keyboard.up(KEYS[kk] || kk); }
  else if (k === 'mouse') { await page.mouse.down(); await page.waitForTimeout(+v); await page.mouse.up(); }
  else if (k === 'fire') { for (let i = 0; i < +v; i++) { await page.mouse.down(); await page.waitForTimeout(80); await page.mouse.up(); await page.waitForTimeout(250); } }
  else if (k === 'bt') { await page.mouse.down({ button: 'right' }); await page.waitForTimeout(100); await page.mouse.up({ button: 'right' }); }
  else if (k === 'watch') { const ser = []; for (const e = Date.now() + +v; Date.now() < e; await page.waitForTimeout(1000)) { const s = await rd(); if (s?.mode === 'game' && s.P) ser.push(s.hp); } note(`[fx] watch hp series ${ser.join(' ')} min ${Math.min(...ser)}`); }
  else if (k === 'rd') { const s = await rd(); note(`[fx] ${v} ${JSON.stringify(s)}`); prev = s; }
  else if (k === 'raw') { const a = await raw(0x800); writeFileSync(`build/logs/cheatfx_${tag}_${v}.json`, JSON.stringify(a)); note('[fx] raw ' + v); }
  else if (k === 'rawg') { const a = await rawg(0x1400); writeFileSync(`build/logs/cheatfx_${tag}_${v}.json`, JSON.stringify(a)); note('[fx] rawg ' + v); }
  else if (k === 'script') { const ok = await page.evaluate(l => window.rnScript?.(l), v).catch(e => e.message); note('[fx] script ' + v + ' -> ' + ok); }
  else if (k === 'shot') await shot(v);
  else if (k === 'menu') {
    await key('Escape'); const m = await waitFor(s => s.mode === 'menu', 5000); note('[fx] pause menu ' + (m ? 'up' : 'NOT UP'));
    // The game's menu keeps the last focused item: walk Down from the focus it reports to item `to`, a real key per step.
    const focusOn = async to => { for (let i = 0; i < 24; i++) { const s = await rd(); if (!s || s.mode !== 'menu' || s.focus === to) return s; await key('Down'); } return rd(); };
    const at = async () => { const s = await rd(); return s ? `page ${s.id} focus ${s.focus}/${s.count}` : '?'; };
    await focusOn(7); note('[fx] root ' + await at()); await key('Enter'); await page.waitForTimeout(500);
    note('[fx] warning ' + await at()); await shot('warn' + (++menuPass)); await focusOn(0); await key('Enter'); await page.waitForTimeout(500);
    note('[fx] list ' + await at()); await focusOn(+v); await shot('menu' + v + '_' + menuPass); await key('Enter'); await page.waitForTimeout(500);
    for (let i = 0; i < 5; i++) { if ((await rd())?.mode === 'game') break; await key('Escape'); await page.waitForTimeout(500); }
    const g = await waitFor(s => s.mode === 'game' && s.P, 8000); note('[fx] back in game ' + !!g);
  }
  else if (k === 'reload') { if (v) await page.goto(v); else await page.reload(); const b = await page.locator('#screen').boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); note('[fx] page reloaded'); }
  else if (k === 'pick') {     // pick:<i>,<j>..: on the open menu, walk the focus to item i (real Down keys), Enter, then j on the next page
    for (const to of v.split(',').map(Number)) {
      for (let i = 0; i < 24; i++) { const s = await rd(); if (!s || s.mode !== 'menu' || s.focus === to) break; await key('Down'); }
      const s0 = await rd(); await shot(`pick${to}`); await key('Enter'); await page.waitForTimeout(600); const s1 = await rd();
      note(`[fx] pick ${to}: page ${s0?.id} focus ${s0?.focus}/${s0?.count} -> ${s1?.mode} page ${s1?.id}`);
    }
  }
  else if (k === 'sendkeys') { for (const kk of v.split(',')) await key(kk); }
}
writeFileSync(`build/logs/cheatfx_${tag}.log`, lines.join('\n') + '\n'); await ctx.close(); rmSync(profile, { recursive: true, force: true });
console.log('log build/logs/cheatfx_' + tag + '.log'); process.exit(stop ? 1 : 0);
