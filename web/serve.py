#!/usr/bin/env python3
"""Local server for the MP2 browser build (minimum of MP1's tools/serve.py): COOP/COEP for SharedArrayBuffer, Range reads.

/            -> web/            (the page, gpu.js, webgpu_gl.js)
/out/...     -> build/web/      (maxpayne2.js, maxpayne2.wasm, from tools/recomp/build.py web)
/img/...     -> build/img/      (the rebased guest images host/main.c maps); /img-files.json lists them
/game/...    -> the game folder (read-only, Range); /game-files.json lists it (host/files.c web_files)
/save/...    -> build/web_save/ (GET, PUT whole file, DELETE); /save-files.json lists it
/movies/...  -> build/movies/   (the .bkm movie packs tools/bink2.py makes; host/bink.c)
/packs.tsv, /packs/... -> build/packs/ (or RN_PACKS; brotli level packs tools/level_pack.py makes; host/files.c)
POST /log    -> build/logs/web_page.log (the page's console)
POST /crash, /telemetry -> build/crash.ndjson, build/telemetry.ndjson (web/crash.js beacons)
POST /progress -> build/logs/progress.ndjson (web/progress.js real-play ledger; tools/progress_table.py)
Local only: binds 127.0.0.1. Usage: python3 web/serve.py game/mp2 [port]   (default 5281)
RN_WEBOUT=build/web_<name> serves that private build (tools/recomp/build.py web with the same variable) at /out/ and keeps
its saves in <out>_save, so agents on one checkout do not overwrite each other.
"""
import http.server, json, os, socketserver, sys, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAME = None if len(sys.argv) > 1 and sys.argv[1] == "-" else os.path.abspath(
    sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "game", "mp2"))
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 5281
def _engine():
    """Without RN_WEBOUT: the newer of build/web and the shipped release's engine (build/release/current, tools/ship.sh).
    A stale root build/web (Dec 8, gpu.h ABI 3 vs 4) booted to a STOP for two agents on 2026-12-10."""
    if os.environ.get("RN_WEBOUT"): return os.path.join(ROOT, os.environ["RN_WEBOUT"])
    cands = [os.path.join(ROOT, "build", "web"), os.path.join(ROOT, "build", "release", "current", "build", "web")]
    have = [d for d in cands if os.path.exists(os.path.join(d, "maxpayne2.wasm"))]
    return max(have, key=lambda d: os.path.getmtime(os.path.join(d, "maxpayne2.wasm"))) if have else cands[0]
OUT = _engine()
SAVE = os.path.join(ROOT, "build", "web_save") if not os.environ.get("RN_WEBOUT") else OUT + "_save"
LOG = os.path.join(ROOT, "build", "logs", "web_page.log")
TOPS = {"/out/": OUT, "/img/": os.path.join(ROOT, "build", "img"),
        "/save/": SAVE, "/movies/": os.path.join(ROOT, "build", "movies"), "/": os.path.join(ROOT, "web")}
if GAME:
    TOPS["/game/"] = GAME
TYPES = {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".html": "text/html",
         ".json": "application/json", ".css": "text/css"}
os.makedirs(SAVE, exist_ok=True)
os.makedirs(os.path.dirname(LOG), exist_ok=True)


def listing(top, dirs=False):
    out = []
    for d, subs, names in os.walk(top, followlinks=True):
        if dirs:
            out += [[os.path.relpath(os.path.join(d, n), top), -1] for n in subs]
        out += [[os.path.relpath(os.path.join(d, n), top), os.path.getsize(os.path.join(d, n))] for n in names]
    return json.dumps(sorted(out)).encode()


def resolve(path):
    path = urllib.parse.unquote(path.split("?", 1)[0])
    for pre, top in sorted(TOPS.items(), key=lambda kv: -len(kv[0])):     # longest prefix first: "/game/" is not "/"
        if path.startswith(pre):
            rel = os.path.normpath(path[len(pre):]).lstrip("/")
            if rel.startswith(".."):
                return None
            return os.path.join(top, rel) if rel != "." else top
    return None


