#!/usr/bin/env python3
"""MP2 level packs (port of maxpayne-re tools/level_pack.py): exact sparse extents read during boot or a level load,
concatenated in first-read order into 4 MB brotli segments served by web/serve.py (/packs.tsv, /packs/<id>/<k>.br) and
consumed by host/files.c (pk_start / pk_read).

  python3 tools/level_pack.py boot   build/packs hd <log>... [--game game/mp2] [--q 6]
  python3 tools/level_pack.py build  build/packs hd <level> <log>... [--game game/mp2] [--q 6]
  python3 tools/level_pack.py record build/packs hd <level|all|missing> [--url http://127.0.0.1:5282] [--jobs 2] [--secs 65]

Reads RN_FILELOG=1 console logs ("fread <path> off <off> n <n>"). Uses the system brotli CLI in parallel across CPU cores
(or python brotli if installed). Generated packs under build/packs stay out of git.
"""
import argparse, concurrent.futures, hashlib, os, re, shutil, subprocess, sys, time
from pathlib import Path

SEG = 4 << 20
READ = re.compile(r'fread (\S+?) off (\d+) n (\d+)\b')
LDB_OPEN = re.compile(r'files: game opens .*?([^\\/]+)\.ldb', re.I)
LOAD_DONE = re.compile(r'level load: done|\[play\] control ready')


def disk_path(game, gpath):
    rel = gpath.lstrip('/')
    if rel.startswith('game/'):
        rel = rel[5:]
    return Path(game) / rel


def sizes(game):
    out = {}
    for p in Path(game).rglob('*'):
        if p.is_file():
            rel = str(p.relative_to(game)).replace(os.sep, '/')
            sz = p.stat().st_size
            out['/' + 'game/' + rel] = sz
            out['game/' + rel] = sz
    return out


def parse_boot(log):
    """Reads from process start up to first level load (LDB open or RN_JUMP gm_init)."""
    reads = []
    for line in open(log, errors='replace'):
        if LDB_OPEN.search(line) or 'gm_init(' in line.lower():
            break
        m = READ.search(line)
        if m and '/game/' in m[1] or (m and m[1].startswith('game/')):
            reads.append((m[1], int(m[2]), int(m[3])))
    return reads


def parse_level(log, level):
    """Return (ldb_stem, reads) from opening <ldb> after gm_init(<level>) until control ready / level load done.
    Uses the actual .ldb stem (e.g. 01_Survival -> 01_survival_manor_frontyard) so packs.tsv matches host/win32.c."""
    reads, active, seen_load, stem = [], False, False, None
    lv_low = level.lower()
    saw_gm = False
    for line in open(log, errors='replace'):
        if f'gm_init({lv_low})' in line.lower():
            saw_gm = True
            continue
        ml = LDB_OPEN.search(line)
        if ml:
            cur = ml[1]
            if not active and (saw_gm or cur.lower() == lv_low):
                active = True
                stem = cur
                continue
            elif active and cur.lower() != stem.lower():
                break
        if active:
            if 'level load: done' in line:
                seen_load = True
            if '[play] control ready' in line:
                break
            m = READ.search(line)
            if m and ('/game/' in m[1] or m[1].startswith('game/')):
                reads.append((m[1], int(m[2]), int(m[3])))
    return (stem or level), (reads if (reads and (seen_load or active)) else [])


def extents(reads, size):
    seen, ext = {}, []
    for path, off, n in reads:
        end = min(off + n, size.get(path, off + n))
        if end <= off:
            continue
        iv = seen.setdefault(path, [])
        a = off
        for lo, hi in sorted(iv):
            if hi <= a or lo >= end:
                continue
            if lo > a:
                ext.append([path, a, lo - a])
            a = max(a, hi)
        if a < end:
            ext.append([path, a, end - a])
        iv.append((off, end))
        if len(iv) > 64:
            iv.sort()
            m = [list(iv[0])]
            for lo, hi in iv[1:]:
                if lo <= m[-1][1]:
                    m[-1][1] = max(m[-1][1], hi)
                else:
                    m.append([lo, hi])
            seen[path] = [tuple(x) for x in m]
    out = []
    for e in ext:
        if out and out[-1][0] == e[0] and out[-1][1] + out[-1][2] == e[1]:
            out[-1][2] += e[2]
        else:
            out.append(e)
    return out


def compress_seg(args):
    seg, q = args
    cli = shutil.which('brotli')
    if cli:
        p = subprocess.run([cli, f'-q', str(q), '-w', '24', '-c'], input=seg, capture_output=True, check=True)
        return p.stdout
    import brotli
    return brotli.compress(seg, quality=q, lgwin=24)


