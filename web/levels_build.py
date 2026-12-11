#!/usr/bin/env python3
"""web/levels.html: every level of levels.txt, its link into the game, its browser screenshot and its status.

Inputs (all read-only for this script):
  census/levels/sweep.tsv       native sweep: 29 rows, load + first trap (lane SWEEP)
  build/sweep/ras/47_levels.txt levels.txt: the .ldb each section loads (optional; falls back to the sweep row)
  build/levels/<section>.json   one row per browser run: web/levels_capture.mjs writes these after driving the page
  build/levels/<section>.png    the canvas a few seconds into the level

Output: web/levels/<section>.jpg (the shot, 800 px) and web/levels.html. Both are committed, so the page opens for the
maintainer with no extra steps. Re-run after a capture: python3 web/levels_build.py

Usage: python3 web/levels_build.py [--out web/levels.html] [--shots web/levels] [--no-thumbs]
"""
import json, os, re, subprocess, sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SWEEP = os.path.join(ROOT, "census/levels/sweep.tsv")
SWEEP_FRESH = os.path.join(ROOT, "build/levels/native.tsv")   # a newer sweep pulled from the Air (same columns)
LEVELS_TXT = os.path.join(ROOT, "build/sweep/ras/47_levels.txt")
LABELS = os.path.join(ROOT, "census/levels/web_labels.tsv")   # section<TAB>status<TAB>note: labels I checked by eye
CAPTURES = os.path.join(ROOT, "build/levels")
OUT_HTML = os.path.join(ROOT, "web/levels.html")
SHOTS = os.path.join(ROOT, "web/levels")
THUMB_W = 800

STATUS = {                       # label, one-line meaning, css class
    "3d": ("3D frame", "level geometry on screen through the game's camera", "ok"),
    "graphic-novel": ("graphic novel", "panels on screen, no 3D camera set", "comic"),
    "loads": ("loads", "level database read, nothing drawn yet", "part"),
    "error": ("error", "the game stopped with this exception", "bad"),
    "no-level-read": ("no level", "gm_init sent, the level database was never read", "bad"),
    "no-jump": ("not started", "the page never sent gm_init", "none"),
    "unknown": ("not captured", "no browser run yet", "none"),
}


def sweep_rows():
    src = SWEEP
    if os.path.exists(SWEEP_FRESH) and (not os.path.exists(SWEEP) or os.path.getmtime(SWEEP_FRESH) > os.path.getmtime(SWEEP)):
        src = SWEEP_FRESH
    rows = {}
    if not os.path.exists(src):
        return rows
    head = None
    for line in open(src, encoding="utf-8", errors="replace").read().split("\n"):
        if not line.strip():
            continue
        cols = line.split("\t")
        if head is None:
            head = cols
            continue
        r = dict(zip(head, cols))
        rows[r.get("level", "")] = r
    return rows


def ldb_of():
    """section -> .ldb its [Properties] names (levels.txt)"""
    out = {}
    if not os.path.exists(LEVELS_TXT):
        return out
    sec = None
    for line in open(LEVELS_TXT, encoding="latin-1"):
        line = line.rstrip("\r\n")
        m = re.match(r"^\[(\w+)\]$", line)          # column 0 only: [Properties] and friends are nested, indented
        if m:
            sec = m.group(1)
        m = re.match(r"\s*Level\s*=\s*([^;]+);", line)
        if m and sec:
            out[sec] = m.group(1).strip()
    return out


def captures():
    """section -> capture record (levels_capture.mjs json; summary.json is the merged copy)"""
    caps = {}
    path = os.path.join(CAPTURES, "summary.json")
    if os.path.exists(path):
        for sec, r in json.load(open(path)).get("levels", {}).items():
            caps[sec] = r
    for f in sorted(os.listdir(CAPTURES)) if os.path.isdir(CAPTURES) else []:
        if f.endswith(".json") and f != "summary.json":
            r = json.load(open(os.path.join(CAPTURES, f)))
            caps[r.get("section", f[:-5])] = r
    return caps


def labels():
    """section -> (status, note): a status settled by looking at the shot, where the console alone cannot tell."""
    out = {}
    if not os.path.exists(LABELS):
        return out
    for line in open(LABELS, encoding="utf-8").read().split("\n"):
        if not line.strip() or line.startswith("#"):
            continue
        c = line.split("\t")
        if len(c) >= 2:
            out[c[0]] = (c[1], c[2] if len(c) > 2 else "")
    return out


