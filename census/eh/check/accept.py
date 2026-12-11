# Acceptance: the hooked build.functions() (census/eh/lift_hook.diff applied to a scratch copy) reads aux_continuations.txt,
# then build.py's own per-entry work (Lifter.lift + Lifter.body) runs on every aux entry. Repo files untouched.
import collections, sys, os
sys.path.insert(0, "tools/recomp"); sys.path.insert(0, sys.argv[1])
import build                                    # the scratch copy with the hook (first on sys.path)
assert "census/eh/aux_continuations.txt" in open(build.__file__).read(), build.__file__
aux = collections.defaultdict(list)
for l in open("census/eh/aux_continuations.txt"):
    a, k, img = l.split(); aux[img].append(int(a, 16))
tot = ok = 0; fail = []; traps = collections.Counter()
for name, entries in aux.items():
    base = {int(l.split()[0], 16) for l in open(f"census/fn/{name}_functions.tsv")}
    build.init(name)                            # FUNCS = functions(name) (hooked), L = Lifter(image, FUNCS)
    got = {e for e, k in build.FUNCS.items() if k == "eh"}
    print(f"{name}: functions() read {len(build.FUNCS)} = census {len(base)} + eh {len(got)} (aux lines {len(entries)})")
    for e in entries:
        tot += 1
        r = build.work(e)                       # (e, src, info, cover, err): exactly what lift_image maps
        if r[4] or not r[1]: fail.append((name, hex(e), r[4]))
        else:
            ok += 1; traps.update(t.split(" 0x")[0] for t in r[2]["traps"])
print(f"lifted {ok} of {tot} aux entries; Unsupported {len(fail)} {fail[:5]}; trap sites {dict(traps)}")
