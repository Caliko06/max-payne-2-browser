// Load-time cap for the MP2 web build: one navigation, every request the page and its workers make with its times, the
// console timeline, and the milestones the owner feels (navigation -> first presented frame, -> the game's menu, and with
// ?level= -> that level's first frame). Cold (fresh profile, cache cleared) or warm (same profile, RN_PROFILE= keeps it).
// Usage:
//   node web/loadtime.mjs <url> [tag]              cold run; rows -> build/logs/load_<tag>.json, shot build/shots/load_<tag>.png
//   RN_PROFILE=<dir> node web/loadtime.mjs <url> <tag>    same profile: a second run is the warm one (no cache clear)
//   RN_CHROME_ARGS='--host-resolver-rules=MAP maxpayne2.cc 172.67.218.51' extra Chrome flags (e.g. live site past a stale DNS cache)
//   RN_SECS=n (60) budget, RN_NOCLEAR=1 keeps the cold cache, RN_UNTIL=2 stops at the level's first frame, RN_KEYS="Enter:2000"
// headless Chrome only (AGENTS.md), never the Chrome app. Playwright from this repo's node_modules.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

let url = process.argv[2] || 'http://127.0.0.1:5298/';
const tag = process.argv[3] || 'menu_cold';
const SECS = Number(process.env.RN_SECS || 60);
// RN_THROTTLE=<Mbit/s>,<ms> (e.g. 20,40; MP1's bench_online.mjs standard): the page is pointed at an in-process proxy that shares
// one down-link slot across every request (page and workers alike: CDP emulateNetworkConditions is per target and misses
// the workers where the game fetches its data) and adds the latency to each response. It also logs bytes per request.
// RN_TSV=<scenario> appends "scenario, run, seconds, MB" to census/netload.tsv (seconds = RN_UNTIL milestone or end).
const NET = { rows: [], bytes: 0 };
let proxySrv = null;
if (process.env.RN_THROTTLE) {
  const http = await import('node:http');
  const [mbit, lat] = process.env.RN_THROTTLE.split(',').map(Number);
  const RATE = mbit * 1e6 / 8, origin = new URL(url);
  const agent = new http.Agent({ keepAlive: true });
  let nextSlot = 0;
  proxySrv = http.createServer((q, s2) => {
    if (q.method !== 'GET' && q.method !== 'HEAD') { // POST beacons: answer, no shaping
      const u = http.request({ host: origin.hostname, port: origin.port, path: q.url, method: q.method, headers: q.headers }, r => { s2.writeHead(r.statusCode, r.headers); r.pipe(s2); });
      u.on('error', () => { s2.writeHead(502); s2.end(); }); q.pipe(u); return;
    }
    const t0r = Date.now();
    const u = http.request({ host: origin.hostname, port: origin.port, path: q.url, method: q.method, headers: { ...q.headers }, agent }, r => {
      setTimeout(() => {
        s2.writeHead(r.statusCode, { ...r.headers });
        const qu = []; let busy = false, ended = false, rb = 0;
        const row = { path: decodeURIComponent(q.url.split('?')[0]), range: q.headers.range || '', st: r.statusCode, enc: r.headers['content-encoding'] || '', t: (t0r - T0P) / 1000, b: 0, end: 0 };
        NET.rows.push(row);
        const pump = () => {
          if (busy) return;
          const it = qu.shift();
          if (!it) { if (ended) { s2.end(); row.end = (Date.now() - T0P) / 1000; } return; }
          busy = true;
          setTimeout(() => { s2.write(it.c); row.b += it.c.length; NET.bytes += it.c.length; busy = false; pump(); }, Math.max(0, it.at - Date.now()));
        };
        r.on('data', c => { nextSlot = Math.max(Date.now(), nextSlot) + c.length / RATE * 1000; qu.push({ c, at: Math.ceil(nextSlot) }); pump(); });
        r.on('end', () => { ended = true; pump(); });
      }, lat);
    });
    u.on('error', () => { s2.writeHead(502); s2.end(); });
    u.end();
  });
  await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
  const o = new URL(url); o.hostname = '127.0.0.1'; o.port = proxySrv.address().port; url = o.href;
}
let T0P = Date.now();

const KEEP = process.env.RN_PROFILE;
const profile = KEEP || `build/chrome-load-${process.pid}`;
mkdirSync('build/logs', { recursive: true }); mkdirSync('build/shots', { recursive: true });
if (!KEEP) rmSync(profile, { recursive: true, force: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', ...(process.env.RN_CHROME_ARGS || '').split(/\s+(?=--)/).filter(Boolean)],
  viewport: { width: 1100, height: 980 },
});