def build_stamp():
    """what was under the page when the shots were taken"""
    wasm = os.path.join(ROOT, "build/web/maxpayne2.wasm")
    t = datetime.fromtimestamp(os.path.getmtime(wasm), timezone.utc).astimezone() if os.path.exists(wasm) else None
    head = subprocess.run(["git", "-C", ROOT, "log", "-1", "--format=%h %s"], capture_output=True, text=True).stdout.strip()
    return t, head


def thumb(src, dst):
    if not (os.path.exists(src) and (not os.path.exists(dst) or os.path.getmtime(src) > os.path.getmtime(dst))):
        return os.path.exists(dst)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    r = subprocess.run(["sips", "-Z", str(THUMB_W), "-s", "format", "jpeg", "-s", "formatOptions", "74", src, "--out", dst],
                       capture_output=True)
    return r.returncode == 0 and os.path.exists(dst)


def clean(s):
    return re.sub(r"\s+", " ", (s or "").replace("|", " ")).strip()


def native_status(row):
    """the native sweep's verdict, in one phrase"""
    if not row:
        return "no native row"
    if row.get("exception"):
        m = re.search(r"Invalid data read from an R_MemoryFile\(\"([^\"]+)\"\)", row["exception"])
        return ("native: throws " + m.group(1)) if m else ("native: " + clean(row["exception"])[:90])
    n = row.get("presents_after_load", "")
    if n and n.isdigit() and int(n) > 0:
        return f"native: loads, {int(n):,} frames after load"
    if row.get("load_completed") == "yes":
        return "native: loads, frame count missing"
    return "native: " + (clean(row.get("stop")) or row.get("load_completed") or "no verdict")


def esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


def main():
    args = sys.argv[1:]
    no_thumbs = "--no-thumbs" in args
    sweep, ldbs, caps, eyes = sweep_rows(), ldb_of(), captures(), labels()
    nat_src = "build/levels/native.tsv" if os.path.exists(SWEEP_FRESH) and (
        not os.path.exists(SWEEP) or os.path.getmtime(SWEEP_FRESH) > os.path.getmtime(SWEEP)) else "census/levels/sweep.tsv"
    wasm_t, head = build_stamp()

    # levels.txt order: the sweep keeps it; anything captured but missing from it still shows up, at the end.
    order = [l for l in sweep.keys()]
    for sec in caps:
        if sec not in order:
            order.append(sec)

    cards, counts = [], {}
    for i, sec in enumerate(order, 1):
        row, cap = sweep.get(sec, {}), caps.get(sec, {})
        st = cap.get("status", "unknown")
        eye = eyes.get(sec)
        if eye:
            st = eye[0]
        label, meaning, cls = STATUS.get(st, STATUS["unknown"])
        counts[cls] = counts.get(cls, 0) + 1
        shot_rel = "/levels/" + sec + ".jpg"
        shot_src = None
        for cand in (cap.get("shot2"), cap.get("shot")):
            if not cand:
                continue
            p = cand if cand.startswith("build/") else \
                os.path.join(ROOT, cand.lstrip("/").replace("levels/", "build/levels/", 1))
            if os.path.exists(p):
                shot_src = os.path.join(ROOT, p) if not os.path.isabs(p) else p
                break
        have = False
        if shot_src:
            dst = os.path.join(SHOTS, sec + ".jpg")
            have = os.path.exists(dst) if no_thumbs else thumb(shot_src, dst)

        title = sec.replace("_", " ")
        kind = "survival" if sec.endswith("_Survival") else "story"
        bits = []
        if cap:
            bits.append(f"{cap.get('presentsAfterLoad', cap.get('presents', 0))} frames after load")
            if cap.get("camAfterLoad"):
                bits.append(f"{cap['camAfterLoad']} camera readings")
            if cap.get("secs"):
                bits.append(f"captured in {cap['secs']:.0f} s")
        if eye and eye[1]:
            bits.insert(0, eye[1])
        evid = " · ".join(bits)
        why = "" if st == "unknown" else (meaning + ((" · " + evid) if evid else ""))
        err = clean(cap.get("exception") or cap.get("stop") or "") if st in ("error", "no-level-read", "no-jump") else ""

        img = (f'<a class="shot" href="{shot_rel}" target="_blank" rel="noopener">'
               f'<img src="{shot_rel}" alt="{esc(title)} in the browser" loading="lazy" width="800" height="600">'
               f'</a>' if have else
               '<div class="shot empty"><span>no browser shot yet</span></div>')
        cards.append(f"""
    <article class="card {cls}" data-status="{cls}" id="{sec}">
      <header>
        <span class="n">{i:02d}</span>
        <h2>{esc(title)}</h2>
        <span class="pill {cls}">{esc(label)}</span>
      </header>
      {img}
      <p class="meta"><span class="ldb">{esc(ldbs.get(sec, "—"))}</span><span class="arch">{esc((row.get("archive") or "").split()[0] or "—")} · {kind}</span></p>
      {f'<p class="why">{esc(why)}</p>' if why else ''}
      {f'<p class="err">{esc(err[:220])}</p>' if err else ''}
      <p class="nat">{esc(native_status(row))}</p>
      <a class="open" href="/?level={esc(sec)}" target="_blank" rel="noopener">Open in the game &rarr;</a>
    </article>""")

    n = len(order)
    captured = sum(1 for s in order if s in caps)
    ok = counts.get("ok", 0)
    comic = counts.get("comic", 0)
    bad = counts.get("bad", 0)
    stamp = f"{wasm_t:%Y-%m-%d %H:%M}" if wasm_t else "no build/web/maxpayne2.wasm"
    gen = datetime.now().strftime("%Y-%m-%d %H:%M")
    cap_at = ""
    cpath = os.path.join(CAPTURES, "summary.json")
    if os.path.exists(cpath):
        try:
            t = datetime.fromisoformat(json.load(open(cpath)).get("at", ""))
            cap_at = t.astimezone().strftime("%Y-%m-%d %H:%M")
        except Exception:
            cap_at = ""
    html = PAGE.format(cards="".join(cards), n=n, captured=captured, ok=ok, comic=comic, bad=bad,
                       stamp=stamp, head=esc(head), gen=gen, never=n - captured,
                       cap_at=cap_at or "no run yet", nat_src=esc(nat_src))
    open(OUT_HTML, "w", encoding="utf-8").write(html)
    print(f"{OUT_HTML}: {n} levels, {captured} captured, 3D {ok}, comic {comic}, failed {bad}, thumbs {SHOTS}")


PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Max Payne 2 · level gallery</title>
<link rel="icon" href="data:,">
<style>
  :root {{
    --bg: #0b0b0c; --panel: #141416; --line: #2a2a2e; --ink: #e8e4dc; --dim: #8b8781;
    --red: #c8202a; --ok: #46b36b; --comic: #d9a03c; --part: #5794c9; --bad: #d9484f; --none: #6b6b70;
  }}
  * {{ box-sizing: border-box; }}
  html, body {{ margin: 0; background: var(--bg); color: var(--ink); }}
  body {{ font: 15px/1.45 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }}
  a {{ color: inherit; }}
  .wrap {{ max-width: 1440px; margin: 0 auto; padding: 28px 24px 64px; }}
  header.top {{ display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px;
    border-bottom: 2px solid var(--line); padding-bottom: 18px; }}
  h1 {{ font-size: clamp(26px, 4vw, 44px); line-height: .95; letter-spacing: -.02em; margin: 0 0 6px; text-transform: uppercase; font-weight: 800; }}
  h1 em {{ color: var(--red); font-style: normal; }}
  .sub {{ color: var(--dim); max-width: 62ch; margin: 0; font-size: 13.5px; }}
  .stats {{ display: flex; gap: 10px; flex-wrap: wrap; }}
  .stat {{ background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; min-width: 84px; }}
  .stat b {{ display: block; font-size: 22px; line-height: 1.1; font-variant-numeric: tabular-nums; }}
  .stat span {{ color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }}
  .bar {{ display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 18px 0 22px; }}
  .bar button {{ background: var(--panel); color: var(--ink); border: 1px solid var(--line); border-radius: 999px;
    padding: 7px 14px; font: inherit; font-size: 13px; cursor: pointer; }}
  .bar button[aria-pressed="true"] {{ background: var(--ink); color: #000; border-color: var(--ink); }}
  .bar .note {{ color: var(--dim); font-size: 12px; margin-left: auto; }}
  .grid {{ display: grid; gap: 20px; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); }}
  .card {{ background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 12px 14px;
    display: flex; flex-direction: column; gap: 8px; }}
  .card header {{ display: flex; align-items: center; gap: 8px; }}
  .card h2 {{ font-size: 15.5px; margin: 0; letter-spacing: .01em; font-weight: 650; flex: 1; }}
  .card .n {{ color: var(--dim); font-variant-numeric: tabular-nums; font-size: 12px; }}
  .pill {{ font-size: 10.5px; text-transform: uppercase; letter-spacing: .09em; padding: 3px 8px; border-radius: 999px;
    border: 1px solid currentColor; white-space: nowrap; }}
  .pill.ok {{ color: var(--ok); }} .pill.comic {{ color: var(--comic); }} .pill.part {{ color: var(--part); }}
  .pill.bad {{ color: var(--bad); }} .pill.none {{ color: var(--none); }}
  .shot {{ display: block; border-radius: 8px; overflow: hidden; background: #000; aspect-ratio: 4 / 3; position: relative; }}
  .shot img {{ width: 100%; height: 100%; object-fit: cover; display: block; }}
  .shot.empty {{ display: grid; place-items: center; border: 1px dashed var(--line); aspect-ratio: auto; height: 120px;
    background: repeating-linear-gradient(135deg, #101011 0 12px, #0c0c0d 12px 24px); }}
  .shot.empty span {{ color: var(--none); font-size: 12px; letter-spacing: .06em; text-transform: uppercase; }}
  .meta {{ display: flex; justify-content: space-between; gap: 8px; margin: 0; font-size: 11.5px; color: var(--dim);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
  .why {{ margin: 0; font-size: 12.5px; color: var(--dim); }}
  .err {{ margin: 0; font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #f0b7b9;
    background: #1c0f10; border-left: 2px solid var(--bad); padding: 6px 8px; border-radius: 0 6px 6px 0; }}
  .nat {{ margin: 0; font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #6f6f75; }}
  .open {{ margin-top: auto; align-self: flex-start; text-decoration: none; font-size: 12.5px; font-weight: 600;
    color: var(--ink); border-bottom: 1px solid var(--red); padding-bottom: 1px; }}
  .open:hover {{ color: var(--red); }}
  footer {{ margin-top: 40px; border-top: 1px solid var(--line); padding-top: 16px; color: var(--dim); font-size: 12.5px; }}
  footer code {{ color: var(--ink); }}
  @media (prefers-reduced-motion: no-preference) {{ .card {{ transition: border-color .15s ease; }} .card:hover {{ border-color: #3d3d44; }} }}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <h1>Max Payne 2 <em>· level gallery</em></h1>
      <p class="sub">All {n} sections of <code>levels.txt</code> from <code>MP2_Data.ras</code>, each started in the browser with
        <code>?level=&lt;section&gt;</code> through the game's own script messages, each with the frame headless Chrome saw a few
        seconds into it. Click a level to open it in the game.</p>
    </div>
    <div class="stats">
      <div class="stat"><b>{n}</b><span>levels</span></div>
      <div class="stat"><b>{captured}</b><span>captured</span></div>
      <div class="stat"><b>{ok}</b><span>3D frame</span></div>
      <div class="stat"><b>{comic}</b><span>comic</span></div>
      <div class="stat"><b>{bad}</b><span>failed</span></div>
    </div>
  </header>
  <div class="bar">
    <button data-f="all" aria-pressed="true">All {n}</button>
    <button data-f="ok" aria-pressed="false">3D frame</button>
    <button data-f="comic" aria-pressed="false">Graphic novel</button>
    <button data-f="bad" aria-pressed="false">Failed</button>
    <button data-f="none" aria-pressed="false">No shot</button>
    <span class="note">wasm build {stamp} · shots {cap_at} · page {gen}</span>
  </div>
  <main class="grid">{cards}
  </main>
  <footer>
    <p>Shots: <code>node web/levels_capture.mjs --url http://127.0.0.1:5296/ --levels all --conc 2</code> drives
    <code>Chrome for Testing (`CHROME_PATH`, else Playwright's own)</code> over the WebAssembly build and keeps the canvas plus the console
    (<code>build/levels/</code>). Page: <code>python3 web/levels_build.py</code>. Serve:
    <code>python3 web/levels_serve.py game/mp2 5296</code> &rarr; <a href="/levels.html">/levels.html</a>, game at <a href="/">/</a>.</p>
    <p>Native column: <code>{nat_src}</code> (lane SWEEP, arm64 build, same levels started with RN_JUMP).
    Page under git <code>{head}</code>; {never} level(s) still without a browser shot.</p>
  </footer>
</div>
<script>
  const cards = [...document.querySelectorAll('.card')];
  for (const b of document.querySelectorAll('.bar button')) b.addEventListener('click', () => {{
    for (const o of document.querySelectorAll('.bar button')) o.setAttribute('aria-pressed', String(o === b));
    const f = b.dataset.f;
    for (const c of cards) c.style.display = (f === 'all' || c.dataset.status === f) ? '' : 'none';
  }});
</script>
</body>
</html>
"""

if __name__ == "__main__":
    main()