def write_pack(out_dir, level, prof, reads, game, q):
    if not reads:
        sys.exit(f'no reads captured for {level}')
    t0 = time.time()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    size = sizes(game)
    ext = extents(reads, size)
    files = list(dict.fromkeys(e[0] for e in ext))
    fh = {p: open(disk_path(game, p), 'rb') for p in files}
    blob = bytearray()
    for p, a, n in ext:
        fh[p].seek(a)
        blob += fh[p].read(n)
    for f in fh.values():
        f.close()
    segs = [bytes(blob[k:k + SEG]) for k in range(0, len(blob), SEG)]
    index = f'seg {len(segs)} {SEG}\n' + ''.join(f'file {p}\n' for p in files) + ''.join(
        f'e {files.index(p)} {a} {n}\n' for p, a, n in ext)
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(len(segs), os.cpu_count() or 4)) as ex:
        comp = list(ex.map(compress_seg, [(s, q) for s in segs]))
    h = hashlib.sha256(index.encode())
    for c in comp:
        h.update(hashlib.sha256(c).digest())
    pid = f'{level}-{prof}-{h.hexdigest()[:16]}'
    d = out / pid
    d.mkdir(exist_ok=True)
    (d / 'index.tsv').write_text(index)
    for k, c in enumerate(comp):
        (d / f'{k}.br').write_bytes(c)
    table = out / 'packs.tsv'
    rows = {tuple(l.split('\t')[:2]): l for l in table.read_text().splitlines() if l} if table.exists() else {}
    rows[(level, prof)] = f'{level}\t{prof}\t{pid}'
    table.write_text(''.join(rows[k] + '\n' for k in sorted(rows)))
    print(f'{level} {prof}: {len(reads)} reads -> {len(ext)} extents, {len(blob)/1e6:.1f} MB raw -> '
          f'{sum(map(len, comp))/1e6:.1f} MB br in {len(segs)} segs ({time.time()-t0:.1f}s) -> {pid}', flush=True)


def all_levels():
    p = Path('census/browser_levels.tsv')
    if not p.exists():
        return []
    seen = []
    for l in p.read_text().splitlines()[1:]:
        lv = l.split('\t', 1)[0].strip()
        if lv and lv not in seen:
            seen.append(lv)
    return seen


def record(out_dir, prof, spec, url, jobs, secs, game, q):
    table = Path(out_dir) / 'packs.tsv'
    have = {l.split('\t')[0].lower() for l in table.read_text().splitlines() if l} if table.exists() else set()
    if spec == 'all':
        todo = all_levels()
    elif spec == 'missing':
        todo = [lv for lv in all_levels() if lv.lower() not in have]
    else:
        todo = [x.strip() for x in spec.split(',') if x.strip()]
    if not todo:
        print('all levels already packed')
        return
    base = url.rstrip('/')

    def rec_one(lv):
        tag = f'packrec_{lv}'
        t0 = time.time()
        r = subprocess.run(['node', 'web/play.mjs', f'{base}/?level={lv}&env=RN_FILELOG=1', str(secs), tag],
                           capture_output=True, text=True, timeout=secs + 90)
        log = Path(f'build/logs/web_play_{tag}.log')
        ok = r.returncode == 0 and log.exists()
        print(f'[rec] {lv}: {"ok" if ok else f"FAIL rc={r.returncode}"} ({time.time()-t0:.1f}s)', flush=True)
        return lv, log if ok else None

    done = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, jobs)) as ex:
        for lv, log in ex.map(rec_one, todo):
            if log:
                done.append((lv, log))
    for lv, log in done:
        stem, reads = parse_level(log, lv)
        if reads:
            write_pack(out_dir, stem, prof, reads, game, q)
        else:
            print(f'[skip] {lv}: no reads parsed from {log}', flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('cmd', choices=['boot', 'build', 'record'])
    ap.add_argument('out')
    ap.add_argument('prof', choices=['hd', 'light'])
    ap.add_argument('rest', nargs='+')
    ap.add_argument('--game', default='game/mp2')
    ap.add_argument('--q', type=int, default=6)
    ap.add_argument('--url', default='http://127.0.0.1:5282')
    ap.add_argument('--jobs', type=int, default=2)
    ap.add_argument('--secs', type=int, default=65)
    a = ap.parse_args()
    if a.cmd == 'boot':
        reads = []
        for log in a.rest:
            reads.extend(parse_boot(log))
        write_pack(a.out, 'boot', a.prof, reads, a.game, a.q)
    elif a.cmd == 'record':
        record(a.out, a.prof, ','.join(a.rest), a.url, a.jobs, a.secs, a.game, a.q)
    else:
        level, logs = a.rest[0], a.rest[1:]
        if not logs:
            sys.exit('build requires: <out> <prof> <level> <log>...')
        reads, stem = [], level
        for log in logs:
            s, r = parse_level(log, level)
            if r:
                stem = s
                reads.extend(r)
        write_pack(a.out, stem, a.prof, reads, a.game, a.q)


if __name__ == '__main__':
    main()
