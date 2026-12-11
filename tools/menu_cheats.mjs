// Headless check of the game's own Cheats menu page (host/files.c virtual menu.txt): boots the page, waits for the menu mode
// (guest RAM, as web/play.mjs readState), then runs a key script and shoots the canvas after each step.
// Usage: node tools/menu_cheats.mjs <url> <tag> <step>...   step = wait:<ms> | key:<Name> | shot:<what> | click:<x>,<y> (page px) | level (wait for game mode)
// Console -> build/logs/menu_<tag>.log (node web/gate.mjs on it), shots -> build/shots/menu_<tag>_<what>.png
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gateStop } from '../web/gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, tag, ...steps] = process.argv.slice(2);
mkdirSync('build/logs', { recursive: true }); mkdirSync('build/shots', { recursive: true });
const profile = `build/chrome-menu-${process.pid}`; rmSync(profile, { recursive: true, force: true });
// PHONE=1: a touch device in landscape (as web/phone.mjs, iphone 844x390), taps through tapf:<fx>,<fy> (fractions of the canvas box).
const PHONE = process.env.PHONE === '1';
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined, viewport: PHONE ? { width: 844, height: 390 } : { width: 1100, height: 840 },
  ...(PHONE ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' } : {}),
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run', '--autoplay-policy=no-user-gesture-required'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [], t0 = Date.now(); let stop = false;
const note = s => lines.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${s}`);
page.on('console', m => { const s = m.text(); note(s); if (gateStop.test(s)) stop = true; });
page.on('pageerror', e => { note('pageerror: ' + e.message); stop = true; });
const mode = () => page.evaluate(() => {
  const M = window.RN_M; if (!M || !M._rn_telem_addr) return null;
  const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, H = M.HEAPU8;
  if (!g || H[(g + 0x400000) >>> 0] !== 0x4d) return null;
  const u32 = va => { const p = (g + va) >>> 0; return (H[p] | (H[p + 1] << 8) | (H[p + 2] << 16) | (H[p + 3] << 24)) >>> 0; };
  const ms = u32(0x556738 + 0xa8); if (!ms) return 'boot';
  const a = u32(ms + 0x19); if (!a) return 'none';
  const vt = u32(a); return vt === 0x4e9c34 ? 'menu' : vt === 0x4ed024 ? 'game' : vt === 0x4eea24 ? 'novel' : 'other';
}).catch(() => null);
const waitMode = async (want, ms) => { const e = Date.now() + ms; let m; while (Date.now() < e) { m = await mode(); if (m === want) return true; await page.waitForTimeout(250); } note(`[menu] mode ${m}, wanted ${want}`); return false; };
const save = () => writeFileSync(`build/logs/menu_${tag}.log`, lines.join('\n') + '\n');
await page.goto(url);
const box = await page.locator('#screen').boundingBox();
if (PHONE) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
note('[menu] menu mode: ' + await waitMode('menu', 150000));
for (const s of steps) {
  const [k, v] = [s.split(':')[0], s.slice(s.indexOf(':') + 1)];
  if (k === 'wait') await page.waitForTimeout(+v);
  else if (k === 'key') { await page.keyboard.press(v === 'Down' || v === 'Up' ? 'Arrow' + v : v, { delay: 120 }); await page.waitForTimeout(350); }
  else if (k === 'click') { const [x, y] = v.split(',').map(Number); await page.mouse.move(x, y); await page.mouse.click(x, y); await page.waitForTimeout(400); }
  else if (k === 'tapf') { const b = await page.locator('#screen').boundingBox(), [fx, fy] = v.split(',').map(Number); await page.touchscreen.tap(b.x + fx * b.width, b.y + fy * b.height); await page.waitForTimeout(500); }
  else if (k === 'level') note('[menu] game mode: ' + await waitMode('game', 240000));
  else if (k === 'shot') { const p = `build/shots/menu_${tag}_${v}.png`; await page.locator('#screen').screenshot({ path: p }); note('[menu] shot ' + p); console.log(p); }
  note(`[menu] step ${s} mode ${await mode()}`);
}
save(); await ctx.close(); rmSync(profile, { recursive: true, force: true });
console.log(`log build/logs/menu_${tag}.log, ${lines.length} lines`); process.exit(stop ? 1 : 0);
