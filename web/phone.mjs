// Phone run of the web build: a real touch device (Playwright isMobile + hasTouch + a phone user agent), landscape, and
// every touch sent as a trusted CDP Input.dispatchTouchEvent, so web/touch.js sees what a finger on glass sends.
// Log -> build/logs/phone_<tag>.log, screenshots -> build/shots/phone_<tag>_NN_<what>.png, state rows -> build/logs/phone_<tag>.tsv
// Game state comes from guest RAM (tools/ghost/ghost.mjs MEM map): mode, player position/facing/health/weapon, level name,
// pending load, tick counters. A step that should move the player proves input arrived; console errors prove it did not.
// Usage: node web/phone.mjs <url> [steps] [tag]
//   device:  DEV=iphone|iphone14|android|pixel|ipadmini   (default iphone, 390x844 CSS portrait -> landscape 844x390)
//   orient:  ORIENT=portrait keeps the viewport upright (the rotate prompt)
//   steps:   a ; separated list; default boots, waits for the menu, states, shoots
//     wait:MS               sleep (real time)
//     waitmode:game|menu|novel|any:MS   wait until the active mode matches, at most MS
//     state[:label]         append a state row (x, y, level, fps, heap)
//     shot:name             screenshot the canvas
//     pshot:name            screenshot the whole page (hint caption and marker are outside #screen)
//     tap:BUTTON            a finger tap on a HUD control (Fire, Bullet time, Jump, ...) or a key name: Escape, Tab
//     hold:BUTTON:MS        press a HUD control with one finger for MS, release
//     stick:DX,DY:MS        push the left stick DX,DY CSS px for MS then let go (down, move, up)
//     look:DX,DY:MS         drag on the right half DX,DY px (aim)
//     tapxy:X,Y             a tap at page coordinates (menus: cursor+click through web/touch.js)
//     novel:N               N page turns in the graphic novel (right half tap = next page)
//     gl:expr               evaluate JS in the page, log JSON
//     sleep-lock:MS         hold nothing, just wait (screen must stay awake)
import { createRequire } from 'node:module';
import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gateStop } from './gate.mjs';
// Playwright from this checkout (npm install), or PW=<package.json path> of another node_modules.
const PW = process.env.PW;
const require = createRequire(join(process.cwd(), 'package.json'));
const pw = createRequire(PW || import.meta.url);
const { chromium, webkit } = asyncRequire();
function asyncRequire() { return pw('playwright'); }

