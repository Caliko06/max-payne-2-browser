#!/usr/bin/env python3
"""Real-play table from the web/progress.js ledger (build/logs/progress.ndjson, written by web/serve.py POST /progress).
A chapter is finished by real play when the guest's own level went from it to the next story chapter with no injection
(rnCheat/rnScript/rnLevel, milestone jump, ?cheats/?level start) in the segment. Usage: python3 tools/progress_table.py [ndjson]"""
import json, sys, collections
src = sys.argv[1] if len(sys.argv) > 1 else "build/logs/progress.ndjson"
rows = [json.loads(l) for l in open(src) if l.strip().startswith("{")]
real = collections.defaultdict(list)
seen = collections.Counter(r["level"] for r in rows if r["ev"] == "enter")
for r in rows:
    if r["ev"] == "chapter_real":
        real[r["level"]].append(r)
print(f"{len(rows)} events, {len({r['session'] for r in rows})} sessions, {sum(map(len, real.values()))} chapters finished by real play")
print("chapter\tentered\treal_finishes\tbest_s\treloads\tstops")
for lv in sorted(set(seen) | set(real)):
    f = real.get(lv, [])
    print(f"{lv}\t{seen[lv]}\t{len(f)}\t{min((x['secs'] for x in f), default='')}\t{sum(x['reloads'] for x in f)}\t{sum(x['stops'] for x in f)}")