// Every request of the page and of each worker it starts (PROXY_TO_PTHREAD: main() runs in a worker; so do guest threads
// and the prefetch helpers). Rows: path, Range, status, fromCache, start/ttfb/end and encoded bytes.
const req = new Map();
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
const lines = [], marks = {};
let stopped = null;
const shotPlan = [];
const page = ctx.pages()[0] || await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Network.enable');
await cdp.send('Runtime.enable');
// No waitForDebuggerOnStart: a paused worker target never runs (the game's main() lives in one).
await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }).catch(() => {});
await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => {});
if (!KEEP && !process.env.RN_NOCLEAR) await cdp.send('Network.clearBrowserCache');

cdp.on('Network.requestWillBeSent', e => {
  const r = e.request;
  let p = r.url; try { p = new URL(r.url).pathname; } catch (err) {}
  req.set(e.requestId, { path: p, range: r.headers.Range || r.headers.range, who: e.frameId ? 'page' : 'worker',
    start: now(), bytes: 0, method: r.method });
});
cdp.on('Network.responseReceived', e => {
  const r = req.get(e.requestId); if (!r) return;
  r.status = e.response.status; r.ttfb = now();
  r.fromCache = !!(e.response.fromDiskCache || e.response.fromPrefetchCache || e.response.fromMemoryCache);
  r.enc = e.response.encodedDataLength;
});
cdp.on('Network.loadingFinished', e => { const r = req.get(e.requestId); if (r) { r.end = now(); r.bytes = e.encodedDataLength; } });
cdp.on('Network.loadingFailed', e => { const r = req.get(e.requestId); if (r) { r.error = e.errorText; r.end = now(); } });

const MILESTONES = [
  ['wasm', /\[boot\] wasm instantiated in ([\d.]+) ms/],
  ['imgs', /\[boot\] (\d+) guest images, ([\d.]+) MB/],
  ['ready', /\[boot\] module ready/],
  ['present1', /^d3d8 Present 1: /],
  ['firstframe', /\[gpu\] first frame on screen/],
  ['binkopen', /bink: BinkOpen/],
  ['binkclose', /bink: BinkClose/],
  ['levelprobe', /files: game probes .*\.ldb/],
  ['leveldone', /level load: done/],
  ['menu', /landmark 004028a0 call 1\b/],
  ['levelgo', /landmark 00403f70 call 1\b/],
  ['cam', /cam: frame \d+ .*eye \(([-\d.]+) ([-\d.]+) ([-\d.]+)\)/],
];
let lastCam = null;
page.on('console', m => {
  const s = m.text();
  lines.push(`${now().toFixed(2)} ${s}`);
  for (const [k, re] of MILESTONES) {
    if (marks[k]) continue;
    const mm = re.exec(s);
    if (!mm) continue;
    if (k === 'cam') { lastCam = { t: now(), eye: [+mm[1], +mm[2], +mm[3]], s }; continue; }
    marks[k] = now(); marks[k + '_line'] = s.slice(0, 160);
  }
});
page.on('pageerror', e => lines.push(`${now().toFixed(2)} pageerror: ${e.message}`));

t0 = Date.now(); T0P = t0;
await page.goto(url);
// RN_UNTIL=2: stop once a level's first frame is on screen (a camera away from the origin, the level's own world).
const LEVEL = process.env.RN_UNTIL === '2';
const end = Date.now() + SECS * 1000;
while (Date.now() < end) {
  await page.waitForTimeout(100);
  if (LEVEL && marks.leveldone) { await page.waitForTimeout(1500); break; }
  if (!LEVEL && marks.binkclose && !shotPlan.length) {
    // Shots at RN_SHOTS offsets after the movie closed: which one first shows the menu is the menu's own time.
    shotPlan.push(...(process.env.RN_SHOTS || '6000').split(',').map(Number));
  }
  if (!LEVEL && marks.binkclose && shotPlan.length) {
    await page.waitForTimeout(200);
    if (now() - marks.binkclose >= shotPlan[0]) {
      const at = (now() - marks.binkclose).toFixed(1);
      shotPlan.shift();
      await page.locator('#screen').screenshot({ path: `build/shots/load_${tag}_m${at}.png` }).catch(() => {});
    }
    if (!shotPlan.length) break;
  }
  if (/^STOP/.test(lines[lines.length - 1] || '')) { stopped = lines[lines.length - 1]; break; }
}
for (const k of (process.env.RN_KEYS || '').split(',').filter(Boolean)) {
  const [key, ms = '1500'] = k.split(':');
  await page.keyboard.press(key, { delay: 100 }).catch(() => {});
  await page.waitForTimeout(+ms);
}
const shot = `build/shots/load_${tag}.png`;
await page.locator('#screen').screenshot({ path: shot }).catch(() => {});
const rows = [...req.values()].map(r => ({ ...r, start: +r.start.toFixed(3), ttfb: r.ttfb && +r.ttfb.toFixed(3),
  end: r.end && +r.end.toFixed(3), dur: r.ttfb ? +(r.ttfb - r.start).toFixed(3) : null }));
