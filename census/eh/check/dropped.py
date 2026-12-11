# build.py lift_image drops a "data" entry that lies inside an instruction of any lifted body (the `inside` set).
# Recompute `inside` with build.py's own work() coverage (body only) and list EH targets it would drop.
import sys, json, collections, multiprocessing as mp
sys.path.insert(0, "tools/recomp"); sys.path.insert(0, sys.argv[1])
import build
def cov(e):
    try:
        return [(a, i.size) for a, i in build.L.body(e)[0].items()] if build.FUNCS[e] != "data" else []
    except Exception:
        return []
def main():
  tg = collections.defaultdict(dict)
  for l in open("census/eh/catch_funclets.tsv"):
      if l.startswith("#"): continue
      r = l.split("\t"); tg[r[0]][int(r[1], 16)] = r[2]
  tot = collections.Counter()
  for name in [n for n in build.MAN["images"] if n not in build.SKIP]:
      funcs = build.functions(name)
      with mp.Pool(2, initializer=build.init, initargs=(name,)) as p:
          res = p.map(cov, sorted(funcs), chunksize=256)
      inside = set()
      for c in res:
          for a, n in c: inside.update(range(a + 1, a + n))
      drop = sorted(t for t in tg[name] if funcs.get(t) == "data" and t in inside)
      tot["eh_targets"] += len(tg[name]); tot["dropped"] += len(drop)
      print(f"{name}: EH targets {len(tg[name])}, data-kind {sum(1 for t in tg[name] if funcs.get(t)=='data')}, would be dropped {len(drop)} {[hex(x)+':'+tg[name][x] for x in drop[:8]]}", flush=True)
  print(dict(tot))

if __name__ == "__main__":
    main()
