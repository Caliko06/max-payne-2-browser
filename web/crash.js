// Crash and session telemetry beacons (port of Max Payne 1 web/crash.js + web/telemetry.js, trimmed).
// Sends with navigator.sendBeacon: POST <base>/crash (mp2-crash-1: JS errors, unhandled rejections, wasm aborts, the game's
// STOP lines) and POST <base>/telemetry (mp2-telemetry-1 every 10 s: level, frame-time p50/p95/max, fps).
// Endpoint: window.MP_CRASH_URL or ?crashurl=<base> (no public worker is deployed yet);
// otherwise the page's own origin, but only on loopback, where web/serve.py appends to build/crash.ndjson and
// build/telemetry.ndjson. ?crash=0 sends nothing. No address, no account, no saves, no paths (scrub() below).
'use strict';
window.MPCrash = (() => {
  const Q = new URLSearchParams(location.search);
  const loop = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  const base = (window.MP_CRASH_URL || Q.get('crashurl') || (loop ? '' : null));
  const on = Q.get('crash') !== '0' && base !== null;
  const sid = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random() * 1e9 | 0}`;
  const T0 = performance.now(), log = [];
  const sent = new Set();   // at most 5 distinct stops per page load
  const stopRe = globalThis.gateStop;   // web/gate_lines.js, the same regex web/gate.mjs fails runs on
  const cut = (s, n = 300) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '...' : s; };
  const scrub = s => String(s ?? '').replace(/(?:file:\/\/)?\/(?:Users|home)\/[^\s)'"]*/g, '<path>').replace(/[A-Za-z]:\\[^\s)'"]*/g, '<path>')
    .replace(/https?:\/\/[^\s)'"]*/g, u => { try { return new URL(u).pathname; } catch { return '<url>'; } });
  const ms = () => Math.round(performance.now() - T0);
  const u = navigator.userAgent;
  const common = () => ({ sid, t: Date.now(), tr: ms(), v: window.RN_V || '', device: window.MP_DEVICE || '', ua: cut(u, 200),
    screen: `${innerWidth}x${innerHeight}`, cores: navigator.hardwareConcurrency || 0, mem: navigator.deviceMemory || 0 });

  function post(route, obj) {
    if (!on) return false;
    const body = JSON.stringify(obj);
    try { return !!navigator.sendBeacon(base + route, new Blob([body], { type: 'application/json' })); } catch { return false; }
  }
  function crash(stop, extra = {}) {
    stop = scrub(stop);
    if (/ExitProcess\(0\)(\s|$)/.test(stop) || sent.size >= 5 || sent.has(stop.slice(0, 120))) return;
    sent.add(stop.slice(0, 120));
    post('/crash', { format: 'mp2-crash-1', stop: cut(stop, 600), kind: extra.kind || 'stop', file: cut((extra.file || '').split(/[\\/]/).pop(), 80),
      line: extra.line || 0, level: level(), tail: log.slice(-40).map(l => cut(scrub(l))), ...common() });
  }
  const level = () => { try { const s = window.MPFF?.read?.(); return s?.level || ''; } catch { return ''; } };

  addEventListener('error', e => { if (e.target && e.target !== window) return; crash(`JS error: ${e.message}`, { kind: 'error', file: e.filename, line: e.lineno }); });
  addEventListener('unhandledrejection', e => crash(`JS rejection: ${e.reason?.stack || e.reason}`, { kind: 'rejection' }));

  // The page's own log (#log, web/index.html line()): the game's STOP/abort lines and the tail around them.
  const watch = () => {
    const el = document.getElementById('log');
    if (!el) return setTimeout(watch, 200);
    new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) {
      const s = n.textContent || ''; log.push(s); if (log.length > 80) log.shift();
      if (!/^(JS error|JS rejection|Uncaught)/.test(s) && (n.className === 'stop' || stopRe.test(s))) crash(s, { kind: /Aborted\(|RuntimeError/.test(s) ? 'abort' : 'stop' });
    } }).observe(el, { childList: true });
  };
  watch();

  // Frame-time telemetry: rAF deltas, one beacon per 10 s window and one when the tab goes hidden.
  let last = 0, dts = [];
  const flush = () => {
    if (dts.length < 5) return;
    const a = dts.slice().sort((x, y) => x - y), q = p => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))] * 10) / 10;
    const sum = a.reduce((x, y) => x + y, 0);
    post('/telemetry', { format: 'mp2-telemetry-1', level: level(), frames: a.length, fps: Math.round(a.length / sum * 10000) / 10,
      p50: q(.5), p95: q(.95), max: q(1), over50ms: a.filter(d => d > 50).length, ...common() });
    dts = [];
  };
  const tick = t => { if (last && !document.hidden) dts.push(t - last); last = t; requestAnimationFrame(tick); };
  if (on) { requestAnimationFrame(tick); setInterval(flush, 10000); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else last = 0; });
  addEventListener('pagehide', flush);

  return { sid, on, crash, flush };
})();