class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cache-Control", getattr(self, "cc", "no-store"))
        super().end_headers()

    def body(self, code, data, ctype="application/octet-stream", extra=()):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        route = self.path.split("?", 1)[0]
        lists = {"/game-files.json": (GAME, False), "/save-files.json": (SAVE, True), "/img-files.json": (TOPS["/img/"], False)}
        if route in lists:
            if not lists[route][0]:
                return self.body(404, b"this server holds no game folder", "text/plain")
            return self.body(200, listing(*lists[route]), "application/json")
        if route == "/route.json":                       # web/ffwd.js routes: tools/ghost/exits.json (tools/ghost/exits_mp2.py)
            return self.body(200, open(os.path.join(ROOT, "tools", "ghost", "exits.json"), "rb").read(), "application/json")
        if route == "/snaps.json" or route.startswith("/snap/"):   # shared menu snapshots (tools/snap/bake_cdn.mjs)
            return self.send_snap(route)
        if route == "/packs.tsv" or route.startswith("/packs/"):
            return self.send_pack(route)
        p = resolve(self.path)
        if p and os.path.isdir(p):
            p = os.path.join(p, "index.html")
        if not p or not os.path.isfile(p):
            return self.body(404, b"not found", "text/plain")
        size = os.path.getsize(p)
        ctype = TYPES.get(os.path.splitext(p)[1].lower(), "application/octet-stream")
        # The engine, the guest images and the movies are big and change only on a build: no-cache + ETag makes a second
        # visit revalidate (304, a few hundred bytes) and keeps the wasm in Chrome's cache, which is also what lets V8 keep
        # the compiled module. The page and its scripts are small: same rule. Game data and saves stay no-store.
        self.cc, self.etag = "no-store", None   # one handler instance serves keep-alive requests: no leaking
        if route.startswith(("/out/", "/img/", "/movies/")) or not route.startswith("/game/"):
            self.cc = "no-cache"
            etag = '"%x-%x"' % (int(os.path.getmtime(p)), size)
            if etag in (self.headers.get("If-None-Match") or ""):
                return self.body(304, b"", ctype, [("ETag", etag)])
            self.etag = etag
        rng = self.headers.get("Range")
        if not rng and route.startswith(("/out/", "/img/")) and "br" in (self.headers.get("Accept-Encoding") or "") and os.path.isfile(p + ".br"):
            with open(p + ".br", "rb") as f:
                extra = [("Content-Encoding", "br"), ("Vary", "Accept-Encoding"), ("Accept-Ranges", "bytes")]
                if getattr(self, "etag", None):
                    extra.append(("ETag", self.etag))
                return self.body(200, f.read(), ctype, extra)
        with open(p, "rb") as f:
            if rng and rng.startswith("bytes="):
                a, _, b = rng[6:].partition("-")
                a = int(a); b = min(int(b) if b else size - 1, size - 1)
                if a >= size or a > b:
                    return self.body(416, b"", ctype, [("Content-Range", f"bytes */{size}")])
                f.seek(a)
                return self.body(206, f.read(b - a + 1), ctype, [("Content-Range", f"bytes {a}-{b}/{size}"), ("Accept-Ranges", "bytes")])
            if route.startswith("/game/"):
                return self.body(200, f.read(), ctype, [("Accept-Ranges", "bytes")])
            return self.body(200, f.read(), ctype, [("Accept-Ranges", "bytes")] + ([("ETag", self.etag)] if getattr(self, "etag", None) else []))

    def send_snap(self, route):
        top = os.path.join(ROOT, os.environ.get("RN_SNAPS", os.path.join("build", "snaps")))
        name = os.path.basename(route) if route.startswith("/snap/") else "snaps.json"
        p = os.path.join(top, name + (".br" if name.endswith(".snap") else ""))
        if not name or not os.path.isfile(p):
            return self.body(404, b"not found", "text/plain")
        with open(p, "rb") as f:
            data = f.read()
        if name.endswith(".snap"):
            self.cc = "public, max-age=31536000, immutable"
            return self.body(200, data, "application/octet-stream", [("Content-Encoding", "br")])
        self.cc = "no-cache"
        return self.body(200, data, "application/json")

    def send_pack(self, route):
        rel = urllib.parse.unquote(route)[7 if route.startswith("/packs/") else 1:]
        norm = os.path.normpath(rel).lstrip("/.")
        if norm.startswith("..") or not norm:
            return self.body(404, b"not found", "text/plain")
        cands = [os.environ.get("RN_PACKS"), os.path.join(ROOT, "build", "packs"), os.path.join(os.getcwd(), "build", "packs")]
        p = next((os.path.join(d, norm) for d in cands if d and os.path.isfile(os.path.join(d, norm))), None)
        if not p:
            self.cc = "no-store"
            return self.body(404, b"not found", "text/plain")
        is_br = p.endswith(".br")
        ctype = "application/octet-stream" if is_br else "text/plain"
        extra = [("Content-Encoding", "br")] if is_br else []
        self.cc = "public, max-age=31536000, immutable" if route.startswith("/packs/") else "no-cache"
        with open(p, "rb") as f:
            return self.body(200, f.read(), ctype, extra)

    def do_PUT(self):
        p = resolve(self.path)
        if not p or not p.startswith(SAVE):
            return self.body(403, b"", "text/plain")
        n = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(n)
        if self.path.split("?", 1)[0].endswith("/"):
            os.makedirs(p, exist_ok=True)
        else:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, "wb").write(data)
        self.body(204, b"")

    def do_DELETE(self):
        p = resolve(self.path)
        if not p or not p.startswith(SAVE) or not os.path.exists(p):
            return self.body(404, b"", "text/plain")
        os.rmdir(p) if os.path.isdir(p) else os.remove(p)
        self.body(204, b"")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(n)
        if self.path.startswith("/progress"):           # web/progress.js: one JSON row per event, appended
            with open(os.path.join(ROOT, "build", "logs", "progress.ndjson"), "a") as f:
                f.write(data.decode("utf-8", "replace")[:4096])
        elif self.path.startswith(("/crash", "/telemetry")):   # web/crash.js beacons: one JSON line each, capped
            name = "crash" if self.path.startswith("/crash") else "telemetry"
            try:
                row = json.dumps(json.loads(data[:65536]), separators=(",", ":"))
            except ValueError:
                return self.body(400, b"")
            with open(os.path.join(ROOT, "build", name + ".ndjson"), "a") as f:
                f.write(row + "\n")
        elif self.path.startswith("/log"):
            with open(LOG, "w" if "new" in self.path else "a") as f:
                f.write(data.decode("utf-8", "replace"))
        self.body(204, b"")

    def log_message(self, *a):
        pass


class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    print(f"serving http://127.0.0.1:{PORT}/ (game {GAME or 'none'}, engine {os.path.relpath(OUT, ROOT)})", flush=True)
    S(("127.0.0.1", PORT), H).serve_forever()
