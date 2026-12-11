// Controllers (Gamepad API, "standard" mapping): drives the same DirectInput ring as keyboard+mouse (web/input.js).
// Layout matches Max Payne 3: left stick walks (WASD), right stick aims (frame-rate independent dt-scaled quadratic curve),
// RT fires, LT bullet time, A jump, B crouch, X reload, Y use/zoom, bumpers cycle weapons, L3 melee, R3 shootdodge modifier,
// Back painkiller, Start pause.
'use strict';
function startGamepad(input, log) {
  if (!navigator.getGamepads) return null;
  const K = { W: 0x11, A: 0x1e, S: 0x1f, D: 0x20, R: 0x13, SPACE: 0x39, C: 0x2e, E: 0x12, TAB: 0x0f, F: 0x21, G: 0x22, ESC: 0x01, ENTER: 0x1c, SHIFT: 0x2a, UP: 0xc8, DOWN: 0xd0, LEFT: 0xcb, RIGHT: 0xcd };
  const LOOK_PER_60HZ = 14, DEAD = 0.16;      // mouse counts per 16.667 ms at full stick deflection
  const PLAY = { 0: K.SPACE, 1: K.C, 2: K.R, 3: K.E, 4: 'prev', 5: 'next', 6: 'time', 7: 'fire', 8: K.TAB, 9: K.ESC, 10: K.F, 11: K.SHIFT, 12: K.UP, 13: K.DOWN, 14: K.LEFT, 15: K.RIGHT };
  const MENU = { 0: K.ENTER, 1: K.ESC, 3: K.ESC, 9: K.ESC, 12: K.UP, 13: K.DOWN, 14: K.LEFT, 15: K.RIGHT };
  const pressed = new Map();
  const stats = { pads: 0, buttons: 0, moves: 0, look: 0, mode: 0 };
  function act(a, down) {
    window.__mpCoop?.notifyActive?.();
    stats.buttons++;
    if (a === 'fire') input.button(0, down);
    else if (a === 'time') input.button(1, down);
    else if (a === 'next' || a === 'prev') { if (down) input.wheel(a === 'next' ? -120 : 120); }
    else input.key(a, down);
  }
  let moved = 0, seen = false, rafId = 0, lastT = 0;
  function hasGamepad(dropped) {
    try {
      const pads = navigator.getGamepads?.();
      return !!(pads && [...pads].some(p => p && p !== dropped && p.connected !== false));
    } catch { return false; }
  }
  const WASD = [[1, K.W], [2, K.S], [4, K.A], [8, K.D]];
  function releaseAll() {
    for (const [i, a] of pressed) { act(a, false); pressed.delete(i); }
    if (moved) { for (let i = 0; i < 4; i++) if (moved & WASD[i][0]) input.key(WASD[i][1], false); moved = 0; }
    seen = false; lastT = 0;
  }
  function stopLoop() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (seen) releaseAll();
  }
  function startLoop() { if (!rafId) rafId = requestAnimationFrame(tick); }
  addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
  function tick(now) {
    rafId = 0;
    const dtScale = lastT ? Math.max(0.25, Math.min(2.5, (now - lastT) / 16.6667)) : 1;
    lastT = now;
    if (!document.hidden) {
      let pads;
      try { pads = navigator.getGamepads(); } catch { pads = null; }
      const pad = pads && [...pads].find(p => p?.connected && p.mapping === 'standard');
      if (!pad) {
        if (seen) releaseAll();
        if (!pads || ![...pads].some(p => p && p.connected !== false)) return;
      } else {
        if (!seen) { stats.pads++; log?.(`[pad] ${pad.id} (${pad.buttons.length} buttons, ${pad.axes.length} axes)`); }
        seen = true;
        const mode = input.mode(), play = mode === 3, map = play ? PLAY : MENU;
        if (mode !== stats.mode) { stats.mode = mode; log?.(`[pad] mode ${mode}: ${play ? 'play' : 'menu'} map`); }
        pad.buttons.forEach((b, i) => {
          const on = b.pressed || b.value > 0.5, had = pressed.get(i);
          if (on && had === undefined && map[i] !== undefined) { pressed.set(i, map[i]); act(map[i], true); }
          else if (!on && had !== undefined) { pressed.delete(i); act(had, false); }
        });
        const [lx = 0, ly = 0, rx = 0, ry = 0] = pad.axes || [];
        const next = !play ? 0 : (ly < -0.35 ? 1 : 0) | (ly > 0.35 ? 2 : 0) | (lx < -0.35 ? 4 : 0) | (lx > 0.35 ? 8 : 0);
        const diff = next ^ moved;
        if (diff) for (let i = 0; i < 4; i++) if (diff & WASD[i][0]) { input.key(WASD[i][1], !!(next & WASD[i][0])); stats.moves++; }
        moved = next;
        if (play) {
          // Radial deadzone + quadratic sensitivity curve, scaled by real frame delta so 30/60/120 Hz feel identical.
          const mag = Math.hypot(rx, ry);
          if (mag > DEAD) {
            const norm = Math.min(1, (mag - DEAD) / (1 - DEAD));
            const speed = norm * norm * LOOK_PER_60HZ * dtScale;
            const dx = (rx / mag) * speed, dy = (ry / mag) * speed;
            stats.look++;
            input.move(dx, dy);
          }
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  }
  addEventListener('gamepadconnected', startLoop);
  addEventListener('gamepaddisconnected', e => { if (!hasGamepad(e?.gamepad)) stopLoop(); });
  if (hasGamepad()) startLoop();
  window.__pad = stats;
  return { stats };
}
