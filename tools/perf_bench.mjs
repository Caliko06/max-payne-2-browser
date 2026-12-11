#!/usr/bin/env node
// Performance benchmark & CDP CPU profiler for Max Payne 2 web builds in headless Chrome (Chrome for Testing (`CHROME_PATH`, else Playwright's own)).
// Usage: node tools/perf_bench.mjs <url> [tag=base] [measureSecs=12] [timeoutSecs=240]
// Env:
//   PERF_SKIP_NOVEL=1 (default 1): press Escape/Space/click stop button after level load to enter 3D gameplay
//   PERF_CDP_PROF=1   (default 1): attach CDP Profiler to page + Emscripten worker threads during the measure window
//   PERF_MIN_DRAWS=25 (default 25): draws/frame threshold to recognize 3D scene (falls back to graphic novel if not reached)
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [
  url = 'http://127.0.0.1:5295/?level=03_First_Hospital',
  tag = 'base',
  measureSecsArg = '12',
  timeoutSecsArg = '240',
] = process.argv.slice(2);

const measureSecs = +measureSecsArg;
const timeoutSecs = +timeoutSecsArg;
const skipNovel = process.env.PERF_SKIP_NOVEL !== '0';
const skipCutscene = process.env.PERF_SKIP_CUTSCENE === '1';
const uncapped = process.env.PERF_UNCAPPED === '1';
const doProf = process.env.PERF_CDP_PROF !== '0';
const minDraws3D = +(process.env.PERF_MIN_DRAWS || 25);

mkdirSync('build/perf', { recursive: true });
const profile = `build/perf/chrome-${tag}-${process.pid}`;
rmSync(profile, { recursive: true, force: true });

const loadAvg = () => {
  try { return execSync('uptime', { encoding: 'utf8' }).trim(); } catch { return ''; }
};

const ctx = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
    '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio',
    '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-extensions',
    '--disable-sync', '--disable-component-update', '--disable-background-networking',
  ],
  viewport: { width: 1100, height: 980 },
});

const page = ctx.pages()[0] || await ctx.newPage();

// Intercept index.html to attach our onPacket telemetry collector without modifying web/index.html.
await page.route(u => {
  const p = new URL(u).pathname;
  return p === '/' || p === '/index.html';
}, async route => {
  const resp = await route.fetch();
  let html = await resp.text();
  const hook = `((pk, t, runMs) => { window.__perfPacket && window.__perfPacket(pk, t, runMs); })`;
  if (uncapped) {
    html = html.replace(`window.MP_DEVICE = 'desktop';`, `window.MP_DEVICE = 'desktop'; window.MP_VIDEO = { fps: 0 };`);
  }
  html = html.replace(
    `startGpu(M, canvas, s => line(s, 'dim'), () => line('[gpu] first frame on screen'))`,
    `startGpu(M, canvas, s => line(s, 'dim'), () => line('[gpu] first frame on screen'), ${hook})`
  );
  await route.fulfill({ response: resp, body: html });
});

await page.addInitScript(() => {
  const frames = [];
  let prevH = null, acc = null, lastPresent = 0;
  function readHost(M) {
    if (!M || !M._rn_telem_addr) return null;
    const base = M._rn_telem_addr() >>> 0;
    const F = M.HEAPF64, U = M.HEAPU32;
    const D = base >>> 3, W = (base + 80) >>> 2;
    const vals = [
      F[D], F[D + 1], F[D + 2], F[D + 3], F[D + 4], F[D + 5], F[D + 6], F[D + 7], F[D + 8], F[D + 9],
      U[W], U[W + 1], U[W + 2], U[W + 3], U[W + 4], U[W + 5], U[W + 6], U[W + 7], U[W + 8], U[W + 9],
    ];
    F[D + 5] = 0; F[D + 6] = 0; // clear hold_main_max, hold_other_max
    return vals;
  }
  window.__perfFrames = frames;
  window.__perfPacket = (pk, t, runMs) => {
    const M = window.RN_M;
    const h = readHost(M);
    if (!h) return;
    if (!prevH) { prevH = h; return; }
    const d = i => h[i] - prevH[i];
    acc = acc || {
      t0: t, packets: 0, runMs: 0, draws: 0, passes: 0, clears: 0, upKb: 0, texKb: 0,
      pipes: 0, shaders: 0, targets: 0, gpuWait: 0, vsync: 0, gilMain: 0, gilOther: 0,
      readMs: 0, idleMain: 0, gpuRead: 0, saveMs: 0, holdMain: 0, holdOther: 0,
      reads: 0, readKb: 0, clockCalls: 0, presents: 0,
    };
    acc.packets++;
    acc.runMs += runMs;
    acc.draws += pk.draws;
    acc.passes += pk.passes;
    acc.clears += pk.clears;
    acc.upKb += pk.kb;
    acc.texKb += pk.texKb;
    acc.pipes += pk.pipes;
    acc.shaders += pk.shaders;
    acc.targets += pk.targets;
    acc.gpuWait += d(0);
    acc.gilMain += d(1);
    acc.gilOther += d(2);
    acc.readMs += d(3);
    acc.idleMain += d(4);
    acc.holdMain = Math.max(acc.holdMain, h[5]);
    acc.holdOther = Math.max(acc.holdOther, h[6]);
    acc.vsync += d(7);
    acc.gpuRead += d(8);
    acc.saveMs += d(9);
    acc.presents += d(10);
    acc.reads += d(11);
    acc.readKb += d(12);
    acc.clockCalls += d(16);
    prevH = h;
    if (pk.present) {
      if (lastPresent) {
        acc.t = t;
        acc.dt = t - lastPresent;
        acc.game = Math.max(0, acc.dt - acc.gpuWait - acc.vsync - acc.gilMain - acc.readMs - acc.idleMain - acc.gpuRead - acc.saveMs);
        frames.push(acc);
      }
      lastPresent = t;
      acc = null;
    }
  };
});

