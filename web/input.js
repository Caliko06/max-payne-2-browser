// Browser keyboard and mouse -> the input ring in the shared heap (host/input.c reads it on the game thread).
// Keys are DirectInput scan codes (DIK), from KeyboardEvent.code, so the layout does not matter.
'use strict';
const DIK = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08,
  Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f,
  KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27,
  Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f,
  KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e,
  F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47,
  Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
  Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, F11: 0x57, F12: 0x58,
  NumpadEnter: 0x9c, ControlRight: 0x9d, NumpadDivide: 0xb5, PrintScreen: 0xb7, AltRight: 0xb8, Pause: 0xc5,
  Home: 0xc7, ArrowUp: 0xc8, PageUp: 0xc9, ArrowLeft: 0xcb, ArrowRight: 0xcd, End: 0xcf, ArrowDown: 0xd0,
  PageDown: 0xd1, Insert: 0xd2, Delete: 0xd3, MetaLeft: 0xdb, MetaRight: 0xdc, ContextMenu: 0xdd,
};
// Keep Backquote (~), Minus (-) and Equal (=) authentic so MP2's native -developer console (F12 / ~) and typing work.
// IntlBackslash (ISO Mac key left of 1) sends Backquote (~) so Spanish/EU Macs can also drop the developer console.
DIK.IntlBackslash = DIK.Backquote;

// Pointer-lock / Esc FSM states (single writer: setLockState).
const LOCK_FREE = 0;           // pointer unlocked, no synthetic Esc pending
const LOCK_ACTIVE = 1;         // canvas holds pointer lock
const LOCK_DROPPING = 2;       // page initiated exitPointerLock; suppress synthetic Esc
const LOCK_SYNTH_PENDING = 3;  // browser unlocked while exclusive+focused; waiting to see if real Esc arrives
const SYNTH_ESC_MS = 60;
const ESC_DEDUP_MS = 300;