const [url, stepStr = 'waitmode:menu:180000;shot:menu;state:menu', tag = 'p1'] = process.argv.slice(2);
const ENGINE = process.env.BROWSER === 'webkit' ? 'webkit' : 'chromium';
const DEV = process.env.DEV || 'iphone';
const DEVS = {
  iphone:   { w: 844, h: 390, dsf: 3, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  iphone14: { w: 844, h: 390, dsf: 3, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  android:  { w: 915, h: 412, dsf: 2.625, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' },
  pixel:    { w: 915, h: 412, dsf: 2.625, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' },
  ipadmini: { w: 1024, h: 768, dsf: 2, ua: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
};
const d = DEVS[DEV] || DEVS.iphone;
const portrait = process.env.ORIENT === 'portrait';
const vp = portrait ? { width: d.h, height: d.w } : { width: d.w, height: d.h };
mkdirSync('build/logs', { recursive: true }); mkdirSync('build/shots', { recursive: true });
const lines = [], rows = [];
const T0 = Date.now(), T = () => ((Date.now() - T0) / 1000).toFixed(2);
const note = s => { lines.push(`${T()} ${s}`); console.log(`${T()} ${s}`); };
const save = () => {
  writeFileSync(`build/logs/phone_${tag}.log`, lines.join('\n') + '\n');
  writeFileSync(`build/logs/phone_${tag}.tsv`, 't\tmode\tlevel\tx\ty\tz\thp\tweapon\theapmb\tfps\tlabel\n' + rows.map(r => r.join('\t')).join('\n') + '\n');
};

const profile = process.env.PROFILE || `build/chrome-phone-${process.pid}`;
const LAUNCH = {
  headless: true, viewport: vp, screen: vp, deviceScaleFactor: d.dsf, isMobile: true, hasTouch: true, userAgent: d.ua,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', ...(process.env.JSFLAGS ? ['--js-flags=' + process.env.JSFLAGS] : [])],
};
const ctx = ENGINE === 'webkit'
  ? await webkit.launchPersistentContext(profile, { headless: true, ...LAUNCH, args: undefined, executablePath: undefined })
  : await chromium.launchPersistentContext(profile, { ...LAUNCH, executablePath: process.env.CHROME_PATH || undefined });
const page = ctx.pages()[0] || await ctx.newPage();
// TEXKB=1: sum the texture bytes the level uploads (gpu.js onPacket pk.texKb): the number that decides whether the phone
// tier is really low (TextureResolution/TextureColorDepth) and how much texture memory a build asks for.
if (process.env.TEXKB) {
  await page.route(u => ['/', '/index.html'].includes(new URL(u).pathname), async route => {
    const resp = await route.fetch();
    const html = (await resp.text()).replace(`() => line('[gpu] first frame on screen'))`,
      `() => line('[gpu] first frame on screen'), (pk, t, ms) => window.__pkt?.(pk))`);
    await route.fulfill({ response: resp, body: html });
  });
  await page.addInitScript(() => {
    window.__texKb = 0; window.__pk = 0;
    window.__pkt = pk => { window.__texKb += pk.texKb || 0; window.__pk++; };
  });
}
const cdp = ENGINE === 'chromium' ? await ctx.newCDPSession(page) : null;
let stop = '', shotN = 0, loadDone = 0, presents = 0;
page.on('console', m => {
  const s = m.text(); lines.push(`${T()} | ${s}`);
  if (/^level load: done/.test(s)) loadDone = Date.now();
  const p = /^d3d8 Present (\d+)/.exec(s); if (p) presents = +p[1];
  if (gateStop.test(s)) { note('[phone] STOP: ' + s.slice(0, 200)); stop = s.slice(0, 120); }
});
page.on('pageerror', e => { note('[phone] pageerror: ' + e.message); stop = 'pageerror ' + e.message; });
page.on('crash', () => { note('[phone] page crashed'); stop = 'crash'; });

// Read the MP2 guest state (tools/ghost/ghost.mjs MEM map, kept minimal).
const readState = () => page.evaluate(() => {
  const M = window.RN_M;
  if (!M || !M._rn_telem_addr) return null;
  const t = M._rn_telem_addr() >>> 2;
  const g = M.HEAPU32[t + 30] >>> 0;
  if (!g) return { mode: 'boot' };
  const H = M.HEAPU8, dv = new DataView(H.buffer), lim = H.length - g - 64;
  const ok = a => a >= 0x10000 && a < lim;
  const u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0, u8 = a => ok(a) ? H[g + a] : 0;
  const str = a => { const len = u32(a + 0x14), cap = u32(a + 0x18); if (!ok(a) || len > 120) return ''; const p = cap >= 16 ? u32(a + 4) : a + 4; let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(u8(p + i)); return s; };
  const ms = u32(0x556738 + 0xa8), act = ms ? u32(ms + 0x19) : 0;
  const vt = act ? u32(act) : 0;
  const st = { mode: vt === 0x4ed024 ? 'game' : vt === 0x4eea24 ? 'novel' : vt === 0x4e9c34 ? 'menu' : vt ? 'x' + vt.toString(16) : 'none',
    device: window.MP_DEVICE, vw: innerWidth, vh: innerHeight, heap: Math.round(M.HEAPU8.length / 1048576), touch: !!document.getElementById('touch') };
  if (vt === 0x4eea24) { const ui = u32(act + 0x107); st.autoplay = u8(act + 0x130); st.cx = ui ? f32(ui + 0x1a0) : -1; st.cy = ui ? f32(ui + 0x1a4) : -1;
    st.page = u32(act + 0xa9); st.pageNo = st.page ? u32(st.page + 0x8) : 0; }
  if (vt === 0x4ed024) {
    st.pending = u32(act + 0xe8);
    const db = u32(act + 0x160); st.level = db ? str(db + 0x54) : '';
    const cam = u32(act + 0xaa); st.camState = cam ? u32(cam + 0x61) : 0; st.camPath = u8(0x121a7aa0);
    const pw = u32(act + 0x10a8), P = pw ? u32(pw + 4) : 0;
    if (P) { st.x = f32(P + 0x5c); st.y = f32(P + 0x60); st.z = f32(P + 0x64); st.hp = f32(P + 0x28a);
      const r = [...Array(9).keys()].map(i => f32(P + 0x38 + 4 * i)); st.fwd = [r[6], r[7], r[8]]; st.pitch = f32(P + 0x1f0);
      st.weapon = u32(P + 0x274) | 0; st.bt = u8(P + 0x2bd);
      // Ammo: X_Character::getAmmoInClips 0x1200df40 -> arsenal [C+0x2dc] -> clip base [arsenal+8] -> u32 [base+0x13c+i*0x1fc]
      const ars = u32(P + 0x2dc), base = ars ? u32(ars + 8) : 0;
      st.ammo = base ? [0, 1, 2, 3, 4].map(i => u32(base + 0x13c + 0x1fc * i)) : []; }
    for (let n = u32(act + 0x10c4), k = 0; n && u32(n + 4) && k < 256; n = u32(n + 4), k++) { const C = u32(n + 0xc); if (C && C !== P) st.enemies = (st.enemies || 0) + 1; }
  }
  st.shown = window.RN_PACE ? window.RN_PACE.shown : 0;
  return st;
}).catch(e => ({ mode: 'eval-error', err: String(e).slice(0, 120) }));

// A row per observation: the fields a phone claim has to name.
async function stateRow(label = '') {
  const s = await readState(); if (!s) return null;
  const fps = await page.evaluate(() => window.RN_PACE ? { shown: RN_PACE.shown, dropped: RN_PACE.dropped, t: performance.now() } : null).catch(() => null);
  rows.push([T(), s.mode, s.level || '', s.x?.toFixed(2) ?? '', s.y?.toFixed(2) ?? '', s.z?.toFixed(2) ?? '',
    s.hp?.toFixed(0) ?? '', s.weapon ?? '', s.heap ?? '', s.shown ?? '', label]);
  note(`[state] ${label} ${JSON.stringify({ mode: s.mode, level: s.level, x: s.x, y: s.y, hp: s.hp, weapon: s.weapon, bt: s.bt,
    fwd: s.fwd?.map(v => +v.toFixed(3)), pitch: s.pitch, ammo: s.ammo, pending: s.pending, heap: s.heap, device: s.device,
    vw: s.vw, vh: s.vh, touch: s.touch, enemies: s.enemies })}`);
  return s;
}
async function shot(what) {
  const p = `build/shots/phone_${tag}_${String(++shotN).padStart(2, '0')}_${what}.png`;
  await page.locator('#screen').screenshot({ path: p }).catch(e => note('[phone] shot failed ' + e.message));
  note(`[shot] ${p}`);
  return p;
}
// Trusted CDP touch. Chrome's Input.dispatchTouchEvent -> real TouchEvents -> the page's pointer events.
// Touch. Chromium: trusted CDP Input.dispatchTouchEvent (the browser turns it into the real touch + pointer events).
// WebKit: no CDP, so the same TouchEvents and PointerEvents are dispatched into the page from JS (web/touch.js reads
// pointer events only, so the page's own handlers run identically; only the browser's event plumbing is simulated).
let touchSeq = 0;
const touchJ = (type, pts) => page.evaluate(([type, pts]) => {
  // WebKit: no CDP touch, so the same PointerEvents web/touch.js listens to are dispatched into the page. The last
  // position is kept on window: a pointerup carries no points of its own.
  const last = window.__touchLast || [0, 0, 1];
  const p = pts && pts.length ? pts[0] : last;
  const [x, y, id] = p;
  if (pts && pts.length) window.__touchLast = p;
  const el = document.elementFromPoint(x, y) || document.body;
  const mk = (type, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, composed: true,
    pointerId: id, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: 0, buttons });
  if (type === 'touchStart') { window.__touchDown = [x, y]; el.dispatchEvent(mk('pointerdown', 1)); }
  else if (type === 'touchMove') el.dispatchEvent(mk('pointermove', 1));
  else {
    el.dispatchEvent(mk('pointerup', 0));
    // A real finger that did not travel also makes the browser's click (buttons such as "Keep playing here" listen to it).
    const dn = window.__touchDown;
    if (dn && Math.hypot(dn[0] - x, dn[1] - y) < 10) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0 }));
    window.__touchDown = null;
    el.dispatchEvent(mk('pointercancel', 0));
  }
}, [type, pts]);
const touch = async (type, pts) => cdp
  ? cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id, radiusX: 12, radiusY: 12, force: 1 })), modifiers: 0 })
  : touchJ(type, pts);
