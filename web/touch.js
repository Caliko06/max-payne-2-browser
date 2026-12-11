// Touch controls for phones and tablets: the same keys and mouse a keyboard player uses (input.js), so the game code does
// not change. Pattern from nfsu2-web touch.ts (MIT): the stick appears where the left thumb lands, a tap on a menu is a
// click, every touch is ours (touch-action none). Layout from Max Payne Mobile: fire button that also aims, drag to look.
'use strict';
const TK = { W: 0x11, A: 0x1e, S: 0x1f, D: 0x20, R: 0x13, SPACE: 0x39, C: 0x2e, E: 0x12, TAB: 0x0f, Q: 0x10, LSHIFT: 0x2a, ESC: 0x01 };   // rea/map/input.md 2
const LOOK = 2.5;       // mouse counts per CSS px of drag: a phone is narrower than a mouse's reach
const STICK = 56, DEAD = 12, MIN_PRESS = 70;
// Touch FSM states (single writer: dispatchTouch).
const T_IDLE = 0;
const T_STICK = 1;
const T_LOOK = 2;
const T_BUTTON = 3;
const T_TAP = 4;

function startTouch(input, canvas) {
  const forced = new URLSearchParams(location.search).has('touch');
  if (!forced && window.MP_DEVICE === 'desktop') return;
  for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, e => e.preventDefault(), { passive: false });   // Safari ignores user-scalable=no
  const blockTouch = e => e.preventDefault();
  canvas.addEventListener('touchstart', blockTouch, { passive: false });   // no synthetic mouse, no pointer lock
  canvas.style.touchAction = 'none';

  // A current mobile shooter's HUD (CoD Mobile, Fortnite; maintainer chose "clúster compacto" 2026-11-20): six controls in view at
  // most (Epic's mobile guide), the primary ones packed in the bottom-right thumb zone, buttons 6 px apart around FIRE as one
  // cluster; a weapon card above it (prev, next, reload); pause and a tray for the rare keys top left; the stick appears where
  // the left thumb lands. Dim at rest, full under the finger; each hit area reaches 8 px past its disc (Apple HIG 44 pt).
  // The system is the launcher's: its tokens (web/launcher.css :root), ink glass, one red.
  const css = document.createElement('style');
  css.textContent = `/* Hallmark · component: phone game HUD · genre: atmospheric · theme: the launcher's tokens (brand) · states: rest, pressed, focus, tray open, hidden in menus · redesign: full · v2.0.0
 * critique: one compact cluster in the thumb corner, a weapon card, a tray for the rare keys; no floating discs across the screen
 * waive 24b: #nub margin -22px centres a 44px disc, geometry, not spacing */
    #touch { --k: 1; --hud-glass: color-mix(in srgb, var(--ink) 34%, transparent); --hud-line: color-mix(in srgb, var(--paper2) 34%, transparent);
             --hud-glyph: var(--paper2); --hud-fire: var(--red); --hud-fire-line: var(--red-label); --hud-shade: color-mix(in srgb, var(--ink) 75%, transparent);
             --hud-rest: .62;
             position: fixed; inset: 0; pointer-events: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
    #touch .b { position: absolute; pointer-events: auto; touch-action: none; display: grid; place-items: center; padding: 0; margin: 0; appearance: none;
                width: calc(var(--s) * var(--k)); height: calc(var(--s) * var(--k)); border-radius: 50%; color: var(--hud-glyph);
                border: 1.5px solid var(--hud-line); background: var(--hud-glass); -webkit-tap-highlight-color: transparent; opacity: var(--hud-rest);
                transition: transform 100ms var(--E-std), background-color 100ms linear, color 100ms linear, opacity 100ms linear; }
    #touch .b::after { content: ""; position: absolute; inset: -8px; border-radius: inherit; }
    #touch .b svg { width: 46%; height: 46%; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    #touch .b:focus-visible { outline: 2px solid var(--hud-glyph); outline-offset: 3px; }
    #touch .b.on { opacity: 1; background: var(--hud-glyph); color: var(--ink); border-color: var(--hud-glyph); transform: scale(.94); }
    #touch .fire { opacity: .8; border: 2px solid var(--hud-fire-line); background: color-mix(in srgb, var(--hud-fire) 26%, transparent); }
    #touch .fire svg { width: 48%; height: 48%; stroke-width: 1.75; }
    #touch .fire.on { background: var(--hud-fire); color: var(--hud-glyph); border-color: var(--hud-fire-line); }
    #touch .bt { box-shadow: inset 0 0 0 3px var(--hud-glass), inset 0 0 0 4.5px var(--hud-line); }
    #touch .bar { position: absolute; pointer-events: none; display: flex; align-items: stretch; height: calc(var(--h) * var(--k));
                  border: 1.5px solid var(--hud-line); background: var(--hud-glass); color: var(--hud-glyph); opacity: var(--hud-rest);
                  transition: opacity 100ms linear; }
    #touch .bar.on, #touch .bar.open { opacity: 1; }
    #touch .bar .b { position: relative; width: calc(var(--h) * var(--k) - 3px); height: auto; border: 0; border-radius: 0; background: transparent; opacity: 1; }
    #touch .bar .b + .b, #touch .bar .slot + .b { border-inline-start: 1px solid var(--hud-line); }
    #touch .bar .b.on { background: var(--hud-glyph); color: var(--ink); transform: none; }
    #touch .card { border-radius: calc(12px * var(--k)); overflow: hidden; }
    #touch .card .slot { display: grid; place-items: center; width: calc(52px * var(--k)); border-inline-start: 1px solid var(--hud-line); }
    #touch .card .slot svg { width: 30px; height: 30px; fill: none; stroke: var(--hud-glyph); stroke-width: 1.5; stroke-linejoin: round; }
    #touch .menu-bar { border-radius: calc(20px * var(--k)); overflow: hidden; }
    #touch .tray { display: none; }
    #touch .menu-bar.open .tray { display: grid; }
    #touch #stick { position: absolute; left: 0; top: 0; opacity: 0; pointer-events: none; will-change: transform, opacity; width: ${STICK * 2}px; height: ${STICK * 2}px; margin: -${STICK}px 0 0 -${STICK}px; border-radius: 50%;
                    border: 1.5px solid var(--hud-line); background: var(--hud-glass); }
    #touch #nub { position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; margin: -22px; border-radius: 50%; background: var(--hud-line);
                  border: 1.5px solid var(--hud-glyph); }
    #touch.menu .play { display: none; }
    #touch.menu:not(.novel) .pause { display: none; }
    #touch.menu.full:not(.novel) .menu-bar { display: none; }
    #touch.full .fs { display: none; }
    #touch .fs { opacity: 1; border-color: var(--hud-glyph); }
    #fsguide { position: fixed; inset: 0; z-index: 30; display: grid; place-items: center; pointer-events: auto; touch-action: none;
               background: color-mix(in srgb, var(--ink) 82%, transparent); font: 500 16px/1.35 var(--font); color: var(--paper2);
               padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
    #fsguide[hidden] { display: none; }
    #fsguide .card { width: min(620px, 92vw); max-height: 92vh; overflow: auto; padding: 18px 20px 16px; background: var(--ink);
                     border: 1.5px solid var(--hud-line); border-radius: 14px; }
    #fsguide h2 { margin: 0 0 4px; font: 700 22px/1.1 var(--font); letter-spacing: .04em; text-transform: uppercase; }
    #fsguide .sub { margin: 0 0 14px; color: var(--micro); }
    #fsguide ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; counter-reset: s; }
    #fsguide li { counter-increment: s; padding: 10px 10px 12px; border: 1px solid var(--hud-line); border-radius: 10px; }
    #fsguide li::before { content: counter(s); display: grid; place-items: center; width: 24px; height: 24px; margin-bottom: 8px; border-radius: 50%;
                          background: var(--red); color: var(--on); font: 700 15px/1 var(--font); }
    #fsguide svg { width: 20px; height: 20px; vertical-align: -4px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    #fsguide b { color: var(--on); }
    #fsguide .note { margin: 12px 0 0; font-size: 14px; color: var(--micro); }
    #fsguide button { display: block; margin: 14px 0 0 auto; min-height: 44px; padding: 0 22px; border: 0; border-radius: 10px; background: var(--paper2);
                      color: var(--ink); font: 700 17px/1 var(--font); letter-spacing: .04em; text-transform: uppercase; }
    #fsguide button:active { transform: scale(.97); transition: transform 120ms var(--E-std); }
    @media (orientation: portrait) { #fsguide ol { grid-template-columns: 1fr; } }
    @media (max-height: 360px) { #touch { --k: .86; } }
    @media (prefers-reduced-motion: reduce) { #touch .b, #touch .bar { transition: none; } #touch .b.on { transform: none; } }`;
  document.head.append(css);
  const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const ICON = {     // drawn here, 24-unit grid, stroked in the glyph colour
    fire: '<circle cx="12" cy="12" r="6.5"/><path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5"/><circle cx="12" cy="12" r=".6" fill="currentColor"/>',
    time: '<path d="M6.5 3h11M6.5 21h11M7.5 3c0 5 9 5 9 9s-9 4-9 9M16.5 3c0 5-9 5-9 9s9 4 9 9"/><path d="M10 18.5h4"/>',
    jump: '<path d="M12 19.5V5M6 11l6-6 6 6"/>',
    crouch: '<path d="M12 4v11M6.5 10l5.5 5.5 5.5-5.5M5 20h14"/>',
    reload: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 3.5v4.2h-4.2"/>',
    // A hand: the glyph mobile games put on interact (maintainer 2026-11-20 did not find Use behind a door-arrow).
    use: '<path d="M9.5 13V4.5a1.5 1.5 0 0 1 3 0V11M12.5 10.5a1.5 1.5 0 0 1 3 0V12M15.5 11.5a1.5 1.5 0 0 1 3 0v3a6.5 6.5 0 0 1-6.5 6.5h-1a5 5 0 0 1-4-2L4 15.5a1.5 1.5 0 0 1 2.4-1.8L9.5 16"/>',
    pill: '<g transform="rotate(-40 12 12)"><rect x="2.5" y="8.5" width="19" height="7" rx="3.5"/><path d="M12 8.5H6a3.5 3.5 0 0 0 0 7h6z" fill="currentColor"/></g>',
    zoom: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5M10.5 7.5v6M7.5 10.5h6"/>',
    save: '<path d="M7 3.5h10v17l-5-4-5 4z"/>',
    pause: '<path d="M9 5.5v13M15 5.5v13"/>',
    more: '<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>',
    prev: '<path d="M14.5 6l-6 6 6 6"/>',
    next: '<path d="M9.5 6l6 6-6 6"/>',
    full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  };
  const GUN = svg('<path d="M3 8h16.5v3.5H11l-1 1.5v.5H8.5L7.5 19H3.5L5 13.5 3 11.5z"/><path d="M9.5 11.5v2"/>');
  const root = document.createElement('div');
  root.id = 'touch';
  root.innerHTML = '<div id="stick"><div id="nub"></div></div>';
  root.addEventListener('touchstart', blockTouch, { passive: false });
  document.getElementById('menupad')?.addEventListener('touchstart', blockTouch, { passive: false });
  document.body.append(root);
  const stick = root.querySelector('#stick'), nub = root.querySelector('#nub');

  // The cluster: FIRE in the corner, four discs on one ring 6 px out from it (angle in degrees, 180 = straight left, 90 = up).
  // Every length scales with --k on short screens; the safe areas come on top.
  const FIRE = 84, SAT = 50, GAP = 6, FX = 32 + FIRE / 2, FY = 26 + FIRE / 2, RING = FIRE / 2 + GAP + SAT / 2;
  const px = n => `calc(${n.toFixed(1)}px * var(--k)`;
  const edge = (side, n) => `${side}: ${px(n)} + env(safe-area-inset-${side}, 0px))`;
  const ring = deg => { const a = deg * Math.PI / 180; return [['right', FX - RING * Math.cos(a) - SAT / 2], ['bottom', FY + RING * Math.sin(a) - SAT / 2]]; };
  const key = k => [() => input.key(k, true), () => input.key(k, false)];
  // Explicit touch FSM state: all pointer transitions, stick WASD, button release timers,
  // wake lock, and UI mode sync live here and transition through dispatchTouch().
  const touch = {
    state: T_IDLE,
    pointers: new Map(),   // pointerId -> { state: T_STICK|T_LOOK|T_BUTTON|T_TAP, ... }
    stickId: null,         // pointerId currently owning T_STICK
    wasd: 0,               // active WASD bitmask for T_STICK
    upTimers: new Map(),   // button el -> { id, up } for MIN_PRESS delayed release
    wakeLock: null,        // Screen Wake Lock sentinel
    modeTimer: 0,          // periodic menu/play HUD visibility sync timer
  };
  function syncTouchState() {
    let next = T_IDLE;
    for (const rec of touch.pointers.values()) next = rec.state;
    touch.state = next;
  }
  const WASD = [[1, TK.W], [2, TK.S], [4, TK.A], [8, TK.D]];
  function setWasd(next) {
    const diff = next ^ touch.wasd;
    if (!diff) return;
    for (let i = 0; i < 4; i++) { const bit = WASD[i][0]; if (diff & bit) input.key(WASD[i][1], !!(next & bit)); }
    touch.wasd = next;
  }
  function updateStick(rec, e) {
    let dx = e.clientX - rec.ox, dy = e.clientY - rec.oy;
    const n = Math.hypot(dx, dy);
    if (n > STICK) { dx *= STICK / n; dy *= STICK / n; }
    nub.style.transform = `translate(${dx}px, ${dy}px)`;
    if (n < DEAD) return setWasd(0);
    const a = Math.atan2(dy, dx) / Math.PI * 8;     // eight ways: each key holds 3/8 of the circle
    setWasd((a > -7 && a < -1 ? 1 : 0) | (a > 1 && a < 7 ? 2 : 0) | (Math.abs(a) > 5 ? 4 : 0) | (Math.abs(a) < 3 ? 8 : 0));
  }
  function moveLook(rec, e) {
    input.move((e.clientX - rec.x) * LOOK, (e.clientY - rec.y) * LOOK);
    rec.x = e.clientX; rec.y = e.clientY;
  }
  // A tap in the graphic novel is the Esc key, as on a desktop: the first stops the autoplay, the second leaves the novel
  // (maintainer 2026-12-10; the A/D page keys did nothing while the novel autoplays, so a 104 s opening could not be skipped). A menu tap is a click at the touch point, made by web/input.js's 1:1 absolute
  // mapping on pointerdown (host/input.c input_menu_abs writes the menu's own cursor, 0x40..0x4ff); this file must not
  // click as well: two click paths doubled the press and left the drawn cursor in the corner (build/logs/phone_p_menutap.log).
  const keyTap = (key, n = 2, maxMs = 120) => new Promise(r => {
    const pace = window.RN_PACE;
    input.key(key, true);
    if (!pace) { setTimeout(() => { input.key(key, false); r(); }, maxMs); return; }
    const target = pace.shown + n, t0 = performance.now();
    const poll = () => {
      if (pace.shown >= target || performance.now() - t0 >= maxMs) { input.key(key, false); return r(); }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  });
  // Single-writer transition/dispatch helper for the touch FSM.
  function dispatchTouch(action, id, e, extra) {
    if (action === 'reset') {
      for (const pid of [...touch.pointers.keys()]) dispatchTouch('cancel', pid);
      for (const [el, t] of touch.upTimers) { clearTimeout(t.id); touch.upTimers.delete(el); t.up(); }
      return;
    }
    if (action === 'down') {
      switch (extra.state) {
        case T_STICK: {
          if (touch.stickId !== null) return;
          touch.stickId = id;
          const rec = { state: T_STICK, ox: e.clientX, oy: e.clientY };
          stick.style.transform = `translate3d(${rec.ox}px, ${rec.oy}px, 0)`; stick.style.opacity = '1';
          touch.pointers.set(id, rec);
          updateStick(rec, e);
          break;
        }
        case T_LOOK:
          touch.pointers.set(id, { state: T_LOOK, x: e.clientX, y: e.clientY });
          break;
        case T_BUTTON: {
          const btn = extra.btn;
          const pending = touch.upTimers.get(btn.el);
          if (pending) { clearTimeout(pending.id); touch.upTimers.delete(btn.el); }
          btn.el.classList.add('on');
          btn.el.closest('.bar')?.classList.add('on');
          btn.down();
          touch.pointers.set(id, { state: T_BUTTON, btn, x: e.clientX, y: e.clientY, t0: performance.now() });
          break;
        }
        case T_TAP:
          touch.pointers.set(id, { state: T_TAP, kind: extra.kind, key: extra.key, sx: e.clientX, sy: e.clientY });
          break;
      }
      syncTouchState();
      return;
    }
    const rec = touch.pointers.get(id);
    if (!rec) return false;
    if (action === 'move') {
      switch (rec.state) {
        case T_STICK: updateStick(rec, e); break;
        case T_LOOK: moveLook(rec, e); break;
        case T_BUTTON: if (rec.btn.look) moveLook(rec, e); break;
        case T_TAP: break;
      }
      return true;
    }
    if (action === 'up' || action === 'cancel') {
      touch.pointers.delete(id);
      switch (rec.state) {
        case T_STICK:
          if (touch.stickId === id) { touch.stickId = null; setWasd(0); stick.style.opacity = '0'; nub.style.transform = ''; }
          break;
        case T_LOOK:
          break;
        case T_BUTTON: {
          const btn = rec.btn;
          // Another finger may still hold the same button: only release once the last pointer on it lifts.
          let stillHeld = false;
          for (const other of touch.pointers.values()) if (other.state === T_BUTTON && other.btn === btn) { stillHeld = true; break; }
          if (stillHeld) break;
          btn.el.classList.remove('on');
          const barEl = btn.el.closest('.bar');
          if (barEl && !barEl.querySelector('.b.on')) barEl.classList.remove('on');
          // The game reads keys once a frame and acts on the change: a very short tap must still span a game frame.
          if (btn.up) {
            const pending = touch.upTimers.get(btn.el);
            if (pending) { clearTimeout(pending.id); touch.upTimers.delete(btn.el); }
            const rem = action === 'cancel' ? 0 : Math.max(0, MIN_PRESS - (performance.now() - rec.t0));
            if (rem > 0) {
              const tid = setTimeout(() => { touch.upTimers.delete(btn.el); btn.up(); }, rem);
              touch.upTimers.set(btn.el, { id: tid, up: btn.up });
            } else {
              btn.up();
            }
          }
          btn.after?.();
          break;
        }
        case T_TAP:
          if (action === 'up' && rec.kind === 'novel') keyTap(rec.key);
          break;
      }
      syncTouchState();
    }
  }
  // One control: a button that holds its key while the finger is down. look: dragging it also aims. after: runs on release.
  const make = (name, icon, cls, [down, up], look, after) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'b ' + cls; b.setAttribute('aria-label', name); b.innerHTML = svg(ICON[icon]);
    const btn = { el: b, down, up, look, after };
    b.addEventListener('pointerdown', e => {
      e.preventDefault(); try { b.setPointerCapture?.(e.pointerId); } catch {}
      dispatchTouch('down', e.pointerId, e, { state: T_BUTTON, btn });
    });
    return b;
  };
  const put = (b, s, pairs) => { b.style.cssText = `--s: ${s}px;` + pairs.map(([side, n]) => edge(side, n)).join(';'); root.append(b); };
  put(make('Fire', 'fire', 'fire play', [() => input.button(0, true), () => input.button(0, false)], true), FIRE, [['right', 32], ['bottom', 26]]);
  put(make('Bullet time', 'time', 'bt play', [() => input.button(1, true), () => input.button(1, false)], true), SAT, ring(200));
  put(make('Crouch', 'crouch', 'play', key(TK.C)), SAT, ring(152));
  put(make('Jump', 'jump', 'play', key(TK.SPACE)), SAT, ring(104));
  put(make('Use', 'use', 'play', key(TK.E)), SAT, ring(56));

  // A strip of buttons in one frame: the weapon card, the pause bar.
  const bar = (cls, h, pos, items) => {
    const el = document.createElement('div');
    el.className = 'bar ' + cls; el.style.cssText = `--h: ${h}px;` + pos.map(([side, n]) => edge(side, n)).join(';');
    el.append(...items); root.append(el); return el;
  };
  // The weapon card sits on the cluster: previous and next either side of the weapon (the mouse wheel, as before), reload last.
  // It carries no name or ammo: the game draws those itself, bottom right.
  const slot = document.createElement('span');
  slot.className = 'slot'; slot.innerHTML = GUN;
  const wheel = d => [() => input.wheel(d), null];
  bar('card play', 44, [['right', 16], ['bottom', FY + RING * Math.sin(104 * Math.PI / 180) + SAT / 2 + 14]],
    [make('Previous weapon', 'prev', '', wheel(120)), slot, make('Next weapon', 'next', '', wheel(-120)), make('Reload', 'reload', '', key(TK.R))]);
  // Pause, and the tray for the keys a fight rarely needs (painkillers, zoom, quick save); a key from the tray closes it.
  const close = () => menu.classList.remove('open');
  const toggle = [() => menu.classList.toggle('open'), null];
  const tray = [make('Painkillers', 'pill', 'tray play', key(TK.TAB), false, close), make('Zoom', 'zoom', 'tray play', key(TK.Q), false, close),
    make('Quick save', 'save', 'tray play', key(0x3f), false, close)];
  const fsBtn = make('Full screen', 'full', 'fs', [() => {}, null], false, () => goFull());
  const menu = bar('menu-bar', 40, [['left', 16], ['top', 12]], [fsBtn, make('Pause', 'pause', 'pause', key(TK.ESC), false, close), make('More', 'more', 'play', toggle), ...tray]);

  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' && !forced) return;
    try { canvas.setPointerCapture?.(e.pointerId); } catch {}
    const mode = input.mode();
    // Graphic novel: its cursor speed depends on the frame time (0x49b6d0), so a tap cannot aim at its small buttons. Its key
    // does the work: ESC stops the autoplay, then leaves (measured 2026-12-10: two ESC end the opening in 8 s instead of 104 s).
    if (mode === 2) {
      dispatchTouch('down', e.pointerId, e, { state: T_TAP, kind: 'novel', key: TK.ESC });
      return;
    }
    if (mode !== 3) return;   // menus (1) are clicked by web/input.js at the touch point; 0/7 are a boot or a load
    dispatchTouch('down', e.pointerId, e, { state: e.clientX < innerWidth / 2 ? T_STICK : T_LOOK });
  });
  addEventListener('pointermove', e => { if (dispatchTouch('move', e.pointerId, e)) e.preventDefault(); }, { passive: false });
  addEventListener('pointerup', e => dispatchTouch('up', e.pointerId, e));
  // A cancelled touch is the phone's own gesture: it lets go of what it held, and a cancelled tap is no click.
  addEventListener('pointercancel', e => dispatchTouch('cancel', e.pointerId, e));

  // Fullscreen and landscape where the browser allows it (an iPhone does not: Add to Home Screen, manifest.json).
  // The screen stays on while the game runs.
  // A touch grants the gesture when the finger lifts (pointerup), not on pointerdown, so it is asked there and on every touch
  // until it holds: a refused or abandoned fullscreen comes back with the next tap.
  const canFullscreen = typeof document.documentElement.requestFullscreen === 'function';
  const asApp = matchMedia('(display-mode: fullscreen), (display-mode: standalone)');
  const isFull = () => !!document.fullscreenElement || asApp.matches || navigator.standalone === true;
  let lastFsTry = 0;
  const FS_COOLDOWN = 1200;
  function requestFs() {
    if (!canFullscreen || document.fullscreenElement) return;
    lastFsTry = performance.now();
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
  }
  function onTouchFs(e) {
    if (e.pointerType !== 'touch' || forced || !canFullscreen || document.fullscreenElement) return;
    if (performance.now() - lastFsTry <= FS_COOLDOWN) return;
    requestFs();
  }
  if (canFullscreen) addEventListener('pointerup', onTouchFs, true);
  // The Full screen button (top left, hidden once full): where the browser allows it, one tap; an iPhone only goes full screen
  // from the Home Screen (Safari has no fullscreen for a page there), so the button opens a three-step guide to add it.
  const SHARE = svg('<path d="M12 3.5v11M7.5 8 12 3.5 16.5 8"/><path d="M8 11.5H5.5v9h13v-9H16"/>');
  const ADD = svg('<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M12 8.5v7M8.5 12h7"/>');
  const guide = document.createElement('div');
  guide.id = 'fsguide'; guide.hidden = true; guide.setAttribute('role', 'dialog'); guide.setAttribute('aria-modal', 'true');
  guide.innerHTML = `<div class="card"><h2>Play full screen</h2>
    <p class="sub">On iPhone the game fills the screen when you open it from your Home Screen.</p>
    <ol><li>Tap <b>Share</b> ${SHARE} in Safari's bar.<br>No Share button? Tap <b>&middot;&middot;&middot;</b> first.</li>
      <li>Choose <b>Add to Home Screen</b> ${ADD}, then <b>Add</b>.</li>
      <li>Open <b>Max Payne 2</b> from your Home Screen. No bars, landscape.</li></ol>
    <p class="note">The Home Screen game keeps its own saves, separate from Safari's.</p>
    <button type="button">Keep playing here</button></div>`;
  guide.querySelector('button').addEventListener('click', () => { guide.hidden = true; });
  document.body.append(guide);
  function goFull() {
    if (canFullscreen) {
      if (document.fullscreenElement || performance.now() - lastFsTry < 100) return;
      requestFs();
    } else guide.hidden = false;
  }
  const rotateEl = document.getElementById('rotate');
  if (rotateEl && canFullscreen) {
    if (!rotateEl.querySelector('.rot-tap')) {
      const hint = document.createElement('span');
      hint.className = 'rot-tap';
      hint.textContent = 'Tap to enter fullscreen landscape';
      rotateEl.append(hint);
    }
    let lastRotTap = 0;
    const onRotateTap = () => {
      const now = performance.now();
      if (now - lastRotTap < 400) return;
      lastRotTap = now;
      goFull();
    };
    rotateEl.addEventListener('pointerup', onRotateTap);
    rotateEl.addEventListener('click', onRotateTap);
  }
  const syncFull = () => root.classList.toggle('full', isFull());
  document.addEventListener('fullscreenchange', syncFull);
  asApp.addEventListener('change', syncFull);
  syncFull();
  // An iPhone in Safari sees the guide once on its own; the button brings it back.
  if (!canFullscreen && !isFull() && !forced) {
    let seen = false;
    try { seen = localStorage.getItem('mp-fsguide') === '1'; localStorage.setItem('mp-fsguide', '1'); } catch {}
    if (!seen) setTimeout(() => { if (!isFull()) guide.hidden = false; }, 1200);
  }
  const wake = () => { if (document.visibilityState === 'visible' && !touch.wakeLock) navigator.wakeLock?.request('screen').then(l => { touch.wakeLock = l; l.addEventListener('release', () => { touch.wakeLock = null; }); }).catch(() => {}); };
  document.addEventListener('visibilitychange', () => {
    wake();
    if (document.visibilityState !== 'visible') dispatchTouch('reset');   // no finger or tap stays pressed across an app switch
  });
  addEventListener('blur', () => dispatchTouch('reset'));                 // iOS Control Center / system alerts blur without visibilitychange
  wake();

  const portrait = matchMedia('(orientation: portrait)');
  let placeTimer = 0;
  const place = () => {
    const isPortrait = innerWidth && innerHeight ? innerHeight > innerWidth : portrait.matches;
    canvas.style.objectPosition = isPortrait ? '50% 0' : '';
  };
  const onOrient = () => {
    place();
    clearTimeout(placeTimer);
    placeTimer = setTimeout(place, 120);
  };
  portrait.addEventListener('change', onOrient);
  addEventListener('orientationchange', onOrient);
  addEventListener('resize', onOrient);
  window.visualViewport?.addEventListener('resize', onOrient);
  place();
  function syncMode() {
    const mode = input.mode(), inMenu = mode !== 3;
    root.classList.toggle('novel', mode === 2);
    if (root.classList.toggle('menu', inMenu)) close();
  }
  touch.modeTimer = setInterval(syncMode, 250);
}
