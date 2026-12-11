// Loading feedback (maintainer 2026-12-11: "no hay feedback de que esta cargando"). Two surfaces, both driven by facts the page already has:
//  #boot  full-screen noir panel from the first paint until the first real frame: engine bytes (a clone of the wasm response, so
//         WebAssembly.compileStreaming still gets the untouched original), compile, game images or menu snapshot, engine start.
//  #lvl   small bottom card for a level load ("level load: start" .. "level load: done", host/d3d8.c:704), with a 120 s failsafe.
// The page's line() feeds onLine(); nothing here touches the engine, the canvas or its pointer events.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const boot = $('boot'), lvl = $('lvl');
  if (!boot || !lvl) return;
  const t0 = performance.now(), MB = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
  const EST_RAW = window.RN_RAW || 160 * 1048576;           // decoded engine size when the wire only gives the Brotli length (docs/hosting.md ~155 MB)
  const S = { dl: { got: 0, total: 0, done: false, rawKnown: false }, compiled: false, instAt: 0, img: { n: 0, count: 0, got: 0, bytes: 0 }, snap: false, snapGot: 0, snapTotal: 0, data: false, first: false, shown: 0, sub: '' };
  const ST = [['dl', 'Downloading engine'], ['compile', 'Compiling engine'], ['data', 'Loading game data'], ['start', 'Starting Max Payne 2']];
  const W = { dl: .45, compile: .1, data: .2, start: .25 };
  const wantMovies = new URLSearchParams(location.search).get('movies') === '1';
  const stageEl = $('b-stage'), numEl = $('b-num'), barEl = $('b-bar'), hintEl = $('b-hint');
  let timer = 0, bootGone = false;

  const frac = () => {
    const f = {};
    f.dl = S.dl.done ? 1 : S.dl.total ? Math.min(.99, S.dl.got / S.dl.total) : 0;
    f.compile = S.compiled ? 1 : S.dl.done ? .5 : 0;
    f.data = S.data ? 1 : S.snapTotal ? Math.min(.97, S.snapGot / S.snapTotal) : S.snap ? .5 : S.img.bytes ? Math.min(.97, S.img.got / S.img.bytes) : 0;
    f.start = S.first ? 1 : S.instAt ? 1 - Math.exp(-(performance.now() - S.instAt) / 6000) : 0;
    return f;
  };
  function paint() {
    if (bootGone) return;
    const f = frac();
    let cur = ST.find(([k]) => f[k] < 1) || ST[3], k = cur[0], label = cur[1], num = '';
    // Downloads and compile overlap: once the bytes are in, name what is still running.
    if (k === 'dl' && S.dl.got) num = `${MB(S.dl.got)} / ${MB(S.dl.total)} MB`;
    if (k === 'data') {
      if (S.snap) { label = 'Restoring your menu'; if (S.snapTotal) num = `${MB(S.snapGot)} / ${MB(S.snapTotal)} MB`; }
      else if (S.img.count) num = `${S.img.n} / ${S.img.count} files · ${MB(S.img.got)} MB`;
    }
    if (k === 'start' && S.sub) label = S.sub;
    const total = ST.reduce((a, [kk]) => a + W[kk] * f[kk], 0);
    S.shown = Math.max(S.shown, total);
    barEl.style.setProperty('--p', S.shown.toFixed(3));
    stageEl.textContent = label;
    numEl.textContent = num || Math.floor(S.shown * 100) + '%';
    const el = (performance.now() - t0) / 1000;
    boot.dataset.stage = k;
    hintEl.textContent = el > 25 && k === 'start' ? 'Starting the engine, this part has no counter. Still working.'
      : el > 8 && k === 'dl' ? 'First visit downloads the engine once; later visits start from your browser.'
      : `${Math.floor(el)} s`;
  }
  function hideBoot() {
    if (bootGone) return;
    bootGone = true; clearInterval(timer);
    boot.classList.add('off');
    setTimeout(() => { boot.style.display = 'none'; }, 350);       // after the fade; display:none also ends any pointer capture
  }

  // Level card
  let lvlT = 0, lvlTick = 0, lvlSince = 0, lvlWas = '';
  const NAME = id => id ? id.replace(/^\d+_/, '').replace(/_[BC]$/, '').replace(/_/g, ' ').replace(/\bMaxs\b/, "Max's") : '';
  const guestLevel = () => { try { return window.MPFF?.read?.()?.level || ''; } catch { return ''; } };
  function lvlShow(name) {
    lvl.querySelector('b').textContent = name ? NAME(name) : 'One moment';
    lvl.querySelector('span').textContent = `${Math.floor((performance.now() - lvlSince) / 1000)} s`;
  }
  function lvlStart() {
    lvlSince = performance.now();
    lvlWas = new URLSearchParams(location.search).get('level') || guestLevel();
    lvlShow(lvlWas);
    lvl.classList.add('on');
    clearInterval(lvlTick); clearTimeout(lvlT);
    lvlTick = setInterval(() => { const g = guestLevel(); lvlShow(g && g !== lvlWas ? g : lvlWas); }, 500);
    lvlT = setTimeout(lvlEnd, 120000);                              // failsafe: never stays over gameplay
  }
  function lvlEnd() { clearInterval(lvlTick); clearTimeout(lvlT); lvl.classList.remove('on'); }

  window.MPLoad = {
    // The wasm fetch: reads a clone for bytes, returns the response untouched for the streaming compiler.
    wasm(p) {
      p.then(r => {
        if (!r.ok || !r.body) return;
        const enc = r.headers.get('Content-Encoding'), cl = +r.headers.get('Content-Length') || 0, raw = +r.headers.get('X-Raw-Length') || 0;
        S.dl.total = raw || (!enc && cl) || EST_RAW;            // Content-Length counts wire bytes; the body arrives decoded
        const rd = r.clone().body.getReader();
        (async () => {
          for (;;) {
            const { done, value } = await rd.read();
            if (done) break;
            S.dl.got += value.length;
            if (S.dl.got > S.dl.total) S.dl.total = Math.ceil(S.dl.got * 1.02);
          }
          S.dl.done = true;
        })().catch(() => { S.dl.done = true; });
      }).catch(() => {});
      return p;
    },
    imgs(count, bytes) { S.img.count = count; S.img.bytes = bytes; },
    img(n) { S.img.n++; S.img.got += n; },
    snap() { S.snap = true; },
    snapBytes(got, total) { S.snap = true; S.snapGot = got; S.snapTotal = total; paint(); },   // CDN menu snapshot download (web/index.html cdnSnap)
    dataDone() { S.data = true; },
    onLine(s) {
      if (/^\[boot\] wasm instantiated/.test(s)) { S.compiled = true; S.instAt = performance.now(); }
      else if (/^files: game probes /.test(s)) { S.sub = 'Loading scripts & shaders'; }
      else if (/^files: virtual data\/menu\/menu\.txt ready/.test(s)) { S.sub = 'Preparing main menu'; }
      else if (/^snap: (menu active|first restored frame)|^settings: menu mode|^RN_JUMP: menu active/.test(s)) { S.first = true; paint(); hideBoot(); }
      else if (/^\[gpu\] first frame on screen/.test(s)) {
        if (wantMovies || S.snap) { S.first = true; paint(); hideBoot(); }
        else { S.sub = S.sub || 'Initializing game engine'; setTimeout(() => { if (!bootGone) { S.first = true; paint(); hideBoot(); } }, 25000); }
      }
      else if (/^level load: start/.test(s)) { S.first = true; paint(); hideBoot(); lvlStart(); }
      else if (/^level load: done/.test(s)) lvlEnd();
      else if (window.gateStop?.test(s)) { hideBoot(); lvlEnd(); }   // an error shows through, never under the panel
    },
  };
  timer = setInterval(paint, 100);
  paint();
})();