const sum = (a, f) => a.reduce((x, y) => x + (f(y) || 0), 0);
const byPath = {};
for (const r of rows) {
  const k = r.path.replace(/\/game-z\/.*/, '/game-z/*').replace(/\/game\/.*/, '/game/*');
  const e = byPath[k] || (byPath[k] = { n: 0, bytes: 0, wait: 0, cache: 0 });
  e.n++; e.bytes += r.bytes || 0; e.wait += r.dur || 0; e.cache += r.fromCache ? 1 : 0;
}
const bytesAt = t => NET.rows.reduce((a, r) => a + (r.b && r.end ? (r.t >= t ? 0 : r.b) : 0), 0);   // finished requests started before t
const netMarks = Object.fromEntries(Object.entries(marks).filter(([k]) => !k.endsWith('_line')).map(([k, v]) => [k, { s: +v.toFixed(2), MB: +(bytesAt(v) / 1048576).toFixed(1) }]));
const out = {
  net: process.env.RN_THROTTLE ? { limit: process.env.RN_THROTTLE, bytes: NET.bytes, marks: netMarks, rows: NET.rows } : undefined,
  url, tag, load1: +require('node:os').loadavg()[0].toFixed(2), t_end: now(), stopped, marks, shot,
  totals: { requests: rows.length, bytes: sum(rows, r => r.bytes), wait: +sum(rows, r => r.dur).toFixed(3),
    cached: rows.filter(r => r.fromCache).length },
  groups: Object.fromEntries(Object.entries(byPath).sort((a, b) => b[1].wait - a[1].wait)),
  rows: rows.sort((a, b) => a.start - b.start),
};
writeFileSync(`build/logs/load_${tag}.json`, JSON.stringify(out, null, 1));
writeFileSync(`build/logs/load_${tag}.log`, lines.join('\n') + '\n');
const f = x => x === undefined ? '  -  ' : x.toFixed(2).padStart(6);
console.log(`${tag}  ${url}  (load ${out.load1})`);
console.log(`  marks: ${Object.entries(marks).filter(([k]) => !k.endsWith('_line')).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  ')}`);
console.log(`  ${rows.length} requests, ${(out.totals.bytes / 1048576).toFixed(1)} MB, ${out.totals.wait.toFixed(2)} s of waiting, ${out.totals.cached} from cache`);
for (const [k, g] of Object.entries(out.groups).slice(0, 12))
  console.log(`  ${String(g.n).padStart(5)}x ${k.padEnd(28)} ${(g.bytes / 1048576).toFixed(2).padStart(8)} MB ${g.wait.toFixed(2).padStart(7)} s wait${g.cache ? `  (${g.cache} cached)` : ''}`);
console.log(`  shot ${shot}`);
if (process.env.RN_TSV) {
  const { appendFileSync } = await import('node:fs');
  const m = process.env.RN_MARK || 'menu', sec = marks[m] ?? out.t_end;
  const mb = process.env.RN_THROTTLE ? NET.bytes / 1048576 : out.totals.bytes / 1048576;
  appendFileSync('census/netload.tsv', `${process.env.RN_TSV}\t${process.env.RN_RUN || 1}\t${sec.toFixed(1)}\t${mb.toFixed(0)}\t${m}${marks[m] ? '' : ' (not reached)'}\t${process.env.RN_THROTTLE || 'none'}\n`);
  if (marks.leveldone && marks.menu) {   // menu -> level: the part a player pays on New Game, bytes of requests started after the menu
    const mb2 = NET.rows.filter(r => r.t >= marks.menu).reduce((a, r) => a + r.b, 0) / 1048576;
    appendFileSync('census/netload.tsv', `menu_to_${process.env.RN_TSV}\t${process.env.RN_RUN || 1}\t${(marks.leveldone - marks.menu).toFixed(1)}\t${mb2.toFixed(0)}\tleveldone-menu\t${process.env.RN_THROTTLE || 'none'}\n`);
  }
  if (NET.rows.length) { console.log('  top by bytes:'); for (const r of [...NET.rows].sort((a, b) => b.b - a.b).slice(0, 10)) console.log(`   ${(r.b / 1048576).toFixed(2).padStart(7)} MB ${(r.end - r.t).toFixed(1).padStart(6)} s @${r.t.toFixed(1).padStart(5)} ${r.st} ${r.enc} ${r.range} ${r.path}`); }
}
proxySrv?.close();
await ctx.close();
if (!KEEP) rmSync(profile, { recursive: true, force: true });
