// Real-play ledger: every session a person plays becomes evidence per chapter, with no bot in the loop.
// A chapter counts as finished by real play when the guest's own level ([MP_GameMode+0x160]+0x54, web/ffwd.js read) goes
// from it to the next story chapter (MPFF.ORDER) with no injection in between: no rnCheat/rnScript/rnLevel call, no
// milestone jump (MPFF.run), no ?cheats/?level start in the segment. Reloads (death, F9, menu Load) and stop lines are
// counted per chapter. The ledger lives in localStorage ('mp2.ledger') across reloads and, where the server takes it
// (web/serve.py POST /progress), each event is appended to build/logs/progress.ndjson; tools/progress_table.py tabulates.
'use strict';
(() => {
  // Pure part, also run by node (tools/progress_table.py's self-test feeds it a state sequence).
  function makeLedger(order, sink) {
    const seg = { level: '', clean: true, taints: [], reloads: 0, stops: 0, t0: 0 };
    const done = [];
    const start = (level, t, clean, why) => Object.assign(seg, { level, clean, taints: clean ? [] : [why], reloads: 0, stops: 0, t0: t });
    return {
      seg, done,
      taint(why) { if (seg.clean) sink({ ev: 'taint', level: seg.level, why }); seg.clean = false; seg.taints.push(why); },
      stop(text) { seg.stops++; sink({ ev: 'stop', level: seg.level, text: String(text).slice(0, 200) }); },
      // A finished level load ("level load: done") of `level` at time t (ms).
      loaded(level, t, startClean, why) {
        if (!level) return;
        if (level === seg.level) { seg.reloads++; sink({ ev: 'reload', level, n: seg.reloads }); return; }
        const i = order.indexOf(seg.level), natural = i >= 0 && order[i + 1] === level;
        if (seg.level) {
          const row = { ev: natural && seg.clean ? 'chapter_real' : 'chapter_left', level: seg.level, next: level,
            secs: Math.round((t - seg.t0) / 1000), reloads: seg.reloads, stops: seg.stops, taints: seg.taints.slice(0, 5) };
          if (row.ev === 'chapter_real') done.push(row);
          sink(row);
        }
        start(level, t, natural ? true : startClean, natural ? '' : why);
        sink({ ev: 'enter', level, how: natural ? 'story' : (startClean ? 'menu/save' : why) });
      },
    };
  }
  if (typeof window === 'undefined') { module.exports = { makeLedger }; return; }

  const q = new URLSearchParams(location.search);
  const session = Math.random().toString(36).slice(2, 10);
  const KEY = 'mp2.ledger';
  const store = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || { real: [] }; } catch { return { real: [] }; } })();
  const sink = row => {
    row = { t: new Date().toISOString(), session, device: window.MP_DEVICE, ...row };
    if (row.ev === 'chapter_real') { store.real.push(row); try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {} }
    fetch('/progress', { method: 'POST', body: JSON.stringify(row) + '\n', keepalive: true }).catch(() => {});
  };
  // One ledger once MPFF.ORDER is known; injections seen before that taint its first segment.
  let ledger = null; const early = [];
  const taint = why => (ledger ? ledger.taint(why) : early.push(why));
  const startWhy = q.get('cheats') ? 'start ?cheats' : q.get('level') ? 'start ?level' : '';
  const wrap = (obj, name, why) => {     // every injection path the page offers (web/cheats.js, web/ffwd.js)
    const f = obj?.[name];
    if (typeof f !== 'function' || f.__ledger) return;
    obj[name] = Object.assign(function (...a) { taint(`${why}${a.length ? ' ' + String(a[0]).slice(0, 40) : ''}`); return f.apply(this, a); }, { __ledger: true });
  };
  const poll = () => {
    wrap(window, 'rnCheat', 'rnCheat'); wrap(window, 'rnScript', 'rnScript'); wrap(window, 'rnLevel', 'rnLevel');
    wrap(window.MPFF, 'run', 'milestone');
    if (!ledger && window.MPFF?.ORDER) ledger = makeLedger(window.MPFF.ORDER, sink);
    return ledger;
  };
  // The page's own log (#log, web/index.html line()): level loads and stop lines.
  const watch = () => {
    const log = document.getElementById('log');
    if (!log) return setTimeout(watch, 200);
    new MutationObserver(muts => {
      for (const m of muts) for (const n of m.addedNodes) {
        const s = n.textContent || '', lg = poll();
        if (!lg) continue;
        if (n.className === 'stop') lg.stop(s);
        else if (s.startsWith('level load: done')) {   // the level name is in guest RAM once the game mode holds it (MPFF.read
          const t = performance.now();                  // needs MPFF.start, which can come after the first load): retry 20 s
          const tryRead = k => {
            let st = null; try { st = window.MPFF?.read?.(); } catch {}
            if (st && st.mode === 'game' && st.level) {
              lg.loaded(st.level, t, !startWhy && !early.length, startWhy || early[0] || 'start');
              for (const w of early.splice(0)) lg.taint(w);
            } else if (k < 80) setTimeout(() => tryRead(k + 1), 250);
          };
          tryRead(0);
        }
      }
    }).observe(log, { childList: true });
  };
  setInterval(poll, 1000);
  watch();
  window.MPLedger = { real: () => store.real.slice(), segment: () => ({ ...(poll()?.seg || {}) }) };
})();