// Ring (u32 words): [0] head (here), [1] tail (game), [2..4] mouse dx, dy, wheel, [5] exclusive mouse (game), [6], [7] menu pointer,
// [8..8+1024) events: bit 31 = mouse button, bit 9 = auto-repeat of a held key, bit 8 = down, low byte = DIK or button,
// [8+1024] the game's mode (game). The game thread reads it at its input calls.
function startInput(M, canvas, steerLog) {
  const base = M._rn_input_ring() >>> 2, RING = 1024;   // unsigned: the heap can sit above 2 GB
  const H = () => M.HEAP32;
  function push(e) {
    const h = H(), head = Atomics.load(h, base), tail = Atomics.load(h, base + 1);
    if (head - tail >= RING) return;                   // full: the game is not reading; drop
    h[base + 8 + (head % RING)] = e;
    Atomics.store(h, base, head + 1);
  }
  const state = {
    lock: LOCK_FREE,
    synthTimer: 0,
    escAt: -1e9,                 // last real Esc keydown (cancels/dedupes synthetic Esc)
    pollTimer: 0,
    held: new Set(),             // DIK codes currently held down
    buttons: new Set(),          // mouse buttons currently held down
  };
  // Single writer for the pointer-lock / Esc FSM. Always clears any pending synthetic Esc timer on transition.
  function setLockState(next) {
    const prev = state.lock;
    if (state.synthTimer) { clearTimeout(state.synthTimer); state.synthTimer = 0; }
    state.lock = next;
    switch (next) {
      case LOCK_FREE:
        break;
      case LOCK_ACTIVE:
        if (prev !== LOCK_ACTIVE) steerLog?.('pointer locked');
        break;
      case LOCK_DROPPING:
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        else state.lock = LOCK_FREE;
        break;
      case LOCK_SYNTH_PENDING: {
        // Chrome keeps Esc for itself while locked (no keydown); Safari delivers real Esc too (#17).
        // If a real Esc arrives or lock state changes before the timer fires, setLockState cancels this timer.
        const t0 = performance.now();
        state.synthTimer = setTimeout(() => {
          state.synthTimer = 0;
          if (state.lock !== LOCK_SYNTH_PENDING) return;
          setLockState(LOCK_FREE);
          if (state.escAt < t0 - ESC_DEDUP_MS) { push(0x100 | 0x01); push(0x01); }
        }, SYNTH_ESC_MS);
        break;
      }
    }
  }
  function noteRealEsc() {
    state.escAt = performance.now();
    if (state.lock === LOCK_SYNTH_PENDING) setLockState(LOCK_FREE);
  }
  function key(ev, down) {
    if (ev.metaKey) return;
    const d = DIK[ev.code];
    if (d === undefined) return;
    ev.preventDefault();
    if (down === state.held.has(d)) {                   // auto-repeat: DirectInput reports changes only, but Windows hands a repeated
      if (down) push(0x200 | d);                        // WM_KEYDOWN to the typed-key ring (menus scroll and slide while a key is held)
      return;
    }
    down ? state.held.add(d) : state.held.delete(d);
    if (d === 0x01 && down) noteRealEsc();
    steerLog?.(`page key ${d.toString(16)} ${down ? 'down' : 'up'} t ${ev.timeStamp.toFixed(1)}`);
    push((down ? 0x100 : 0) | d);
  }
  canvas.tabIndex = 0;
  canvas.addEventListener('pointerdown', () => canvas.focus());   // a click on the game gives it the keys
  canvas.addEventListener('keydown', e => key(e, true));
  canvas.addEventListener('keyup', e => key(e, false));
  // Buttons the game sees down. A blur releases them like the keys (the mouseup goes to another window); the late mouseup
  // or gamepad release then finds nothing to release.
  function button(b, down) {
    if (b == null) return;
    if (down) { if (state.buttons.has(b)) return; state.buttons.add(b); }
    else if (!state.buttons.delete(b)) return;
    push(down ? 0x80000100 | b : 0x80000000 | b);
  }
  function releaseAll() {
    for (const d of state.held) push(d);
    state.held.clear();
    for (const b of [...state.buttons]) { button(b, false); steerLog?.(`page button ${b} up at blur`); }
    if (state.lock === LOCK_SYNTH_PENDING) setLockState(LOCK_FREE);
  }
  canvas.addEventListener('blur', releaseAll);
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
  // Mouse: relative motion while the pointer is over the canvas; buttons 0 left, 1 right, 2 middle.
  const btn = [0, 2, 1, 3, 4];
  // DirectInput counts (rea/map/input.md 3): the menu cursor lives in a 640x480 space and moves 1.25 units per count
  // (0x6313e0); in play a count turns the view by 0.0025 rad x sensitivity. With the pointer locked the page sends the
  // raw movement, one count per CSS pixel, as a real mouse would. Unlocked (headless driving, before the first click)
  // the game's cursor follows the pointer 1:1: counts = movement x 640 / (1.25 x on-screen width).
  // The fraction is carried (Atomics takes integers).
  let remX = 0, remY = 0;
  // Locked counts x mouseScale: the game turns 0.36 deg per count at the default slider (0x5195c0), tuned for a 2001
  // 400 DPI mouse; a modern mouse sends ~2.5x the counts for the same hand move. ?mouse=<f> or localStorage overrides.
  let mouseScale = (() => {
    const qp = new URLSearchParams(location.search).get('mouse');
    if (qp && +qp > 0) return +qp;
    try { const s = +localStorage.getItem('mp2.mouse'); if (s >= 0.05 && s <= 3) return s; } catch {}
    return 0.4;
  })();
  // While the game holds an exclusive mouse (host/dinput8.c), Windows shows no cursor of its own and keeps the
  // mouse in the window: hide ours and lock it at the first click, so the game's cursor is the only one.
  const exclusive = () => Atomics.load(H(), base + 5) !== 0;
  // Menus (mode 1, 0x4e9c34) and Graphic Novels (mode 2, 0x4eea24, B27) use a free 1:1 pointer mapped via ring[6]/[7];
  // gameplay (mode 3, 0x4ed024) locks the pointer for raw aiming.
  const gameMode = () => Atomics.load(H(), base + 8 + RING);
  const freePointer = () => { const m = gameMode(); return m === 1 || m === 2; };
  let noUnadjusted = false, warnedUnadjusted = false;
  let lockAt = -1e9, rawSeenAt = -1e9;
  function lockPointer(quiet) {
    if (!exclusive() || freePointer() || document.pointerLockElement === canvas || !canvas.requestPointerLock) return;
    const plain = () => { try { Promise.resolve(canvas.requestPointerLock()).catch(() => {}); } catch {} };
    if (noUnadjusted) { plain(); return; }
    const fallback = err => {
      const unsupported = !err || (err.name !== 'SecurityError' && err.name !== 'NotAllowedError');
      if (unsupported) {
        noUnadjusted = true;
        if (!quiet && !warnedUnadjusted) {
          warnedUnadjusted = true;
          console.warn('pointer lock: no unadjustedMovement, macOS acceleration applies');
        }
      }
      plain();
    };
    try {
      Promise.resolve(canvas.requestPointerLock({ unadjustedMovement: true })).catch(fallback);
    } catch (err) {
      fallback(err);
    }
  }
  let lastClick = -1e9;
  function syncMouseMode() {
    const ex = exclusive(), free = freePointer();
    canvas.style.cursor = ex ? 'none' : '';
    if ((!ex || free) && document.pointerLockElement === canvas) setLockState(LOCK_DROPPING);
    else if ((!ex || free) && state.lock === LOCK_SYNTH_PENDING) setLockState(LOCK_FREE);
    // Resume from the menu: the click that left it still counts as a gesture for a few seconds, so play locks again on its own.
    else if (ex && !free && document.pointerLockElement !== canvas && state.lock === LOCK_FREE && performance.now() - lastClick < 4000) lockPointer(true);
  }
  if (window.MP_DEVICE === 'desktop') state.pollTimer = setInterval(syncMouseMode, 50);
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === canvas) { lockAt = performance.now(); remX = remY = 0; setLockState(LOCK_ACTIVE); return; }
    const prev = state.lock;
    steerLog?.('pointer unlocked');
    // Only synthesize Esc when dropping out of a real active pointer lock (Chrome can emit spurious pointerlockchange from LOCK_FREE).
    if (prev !== LOCK_ACTIVE) { setLockState(LOCK_FREE); return; }
    if (exclusive() && document.hasFocus() && performance.now() - state.escAt >= ESC_DEDUP_MS)
      setLockState(LOCK_SYNTH_PENDING);
    else
      setLockState(LOCK_FREE);
  });
  function writeMenuAbs(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    // The 640x480 menus and graphic novels stay centered 4:3 inside the fitted buffer of any aspect ratio.
    const fit = Math.min(r.width / canvas.width, r.height / canvas.height), sh = canvas.height * fit, sw = Math.min(canvas.width * fit, sh * 4 / 3);
    if (!(sw > 0 && sh > 0)) return false;
    const x = (clientX - r.left - (r.width - sw) / 2) / sw * 640, y = (clientY - r.top - (r.height - sh) / 2) / sh * 480;
    Atomics.store(H(), base + 7, Math.round(Math.min(480, Math.max(0, y)) * 16));
    Atomics.store(H(), base + 6, 1 + Math.round(Math.min(640, Math.max(0, x)) * 16));
    remX = remY = 0;
    return true;
  }
  function pushRawDelta(mx, my, sx, sy, locked) {
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
    // Chromium pointer-lock warp-spike guard (crbug.com/934658): drop impossible cursor-warp jumps right after lock or warp.
    if (locked && (Math.abs(mx) > 400 || Math.abs(my) > 400 || (performance.now() - lockAt < 80 && (Math.abs(mx) > 150 || Math.abs(my) > 150)))) return;
    remX += mx * sx;
    remY += my * sy;
    const ix = Math.trunc(remX), iy = Math.trunc(remY);
    remX -= ix; remY -= iy;
    if (ix) Atomics.add(H(), base + 2, ix);
    if (iy) Atomics.add(H(), base + 3, iy);
  }
  // Sub-frame uncoalesced 1000 Hz raw aiming (Chromium/Edge secure context) directly into SharedArrayBuffer.
  if ('onpointerrawupdate' in window) {
    canvas.addEventListener('pointerrawupdate', e => {
      if (document.pointerLockElement !== canvas) return;
      rawSeenAt = performance.now();
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if (list && list.length) {
        for (let i = 0; i < list.length; i++) pushRawDelta(list[i].movementX, list[i].movementY, mouseScale, mouseScale, true);
      } else {
        pushRawDelta(e.movementX, e.movementY, mouseScale, mouseScale, true);
      }
    });
  }
  canvas.addEventListener('mousemove', e => {
    const locked = document.pointerLockElement === canvas;
    if (!locked && freePointer()) { writeMenuAbs(e.clientX, e.clientY); return; }
    // Avoid double-counting when pointerrawupdate is actively delivering locked motion.
    if (locked && performance.now() - rawSeenAt < 100) return;
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const fit = Math.min(r.width / canvas.width, r.height / canvas.height), sh = canvas.height * fit, sw = Math.min(canvas.width * fit, sh * 4 / 3);
    const sx = locked ? mouseScale : (sw > 0 ? 512 / sw : 0), sy = locked ? mouseScale : (sh > 0 ? 384 / sh : 0);
    pushRawDelta(e.movementX, e.movementY, sx, sy, locked);
  });
  // Touch tap on the game's menus: map the touch to the menu's own 640x480 cursor, then click (B26/B27). One click path
  // only: the graphic novel (mode 2) is turned by web/touch.js's page keys, so a tap there must not also click.
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && gameMode() === 1) {
      writeMenuAbs(e.clientX, e.clientY);
      button(0, true);
      setTimeout(() => button(0, false), 60);
    }
  });
  // A finger that stays down and moves drags the menu's cursor with it: options sliders (0x11c05f00 hit-tests every frame
  // while the left button is down), and the highlight lands where the finger is before it lifts.
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' && e.buttons && gameMode() === 1) writeMenuAbs(e.clientX, e.clientY);
  });
  canvas.addEventListener('mousedown', e => {
    canvas.focus();
    lastClick = performance.now();
    if (document.pointerLockElement !== canvas && freePointer()) writeMenuAbs(e.clientX, e.clientY);
    // The game counts raw device motion (DirectInput, no OS acceleration): ask for unadjusted movement, which Chrome
    // gives in device units, not CSS pixels scaled by devicePixelRatio; the plain lock is the fallback (accelerated, CSS px).
    lockPointer();
    button(btn[e.button], true);
    e.preventDefault();
  });
  window.addEventListener('mouseup', e => button(btn[e.button], false));
  canvas.addEventListener('wheel', e => { Atomics.add(H(), base + 4, e.deltaY < 0 ? 120 : -120); e.preventDefault(); }, { passive: false });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.focus();
  // web/touch.js and web/gamepad.js press the same keys and move the same mouse as a keyboard player.
  return {
    lock() { lockPointer(); },
    dropLock() { if (document.pointerLockElement === canvas) { setLockState(LOCK_DROPPING); return true; } return false; },   // web/ffwd.js: a cursor without the Esc
    key(d, down) {
      if (down === 'repeat') { push(0x200 | (d & 0xff)); return; }
      if (down !== state.held.has(d)) {
        down ? state.held.add(d) : state.held.delete(d);
        if (d === 0x01 && down) noteRealEsc();
        push((down ? 0x100 : 0) | d);
      }
    },
    repeat(d) { push(0x200 | (d & 0xff)); },
    button,
    move(dx, dy) {
      if (Number.isFinite(dx)) remX += dx;
      if (Number.isFinite(dy)) remY += dy;
      const ix = Math.trunc(remX), iy = Math.trunc(remY);
      remX -= ix; remY -= iy;
      if (ix) Atomics.add(H(), base + 2, ix);
      if (iy) Atomics.add(H(), base + 3, iy);
    },
    wheel(n) { Atomics.add(H(), base + 4, n); },
    getMouseScale() { return mouseScale; },
    setMouseScale(v) {
      const n = +v;
      if (!(n >= 0.05 && n <= 3)) return mouseScale;
      mouseScale = n;
      try { localStorage.setItem('mp2.mouse', String(n)); } catch {}
      return mouseScale;
    },
    mode: gameMode,                           // host/input.c: 1 menu, 2 graphic novel, 3 game, 7 other; 0 before it exists
  };
}