// CDP setup for main thread + worker threads profiling (flatten: false + Target.sendMessageToTarget works reliably in Playwright).
const cdp = await ctx.newCDPSession(page);
const workerSessions = new Map(); // sessionId -> { type, url }
const pendingMsgs = new Map();    // msgId -> { resolve, reject }
let nextMsgId = 1;
function sendToWorker(sessionId, method, params = {}) {
  const id = nextMsgId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingMsgs.delete(id); reject(new Error(`timeout ${method}`)); }, 10000);
    pendingMsgs.set(id, {
      resolve: v => { clearTimeout(timer); resolve(v); },
      reject: e => { clearTimeout(timer); reject(e); },
    });
    cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method, params }),
    }).catch(e => { clearTimeout(timer); pendingMsgs.delete(id); reject(e); });
  });
}
if (doProf) {
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    try {
      const m = JSON.parse(message);
      if (m.id && pendingMsgs.has(m.id)) {
        const p = pendingMsgs.get(m.id);
        pendingMsgs.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
        else p.resolve(m.result);
      }
    } catch {}
  });
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker' || targetInfo.type === 'dedicated_worker') {
      workerSessions.set(sessionId, { type: targetInfo.type, url: targetInfo.url });
    }
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
}

const lines = [];
const tStart = Date.now();
let stopSeen = false;
let levelReadSeen = false;
let lastLevelReadAt = 0;
let binkSkipDone = false;
let binkOpenAt = 0;
let lastCamEye = '';
let lastCamLine = '';
const note = s => {
  const ts = ((Date.now() - tStart) / 1000).toFixed(1);
  lines.push(`${ts} ${s}`);
};
page.on('console', m => {
  const s = m.text();
  note(s);
  if (!binkOpenAt && s.includes('bink: BinkOpen')) binkOpenAt = Date.now();
  if (s.includes('files: level read')) { levelReadSeen = true; lastLevelReadAt = Date.now(); }
  if (s.startsWith('cam: frame ')) {
    lastCamLine = s;
    const em = s.match(/eye \(([^)]+)\)/);
    if (em) lastCamEye = em[1];
  }
  if (/^STOP|Aborted\(|RuntimeError/.test(s)) { note('[bench] stop seen'); stopSeen = true; }
});
page.on('pageerror', e => note('pageerror: ' + e.message));
page.on('crash', () => { note('[bench] page crashed'); stopSeen = true; });

const loadBefore = loadAvg();
note(`[bench] url=${url} tag=${tag} load=${loadBefore}`);
await page.goto(url);

const deadline = Date.now() + timeoutSecs * 1000;
let stage = 'boot'; // boot -> loaded -> skipped -> measuring -> done
let skipTries = 0;
let lastSkipAt = 0;
let loadedAt = 0;
let skippedAt = 0;

async function getRecentFrameStats() {
  return page.evaluate(() => {
    const f = window.__perfFrames || [];
    const tail = f.slice(-15);
    const avgDraws = tail.length ? tail.reduce((a, x) => a + x.draws, 0) / tail.length : 0;
    const maxDraws = tail.length ? Math.max(...tail.map(x => x.draws)) : 0;
    return { count: f.length, avgDraws, maxDraws, lastT: f.length ? f[f.length - 1].t : 0 };
  }).catch(() => ({ count: 0, avgDraws: 0, maxDraws: 0, lastT: 0 }));
}

