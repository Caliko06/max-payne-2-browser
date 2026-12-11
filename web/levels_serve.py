#!/usr/bin/env python3
"""The level gallery's own server: web/serve.py with a private page log, so a capture run never touches another lane's
build/logs/web_page.log. Same routes, same COOP/COEP, same game folder.

python3 web/levels_serve.py game/mp2 5296            # ./build/web  (RN_WEBOUT picks another build)
"""
import importlib.util, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.argv = [os.path.join(ROOT, "web", "serve.py")] + sys.argv[1:]
spec = importlib.util.spec_from_file_location("mp2serve", sys.argv[0])
serve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve)

serve.LOG = os.path.join(ROOT, "build", "logs", "web_levels_page.log")
os.makedirs(os.path.dirname(serve.LOG), exist_ok=True)
print(f"level gallery server: http://127.0.0.1:{serve.PORT}/ (out {serve.OUT}, page log {serve.LOG})", flush=True)
serve.S(("127.0.0.1", serve.PORT), serve.H).serve_forever()