// Mini navigation pad over the game's menus (input.mode() = 1): 2-zone landscape layout (bottom-left D-pad cross,
// bottom-right BACK + SELECT) keeping the centered bottom tooltip clear. Arrows hold-repeat (320ms delay, 90ms interval).
function startMenuPad(input) {
  const forced = new URLSearchParams(location.search).has('touch');
  if (!forced && window.MP_DEVICE === 'desktop') return;
  const css = document.createElement('style');
  css.textContent = `#menupad{--mp-glass:color-mix(in srgb,var(--ink,#0b0b0b) 36%,transparent);
      --mp-line:color-mix(in srgb,var(--paper2,#e9e4d8) 28%,transparent);
      --mp-glyph:var(--paper2,#e9e4d8);
      position:fixed;left:max(12px,env(safe-area-inset-left));right:max(12px,env(safe-area-inset-right));
      bottom:max(28px,calc(env(safe-area-inset-bottom) + 20px));z-index:20;
      display:flex;justify-content:space-between;align-items:flex-end;
      pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;
      opacity:0;transform:translateY(6px);transition:opacity 150ms ease,transform 180ms cubic-bezier(.2,.8,.2,1)}
    #menupad[data-show]{opacity:1;transform:translateY(0)}
    #menupad .mp-zone{pointer-events:none;touch-action:none}
    #menupad .mp-dpad{background:transparent;border:0;padding:0;border-radius:0;
      display:grid;grid-template-columns:repeat(3,36px);grid-template-rows:repeat(3,36px);gap:4px}
    #menupad .mp-up{grid-column:2;grid-row:1}
    #menupad .mp-left{grid-column:1;grid-row:2}
    #menupad .mp-hub{grid-column:2;grid-row:2;place-self:center;width:6px;height:6px;border-radius:50%;
      border:1px solid var(--mp-line);background:transparent;opacity:.35;pointer-events:none}
    #menupad .mp-right{grid-column:3;grid-row:2}
    #menupad .mp-down{grid-column:2;grid-row:3}
    #menupad .mp-act{display:inline-flex;align-items:stretch;height:36px;padding:0;border-radius:999px;
      background:color-mix(in srgb,var(--ink,#0b0b0b) 42%,transparent);
      border:1px solid var(--mp-line);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
      opacity:.72;transition:opacity 120ms linear}
    #menupad[data-show] .mp-act{pointer-events:auto}
    #menupad .mp-act:hover,#menupad .mp-act.on,#menupad .mp-act:active{opacity:1}
    #menupad button{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:0;margin:0;
      appearance:none;color:var(--mp-glyph);font:700 13px/1 var(--font,"Barlow Condensed","Arial Narrow",sans-serif);
      letter-spacing:.08em;text-transform:uppercase;cursor:pointer;touch-action:none;
      user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;pointer-events:none;
      transition:transform 100ms cubic-bezier(.2,.8,.2,1),background-color 100ms linear,color 100ms linear,border-color 100ms linear,opacity 100ms linear}
    #menupad[data-show] button{pointer-events:auto}
    #menupad button svg{width:17px;height:17px;flex:0 0 auto;fill:none;stroke:currentColor;stroke-width:2.1;
      stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    #menupad .mp-dpad button{width:36px;height:36px;border-radius:50%;border:1px solid var(--mp-line);
      background:var(--mp-glass);opacity:.56}
    #menupad .mp-dpad button::after{content:"";position:absolute;inset:-6px;border-radius:inherit}
    #menupad .mp-dpad button:hover,#menupad .mp-dpad button:active,#menupad .mp-dpad button[data-down]{opacity:1}
    #menupad .mp-dpad button:active,#menupad .mp-dpad button[data-down]{background:var(--mp-glyph);color:var(--ink,#0b0b0b);
      border-color:var(--mp-glyph);transform:scale(.94)}
    #menupad .mp-back,#menupad .mp-select{min-width:66px;height:100%;padding:0 12px;border:0;background:transparent}
    #menupad .mp-back{border-radius:999px 0 0 999px}
    #menupad .mp-back::after{content:"";position:absolute;inset:-6px 0 -6px -6px;border-radius:inherit}
    #menupad .mp-back svg{width:15px;height:15px;margin-left:-3px}
    #menupad .mp-select{border-radius:0 999px 999px 0;border-inline-start:1px solid var(--mp-line);
      background:rgba(181,42,33,.34);color:var(--on,#f3efe6)}
    #menupad .mp-select::after{content:"";position:absolute;inset:-6px -6px -6px 0;border-radius:inherit}
    #menupad .mp-back:hover{background:color-mix(in srgb,var(--paper2,#e9e4d8) 12%,transparent)}
    #menupad .mp-select:hover{background:rgba(181,42,33,.52)}
    #menupad .mp-back:active,#menupad .mp-back[data-down]{background:var(--mp-glyph);color:var(--ink,#0b0b0b)}
    #menupad .mp-select:active,#menupad .mp-select[data-down]{background:var(--red,#b52a21);color:var(--on,#f3efe6)}
    #menupad button:focus-visible{outline:2px solid var(--mp-glyph);outline-offset:2px}
    @media (max-height:380px){
      #menupad .mp-dpad{grid-template-columns:repeat(3,32px);grid-template-rows:repeat(3,32px);gap:3px}
      #menupad .mp-dpad button{width:32px;height:32px}
      #menupad .mp-act{height:34px}
      #menupad .mp-back,#menupad .mp-select{min-width:62px;padding:0 11px;font-size:12px}
    }
    @media (prefers-reduced-motion:reduce){#menupad,#menupad .mp-act,#menupad button{transition:none}#menupad button:active,#menupad button[data-down]{transform:none}}`;
  document.head.appendChild(css);
  const pad = document.createElement('div');
  pad.id = 'menupad';
  pad.setAttribute('role', 'toolbar');
  pad.setAttribute('aria-label', 'Menu navigation');
  pad.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const dpad = document.createElement('div'); dpad.className = 'mp-zone mp-dpad';
  const hub = document.createElement('span'); hub.className = 'mp-hub'; hub.setAttribute('aria-hidden', 'true');
  const act = document.createElement('div'); act.className = 'mp-zone mp-act';
  const ups = [], buttons = [];
  const makeBtn = (label, dik, cls, html, isArrow) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.title = label; b.setAttribute('aria-label', label);
    b.innerHTML = html;
    let activePid = null, pressed = false, downAt = 0, delayId = 0, repId = 0, latchId = 0;
    const stopRepeat = () => {
      if (delayId) { clearTimeout(delayId); delayId = 0; }
      if (repId) { clearInterval(repId); repId = 0; }
    };
    const startRepeat = () => {
      stopRepeat();
      if (!isArrow) return;
      delayId = setTimeout(() => {
        delayId = 0;
        if (!pressed) return;
        input.repeat(dik);
        repId = setInterval(() => {
          if (!pressed) { stopRepeat(); return; }
          input.repeat(dik);
        }, 90);
      }, 320);
    };
    const setDown = (on) => {
      b.toggleAttribute('data-down', on);
      const z = b.parentElement;
      if (z) z.classList.toggle('on', on || !!z.querySelector('[data-down]'));
    };
    const up = (immediateVisual) => {
      stopRepeat();
      activePid = null;
      if (pressed) {
        pressed = false;
        input.key(dik, false);
        const rem = immediateVisual ? 0 : Math.max(0, 110 - (performance.now() - downAt));
        if (rem > 0) {
          if (latchId) clearTimeout(latchId);
          latchId = setTimeout(() => { latchId = 0; if (!pressed) setDown(false); }, rem);
        } else {
          if (latchId) { clearTimeout(latchId); latchId = 0; }
          setDown(false);
        }
      } else if (immediateVisual) {
        if (latchId) { clearTimeout(latchId); latchId = 0; }
        setDown(false);
      }
    };
    ups.push(() => up(true));
    buttons.push(b);
    b.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();                                 // the canvas keeps focus, so the keyboard still drives the game
      window.__mpCoop?.notifyActive?.();
      if (activePid !== null) return;
      activePid = e.pointerId;
      try { b.setPointerCapture?.(e.pointerId); } catch {}
      if (latchId) { clearTimeout(latchId); latchId = 0; }
      pressed = true;
      downAt = performance.now();
      setDown(true);
      input.key(dik, true);
      startRepeat();
    });
    const onEnd = e => { if (activePid === e.pointerId) up(false); };
    b.addEventListener('pointerup', onEnd);
    b.addEventListener('pointercancel', e => { if (activePid === e.pointerId) up(true); });
    b.addEventListener('lostpointercapture', onEnd);
    b.addEventListener('click', e => {                    // keyboard activation (Tab to it, Space/Enter) taps the key once
      if (e.detail) return;
      window.__mpCoop?.notifyActive?.();
      if (latchId) { clearTimeout(latchId); latchId = 0; }
      setDown(true);
      input.key(dik, true);
      setTimeout(() => input.key(dik, false), 60);
      latchId = setTimeout(() => { latchId = 0; if (!pressed) setDown(false); }, 110);
    });
    return b;
  };
  dpad.append(
    makeBtn('Up', 0xc8, 'mp-up', svg('<path d="M6 15l6-6 6 6"/>'), true),
    makeBtn('Left', 0xcb, 'mp-left', svg('<path d="M15 6l-6 6 6 6"/>'), true),
    hub,
    makeBtn('Right', 0xcd, 'mp-right', svg('<path d="M9 6l6 6-6 6"/>'), true),
    makeBtn('Down', 0xd0, 'mp-down', svg('<path d="M6 9l6 6 6-6"/>'), true),
  );
  act.append(
    makeBtn('Back', 0x01, 'mp-back', svg('<path d="M15 6l-6 6 6 6"/>') + '<span>BACK</span>', false),
    makeBtn('Select', 0x1c, 'mp-select', '<span>SELECT</span>', false),
  );
  pad.append(dpad, act);
  const releasePad = () => { for (const up of ups) up(); };
  window.addEventListener('blur', releasePad);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releasePad(); });
  document.body.appendChild(pad);
  let lastShow = null;
  const syncPad = () => {
    const fs = document.getElementById('fsguide');
    const blocked = (fs && !fs.hidden) || !!document.querySelector('#coop-cap[data-interactive]');
    const show = input.mode() === 1 && !blocked;
    if (show === lastShow) return;
    lastShow = show;
    pad.toggleAttribute('data-show', show);
    pad.setAttribute('aria-hidden', String(!show));
    for (const b of buttons) b.tabIndex = show ? 0 : -1;
    if (!show) releasePad();
  };
  syncPad();
  setInterval(syncPad, 100);
}
