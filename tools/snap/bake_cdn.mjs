// Bake the shared menu snapshots a cold first visit restores instead of booting (web/index.html cdnSnap, docs/snapshot.md).
// For each canonical desktop play size, a fresh headless profile loads <url>/?screen=WxH&cdnsnap=0, boots to the menu and
// lets the page store its own OPFS snapshot; the baker reads that snapshot and its key.json back out of the page and writes
// <outDir>/<sha16>.snap (raw), <sha16>.snap.br (served with Content-Encoding: br) and <outDir>/snaps.json.
// The entry key is the page's own key.json minus its build tag (kept as `v`), so a visitor restores it only on an exact
// match: same build, device, profile, memory, env (screen included), pool and game, from an empty save/ folder that then
// receives the settings files the boot wrote (entry.saves), so the save/ hash matches too.
// Usage: node tools/snap/bake_cdn.mjs <url> [outDir=build/snaps]    SCREENS=1920x1080,1920x1200 to change the set.
// <url> must serve the same page and engine visitors get (its ETag or RN_V is the build tag they will compare).
import { createRequire } from 'node:module';
import { writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliCompressSync, constants as Z } from 'node:zlib';
import { createHash } from 'node:crypto';
import { gateStop } from '../../web/gate.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, outDir = 'build/snaps'] = process.argv.slice(2);
if (!url) { console.error('usage: node tools/snap/bake_cdn.mjs <url> [outDir]'); process.exit(2); }
const screens = (process.env.SCREENS || '1920x1080,1920x1200').split(',');
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';   // SHA-256 of an empty save/ walk
mkdirSync(outDir, { recursive: true });
const entries = [];
for (const scr of screens) {
  const profile = join(outDir, `chrome-bake-${process.pid}-${scr}`);
  rmSync(profile, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: true, executablePath: process.env.CHROME_PATH || undefined,
    args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
      '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
      ...(process.env.RN_CHROME_ARG ? [process.env.RN_CHROME_ARG] : [])],
    viewport: { width: 1100, height: 980 },
  });
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    let stored = false, err = '';
    page.on('console', m => { const s = m.text(); if (/^\[snap\] stored \d/.test(s)) stored = true; if (gateStop.test(s)) err ||= s; });
    page.on('pageerror', e => { err ||= 'pageerror: ' + e.message; });
    const t0 = Date.now();
    await page.goto(`${url.replace(/\/$/, '')}/?screen=${scr}&cdnsnap=0`);
    while (!stored && !err && Date.now() - t0 < 240000) await page.waitForTimeout(200);
    if (!stored) throw new Error(`${scr}: no snapshot stored (${err || 'timeout'})`);
    // Read key.json and the snapshot (gzip when the browser had CompressionStream) back in 8 MB base64 slices.
    const meta = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('snap');
      const key = await (await (await dir.getFileHandle('key.json')).getFile()).text();
      let name = 'menu.snap.gz';
      const h = await dir.getFileHandle(name).catch(() => null) || await dir.getFileHandle(name = 'menu.snap');
      window.__bake = await h.getFile();
      // The boot writes the game's own settings into save/: a visitor gets the same files before restoring (cdnSnap).
      const saves = [], walk = async (d, pre) => {
        for await (const [n, x] of d.entries()) {
          if (n.endsWith('.mp-tmp')) continue;
          if (x.kind === 'directory') { saves.push([pre + n, null]); await walk(x, pre + n + '/'); }
          else { const u8 = new Uint8Array(await (await x.getFile()).arrayBuffer()); let b = ''; for (const c of u8) b += String.fromCharCode(c); saves.push([pre + n, btoa(b)]); }
        }
      };
      await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('save'), '');
      return { key, name, size: window.__bake.size, saves };
    });
    const parts = [];
    for (let off = 0; off < meta.size; off += 8 << 20) {
      const b64 = await page.evaluate(async ([a, b]) => {
        const u8 = new Uint8Array(await window.__bake.slice(a, b).arrayBuffer());
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      }, [off, Math.min(meta.size, off + (8 << 20))]);
      parts.push(Buffer.from(b64, 'base64'));
    }
    const disk = Buffer.concat(parts), raw = meta.name.endsWith('.gz') ? gunzipSync(disk) : disk;
    const key = JSON.parse(meta.key), v = key.build;
    delete key.build;
    if (key.saves === EMPTY && meta.saves.length) throw new Error(`${scr}: save/ files but an empty-folder key`);
    const sha = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    writeFileSync(join(outDir, sha + '.snap'), raw);
    const br = brotliCompressSync(raw, { params: { [Z.BROTLI_PARAM_QUALITY]: 9, [Z.BROTLI_PARAM_LGWIN]: 24, [Z.BROTLI_PARAM_SIZE_HINT]: raw.length } });
    writeFileSync(join(outDir, sha + '.snap.br'), br);
    entries.push({ v, screen: scr, url: `/snap/${sha}.snap`, bytes: raw.length, br: br.length, key, saves: meta.saves });
    console.log(`${scr}: save/ ${meta.saves.map(([n, b]) => n + (b == null ? '/' : ' ' + Math.floor(b.length * 3 / 4))).join(', ')}; ${raw.length} B raw, ${br.length} B br -> /snap/${sha}.snap (build ${v}, booted+stored in ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } finally {
    await ctx.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
// Keep other builds' entries out: a snaps.json lists only what this build's visitors can restore.
const old = existsSync(join(outDir, 'snaps.json')) ? JSON.parse(readFileSync(join(outDir, 'snaps.json'), 'utf8')).snaps || [] : [];
const v = entries[0]?.v;
const snaps = [...old.filter(e => e.v === v && !entries.some(n => n.screen === e.screen)), ...entries];
writeFileSync(join(outDir, 'snaps.json'), JSON.stringify({ snaps }, null, 1) + '\n');
console.log(`snaps.json: ${snaps.length} entries for build ${v}`);