while (!stopSeen && Date.now() < deadline) {
  await page.waitForTimeout(1000);
  const st = await getRecentFrameStats();
  if (stage === 'boot') {
    if (binkOpenAt && !binkSkipDone && Date.now() - binkOpenAt > 1200) {
      binkSkipDone = true;
      await page.locator('#screen').focus().catch(() => {});
      await page.keyboard.press('Escape', { delay: 120 }).catch(() => {});
      note('[bench] skipped startup bink with Escape');
    }
    // Wait until level archive reads happened, stopped for >= 2.5 s, AND graphic novel (or 3D) is actually drawing.
    if (levelReadSeen && Date.now() - lastLevelReadAt > 2500 && st.avgDraws >= 4) {
      stage = 'loaded';
      loadedAt = Date.now();
      note(`[bench] level loaded after ${((loadedAt - tStart) / 1000).toFixed(1)}s frames=${st.count} avgDraws=${st.avgDraws.toFixed(1)} cam="${lastCamEye}"`);
      await page.locator('#screen').screenshot({ path: `build/perf/web_${tag}_loaded.png` }).catch(() => {});
      if (!skipNovel) { stage = 'ready'; break; }
    }
  } else if (stage === 'loaded') {
    const is3D = st.avgDraws >= minDraws3D;
    if (is3D) {
      stage = 'ready';
      note(`[bench] 3D scene entered! avgDraws=${st.avgDraws.toFixed(1)} maxDraws=${st.maxDraws} cam="${lastCamLine}"`);
      break;
    }
    // Wait 4s after graphic novel appears (past 1.0s fade-in), then press Escape to exit graphic novel cleanly into 3D.
    if (Date.now() - loadedAt >= 4000 && Date.now() - lastSkipAt >= 3000 && skipTries < 8) {
      skipTries++;
      lastSkipAt = Date.now();
      await page.locator('#screen').focus().catch(() => {});
      await page.keyboard.press('Escape', { delay: 150 }).catch(() => {});
      note(`[bench] skip try ${skipTries}: Escape (avgDraws=${st.avgDraws.toFixed(1)})`);
      skippedAt = Date.now();
    } else if (skipTries >= 8 && Date.now() - skippedAt > 15000) {
      note(`[bench] did not reach >=${minDraws3D} draws; measuring current scene (avgDraws=${st.avgDraws.toFixed(1)})`);
      stage = 'ready';
      break;
    }
  }
}

