#!/usr/bin/env python3
"""Upload a --cdn package (tools/build_public.py --cdn) to a Cloudflare R2 bucket, or print its dry-run blueprint.
Port of maxpayne-re tools/upload_r2.py. Setup in docs/hosting.md. --owner-go and --access-url are accepted for compatibility
and have no effect.

Usage:
  python3 tools/upload_r2.py <bucket> --dry-run [--dist build/public-cdn]
  python3 tools/upload_r2.py <bucket> [--dist build/public-cdn]
  python3 tools/upload_r2.py <bucket> --verify-live https://<domain> [--dist build/public-cdn] [--compare-dist]

Live upload requires only:
  1. Every file in --dist is accounted for in one pass (no orphans, no missing required page files, fresh manifest).
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DAY = 'Cache-Control: public, max-age=86400'
NO = 'Cache-Control: no-cache'
YEAR = 'Cache-Control: public, max-age=31536000, immutable'

PAGE_REQUIRED = (
    'index.html',
    'coi-serviceworker.js',
    'gpu.js',
    'webgpu_gl.js',
    'saves.js',
    'app.webmanifest',
)
PAGE_REQUIRED_HASHED = ('game-files', 'img-files')   # game-files.<h>.json, img-files.<h>.json
VALID_PASSES = {'game', 'movies', 'packs', 'img', 'snap', 'assets', 'page', 'engine', 'index'}


def classify(rel):
    """Return (pass_name, why) for one package-relative path; pass_name None means stays local."""
    name = rel.rsplit('/', 1)[-1]
    suffix = Path(rel).suffix.lower()
    if name.startswith('.'):
        return None, 'dotfiles (.DS_Store)'
    if rel == '_headers':
        return None, 'Cloudflare Pages syntax; R2 ignores it (set COOP/COEP/CORP via Zone Transform Rules)'
    if rel == 'manifest.json':
        return None, 'internal build inventory; the page never fetches it'
    if re.fullmatch(r'out/maxpayne2\.[0-9a-f]+\.(wasm|js)\.br', rel):
        return None, 'its Brotli bytes are uploaded as the immutable out/maxpayne2.<v>.<wasm|js>'
    if re.fullmatch(r'out/maxpayne2\.[0-9a-f]+\.(wasm|js)', rel):
        return 'engine', ''
    if re.fullmatch(r'(game|img)-files\.[0-9a-f]+\.json', rel):
        return 'index', ''
    if rel.startswith('game/'):
        return 'game', ''
    if rel.startswith('movies/') and suffix == '.bkm':
        return 'movies', ''
    if rel.startswith('packs/') and suffix == '.br':
        return 'packs', ''
    if rel.startswith('img/') and suffix == '.br':
        return 'img', ''
    if rel.startswith('snap/') and suffix == '.snap':
        return 'snap', ''
    if suffix in ('.html', '.js', '.css', '.json', '.webmanifest') or rel == 'packs.tsv':
        return 'page', ''
    return 'assets', ''


def plan(dist):
    """Return (passes, skipped) where passes = {name: [(rel, wire_size)]}; fails on orphan or missing required files."""
    passes, skipped, orphan = {}, {}, []
    for path in sorted(dist.rglob('*')):
        if not path.is_file():
            continue
        rel = path.relative_to(dist).as_posix()
        which, why = classify(rel)
        if which is None:
            skipped[rel] = why
        elif which in VALID_PASSES:
            br = dist / (rel + '.br')
            size = br.stat().st_size if which == 'engine' and br.is_file() else path.stat().st_size
            passes.setdefault(which, []).append((rel, size))
        else:
            orphan.append(rel)
    if orphan:
        raise ValueError('no pass for: ' + ', '.join(orphan[:5]))
    if not [rel for rel, _ in passes.get('engine', []) if rel.endswith('.wasm')]:
        raise ValueError('missing out/maxpayne2.<v>.wasm: rebuild with python3 tools/build_public.py --cdn')
    page = {rel for rel, _ in passes.get('page', [])}
    missing = [rel for rel in PAGE_REQUIRED if rel not in page]
    idx = {rel for rel, _ in passes.get('index', [])}
    missing += [f'{stem}.*.json' for stem in PAGE_REQUIRED_HASHED if not any(r.startswith(stem + '.') for r in idx)]
    if missing:
        raise ValueError('page pass lacks ' + ', '.join(missing) + ': rebuild with python3 tools/build_public.py --cdn')
    return passes, skipped


def blueprint(bucket, dist, passes, skipped):
    total_objs = sum(len(r) for r in passes.values())
    total_bytes = sum(size for rows in passes.values() for _, size in rows)
    eng = passes.get('engine', [])
    br_wasm = next((dist / (rel + '.br') for rel, _ in eng if rel.endswith('.wasm')), None)
    raw_wasm = (dist / next((rel for rel, _ in eng if rel.endswith('.wasm')), '')).stat().st_size if br_wasm else 0
    print(f'{dist}: {total_objs} objects to upload, {total_bytes / 1e9:.3f} GB ({total_bytes / 1e6:.1f} MB) wire total, {len(skipped)} files stay local')
    print('| Pass | Objects | Wire Size | Headers | Sent when |')
    print('|---|---|---|---|---|')
    rules = {
        'game': ('game/** (raw install tree, Range 206)', DAY, 'changed (--checksum); first so boot works mid-upload'),
        'movies': ('movies/*.bkm (Bink MPEG-1/MP2 packs)', DAY, 'changed (--checksum)'),
        'packs': ('packs/<id>/<k>.br (level packs)', YEAR + ', Content-Encoding: br, Content-Type: application/octet-stream', 'new names only (--size-only)'),
        'img': ('img/<name>.br (27 guest PEs)', DAY + ', Content-Encoding: br, Content-Type: application/octet-stream', 'changed (--checksum)'),
        'snap': ('snap/<sha16>.snap (shared menu snapshots, Brotli bytes; snaps.json goes with the page)', YEAR + ', Content-Encoding: br, Content-Type: application/octet-stream', 'new names only (--size-only)'),
        'assets': ('packs/*/index.tsv and other static assets', DAY, 'changed (--checksum)'),
        'page': ('index.html, *.js, packs.tsv, snaps.json', NO, 'every time (--ignore-times)'),
        'engine': ('out/maxpayne2.<v>.wasm and .js (<- their .br bytes)', YEAR + ', Content-Encoding: br', 'every time (--ignore-times; hashed names)'),
        'index': ('game-files.<h>.json, img-files.<h>.json', YEAR + ', Content-Type: application/json', 'every time (--ignore-times; hashed names)'),
    }
    for which, (label, header, when) in rules.items():
        rows = passes.get(which, [])
        nbytes = sum(s for _, s in rows)
        if which == 'engine' and raw_wasm:
            size_str = f'{nbytes / 1e6:.1f} MB br ({raw_wasm / 1e6:.1f} MB raw)'
        else:
            size_str = f'{nbytes / 1e6:.1f} MB'
        print(f'| {which}: {label} | {len(rows)} | {size_str} | {header} | {when} |')
    for why in sorted(set(skipped.values())):
        print(f'stays local ({sum(1 for w in skipped.values() if w == why)}): {why}')
    print(f'TOTAL UPLOAD: {total_objs} objects, {total_bytes:,} bytes ({total_bytes / 1e9:.3f} GB / {total_bytes / 1e6:.1f} MB)')
    print(
        f'\nUpload to your domain (custom domain bound to this bucket):\n'
        f'  python3 tools/upload_r2.py {bucket}'
    )


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def http_req(url, headers=None, method='GET', follow_redirects=False, timeout=15):
    req = urllib.request.Request(url, method=method, headers={'User-Agent': 'MaxPayne2-GateCheck/1.0', **(headers or {})})
    opener = urllib.request.build_opener() if follow_redirects else urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read(), ''
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read(), ''
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return 0, {}, b'', str(e)


def upload(bucket, dist, passes, only):
    remote = f'r2:{bucket}'

    def rclone(*args):
        cmd = ['rclone', *args, '--s3-no-check-bucket', '--transfers', '16']
        print('$ ' + ' '.join(cmd[:4]) + ' ...', flush=True)
        subprocess.run(cmd, check=True)

    def copy_pass(which, headers, mode='--checksum'):
        rows = passes.get(which, [])
        if not rows or which not in only:
            return
        with tempfile.NamedTemporaryFile('w', suffix='.txt', delete=False) as f:
            f.write('\n'.join(rel for rel, _ in rows) + '\n')
            listing = f.name
        try:
            extra = []
            for h in headers:
                extra += ['--header-upload', h]
            rclone('copy', str(dist), remote, '--files-from-raw', listing, mode, *extra, '--progress')
        finally:
            Path(listing).unlink(missing_ok=True)

    copy_pass('game', [DAY], '--checksum')
    copy_pass('movies', [DAY], '--checksum')
    copy_pass('packs', [YEAR, 'Content-Encoding: br', 'Content-Type: application/octet-stream'], '--size-only')
    copy_pass('img', [DAY, 'Content-Encoding: br', 'Content-Type: application/octet-stream'], '--checksum')
    copy_pass('snap', [YEAR, 'Content-Encoding: br', 'Content-Type: application/octet-stream'], '--size-only')   # before snaps.json (page)
    copy_pass('assets', [DAY], '--checksum')
    copy_pass('index', [YEAR, 'Content-Type: application/json'], '--ignore-times')
    copy_pass('page', [NO], '--ignore-times')
    if 'engine' in only:
        for rel, _ in passes.get('engine', []):
            is_wasm = rel.endswith('.wasm')
            src = dist / (rel + '.br')      # Brotli bytes carried as the object body
            ctype = 'application/wasm' if is_wasm else 'text/javascript; charset=utf-8'
            rclone(
                'copyto', str(src), f'{remote}/{rel}',
                '--ignore-times',
                '--header-upload', YEAR,
                '--header-upload', 'Content-Encoding: br',
                '--header-upload', f'Content-Type: {ctype}',
            )


def engine_names(dist):
    """Package-relative hashed engine names from a built dist (falls back to the legacy unhashed pair)."""
    out = dist / 'out'
    wasm = sorted(out.glob('maxpayne2.*.wasm'))
    js = sorted(out.glob('maxpayne2.*.js'))
    return (f'out/{wasm[-1].name}' if wasm else 'out/maxpayne2.wasm',
            f'out/{js[-1].name}' if js else 'out/maxpayne2.js')


def verify_live(base_url, dist=None, compare_dist=False):
    """Verify the live site on your domain: GET / passes COOP/COEP/CORP, the hashed wasm serves as Brotli with
    immutable cache headers, Range reads return 206, and (with --compare-dist) the wasm sha256 and RN_V match --dist.
    If CF_ACCESS_CLIENT_ID/SECRET are set in env they are sent as extra headers; they are not required."""
    base = base_url.rstrip('/')

    cid = os.environ.get('CF_ACCESS_CLIENT_ID', '')
    csec = os.environ.get('CF_ACCESS_CLIENT_SECRET', '')
    auth = {'CF-Access-Client-Id': cid, 'CF-Access-Client-Secret': csec} if (cid and csec) else {}
    failures = []

    def check(label, ok, detail):
        print(f'{"OK  " if ok else "FAIL"} {label}: {detail}')
        if not ok:
            failures.append(f'{label}: {detail}')

    st, hdr, idx_body, err = http_req(base + '/', headers=auth)
    coop, coep, corp = hdr.get('cross-origin-opener-policy'), hdr.get('cross-origin-embedder-policy'), hdr.get('cross-origin-resource-policy')
    check('GET /', st == 200 and coop == 'same-origin' and coep == 'require-corp' and corp == 'same-origin' and len(idx_body) > 1000,
          err or f'status={st} coop={coop} coep={coep} corp={corp} bytes={len(idx_body)}')

    if dist and (dist / 'out').is_dir():
        wasm_rel, js_rel = engine_names(dist)
    else:
        m = re.search(r'out/(maxpayne2\.[0-9a-f]+\.wasm)', idx_body.decode('utf-8', 'replace'))
        wasm_rel, js_rel = (f'out/{m[1]}' if m else 'out/maxpayne2.wasm'), 'out/maxpayne2.js'

    st, hdr, wasm_body, err = http_req(base + '/' + wasm_rel, headers={**auth, 'Accept-Encoding': 'br'})
    ce, ct, cc, cf = hdr.get('content-encoding'), hdr.get('content-type', ''), hdr.get('cache-control', ''), hdr.get('cf-cache-status', '')
    check(f'GET /{wasm_rel} (br, immutable)', st == 200 and ce == 'br' and ct.startswith('application/wasm')
          and len(wasm_body) > 1_000_000 and cc == YEAR.split(': ', 1)[1],
          err or f'status={st} encoding={ce} type={ct} bytes={len(wasm_body)} cache={cc or "?"} cf={cf or "-"}')

    st, hdr, js_body, err = http_req(base + '/' + js_rel, headers={**auth, 'Accept-Encoding': 'br'})
    cc = hdr.get('cache-control', '')
    check(f'GET /{js_rel} (immutable)', st == 200 and len(js_body) > 1000 and cc == YEAR.split(': ', 1)[1],
          err or f'status={st} bytes={len(js_body)} cache={cc or "?"}')

    # The quoted path, not fetch(...): the page wraps its fetches (mpFetch), as tools/build_public.py rewrites them.
    m = re.search(r"'/((?:game|img)-files\.[0-9a-f]+\.json)'", idx_body.decode('utf-8', 'replace'))
    if m:
        st, hdr, body, err = http_req(base + '/' + m[1], headers=auth)
        cc = hdr.get('cache-control', '')
        check(f'GET /{m[1]} (immutable)', st == 200 and len(body) > 2 and cc == YEAR.split(': ', 1)[1],
              err or f'status={st} bytes={len(body)} cache={cc or "?"}')
    else:
        check('hashed game-files/img-files reference in /', False, 'index.html still fetches an unhashed json')

    st, hdr, body, err = http_req(base + '/game/MP2_Data.ras', headers={**auth, 'Range': 'bytes=0-1023'})
    cr = hdr.get('content-range', '')
    check('Range /game/MP2_Data.ras', st == 206 and cr.startswith('bytes 0-1023/') and len(body) == 1024,
          err or f'status={st} content-range={cr} bytes={len(body)}')

    if compare_dist and dist:
        br = dist / (wasm_rel + '.br')
        dist_sha = hashlib.sha256(br.read_bytes()).hexdigest()
        live_sha = hashlib.sha256(wasm_body).hexdigest()
        dist_v = hashlib.md5(br.read_bytes()).hexdigest()[:10]
        m = re.search(r'window\.RN_V="([^"]+)"', idx_body.decode('utf-8', 'replace'))
        live_v = m.group(1) if m else ''
        check('compare-dist wasm sha256', live_sha == dist_sha, f'live={live_sha[:12]} dist={dist_sha[:12]}')
        check('compare-dist RN_V', live_v == dist_v, f'live={live_v or "?"} dist={dist_v}')

    if failures:
        sys.exit('verify-live failed: ' + '; '.join(failures))
    print('PASS verify-live (headers/wasm/Range on the live domain)')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('bucket', help='R2 bucket name (rclone remote r2:<bucket>)')
    parser.add_argument('--dist', type=Path, default=ROOT / 'build/public-cdn')
    parser.add_argument('--dry-run', action='store_true', help='print the full pass blueprint and total size; upload nothing')
    parser.add_argument('--owner-go', action='store_true', help='accepted for compatibility; changes nothing')
    parser.add_argument('--access-url', default='', help='accepted for compatibility; informational only, not required and not probed')
    parser.add_argument('--verify-live', default='', help='verify the live domain serves COOP/COEP/CORP, Brotli wasm and Range 206 (CF_ACCESS_CLIENT_* headers optional)')
    parser.add_argument('--compare-dist', action='store_true', help='with --verify-live, assert live wasm sha256 and RN_V match --dist')
    parser.add_argument('--only', default='game,movies,packs,img,snap,assets,index,page,engine', help='comma list of passes to upload')
    args = parser.parse_args()

    if args.verify_live:
        verify_live(args.verify_live, dist=args.dist.resolve(), compare_dist=args.compare_dist)
        return

    only = {x.strip() for x in args.only.split(',') if x.strip()}
    bad = sorted(only - VALID_PASSES)
    if not only or bad:
        sys.exit(f'upload_r2.py: invalid --only pass(es): {bad or ["empty"]} (valid: {sorted(VALID_PASSES)})')

    dist = args.dist.resolve()
    manifest_path = dist / 'manifest.json'
    if not manifest_path.is_file():
        sys.exit(f'upload_r2.py: missing {manifest_path}; run python3 tools/build_public.py --cdn --from-head first')
    manifest = json.loads(manifest_path.read_text())
    if manifest.get('format') != 'mp2-cdn-1':
        sys.exit(f'upload_r2.py: {dist} format is {manifest.get("format")!r}, expected mp2-cdn-1')

    passes, skipped = plan(dist)
    blueprint(args.bucket, dist, passes, skipped)

    if args.dry_run:
        return

    upload(args.bucket, dist, passes, only)


if __name__ == '__main__':
    main()
