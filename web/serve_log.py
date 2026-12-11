#!/usr/bin/env python3
"""web/serve.py with a per-request log, for the load-time lane: every GET with its Range, status, bytes and milliseconds,
so a level load's read count, bytes and serialized wait can be totaled from the server side (the guest reads synchronously).

Usage: RN_REQLOG=build/logs/req_5298.log python3 web/serve_log.py game/mp2 5298
Same routes and headers as web/serve.py (this only wraps its handler).
"""
import importlib.util, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("serve", os.path.join(HERE, "serve.py"))
serve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve)          # reads sys.argv: game folder and port, as web/serve.py does
LOG = os.environ.get("RN_REQLOG", "build/logs/req.log")
os.makedirs(os.path.dirname(LOG) or ".", exist_ok=True)
fh = open(LOG, "a", buffering=1)


class L(serve.H):
    def do_GET(self):
        t = time.perf_counter()
        rng = self.headers.get("Range") or "-"
        code = 0
        orig = self.send_response

        def keep(c, *a, **k):
            nonlocal code
            code = c
            return orig(c, *a, **k)
        self.send_response = keep
        try:
            super().do_GET()
        finally:
            ms = (time.perf_counter() - t) * 1000
            fh.write(f"{t:.3f} {ms:8.2f} {code} {self.path} {rng}\n")


if __name__ == "__main__":
    print(f"serving (reqlog {LOG}) http://127.0.0.1:{serve.PORT}/", flush=True)
    serve.S(("127.0.0.1", serve.PORT), L).serve_forever()