const box = async () => page.locator('#screen').boundingBox();
// HUD controls as the page lays them out: name -> centre in page coordinates.
const hud = () => page.evaluate(() => [...document.querySelectorAll('#touch .b, #touch .bar')].map(el => {
  const r = el.getBoundingClientRect(), lab = el.getAttribute('aria-label') || el.className;
  return { label: lab, x: r.x + r.width / 2, y: r.y + r.height / 2, w: Math.round(r.width), h: Math.round(r.height), vis: r.width > 0 && r.height > 0 };
}).filter(b => b.vis));
async function tapAt(x, y, ms = 60) {
  const id = (touchSeq = (touchSeq + 1) % 30) + 1;
  await touch('touchStart', [[x, y, id]]);
  await page.waitForTimeout(ms);
  await touch('touchEnd', []);
}
async function dragAt(x0, y0, dx, dy, ms, steps = 8) {
  const id = (touchSeq = (touchSeq + 1) % 30) + 1;
  await touch('touchStart', [[x0, y0, id]]);
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', [[x0 + dx * i / steps, y0 + dy * i / steps, id]]);
    await page.waitForTimeout(ms / steps);
  }
  await touch('touchEnd', []);
}
const findBtn = async name => (await hud()).find(b => b.label.toLowerCase() === name.toLowerCase())
  || (await hud()).find(b => b.label.toLowerCase().includes(name.toLowerCase()));

