#!/usr/bin/env python3
"""Build a self-contained static web package for Max Payne 2 (Cloudflare R2 + static server).
Port of maxpayne-re tools/build_public.py (--cdn shape, smallest MP2 version).

Usage:
  python3 tools/build_public.py --cdn [--from-head] [--game game/mp2] [--dist build/public-cdn]
                                [--wasm-dir build/release/current/build/web]

Layout in <dist> (every route web/serve.py serves, as static files):
  index.html, *.js, app.webmanifest, coi-serviceworker.js, route.json
  out/maxpayne2.<v>.js, out/maxpayne2.<v>.js.br, out/maxpayne2.<v>.wasm, out/maxpayne2.<v>.wasm.br
                                                                (content-hashed, immutable; Brotli q11 w24)
  img/<name>.br + img-files.<h>.json                            (27 guest PEs, Brotli; hashed index, immutable)
  game/<rel> + game-files.<h>.json + game-z.json                (raw install tree, hardlinked; Range 206)
  movies/*.bkm                                                  (transcoded .bkm movies, hardlinked)
  packs.tsv + packs/<id>/{index.tsv,<k>.br}                     (level packs, hardlinked if present)
  save-files.json                                               ([] — saves stay in browser OPFS)
  snaps.json + snap/<sha16>.snap                                (shared menu snapshots, Brotli bytes, if build/snaps has them)
  _headers, manifest.json                                       (local reference / inventory; not uploaded)

Game bytes stay gitignored (build/public-cdn). Host it on your own domain on R2 (docs/hosting.md).
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]

# Runtime page files from web/ (excludes dev servers and *.mjs test harnesses).
WEB_RUNTIME = (
    'index.html',
    'gpu.js',
    'webgpu_gl.js',
    'input.js',
    'gamepad.js',
    'touch.js',
    'audio.js',
    'saves.js',
    'cheats.js',
    'ffwd.js',
    'gate_lines.js',
    'crash.js',
    'hint.js',
    'progress.js',
    'loading.js',
    'loadout.js',
    'coi-serviceworker.js',
)

# Site files for search, sharing and embedding (web/guide.html#share); never fetched by the game.
SITE_FILES = (
    'robots.txt', 'sitemap.xml', 'llms.txt', 'guide.html', 'embed.html',
    'favicon.ico', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'share.jpg',
)

GAME_SKIP_DIRS = {'uninstall'}


def sha256_file(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, obj):
    path.write_text(json.dumps(obj, separators=(',', ':')))


def write_hashed_json(dist, stem, obj):
    """Write <stem>.<md5[:10]>.json (content-addressed, immutable on R2) and return its package-relative name."""
    data = json.dumps(obj, separators=(',', ':')).encode()
    hashed = f'{stem}.{hashlib.md5(data).hexdigest()[:10]}.json'
    (dist / hashed).write_bytes(data)
    return hashed


def link_or_copy(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        dst.hardlink_to(src)
    except OSError:
        shutil.copy2(src, dst)


def brotli_cached(src, dst, cache_dir):
    """Compress src with Brotli (RN_BR quality, default 11) w24, caching by content sha256 under build/public-cache/."""
    q = int(os.environ.get('RN_BR', '11'))
    cache_dir.mkdir(parents=True, exist_ok=True)
    key = sha256_file(src)[:16]
    suffix = '' if q == 11 else f'.q{q}'
    cached = cache_dir / f'{src.name}.{key}{suffix}.br'
    if not cached.is_file():
        tmp = cached.with_suffix('.br.tmp')
        if shutil.which('brotli'):
            subprocess.run(['brotli', '-q', str(q), '-w', '24', '-f', '-o', str(tmp), str(src)], check=True)
        else:
            import brotli
            tmp.write_bytes(brotli.compress(src.read_bytes(), quality=q, lgwin=24))
        os.replace(tmp, cached)
    dst.parent.mkdir(parents=True, exist_ok=True)
    link_or_copy(cached, dst)
    return dst


def git_head():
    r = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', '--short', 'HEAD'], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else 'unknown'


def verify_wasm_matches_head(wasm_dir):
    """When --from-head is set and wasm_dir is under build/release/<rel>/, check no host/recomp changes since <rel>."""
    rel_file = wasm_dir.parents[1] / 'RELEASE' if len(wasm_dir.parents) >= 2 else None
    if rel_file and rel_file.is_file():
        m = re.search(r'HEAD\s+([0-9a-f]{7,})', rel_file.read_text())
        if m:
            built_sha = m.group(1)
            diff = subprocess.run(
                ['git', '-C', str(ROOT), 'diff', '--name-only', f'{built_sha}..HEAD', '--', 'host', 'tools/recomp'],
                capture_output=True, text=True,
            ).stdout.strip()
            if diff:
                sys.exit(
                    f'ERROR: {wasm_dir} was built from {built_sha}, but host/ or tools/recomp/ changed in HEAD:\n'
                    f'{diff}\nRebuild from HEAD first (tools/ship.sh or python3 tools/recomp/build.py web).'
                )


def extract_head_web(tmp_dir):
    """Extract HEAD's web/ and tools/ghost/exits.json cleanly via git archive (ignores uncommitted work)."""
    archive = subprocess.run(
        ['git', '-C', str(ROOT), 'archive', 'HEAD', 'web', 'tools/ghost/exits.json'],
        check=True, capture_output=True,
    )
    import io
    with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tf:
        tf.extractall(tmp_dir, filter='data')
    return tmp_dir / 'web', tmp_dir / 'tools/ghost/exits.json'


