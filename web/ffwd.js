// Fast-forward (MP1 web/ffwd.js, MP2 data): T held = the game runs at x4; T tapped = the milestones panel; picking a milestone
// makes the level advance by its own script messages (its real triggers, in story order) up to that point.
// Routes: tools/ghost/exits.json (tools/ghost/exits_mp2.py, served as /route.json by web/serve.py): per level `ff` (each mocap
// cinematic start, by number) and the exit (`send`, the chain that ends in <level>_end). Lines go through host/cheats.c's box
// (Module._rn_cheat_box, CMD_LINE: one X_Message per statement). Speed is the game's own message (gm_changeglobalgamespeed, the
// one messagebatches.txt [cinematic_mode_on] uses). No game code here.
// Guest state (rn_telem.guest_mem, web/player.mjs): theApp 0x556738 [+0xa8] mode switch, [+0x19] active mode, [+0x1d] next;
// vtable 0x4ed024 MP_GameMode: [+0xe8] pendingLoad /* 0x4688cf */, [+0x160] X_SharedDBLevel* /* 0x4674ef */ -> +0x54 filename
// /* X_SharedDBMFC 0x10c109c0 */, [+0x124c] controls on (tools/chain.mjs ctrlFree), u8 0x121a7aa0 X_Crosshair::s_bCameraPathRunning,
// [+0x72] X_TimeUpdate (X_ModeBase::getTimeUpdate 0x11a0d640): +8 scaled time (getAbsoluteTime 0x10e01460), +0xc scale
// (getTimeScaler 0x10e01480), +0x14 real time (getAbsoluteTimeUnscaled 0x10e014a0).
// window.MPFF = { start(M, canvas, input), run(level, step), milestones(level), read, send, state, ready }.
'use strict';
(() => {
  const ORDER = ['03_First_Hospital', '04_Warehouse', '05_First_Vodka', '06_First_Dream', '07_Maxs_Apartment', '07_Maxs_Apartment_B',
    '08_First_Address_Unknown', '09_Upper_East_Side', '10_Police_Station', '11_Second_Address_Unknown', '12_Condemned_Building',
    '12_Condemned_Building_B', '13_Construction_Site', '13_Construction_Site_B', '13_Construction_Site_C', '14_Second_Dream',
    '15_Second_Hospital', '16_Second_Vodka', '17_Crackhouse', '18_Gognittis_Lot', '19_Third_Address_Unknown', '20_Third_Dream',
    '21_The_Manor', '21_The_Manor_B'];                               // census/chain.tsv
  const TURBO = 4, TAP_MS = 220, CMD_LINE = 8, RING = 16;
  const SPEED = v => `maxpayne_gamemode->gm_changeglobalgamespeed(${v},0);`;
  const GOD = ['player->C_SetImmortal(true);'], MORTAL = ['player->C_SetImmortal(false);'];   // MP2_Data.ras console.txt God/Mortal
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = s => console.log('[ffwd] ' + s);

  let M = null, canvas = null, input = null, ROUTES = {};
  const ff = { state: 'idle', turbo: false, cancel: false, level: '', step: -1 };

  // ---- the game ---------------------------------------------------------------------------------------------------------------------
  function read() {
    const m = M || window.RN_M;
    if (!m?._rn_telem_addr) return null;
    const g = m.HEAPU32[(m._rn_telem_addr() >>> 2) + 30] >>> 0;
    if (!g) return null;
    const H = m.HEAPU8, dv = new DataView(H.buffer);
    const u8 = va => H[(g + va) >>> 0], u32 = va => dv.getUint32((g + va) >>> 0, true), f32 = va => dv.getFloat32((g + va) >>> 0, true);
    const ms = u32(0x556738 + 0xa8);
    if (!ms) return { mode: 'boot' };
    const a = u32(ms + 0x19), next = u32(ms + 0x1d), vt = a ? u32(a) : 0;
    if (vt === 0x4eea24) return { mode: 'novel', next };
    if (vt === 0x4e9c34) return { mode: 'menu', next };
    if (vt !== 0x4ed024) return { mode: a ? 'other' : 'none', next };
    const lv = u32(a + 0x160);
    let file = '';
    if (lv) {                                                       // MSVC71 std::string: +4 inline or pointer (cap >= 16), +0x14 len, +0x18 cap
      const s = lv + 0x54, len = u32(s + 0x14), cap = u32(s + 0x18), src = cap >= 16 ? u32(s + 4) : s + 4;
      for (let i = 0; i < len && i < 64; i++) file += String.fromCharCode(u8(src + i));
    }
    const lower = file.toLowerCase().replace(/\.ldb$/, '');
    return { mode: 'game', next, pend: u32(a + 0xe8), level: ORDER.find(l => l.toLowerCase() === lower) || lower,
      ctrl: u8(a + 0x124c), camPath: u8(0x121a7aa0), t: f32(a + 0x7a), scale: f32(a + 0x7e), real: f32(a + 0x86) };
  }
  // The player and the level's named objects (triggers, FSMs, waypoints) with positions, for web/hint.js. Layout as
  // tools/gameplay/probe.mjs proves it: [gm+0x10a8]+4 = player X_Character P; P+0x5c feet, P+0x38 3x3 rotation (row 2 = forward),
  // P+0x34 room; room R: [R+0x18] container K -> rooms vector [K+4..K+8]; room name [[R+0x14]+4]; objects: list head [R+0x1c],
  // node +0 next, object [node+8], name std::string +0x64, position +0x2c. Objects are cached per level (a level is one room set).
  let objCache = { level: '', objs: null };
  function world(withObjs) {
    const m = M || window.RN_M;
    const s = read();
    if (!s || s.mode !== 'game' || !m?._rn_telem_addr) return null;
    const g = m.HEAPU32[(m._rn_telem_addr() >>> 2) + 30] >>> 0, H = m.HEAPU8, dv = new DataView(H.buffer), lim = H.length - g - 64;
    const ok = a => a >= 0x10000 && a < lim, u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0;
    const str = a => { const len = u32(a + 0x14), cap = u32(a + 0x18); if (!ok(a) || len > 120) return ''; const p = cap >= 16 ? u32(a + 4) : a + 4; let r = ''; for (let i = 0; i < len; i++) r += String.fromCharCode(H[(g + p + i) >>> 0]); return r; };
    const a = u32(u32(0x556738 + 0xa8) + 0x19), pw = u32(a + 0x10a8), P = pw ? u32(pw + 4) : 0;
    if (!P) return null;
    const out = { level: s.level, pos: [f32(P + 0x5c), f32(P + 0x5c + 4), f32(P + 0x5c + 8)], fwd: [f32(P + 0x38 + 24), f32(P + 0x38 + 28), f32(P + 0x38 + 32)], right: [f32(P + 0x38), f32(P + 0x38 + 4), f32(P + 0x38 + 8)], pitch: f32(P + 0x1f0) };
    if (!withObjs) return out;
    if (objCache.level !== s.level || !objCache.objs?.length) {
      const objs = [], R0 = u32(P + 0x34), K = R0 ? u32(R0 + 0x18) : 0;
      for (let p = K ? u32(K + 4) : 0, e = K ? u32(K + 8) : 0; K && p < e && objs.length < 40000; p += 4) {
        const R = u32(p), lr = u32(R + 0x14), room = lr ? str(lr + 4) : '';
        for (let n = u32(R + 0x1c), k = 0; n && k < 4000; n = u32(n), k++) { const o = u32(n + 8); if (!o) continue; const name = str(o + 0x64); if (name) objs.push({ room, name, pos: [f32(o + 0x2c), f32(o + 0x30), f32(o + 0x34)] }); }
      }
      objCache = { level: s.level, objs };
    }
    out.objs = objCache.objs;
    return out;
  }
  const steady = s => s && s.mode === 'game' && !s.pend && !s.next && !!s.level;
  const inControl = s => steady(s) && s.ctrl && !s.camPath;

  // host/cheats.c CheatBox {magic, head, tail, mask, sent, failed, ...; cmd[16]; line[1024]}: one line buffer, so one command at a
  // time; statements joined in one line run as separate X_Messages (send_line_or_alias splits on ';').
  let chain = Promise.resolve();
  function boxOf() {
    const b = M?._rn_cheat_box ? M._rn_cheat_box() >>> 2 : 0;
    return b && M.HEAPU32[b] === 0x54454843 ? b : 0;
  }
  async function sendOne(text, ms) {
    const b = boxOf(); if (!b) return false;
    const H = M.HEAPU32, end = performance.now() + ms;
    while (Atomics.load(H, b + 2) !== Atomics.load(H, b + 1)) { if (performance.now() > end) return false; await sleep(16); }
    const head = Atomics.load(H, b + 1), failed = H[b + 5], at = (b + 8 + RING) * 4, bytes = new TextEncoder().encode(text).slice(0, 1023);
    M.HEAPU8.fill(0, at, at + 1024); M.HEAPU8.set(bytes, at);
    H[b + 8 + head % RING] = CMD_LINE;
    Atomics.store(H, b + 1, head + 1);
    while (Atomics.load(H, b + 2) !== head + 1) { if (performance.now() > end) return false; await sleep(16); }   // drained = sent
    if (H[b + 5] !== failed) log(`parse failed in: ${text.slice(0, 160)}`);
    return true;
  }
  // The box is polled from the game's input thread (host/win32_mp2.c jump_poll): not during a level load.
  function send(lines, ms = 20000) {
    const chunks = [];
    for (const l of lines) { const s = l.trim(); if (!s) continue; if (chunks.length && chunks.at(-1).length + s.length < 1000) chunks[chunks.length - 1] += s; else chunks.push(s); }
    const p = chain.then(async () => { for (const c of chunks) if (!await sendOne(c, ms)) return false; return true; });
    chain = p.catch(() => false);
    return p;
  }
  async function until(pred, ms) {
    for (const end = performance.now() + ms; performance.now() < end; await sleep(100)) { if (ff.cancel) return null; const s = read(); if (s && pred(s)) return s; }
    return null;
  }
  // Speed: the scripts set it themselves (mocap_cinematic_mode_on/off send gm_changeglobalgamespeed(1, 0)), so while turbo is wanted
  // a 4 Hz watch re-sends x4 whenever the game's scale is back near 1 (bullet time lowers its own slot and stays below).
  let want = 1, watch = 0;
  function setSpeed(v) {
    want = v; send([SPEED(v)], 3000);
    clearInterval(watch); watch = 0;
    if (v !== 1) watch = setInterval(() => { const s = read(); if (s?.mode === 'game' && s.scale > 0.95 && s.scale < v - 0.5) send([SPEED(v)], 1000); }, 250);
  }

  // ---- the route ----------------------------------------------------------------------------------------------------------------------
  function stepsOf(level) {
    const r = ROUTES[level] || {}, s = [...(r.ff || [])];
    if (r.send?.length) s.push({ exit: true, name: 'End of chapter', t: r.exit?.[0], send: r.send, direct: r.direct, force: r.force, why: r.why });
    return s;
  }
  const milestones = level => stepsOf(level).map((s, i) => ({ i, name: s.name, t: s.t }));

  // One step: the level's own lines, then the game's answer. A milestone answers by taking the controls (its cinematic); an
  // exit only by the end novel or the next level (06_First_Dream's end is a fade and timers, the controls stay on).
  // No answer: `direct` (the chain's last line, past state-gated FSMs), then for an exit `force` (its own <level>_end batch).
  async function runStep(level, st) {
    // Settle first: control back for 1.5 s straight. Right after Cinematic 030 hands back the controls, 03_First_Hospital's
    // t_035 lines got no answer in 1 of 2 runs (matrix 2bec872); the end of a cinematic is still running its own lines.
    for (let since = 0, end = performance.now() + 30000; performance.now() < end && !ff.cancel; await sleep(100)) {
      const x = read();
      if (!x || x.level !== level) break;
      if (!inControl(x)) since = 0; else if (!since) since = performance.now(); else if (performance.now() - since >= 1500) break;
    }
    const t0 = read()?.t;
    const gone = x => x.level !== level || x.mode !== 'game' || x.pend;
    const answered = st.exit ? gone : x => gone(x) || !inControl(x);
    let took = null;
    for (const [what, lines, ms] of [['send', st.send, st.exit ? 25000 : 20000], ['direct', st.direct, 30000], ['force', st.force, 30000]]) {
      if (!lines?.length || ff.cancel) continue;
      log(`${level} step "${st.name}" ${what}: ${what === 'send' ? st.t + ' (' + lines.length + ' lines)' : lines.join(' ')}`);
      if (!await send(lines)) { log(`${level} step "${st.name}": the box did not take the lines`); return false; }
      if ((took = await until(answered, ms))) break;
    }
    if (!took) { log(`${level} step "${st.name}": no answer`); return false; }
    // Back in control, or gone. 03_First_Hospital's 060 hands over to camera paths that kept the controls off for 240 s:
    // after 90 s the route goes on (the next step's lines do not need the controls).
    const back = await until(x => x.mode === 'novel' || gone(x) || inControl(x), 90000);
    const s = read();
    log(`${level} step "${st.name}" done${back ? '' : ' (controls still off after 90 s)'}: ${s?.mode} ${s?.level || ''} game ${(s?.t - t0).toFixed(1)} s`);
    return true;
  }
  // Play `level` up to step `upto` (inclusive), from where this level's autopilot stopped.
  async function run(level, upto) {
    if (ff.state === 'running') return;
    const s = read();
    if (!steady(s)) return;
    if (s.level !== level) { window.rnLevel?.(level); return; }           // another chapter: web/cheats.js rnLevel (host/cheats.c CMD_LEVEL)
    setState('running'); ff.cancel = false;
    const steps = stepsOf(level), god = !!(M.HEAPU32[boxOf() + 3] & 1);  // the player's own god cheat stays on
    try {
      await send(GOD);
      setSpeed(TURBO);
      for (let i = ff.level === level ? ff.step + 1 : 0; i <= upto && i < steps.length && !ff.cancel; i++) {
        hud(steps[i].name, `${i + 1} of ${steps.length}`);
        ff.level = level; ff.step = i;
        if (!await runStep(level, steps[i]) || read()?.level !== level) break;
      }
    } finally {
      setSpeed(1);
      if (!god && steady(read())) await send(MORTAL);
      hud(ff.cancel ? 'Skip cancelled' : 'Arrived', '', 2400);
      setState('idle');
      log(`run ${level} to ${upto}: ${ff.cancel ? 'cancelled' : 'ended'} at step ${ff.step}`);
    }
  }

  // ---- HUD and panel (the cheats drawer's look: web/cheats.js) -------------------------------------------------------------------------
  let root, badge, card, panel, list = [], sel = 0, hudTimer = 0, relock = false;
  const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter(k => k != null)); return e; };
  function hud(title, sub, ms) {
    clearTimeout(hudTimer); hudTimer = 0;
    card.querySelector('b').textContent = title; card.querySelector('span').textContent = sub || '';
    card.dataset.on = '1';
    if (ms) hudTimer = setTimeout(() => { hudTimer = 0; delete card.dataset.on; }, ms);
  }
  function setState(s) {
    ff.state = s; root.dataset.state = s;
    panel.inert = s !== 'panel'; panel.setAttribute('aria-hidden', String(s !== 'panel'));
    badge.dataset.on = ff.turbo || s === 'running' ? '1' : '';
    if (s === 'idle' && !hudTimer) delete card.dataset.on;
  }
  function buildPanel() {
    const level = read()?.level || '';
    list = milestones(level).map(m => ({ title: m.name, sub: m.i <= (ff.level === level ? ff.step : -1) ? 'Done' : 'This chapter', go: () => run(level, m.i) }));
    for (const id of ORDER) if (id !== level) list.push({ title: id.replace(/^\d+_/, '').replace(/_/g, ' '), sub: 'Chapter ' + (ORDER.indexOf(id) + 1), go: () => window.rnLevel?.(id) });
    const box = panel.querySelector('.ff-list'); box.textContent = '';
    list.forEach((it, i) => {
      const row = h('button', 'ff-row', h('b', '', it.title), h('span', '', it.sub)); row.type = 'button';
      row.addEventListener('pointerenter', () => paint(i)); row.addEventListener('focus', () => paint(i)); row.addEventListener('click', () => choose(i));
      box.append(row);
    });
    paint(Math.max(0, list.findIndex(it => it.sub === 'This chapter')));   // the next milestone not done yet
  }
  function paint(i) {
    sel = Math.max(0, Math.min(list.length - 1, i));
    [...panel.querySelector('.ff-list').children].forEach((e, k) => { if (k === sel) { e.dataset.on = '1'; e.scrollIntoView({ block: 'nearest' }); } else delete e.dataset.on; });
  }
  function openPanel() {
    if (ff.state !== 'idle') return;
    clearTurbo(); buildPanel(); setState('panel');
    relock = input?.dropLock?.() || false;
    setSpeed(0.02);                                                  // the game nearly stops behind the panel, its own slow motion
    canvas.blur();                                                   // input.js releases the held keys
    panel.querySelectorAll('.ff-row')[sel]?.focus({ preventScroll: true });
  }
  function closePanel(then) {
    setState('idle'); setSpeed(1);
    canvas.focus(); if (relock) input?.lock?.(); relock = false;
    if (then) then();
  }
  function choose(i) { const it = list[i]; if (it) closePanel(it.go); }

  // ---- keys: a window capture listener runs before web/input.js (canvas listeners). T, not MP1's F: F is MP2's default ATTACK
  // key (MP2_Init.ras defaultvalues.txt [ATTACK] DIK_F) and T is bound to nothing there (maintainer 2026-12-09: keep F as melee).
  let fDownAt = 0, holdTimer = 0, tHold = null;
  function turboOn(on) {
    if (ff.turbo === on) return;
    ff.turbo = on; badge.dataset.on = on || ff.state === 'running' ? '1' : '';
    const s = read();
    if (on) { tHold = s && { t: s.t, w: performance.now() }; if (ff.state === 'idle') setSpeed(TURBO); }
    else {
      if (ff.state !== 'running') setSpeed(1);
      if (tHold && s?.mode === 'game') { const w = (performance.now() - tHold.w) / 1000, g = s.t - tHold.t; log(`turbo held ${w.toFixed(2)} s: game clock +${g.toFixed(2)} s (x${(g / w).toFixed(2)})`); }
      tHold = null;
    }
  }
  function clearTurbo() { clearTimeout(holdTimer); holdTimer = 0; fDownAt = 0; if (ff.turbo) turboOn(false); }
  function onKey(e) {
    const down = e.type === 'keydown';
    if (ff.state === 'panel') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!down) return;
      if (e.code === 'KeyT' || e.code === 'Escape') { if (!e.repeat) closePanel(); }
      else if (e.code === 'ArrowDown' || e.code === 'KeyS') { paint(sel + 1); panel.querySelectorAll('.ff-row')[sel]?.focus({ preventScroll: true }); }
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') { paint(sel - 1); panel.querySelectorAll('.ff-row')[sel]?.focus({ preventScroll: true }); }
      else if (e.code === 'Enter' || e.code === 'Space') choose(sel);
      return;
    }
    if (ff.state === 'running' && e.code === 'Escape' && down) { ff.cancel = true; e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (e.code !== 'KeyT') return;
    const s = read();
    if (!down) {
      const wasTurbo = ff.turbo, at = fDownAt;
      if (!at && !wasTurbo) return;                                  // the T press began outside the game (a menu keeps the key)
      e.preventDefault(); e.stopImmediatePropagation();
      clearTurbo();
      if (!wasTurbo && ff.state === 'idle' && inControl(s) && performance.now() - at < TAP_MS) openPanel();
      return;
    }
    if (!steady(s)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat || ff.state !== 'idle' || fDownAt) return;
    fDownAt = performance.now();
    holdTimer = setTimeout(() => { holdTimer = 0; if (ff.state === 'idle' && steady(read())) turboOn(true); }, TAP_MS);
  }

  const CSS = `
    #mpff { position: fixed; inset: 0; pointer-events: none; z-index: 40; font: 500 13px/1.35 system-ui, sans-serif; color: #e9e4d8; }
    #mpff .ff-badge { position: absolute; top: 12px; right: 12px; padding: 4px 8px; border-radius: 3px; background: rgba(181, 42, 33, .85);
      font: 700 13px/1 ui-monospace, monospace; color: #fff; opacity: 0; transition: opacity 120ms ease; }
    #mpff .ff-badge[data-on="1"] { opacity: 1; }
    #mpff .ff-card { position: absolute; left: 50%; bottom: 10%; transform: translateX(-50%); padding: 8px 14px; border-radius: 3px;
      background: rgba(11, 11, 12, .88); border: 1px solid rgba(255, 255, 255, .14); opacity: 0; transition: opacity 160ms ease; text-align: center; }
    #mpff .ff-card[data-on="1"] { opacity: 1; }
    #mpff .ff-card b { display: block; font-weight: 700; } #mpff .ff-card span { color: #9ea4ac; font-size: 12px; }
    #mpff .ff-panel { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(420px, 90vw); max-height: 70vh;
      display: flex; flex-direction: column; background: rgba(11, 11, 12, .95); border: 1px solid rgba(181, 42, 33, .55); border-radius: 4px;
      opacity: 0; pointer-events: none; transition: opacity 140ms ease; }
    #mpff[data-state="panel"] .ff-panel { opacity: 1; pointer-events: auto; }
    #mpff .ff-panel header { padding: 10px 12px; border-bottom: 1px solid rgba(255, 255, 255, .12); }
    #mpff .ff-panel header b { display: block; font-size: 14px; } #mpff .ff-panel header span { color: #9ea4ac; font-size: 12px; }
    #mpff .ff-list { overflow-y: auto; padding: 6px; display: grid; gap: 4px; }
    #mpff .ff-row { all: unset; display: flex; justify-content: space-between; gap: 12px; padding: 7px 9px; border-radius: 3px; cursor: pointer;
      border: 1px solid rgba(255, 255, 255, .07); transition: background-color 120ms ease, border-color 120ms ease, transform 120ms ease; }
    #mpff .ff-row span { color: #9ea4ac; font-size: 12px; }
    #mpff .ff-row[data-on="1"], #mpff .ff-row:focus-visible { background: rgba(181, 42, 33, .22); border-color: rgba(224, 74, 61, .65); }
    #mpff .ff-row:active { transform: scale(0.97); }
    @media (prefers-reduced-motion: reduce) { #mpff * { transition: none !important; } }`;

  async function start(module, cv, inp) {
    M = module; canvas = cv; input = inp;
    if (root) return ready;
    document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }));
    badge = h('div', 'ff-badge', 'x' + TURBO);
    card = h('div', 'ff-card', h('b'), h('span')); card.setAttribute('role', 'status');
    const heading = h('b', '', 'Skip ahead'); heading.id = 'mpff-title';
    panel = h('div', 'ff-panel', h('header', '', heading, h('span', '', 'Enter skips to it with the level’s own triggers. Esc or T returns.')), h('div', 'ff-list'));
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', heading.id);
    root = h('div', '', badge, card, panel); root.id = 'mpff';
    document.body.append(root);
    setState('idle');
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', clearTurbo);
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearTurbo(); });
    return ready;
  }
  const ready = (async () => { try { ROUTES = await (await fetch('route.json')).json(); } catch { ROUTES = {}; } })();
  window.MPFF = { start, run, milestones, read, world, send, state: ff, ORDER, ready, route: level => ROUTES[level] };
})();