const steps = stepStr.split(';').map(s => s.trim()).filter(Boolean);
await page.goto(url);
note(`[phone] ${DEV} ${vp.width}x${vp.height} dsf ${d.dsf} ${portrait ? 'portrait' : 'landscape'} ${url}`);
for (const step of steps) {
  if (stop) break;
  const [cmd, ...rest] = step.split(':');
  const arg = rest.join(':');
  try {
    switch (cmd) {
      case 'wait': await page.waitForTimeout(+arg); break;
      case 'waitmode': {
        const [want, ms] = arg.split(':');
        const t0 = Date.now();
        while (Date.now() - t0 < +ms) {
          const s = await readState();
          if (s && (want === 'any' ? s.mode !== 'boot' && s.mode !== 'none' : s.mode === want)) break;
          await page.waitForTimeout(250);
        }
        note(`[phone] waitmode ${want} -> ${(await readState())?.mode} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        break;
      }
      case 'state': await stateRow(arg); break;
      case 'peaky': {   // sample the player's feet y for MS: min/max tell a jump (up) from a crouch (down) from a walk
        const ms = +arg || 1200, t0 = Date.now();
        let lo = 1e9, hi = -1e9, first = null, n = 0;
        while (Date.now() - t0 < ms) {
          const s = await readState();
          if (s?.y !== undefined) { if (first === null) first = s.y; lo = Math.min(lo, s.y); hi = Math.max(hi, s.y); n++; }
          await page.waitForTimeout(40);
        }
        note(`[phone] peaky ${n} samples in ${ms} ms: y ${first?.toFixed(3)} min ${lo.toFixed(3)} max ${hi.toFixed(3)} (up ${(hi - first).toFixed(3)}, down ${(first - lo).toFixed(3)})`);
        break;
      }
      case 'ctrl': {   // reach player control from anywhere: turn novel pages by touch, skip cutscenes, wait for a free camera
        const ms = +arg || 180000, t0 = Date.now();
        let steady = 0, lastSpace = 0, taps = 0, jumps = 0, lastSig = '', lastShot = 0;
        while (Date.now() - t0 < ms && !stop) {
          const s = await readState();
          const sig = `${s?.mode} p${s?.pageNo ?? ''} pend${s?.pending ?? ''} cam${s?.camState ?? ''}/${s?.camPath ?? ''}`;
          if (sig !== lastSig) { lastSig = sig; note(`[ctrl] ${sig} auto${s?.autoplay ?? ''}`); if (process.env.CTRLSHOTS) await shot('ctrl_' + sig.replace(/[^a-z0-9]+/gi, '_')); }
          if (process.env.CTRLEVERY && Date.now() - lastShot > +process.env.CTRLEVERY * 1000) { lastShot = Date.now(); await shot('ctrl_t' + Math.round((Date.now() - t0) / 1000)); }
          if (s?.mode === 'novel') {
            const r = await box();
            if (taps++ < +(process.env.NOVELTAPS ?? 400)) await tapAt(r.x + r.width * 0.78, r.y + r.height * 0.5, 70);
            await page.waitForTimeout(500); steady = 0; continue;
          }
          const free = s?.mode === 'game' && !s.pending && !s.camPath && (s.camState === 0 || s.camState === 4) && s.x !== undefined;
          if (free) { steady++; if (steady >= 4) break; }
          else {
            steady = 0;
            // Touch only (TOUCHONLY=1): the HUD's Jump button is the Space key that skips a cutscene.
            if (s?.mode === 'game' && Date.now() - lastSpace > 1200) { lastSpace = Date.now();
              const j = process.env.TOUCHONLY ? await findBtn('Jump') : null;
              if (j) { jumps++; await tapAt(j.x, j.y, 100); } else if (!process.env.TOUCHONLY) await page.keyboard.press('Space', { delay: 100 }); }
          }
          await page.waitForTimeout(300);
        }
        note(`[phone] ctrl after ${((Date.now() - t0) / 1000).toFixed(1)} s, ${taps} novel taps, ${jumps} Jump-button taps: ${JSON.stringify((await readState())?.mode)}`);
        break;
      }
      case 'waitctrl': {   // until the player is really under control: game mode, no pending load, no camera path, 1 s steady
        const ms = +arg || 60000, t0 = Date.now();
        let steady = 0, last = null;
        while (Date.now() - t0 < ms && !stop) {
          const s = await readState();
          const free = s && s.mode === 'game' && !s.pending && !s.camPath && (s.camState === 0 || s.camState === 4) && s.x !== undefined;
          if (free) { steady = last === null ? 1 : steady + 1; } else steady = 0;
          last = free;
          if (steady >= 4) break;
          await page.waitForTimeout(250);
        }
        note(`[phone] waitctrl after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify((await readState())?.mode)}`);
        break;
      }
      case 'shot': await shot(arg || 'shot'); break;
      case 'hud': note('[phone] hud ' + JSON.stringify(await hud())); break;
      case 'tap': {
        const b = await findBtn(arg);
        if (!b) { note(`[phone] tap ${arg}: NO SUCH CONTROL (have ${(await hud()).map(x => x.label).join(', ')})`); break; }
        note(`[phone] tap ${arg} at ${Math.round(b.x)},${Math.round(b.y)} (${b.w}x${b.h})`);
        await tapAt(b.x, b.y);
        break;
      }
      case 'hold': {
        const [name, ms] = arg.split(':');
        const b = await findBtn(name);
        if (!b) { note(`[phone] hold ${name}: NO SUCH CONTROL`); break; }
        note(`[phone] hold ${name} ${ms} ms at ${Math.round(b.x)},${Math.round(b.y)}`);
        await tapAt(b.x, b.y, +ms);
        break;
      }
      case 'stick': {
        const [vec, ms] = arg.split(':');
        const [dx, dy] = vec.split(',').map(Number);
        const r = await box();
        const x0 = r.x + r.width * 0.18, y0 = r.y + r.height * 0.62;
        note(`[phone] stick ${dx},${dy} ${ms} ms from ${Math.round(x0)},${Math.round(y0)}`);
        await dragAt(x0, y0, dx, dy, +ms);
        break;
      }
      case 'look': {
        const [vec, ms] = arg.split(':');
        const [dx, dy] = vec.split(',').map(Number);
        const r = await box();
        const x0 = r.x + r.width * 0.66, y0 = r.y + r.height * 0.5;
        note(`[phone] look ${dx},${dy} ${ms} ms from ${Math.round(x0)},${Math.round(y0)}`);
        await dragAt(x0, y0, dx, dy, +ms);
        break;
      }
      // Two fingers at once, the way a player aims while running: the left thumb on the stick, the right one dragging to aim.
      case 'sticklook': {
        const [vec, ms] = arg.split(':');
        const [dx, dy] = vec.split(',').map(Number);
        const r = await box();
        const sx = r.x + r.width * 0.18, sy = r.y + r.height * 0.62;
        const lx = r.x + r.width * 0.66, ly = r.y + r.height * 0.5;
        note(`[phone] sticklook stick 0,-46 + look ${dx},${dy} for ${ms} ms`);
        await touch('touchStart', [[sx, sy, 1], [lx, ly, 2]]);
        const steps = 10;
        for (let i = 1; i <= steps; i++) {
          await touch('touchMove', [[sx, sy - 46 * Math.min(1, i / 3), 1], [lx + dx * i / steps, ly + dy * i / steps, 2]]);
          await page.waitForTimeout(+ms / steps);
        }
        await touch('touchEnd', []);
        break;
      }
      // Run and shoot: the left thumb on the stick, the right one holding FIRE.
      case 'stickfire': {
        const ms = +arg || 800;
        const r = await box();
        const fire = await findBtn('Fire');
        const sx = r.x + r.width * 0.18, sy = r.y + r.height * 0.62;
        note(`[phone] stickfire stick 0,-46 + FIRE ${ms} ms`);
        await touch('touchStart', [[sx, sy, 1], [fire.x, fire.y, 2]]);
        const held = await page.evaluate(() => ({ fire: document.querySelector('#touch .fire')?.className, stick: getComputedStyle(document.querySelector('#touch #stick')).opacity }));
        note(`[phone] stickfire fingers down: ${JSON.stringify(held)}`);
        for (let i = 1; i <= 3; i++) { await touch('touchMove', [[sx, sy - 46 * i / 3, 1], [fire.x, fire.y, 2]]); await page.waitForTimeout(30); }
        await page.waitForTimeout(ms);
        await touch('touchEnd', []);
        break;
      }
      case 'tapxy': { const [x, y] = arg.split(',').map(Number); note(`[phone] tapxy ${x},${y}`); await tapAt(x, y, 90); break; }
      // A real mouse click at the same place: isolates "the game logic" from "the touch path" (diagnostic only).
      case 'mousexy': { const [x, y] = arg.split(',').map(Number); note(`[phone] mousexy ${x},${y}`); await page.mouse.move(x, y); await page.waitForTimeout(150); await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); break; }
      case 'tapgame': {   // a tap in the game area by CSS fraction: f1,f2 of the screen box
        const [fx, fy] = arg.split(',').map(Number);
        const r = await box(); await tapAt(r.x + r.width * fx, r.y + r.height * fy, 90); break;
      }
      case 'novel': {
        const n = +arg || 1;
        const r = await box();
        for (let i = 0; i < n && !stop; i++) { await tapAt(r.x + r.width * 0.75, r.y + r.height * 0.5, 80); await page.waitForTimeout(700); }
        note(`[phone] novel ${n} page taps`);
        break;
      }
      case 'pshot': { const p = `build/shots/phone_${tag}_${String(++shotN).padStart(2, '0')}_${arg}.png`; await page.screenshot({ path: p }); note(`[shot] ${p}`); break; }   // whole page (the hint caption and marker sit outside #screen)
      case 'gl': note('[phone] gl ' + JSON.stringify(await page.evaluate(arg))); break;
      // glf:path evaluates a JS file in the page (an expression with ';' does not survive the step syntax).
      case 'glf': { const { readFileSync } = await import('node:fs');
        note(`[phone] glf ${arg}: ` + JSON.stringify(await page.evaluate(readFileSync(arg, 'utf8')))); break; }
      // Menu input plumbing: where the game thinks its cursor is (sprite [mode+0xbd]+0x1a0/1a4), the page object
      // [mode+0xa9], the mode switch's transition byte, and the page->host absolute position ring (web/input.js).
      case 'diag': note('[phone] diag ' + JSON.stringify(await page.evaluate(() => {
        const M = window.RN_M, H = M.HEAPU8, dv = new DataView(H.buffer);
        const g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0;
        const u32 = a => dv.getUint32(g + a, true), f32 = a => dv.getFloat32(g + a, true);
        const ring = M._rn_input_ring() >>> 2;
        const sw = u32(0x556738 + 0xa8), m = sw ? u32(sw + 0x19) : 0;
        const vt = m ? u32(m) : 0;
        const sprite = m ? u32(m + 0xbd) : 0;
        return { mode: Atomics.load(M.HEAP32, ring + 8 + 1024), vt: vt.toString(16), trans: sw ? H[g + sw + 0x0d] : -1,
          ringAbs: [Atomics.load(M.HEAP32, ring + 6), Atomics.load(M.HEAP32, ring + 7)],
          sprite: sprite.toString(16), cursor: sprite ? [f32(sprite + 0x1a0), f32(sprite + 0x1a4)] : null,
          page: (m ? u32(m + 0xa9) : 0).toString(16), hover: m ? u32(u32(m + 0xa9) + 0x3a) : -1,
          items: m ? u32(u32(m + 0xa9) + 0x2e) : -1, btn: document.getElementById('touch')?.className };
      })));
        break;
      case 'key': note(`[phone] key ${arg}`); await page.keyboard.press(arg); break;   // diagnostic: not a phone action
      case 'texkb': note('[phone] texkb ' + JSON.stringify(await page.evaluate(() => ({ texKb: window.__texKb, packets: window.__pk,
        wasmMb: window.RN_M ? window.RN_M.HEAPU8.length / 1048576 : 0,
        uaMem: navigator.measureUserAgentSpecificMemory ? 'n/a' : 'n/a' })))); break;
      case 'mem': note('[phone] mem ' + JSON.stringify(await page.evaluate(async () => {
        const o = { wasmMb: window.RN_M ? window.RN_M.HEAPU8.length / 1048576 : 0, totalMb: null };
        if (performance.measureUserAgentSpecificMemory) {
          try { const m = await performance.measureUserAgentSpecificMemory(); o.totalMb = +(m.bytes / 1048576).toFixed(1);
            o.parts = m.breakdown.map(b => [b.types.join('+'), +(b.bytes / 1048576).toFixed(1)]).sort((a, b) => b[1] - a[1]).slice(0, 4); } catch (e) { o.err = String(e).slice(0, 60); }
        }
        return o;
      }))); break;
      // iPhone Safari has no page fullscreen: the page shows its Add to Home Screen guide once, and it takes every touch.
      case 'dismiss': {
        const g = await page.evaluate(() => { const el = document.getElementById('fsguide');
          if (!el || el.hidden) return null; const b = el.querySelector('button').getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
        if (!g) { note('[phone] dismiss: no guide'); break; }
        note(`[phone] dismiss fsguide at ${Math.round(g.x)},${Math.round(g.y)}`);
        await tapAt(g.x, g.y, 90);
        await page.waitForTimeout(500);
        note('[phone] dismiss after: ' + JSON.stringify(await page.evaluate(() => document.getElementById('fsguide')?.hidden)));
        break;
      }
      case 'reload': await page.reload(); note('[phone] reload'); break;
      // Turn the phone: portrait shows the rotate prompt (#rotate), landscape hides it and the game fills the screen.
      case 'rotate': {
        const to = arg === 'portrait' ? { width: d.h, height: d.w } : { width: d.w, height: d.h };
        await page.setViewportSize(to); await page.waitForTimeout(800);
        note('[phone] rotate ' + (arg || 'landscape') + ' ' + JSON.stringify(await page.evaluate(() => ({ vw: innerWidth, vh: innerHeight,
          rotate: getComputedStyle(document.getElementById('rotate')).display, device: window.MP_DEVICE,
          canvas: (r => [Math.round(r.width), Math.round(r.height)])(document.getElementById('screen').getBoundingClientRect()) }))));
        break;
      }
      // Frame-time distribution as the screen shows it: a page rAF loop stamps every RN_PACE.shown increment.
      // ft:start begins, ft:stop:NAME prints p50/p90/p99/max of the gaps between shown frames (ms) and the >50 ms count.
      case 'ft': {
        const [what, name = 'ft'] = arg.split(':');
        if (what === 'start') await page.evaluate(() => { const st = window.__ft = { ts: [], on: true, last: -1 };
          const f = t => { if (!st.on) return; const n = window.RN_PACE ? RN_PACE.shown : 0; if (n !== st.last) { st.ts.push(t); st.last = n; } requestAnimationFrame(f); };
          requestAnimationFrame(f); });
        else {
          const ts = await page.evaluate(() => { window.__ft.on = false; return window.__ft.ts; });
          const g = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b), q = p => g.length ? g[Math.min(g.length - 1, Math.floor(p * g.length))].toFixed(1) : 'na';
          const span = ts.length > 1 ? (ts[ts.length - 1] - ts[0]) / 1000 : 0;
          note(`[phone] ${name} ${ts.length} frames in ${span.toFixed(1)} s = ${(ts.length / (span || 1)).toFixed(1)} fps; gap ms p50 ${q(.5)} p90 ${q(.9)} p99 ${q(.99)} max ${q(1)}; >40ms ${g.filter(x => x > 40).length}, >50ms ${g.filter(x => x > 50).length}, >70ms ${g.filter(x => x > 70).length}`);
        }
        break;
      }
      case 'frames': {   // how many real frames the screen took in a window: RN_PACE.shown delta over MS
        const ms = +arg || 3000;
        const a = await page.evaluate(() => window.RN_PACE ? RN_PACE.shown : -1);
        await page.waitForTimeout(ms);
        const b = await page.evaluate(() => window.RN_PACE ? RN_PACE.shown : -1);
        note(`[phone] frames ${b - a} in ${ms} ms = ${((b - a) * 1000 / ms).toFixed(1)} fps (shown)`);
        break;
      }
      default: note(`[phone] unknown step ${step}`);
    }
  } catch (e) { note(`[phone] step ${step} failed: ${e.message}`); }
  save();
}
await stateRow('end');
save();
note(`[phone] presents ${presents} loadDone ${loadDone ? 'yes' : 'no'} stop ${stop || 'none'}`);
await ctx.close();
process.exit(stop ? 1 : 0);
