# Name the exe catch funclets rv4102's own inventory lacks, using rv4102's own scanner (MIT), then join with census/eh.
import sys, os
sys.path.insert(0, "ref/rv4102/tools"); sys.path.insert(0, "ref/rv4102/lift")
import continuations as C
img, res, fun, missing, nfi, nst = C.scan("game/mp2/MaxPayne2.exe", sys.argv[1])
mine = {l.split("\t")[1]: l.rstrip("\n").split("\t") for l in open("census/eh/catch_funclets.tsv") if l.startswith("maxpayne2.exe")}
print("rv4102 FuncInfo", nfi, "missing", {k: len(v) for k, v in missing.items()})
for a in missing["catch"]:
    r = mine.get("%08x" % a)
    print("%08x" % a, "eh2:", r[2] if r else "NOT FOUND", "census_kind:", r[3] if r else "-", "boundary:", r[4] if r else "-")