def build(game, dist, wasm_dir, cdn=True, from_head=False):
    if not cdn:
        sys.exit('build_public.py: pass --cdn (MP2 static package always uses the raw Range-read R2 shape)')
    if not (game / 'MaxPayne2.exe').is_file():
        sys.exit(f'build_public.py: {game} has no MaxPayne2.exe')
    wasm_src = wasm_dir / 'maxpayne2.wasm'
    js_src = wasm_dir / 'maxpayne2.js'
    if not wasm_src.is_file() or not js_src.is_file():
        sys.exit(f'build_public.py: missing maxpayne2.{{js,wasm}} in {wasm_dir}')
    if from_head:
        verify_wasm_matches_head(wasm_dir)

    tmp_ctx = tempfile.TemporaryDirectory() if from_head else None
    try:
        if from_head:
            web_dir, exits_json = extract_head_web(Path(tmp_ctx.name))
        else:
            web_dir, exits_json = ROOT / 'web', ROOT / 'tools/ghost/exits.json'

        if dist.exists():
            shutil.rmtree(dist)
        dist.mkdir(parents=True)
        cache_dir = ROOT / 'build/public-cache'

        # 1. Runtime page files
        for name in WEB_RUNTIME + SITE_FILES:
            src = web_dir / name
            if not src.is_file():
                sys.exit(f'build_public.py: missing runtime file {src}')
            shutil.copy2(src, dist / name)
        shutil.copy2(web_dir / 'manifest.json', dist / 'app.webmanifest')
        if exits_json.is_file():
            shutil.copy2(exits_json, dist / 'route.json')

        # 2. Engine (/out/maxpayne2.<v>.{js,wasm}) — content-hashed names, immutable on R2.
        #    v is the md5 of the Brotli wasm bytes: the pair always ships together, so the js carries the same v.
        (dist / 'out').mkdir()
        br_stage = dist / 'out' / 'maxpayne2.wasm.br'
        brotli_cached(wasm_src, br_stage, cache_dir)
        v = hashlib.md5(br_stage.read_bytes()).hexdigest()[:10]
        wasm_name, js_name = f'maxpayne2.{v}.wasm', f'maxpayne2.{v}.js'
        wasm_br = dist / 'out' / (wasm_name + '.br')
        br_stage.rename(wasm_br)
        link_or_copy(wasm_src, dist / 'out' / wasm_name)
        shutil.copy2(js_src, dist / 'out' / js_name)
        brotli_cached(js_src, dist / 'out' / (js_name + '.br'), cache_dir)
        raw_size = wasm_src.stat().st_size

        # 3. Guest PE images (/img/<name>.br + /img-files.json)
        img_src_dir = ROOT / 'build/img'
        img_paths = sorted(p for p in img_src_dir.iterdir() if p.is_file() and p.suffix.lower() in ('.exe', '.dll'))
        if not img_paths:
            sys.exit(f'build_public.py: no .exe/.dll images in {img_src_dir}')
        (dist / 'img').mkdir()

        def pack_img(p):
            br = brotli_cached(p, dist / 'img' / (p.name + '.br'), cache_dir / 'img')
            return [p.name, p.stat().st_size, '/img/' + br.name]

        with ThreadPoolExecutor(max_workers=6) as pool:
            images = list(pool.map(pack_img, img_paths))
        img_index = write_hashed_json(dist, 'img-files', images)

        # 4. Game tree (/game/<rel> + /game-files.json + /game-z.json)
        game_files = []
        for p in sorted(game.rglob('*')):
            if not p.is_file() or p.name.startswith('.'):
                continue
            rel = p.relative_to(game).as_posix()
            if rel.split('/', 1)[0].lower() in GAME_SKIP_DIRS:
                continue
            game_files.append((rel, p))
            link_or_copy(p, dist / 'game' / rel)
        write_json(dist / 'game-z.json', {'piece': 1 << 20, 'files': {}, 'boot': []})
        write_json(dist / 'save-files.json', [])
        game_index = write_hashed_json(dist, 'game-files', [[rel, p.stat().st_size] for rel, p in game_files])

        # Rewrite the emitted page (never web/index.html): every immutable asset is fetched by its hashed name,
        # and locateFile maps Emscripten's maxpayne2.{js,wasm} requests to the same names (worker/pthread loader).
        index = dist / 'index.html'
        page = index.read_text()
        page = page.replace(
            '<head>',
            (f'<head>\n<script>window.RN_PUBLIC=1;window.RN_V="{v}";window.RN_RAW={raw_size};'
             f'window.RN_MAP={{"maxpayne2.js":"{js_name}","maxpayne2.wasm":"{wasm_name}"}}</script>'),
            1,
        )
        page = page.replace('href="manifest.json"', 'href="app.webmanifest"')
        # Quoted paths, not "fetch(<path>)": the page wraps its fetches (mpFetch, 2026-12-11) and a wrapper rename broke this.
        for ref in ('src="out/maxpayne2.js"', "'out/maxpayne2.wasm'",
                    "'/game-files.json'", "'/img-files.json'",
                    "locateFile: p => 'out/' + p + (window.RN_V ? '?v=' + window.RN_V : '')"):
            assert ref in page, f'expected {ref} in index.html'
        # saves.js builds RN_FILES from the game index too (MPSaves.files(null)): without this the package only booted
        # against a leftover unhashed /game-files.json on the live bucket (static_server.py: "rnFiles.game is not iterable").
        saves_js = dist / 'saves.js'
        t = saves_js.read_text()
        assert "'/game-files.json'" in t, "expected '/game-files.json' in saves.js"
        saves_js.write_text(t.replace("'/game-files.json'", f"'/{game_index}'"))
        # Park the engine js so the page-script cache-bust regex does not add a query to a hashed name.
        page = page.replace('src="out/maxpayne2.js"', 'src="@engine-js@"')
        page = re.sub(
            r'<script src="([\w./-]+\.js)">',
            lambda m: f'<script src="{m[1]}?v={hashlib.md5((dist / m[1]).read_bytes()).hexdigest()[:10]}">',
            page,
        )
        page = page.replace('src="@engine-js@"', f'src="out/{js_name}"')
        page = page.replace("'out/maxpayne2.wasm'", f"'out/{wasm_name}'")
        page = page.replace("'/game-files.json'", f"'/{game_index}'")
        page = page.replace("'/img-files.json'", f"'/{img_index}'")
        page = page.replace(
            "locateFile: p => 'out/' + p + (window.RN_V ? '?v=' + window.RN_V : '')",
            "locateFile: p => 'out/' + (window.RN_MAP?.[p] ?? p)",
        )
        index.write_text(page)

        # 5. Transcoded Bink movies (/movies/*.bkm)
        movies_dir = ROOT / 'build/movies'
        movie_count = 0
        if movies_dir.is_dir():
            for p in sorted(movies_dir.glob('*.bkm')):
                if p.is_file():
                    link_or_copy(p, dist / 'movies' / p.name)
                    movie_count += 1

        # 6. Level packs (/packs.tsv + /packs/<id>/*)
        packs_dir = ROOT / 'build/packs'
        pack_count = 0
        if (packs_dir / 'packs.tsv').is_file():
            shutil.copy2(packs_dir / 'packs.tsv', dist / 'packs.tsv')
            for line in (packs_dir / 'packs.tsv').read_text().splitlines():
                parts = line.split('\t')
                if len(parts) < 3:
                    continue
                pid = parts[2].strip()
                pdir = packs_dir / pid
                if not pdir.is_dir():
                    continue
                pack_count += 1
                for f in sorted(pdir.iterdir()):
                    if f.is_file() and not f.name.startswith('.'):
                        link_or_copy(f, dist / 'packs' / pid / f.name)

        # 6b. Shared menu snapshots (/snaps.json + /snap/<sha16>.snap, Brotli bytes served with Content-Encoding: br).
        # tools/snap/bake_cdn.mjs writes them; an entry matches only the build tag it was baked against (the wasm ETag
        # the page sees), so bake against the live URL after the engine is up, then upload --only snap,page.
        snaps_dir = ROOT / 'build/snaps'
        snap_count = 0
        if (snaps_dir / 'snaps.json').is_file():
            snaps = json.loads((snaps_dir / 'snaps.json').read_text()).get('snaps', [])
            for e in snaps:
                name = e['url'].rsplit('/', 1)[-1]
                link_or_copy(snaps_dir / (name + '.br'), dist / 'snap' / name)
                snap_count += 1
            shutil.copy2(snaps_dir / 'snaps.json', dist / 'snaps.json')

        # 7. Headers reference + build inventory (local only; never uploaded to R2)
        (dist / '_headers').write_text(
            '/*\n'
            '  Cross-Origin-Opener-Policy: same-origin\n'
            '  Cross-Origin-Embedder-Policy: require-corp\n'
            '  Cross-Origin-Resource-Policy: same-origin\n'
        )
        head = git_head()
        manifest_rows = [
            [p.relative_to(dist).as_posix(), p.stat().st_size]
            for p in sorted(dist.rglob('*'))
            if p.is_file()
        ]
        write_json(dist / 'manifest.json', {
            'format': 'mp2-cdn-1',
            'head': head,
            'fromHead': from_head,
            'wasmDir': str(wasm_dir.relative_to(ROOT)) if wasm_dir.is_relative_to(ROOT) else str(wasm_dir),
            'rnV': v,
            'wasmRawBytes': raw_size,
            'wasmBrBytes': wasm_br.stat().st_size,
            'sourceFiles': len(game_files),
            'sourceBytes': sum(p.stat().st_size for _, p in game_files),
            'movies': movie_count,
            'packs': pack_count,
            'snaps': snap_count,
            'files': manifest_rows,
            'bytes': sum(r[1] for r in manifest_rows),
        })

        img_br_mb = sum((dist / 'img' / (p.name + '.br')).stat().st_size for p in img_paths) / 1e6
        print(
            f'{dist} (HEAD {head}): {len(manifest_rows)} files, {sum(r[1] for r in manifest_rows) / 1e9:.2f} GB; '
            f'game {len(game_files)} files ({sum(p.stat().st_size for _, p in game_files) / 1e9:.2f} GB), '
            f'wasm {wasm_br.stat().st_size / 1e6:.1f} MB br ({raw_size / 1e6:.1f} MB raw), '
            f'img {img_br_mb:.1f} MB br, movies {movie_count}, packs {pack_count}, snaps {snap_count}, RN_V={v}'
        )
    finally:
        if tmp_ctx is not None:
            tmp_ctx.cleanup()


def default_wasm_dir():
    cur = ROOT / 'build/release/current/build/web'
    if (cur / 'maxpayne2.wasm').is_file() and (cur / 'maxpayne2.js').is_file():
        return cur
    return ROOT / 'build/web'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--game', type=Path, default=ROOT / 'game/mp2', help='Max Payne 2 v1.01 game folder')
    parser.add_argument('--dist', type=Path, default=ROOT / 'build/public-cdn', help='output package directory')
    parser.add_argument('--wasm-dir', type=Path, default=None, help='directory holding maxpayne2.{js,wasm}')
    parser.add_argument('--cdn', action='store_true', help='build raw R2/CDN static package (required)')
    parser.add_argument('--from-head', action='store_true', help='read web/ from git HEAD and check wasm matches HEAD')
    args = parser.parse_args()
    wasm_dir = args.wasm_dir.resolve() if args.wasm_dir else default_wasm_dir()
    build(args.game.resolve(), args.dist.resolve(), wasm_dir, cdn=args.cdn, from_head=args.from_head)