// Warm up 2 seconds after entering the target scene, optionally skip intro cutscene into live gameplay, then measure.
if (!stopSeen) {
  await page.waitForTimeout(2000);
  if (skipCutscene) {
    await page.locator('#screen').focus().catch(() => {});
    await page.keyboard.press('Space', { delay: 120 }).catch(() => {});
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape', { delay: 120 }).catch(() => {});
    await page.waitForTimeout(1200);
    await page.keyboard.press('Space', { delay: 120 }).catch(() => {});
    await page.waitForTimeout(2000);
    note('[bench] sent cutscene skip keys');
  }
  const startIdx = await page.evaluate(() => (window.__perfFrames || []).length).catch(() => 0);

  // Start CDP CPU Profiler on page + all workers.
  const activeProfs = [];
  if (doProf) {
    try {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
      activeProfs.push({ name: 'page', sessionId: null });
    } catch (e) { note('[bench] page profiler err: ' + e.message); }
    for (const [sid, info] of workerSessions.entries()) {
      try {
        await sendToWorker(sid, 'Profiler.enable');
        await sendToWorker(sid, 'Profiler.setSamplingInterval', { interval: 500 });
        await sendToWorker(sid, 'Profiler.start');
        activeProfs.push({ name: `worker_${activeProfs.length}`, sessionId: sid, url: info.url });
      } catch (e) { /* worker may have exited */ }
    }
    note(`[bench] profiling ${activeProfs.length} threads for ${measureSecs}s`);
  }

  await page.waitForTimeout(measureSecs * 1000);

  // Stop profilers and summarize top functions.
  const profSummaries = [];
  for (const p of activeProfs) {
    try {
      const res = p.sessionId
        ? await sendToWorker(p.sessionId, 'Profiler.stop')
        : await cdp.send('Profiler.stop');
      const prof = res.profile;
      const outPath = `build/perf/web_${tag}.cpuprofile.${p.name}.json`;
      writeFileSync(outPath, JSON.stringify(prof));
      // Aggregate self hits by functionName.
      const nodes = new Map(prof.nodes.map(n => [n.id, n]));
      const hits = new Map();
      let total = 0;
      for (const n of prof.nodes) {
        if (!n.hitCount) continue;
        total += n.hitCount;
        const cf = n.callFrame;
        const label = `${cf.functionName || '(anon)'} @ ${(cf.url || '').split('/').pop()}:${cf.lineNumber}`;
        hits.set(label, (hits.get(label) || 0) + n.hitCount);
      }
      const top = [...hits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
        .map(([fn, c]) => ({ fn, hits: c, pct: total ? +(100 * c / total).toFixed(1) : 0 }));
      profSummaries.push({ name: p.name, totalHits: total, top });
    } catch (e) {
      profSummaries.push({ name: p.name, err: e.message });
    }
  }

  await page.locator('#screen').screenshot({ path: `build/perf/web_${tag}.png` }).catch(() => {});
  const allFrames = await page.evaluate(() => window.__perfFrames || []).catch(() => []);
  const measured = allFrames.slice(startIdx);
  const loadAfter = loadAvg();

  const pct = (arr, p) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * p))];
  };
  const avg = (arr, k) => arr.length ? arr.reduce((a, x) => a + x[k], 0) / arr.length : 0;
  const dts = measured.map(f => f.dt);
  const spanS = measured.length >= 2 ? (measured[measured.length - 1].t - measured[0].t) / 1000 : 0;
  const fps = spanS > 0 ? (measured.length - 1) / spanS : 0;

  const summary = {
    tag, url, stage, loadBefore, loadAfter,
    cam: lastCamLine,
    frames: measured.length,
    spanS: +spanS.toFixed(2),
    fps: +fps.toFixed(2),
    dt_avg: +avg(measured, 'dt').toFixed(2),
    dt_p50: +pct(dts, 0.50).toFixed(2),
    dt_p95: +pct(dts, 0.95).toFixed(2),
    dt_p99: +pct(dts, 0.99).toFixed(2),
    dt_max: +Math.max(0, ...dts).toFixed(2),
    game_ms: +avg(measured, 'game').toFixed(2),
    gpuWait_ms: +avg(measured, 'gpuWait').toFixed(2),
    vsync_ms: +avg(measured, 'vsync').toFixed(2),
    gilMain_ms: +avg(measured, 'gilMain').toFixed(2),
    gilOther_ms: +avg(measured, 'gilOther').toFixed(2),
    read_ms: +avg(measured, 'readMs').toFixed(2),
    idleMain_ms: +avg(measured, 'idleMain').toFixed(2),
    gpuRead_ms: +avg(measured, 'gpuRead').toFixed(2),
    pageRun_ms: +avg(measured, 'runMs').toFixed(2),
    draws_avg: +avg(measured, 'draws').toFixed(1),
    passes_avg: +avg(measured, 'passes').toFixed(1),
    upKb_avg: +avg(measured, 'upKb').toFixed(1),
    texKb_avg: +avg(measured, 'texKb').toFixed(1),
    pipes_sum: measured.reduce((a, x) => a + x.pipes, 0),
    clockCalls_avg: +avg(measured, 'clockCalls').toFixed(1),
    reads_sum: measured.reduce((a, x) => a + x.reads, 0),
    profSummaries,
  };

  writeFileSync(`build/perf/web_${tag}.summary.json`, JSON.stringify(summary, null, 2));
  writeFileSync(`build/perf/web_${tag}.frames.json`, JSON.stringify(measured));
  writeFileSync(`build/perf/web_${tag}.console.log`, lines.join('\n') + '\n');

  console.log('\n=== WEB PERF SUMMARY ===');
  console.log(JSON.stringify({ ...summary, profSummaries: undefined }, null, 2));
  for (const ps of profSummaries) {
    if (!ps.totalHits || ps.totalHits < 20) continue;
    console.log(`\n--- CPU PROFILE: ${ps.name} (${ps.totalHits} hits) ---`);
    for (const r of ps.top) console.log(`  ${String(r.pct).padStart(5)}% (${String(r.hits).padStart(5)})  ${r.fn}`);
  }
} else {
  writeFileSync(`build/perf/web_${tag}.console.log`, lines.join('\n') + '\n');
  console.log('STOPPED early; see build/perf/web_' + tag + '.console.log');
}

await ctx.close();
rmSync(profile, { recursive: true, force: true });
