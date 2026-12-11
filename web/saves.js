// The save folder (My Documents: "Max Payne 2 Savegames", registry.tsv with the menu settings, the key map) in this browser's
// private storage (OPFS save/), so saves and settings survive a reload. The save half of MP1's web/opfs.js (maxpayne-re):
// at boot the page walks OPFS save/ into RN_FILES (a blob: URL of {game, save}) for host/files.c, which reads the saves from
// those blob: URLs; host/files.c save_send hands each write to MPSaves.save, and the worker half of this file writes it with
// a sync access handle, one at a time, through a .mp-tmp file and a rename. ?saves=server keeps web/serve.py's build/web_save.
'use strict';
if (typeof window === 'undefined') {
  // ---- worker: every write to OPFS save/, in order ---------------------------------------------------------------------
  const dirOf = async (d, parts, create) => { for (const p of parts) d = await d.getDirectoryHandle(p, { create }); return d; };
  const split = rel => {
    const parts = String(rel || '').split('/').filter(Boolean);
    if (!parts.length || parts.some(p => p === '.' || p === '..')) throw new Error('invalid save path: ' + rel);
    return parts;
  };
  const writeSyncAll = (h, bytes, at) => {
    for (let off = 0; off < bytes.byteLength;) {
      const wrote = h.write(bytes.subarray(off), { at: at + off });
      if (wrote <= 0) throw new Error(`short OPFS write: ${off}/${bytes.byteLength}`);
      off += wrote;
    }
    return at + bytes.byteLength;
  };
  const writeChecked = async (dir, name, bytes) => {
    const h = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    try {
      h.truncate(0);
      writeSyncAll(h, bytes, 0);
      h.flush();
    } finally { h.close(); }
  };
  const writeFile = async (dir, name, bytes) => {     // a reload mid-write leaves the old file whole
    const tmp = name + '.mp-tmp';
    try { await writeChecked(dir, tmp, bytes); } catch (e) { await dir.removeEntry(tmp).catch(() => {}); throw e; }
    const th = await dir.getFileHandle(tmp);
    if (typeof th.move === 'function') { try { await th.move(name); return; } catch {} }
    await writeChecked(dir, name, bytes);
    await dir.removeEntry(tmp).catch(() => {});
  };
  let snap = null;
  const abortSnap = async () => {
    if (!snap) return;
    const s = snap;
    snap = null;
    if (s.writer) { try { await s.writer.abort(); } catch {} }
    if (s.pump) { try { await s.pump; } catch {} }
    try { s.h.close(); } catch {}
    await s.dir.removeEntry(s.tmp).catch(() => {});
  };
  let q = Promise.resolve();
  onmessage = ({ data: m }) => { q = q.then(() => run(m)).catch(e => postMessage({ id: m.id, error: String(e?.message || e) })); };
  async function run(m) {
    if (m.op === 'snap_begin') {
      await abortSnap();
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('snap', { create: true });
      await dir.removeEntry('key.json').catch(e => { if (e.name !== 'NotFoundError') throw e; });
      let cs = null;
      if (typeof CompressionStream === 'function') {
        try { cs = new CompressionStream('gzip'); } catch { cs = null; }
      }
      const useGz = !!cs;
      const finalName = useGz ? 'menu.snap.gz' : 'menu.snap';
      const tmp = finalName + '.mp-tmp';
      const h = await (await dir.getFileHandle(tmp, { create: true })).createSyncAccessHandle();
      try { h.truncate(0); } catch (e) { try { h.close(); } catch {} await dir.removeEntry(tmp).catch(() => {}); throw e; }
      const s = { dir, h, tmp, finalName, useGz, writer: null, pump: null, written: 0, rawBytes: 0, err: null, pumpErr: null };
      if (useGz) {
        const ts = new TransformStream();
        const reader = ts.readable.pipeThrough(cs).getReader();
        s.writer = ts.writable.getWriter();
        s.pump = (async () => {
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value && value.byteLength) s.written = writeSyncAll(s.h, value, s.written);
            }
          } catch (e) {
            s.pumpErr = e;
            throw e;
          } finally {
            try { reader.releaseLock(); } catch {}
          }
        })();
        s.pump.catch(() => {});
      }
      snap = s;
      postMessage({ id: m.id, done: true, res: { gz: useGz } });
      return;
    }
    if (m.op === 'snap_chunk') {
      if (!snap) throw new Error('snap_chunk without snap_begin');
      if (snap.err || snap.pumpErr) throw snap.err || snap.pumpErr;
      const bytes = new Uint8Array(m.data);
      snap.rawBytes += bytes.byteLength;
      if (bytes.byteLength) {
        try {
          if (snap.useGz) await snap.writer.write(bytes);
          else snap.written = writeSyncAll(snap.h, bytes, snap.written);
        } catch (e) {
          snap.err = e;
          throw e;
        }
      }
      postMessage({ id: m.id, done: true });
      return;
    }
    if (m.op === 'snap_end') {
      if (!m.ok) {
        await abortSnap();
        postMessage({ id: m.id, done: true, aborted: true });
        return;
      }
      if (!snap) throw new Error('snap_end without snap_begin');
      const s = snap;
      snap = null;
      if (s.err || s.pumpErr) {
        if (s.writer) { try { await s.writer.abort(); } catch {} }
        if (s.pump) { try { await s.pump; } catch {} }
        try { s.h.close(); } catch {}
        await s.dir.removeEntry(s.tmp).catch(() => {});
        throw s.err || s.pumpErr;
      }
      let closed = false;
      try {
        if (s.useGz) {
          await s.writer.close();
          await s.pump;
        }
        s.h.flush();
        s.h.close();
        closed = true;
      } catch (e) {
        if (!closed) { try { s.h.close(); } catch {} }
        await s.dir.removeEntry(s.tmp).catch(() => {});
        throw e;
      }
      const th = await s.dir.getFileHandle(s.tmp);
      let moved = false;
      if (typeof th.move === 'function') { try { await th.move(s.finalName); moved = true; } catch {} }
      if (!moved) {
        const src = await th.createSyncAccessHandle();
        let dst = null;
        try {
          dst = await (await s.dir.getFileHandle(s.finalName, { create: true })).createSyncAccessHandle();
          dst.truncate(0);
          const size = src.getSize();
          const buf = new Uint8Array(Math.min(Math.max(size, 1), 4 << 20));
          for (let off = 0; off < size;) {
            const n = src.read(buf.subarray(0, Math.min(buf.byteLength, size - off)), { at: off });
            if (n <= 0) throw new Error(`short OPFS copy: ${off}/${size}`);
            writeSyncAll(dst, buf.subarray(0, n), off);
            off += n;
          }
          dst.flush();
        } finally {
          try { src.close(); } catch {}
          if (dst) { try { dst.close(); } catch {} }
        }
        await s.dir.removeEntry(s.tmp).catch(() => {});
      }
      const other = s.useGz ? 'menu.snap' : 'menu.snap.gz';
      await s.dir.removeEntry(other).catch(e => { if (e.name !== 'NotFoundError') throw e; });
      postMessage({ id: m.id, done: true, bytes: s.written, rawBytes: s.rawBytes, gz: s.useGz });
      return;
    }
    if (m.op === 'snap_put_key') {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('snap', { create: true });
      await writeFile(dir, 'key.json', new TextEncoder().encode(String(m.text ?? '')));
      postMessage({ id: m.id, done: true });
      return;
    }
    if (m.op === 'snap_del_key') {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('snap', { create: true });
      await dir.removeEntry('key.json').catch(e => { if (e.name !== 'NotFoundError') throw e; });
      postMessage({ id: m.id, done: true });
      return;
    }
    const save = await (await navigator.storage.getDirectory()).getDirectoryHandle('save', { create: true }), p = split(m.rel);
    if (m.op === 'mkdir') await dirOf(save, p, true);
    else if (m.op === 'put') await writeFile(await dirOf(save, p.slice(0, -1), true), p[p.length - 1], new Uint8Array(m.data));
    else await (await dirOf(save, p.slice(0, -1), false)).removeEntry(p[p.length - 1], { recursive: true })
      .catch(e => { if (e.name !== 'NotFoundError') throw e; });
    postMessage({ id: m.id, done: true });
  }
} else {
  // ---- page ------------------------------------------------------------------------------------------------------------
  globalThis.MPSaves = (() => {
    let worker, seq = 0, lastOpfsErr = '';
    const waits = new Map();
    const call = m => {
      worker ||= Object.assign(new Worker('saves.js'), {
        onerror: e => { for (const w of waits.values()) w.reject(new Error('saves worker: ' + (e.message || 'error'))); waits.clear(); worker = null; },
        onmessage: ({ data: r }) => { const w = waits.get(r.id); if (!w) return; waits.delete(r.id); r.error ? w.reject(new Error(r.error)) : w.resolve(r.res !== undefined ? r.res : r); },
      });
      const id = ++seq;
      return new Promise((resolve, reject) => {
        waits.set(id, { resolve, reject });
        worker.postMessage({ ...m, id }, m.data ? [m.data] : []);
      });
    };
    const withTimeout = (p, ms = 4000) => {
      let timer = 0;
      return Promise.race([
        p,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('OPFS timeout')), ms); }),
      ]).finally(() => clearTimeout(timer));
    };
    const opfsRoot = async () => {
      lastOpfsErr = '';
      if (!navigator.storage?.getDirectory) { lastOpfsErr = 'OPFS unavailable'; return null; }
      try {
        return await withTimeout((async () => {
          const root = await navigator.storage.getDirectory();
          if (!root) return null;
          await root.getDirectoryHandle('save', { create: true });
          return root;
        })(), 4000);
      } catch (e) {
        lastOpfsErr = String(e?.message || e);
        return null;
      }
    };
    // [path, size, blob URL] of every file under dir (directories [path, -1, '']).
    async function walk(dir, pre, out) {
      for await (const [name, h] of dir.entries()) {
        if (name.endsWith('.mp-tmp')) continue;
        const p = pre + name;
        if (h.kind === 'directory') { out.push([p, -1, '']); await walk(h, p + '/', out); }
        else { const f = await h.getFile(); out.push([p, f.size, URL.createObjectURL(f)]); }
      }
      return out;
    }
    return {
      list: [],
      error: '',
      opfsRoot,
      // RN_FILES for host/files.c: the game folder (web/serve.py's /game-files.json, read
      // by path) and the saves in OPFS. '' when this browser has no OPFS or is in Private Mode
      // (the saves then go to web/serve.py as before).
      async files(game) {
        this.error = '';
        const root = await opfsRoot();
        if (!root) { this.error = lastOpfsErr; return ''; }
        try {
          const save = await withTimeout(root.getDirectoryHandle('save', { create: true }).then(d => walk(d, '', [])), 4000)
            .catch(e => { this.error = String(e?.message || e); return []; });
          if (!game) game = await fetch('/game-files.json').then(r => r.json());
          this.list = save;
          navigator.storage.persist?.().catch(() => {});
          return URL.createObjectURL(new Blob([JSON.stringify({ game, save })], { type: 'application/json' }));
        } catch (e) {
          this.error = String(e?.message || e);
          return '';
        }
      },
      // host/files.c save_send: PUT bytes / PUT a directory / DELETE, of a path under save/.
      save(method, rel, dir, body) {
        const op = method === 'DELETE' ? 'del' : dir ? 'mkdir' : 'put';
        let data;
        if (op === 'put') { data = new ArrayBuffer(body.byteLength); new Uint8Array(data).set(body); }   // off the shared heap
        globalThis.MPSaves.onwrite?.(op, rel, data ? data.byteLength : 0);
        return call({ op, rel, data });
      },
      snapBegin() { return call({ op: 'snap_begin' }); },
      snapChunk(arrayBuffer) {
        const data = arrayBuffer instanceof ArrayBuffer
          ? arrayBuffer
          : arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);
        return call({ op: 'snap_chunk', data });
      },
      snapEnd(ok) { return call({ op: 'snap_end', ok: !!ok }); },
      snapPutKey(text) { return call({ op: 'snap_put_key', text: String(text ?? '') }); },
      snapClearKey() { return call({ op: 'snap_del_key' }); },
      // Every save and setting in this browser, gone (the page reloads empty).
      async clear() {
        const root = await opfsRoot();
        if (root) await root.removeEntry('save', { recursive: true }).catch(() => {});
      },
    };
  })();
}
