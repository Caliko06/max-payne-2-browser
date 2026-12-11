#!/usr/bin/env python3
"""Plain static HTTP server for testing a built R2 package (build/public-cdn) locally.
Knows nothing about game/mp2, build/img, build/web, build/movies, or build/packs: serves ONLY files inside <dist>.
Mirrors the Cloudflare R2 + Zone Rules contract (docs/hosting.md):
  - COOP/COEP/CORP headers on every response
  - / -> /index.html
  - Range: bytes=a-b -> 206 Partial Content on any file
  - out/maxpayne2.wasm served from out/maxpayne2.wasm.br with Content-Encoding: br, Content-Type: application/wasm
  - *.br files (img/*.br, packs/*/*.br) served with Content-Encoding: br, Content-Type: application/octet-stream
  - GET and HEAD only (read-only static host; saves live in browser OPFS)

Usage: python3 tools/static_server.py [port] [dist]   (default 5391 build/public-cdn)
Loopback 127.0.0.1 only.
"""
import http.server
import mimetypes
import os
from pathlib import Path
import re
import socketserver
import sys
import urllib.parse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5391
ROOT = Path(sys.argv[2] if len(sys.argv) > 2 else Path(__file__).resolve().parents[1] / 'build/public-cdn').resolve()

TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm',
    '.tsv': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
}


class StaticHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    disable_nagle_algorithm = True

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        super().end_headers()

    def send_simple(self, code, body=b'', ctype='text/plain'):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD' and body:
            self.wfile.write(body)

    def do_HEAD(self):
        self.serve(head=True)

    def do_GET(self):
        self.serve(head=False)

    def serve(self, head=False):
        raw_path = urllib.parse.unquote(self.path.split('?', 1)[0])
        if raw_path == '/':
            raw_path = '/index.html'
        rel = os.path.normpath(raw_path).lstrip('/')
        if rel.startswith('..') or rel in ('_headers', 'manifest.json'):
            return self.send_simple(404, b'not found')

        target = (ROOT / rel).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return self.send_simple(404, b'not found')

        # Mirror R2 engine + hashed-index passes: out/maxpayne2.<v>.wasm and .js hold the Brotli bytes
        # (Content-Encoding: br), and every content-hashed asset is immutable.
        hashed = bool(re.fullmatch(r'out/maxpayne2\.[0-9a-f]+\.(wasm|js)', rel)
                      or re.fullmatch(r'(game|img)-files\.[0-9a-f]+\.json', rel))
        enc = None
        ctype = None
        if hashed and rel.startswith('out/') and (ROOT / (rel + '.br')).is_file():
            if 'br' in (self.headers.get('Accept-Encoding') or ''):
                target = ROOT / (rel + '.br')
                enc = 'br'
                ctype = 'application/wasm' if rel.endswith('.wasm') else 'text/javascript; charset=utf-8'
        elif rel.endswith('.br') and target.is_file():
            enc = 'br'
            ctype = 'application/octet-stream'

        if not target.is_file():
            return self.send_simple(404, b'not found')

        st = target.stat()
        size = st.st_size
        if not ctype:
            ctype = TYPES.get(target.suffix.lower()) or mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
        etag = f'"{int(st.st_mtime):x}-{size:x}"'
        cc = ('public, max-age=31536000, immutable' if hashed else
              'no-cache' if rel.endswith(('.html', '.js', '.json', '.webmanifest', '.wasm')) or rel == 'packs.tsv'
              else 'public, max-age=86400')

        if etag in (self.headers.get('If-None-Match') or '') and not self.headers.get('Range'):
            self.send_response(304)
            self.send_header('ETag', etag)
            self.send_header('Cache-Control', cc)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return

        rng = self.headers.get('Range') or ''
        m = re.fullmatch(r'bytes=(\d*)-(\d*)', rng.strip()) if not enc else None
        if m and any(m.groups()):
            x, y = m.groups()
            a = int(x) if x else max(0, size - int(y))
            b = min(int(y), size - 1) if x and y else size - 1
            if a >= size or b < a:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{size}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            length = b - a + 1
            self.send_response(206)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(length))
            self.send_header('Content-Range', f'bytes {a}-{b}/{size}')
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Cache-Control', cc)
            self.send_header('ETag', etag)
            self.end_headers()
            if not head:
                with target.open('rb') as f:
                    f.seek(a)
                    rem = length
                    while rem > 0:
                        chunk = f.read(min(rem, 1 << 20))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        rem -= len(chunk)
            return

        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(size))
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', cc)
        self.send_header('ETag', etag)
        if enc:
            self.send_header('Content-Encoding', enc)
        self.end_headers()
        if not head:
            with target.open('rb') as f:
                while chunk := f.read(1 << 20):
                    self.wfile.write(chunk)

    def log_message(self, *args):
        pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    if not ROOT.is_dir() or not (ROOT / 'index.html').is_file():
        sys.exit(f'static_server.py: {ROOT} does not look like a built package (run python3 tools/build_public.py --cdn)')
    print(f'serving static package {ROOT} at http://127.0.0.1:{PORT}/', flush=True)
    Server(('127.0.0.1', PORT), StaticHandler).serve_forever()
