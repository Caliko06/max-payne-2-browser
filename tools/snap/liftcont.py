#!/usr/bin/env python3
"""Lift return-address continuations ("eh"-kind entries: a lifted entry, never a call boundary) into <out>/cont.c and write
<out>/table.c = build/gen/table.c + those entries (host/snap.c restore). Usage: liftcont.py <out dir> <hex addr>..."""
import json, re, sys, os
sys.path.insert(0, "tools/recomp")
import build
MAN = json.load(open("census/images.json"))["images"]
OUT = sys.argv[1]
addrs = sorted({int(a, 16) for a in sys.argv[2:]})
have = set(int(x, 16) for x in re.findall(r"0x([0-9a-f]+)", open("build/gen/table.c").read().split("rn_fn_addr[] = {")[1].split("}")[0]))
src, new = [], []
for a in addrs:
    if a in have: print(f"{a:#x}: already an entry"); continue
    name = next(n for n, v in MAN.items() if int(v["base"], 16) <= a < int(v["base"], 16) + int(v["size"], 16))
    build.init(name)
    build.FUNCS[a] = "eh"
    e, s, info, cover, err = build.work(a)
    if err: sys.exit(f"{a:#x} ({name}): {err}")
    print(f"{a:#x} ({name}): {s.count(';')} statements, traps {len(info['traps'])}")
    src.append(s); new.append(a)
os.makedirs(OUT, exist_ok=True)
open(f"{OUT}/cont.c", "w").write('#include "funcs.h"\n' + "".join(f"void f_{a:x}(Ctx *c);\n" for a in new) + "\n".join(src))
t = open("build/gen/table.c").read()
head, rest = t.split("const uint32_t rn_fn_count = ", 1)
allv = sorted(have | set(new))
body = (f"const uint32_t rn_fn_count = {len(allv)};\n"
        "const uint32_t rn_fn_addr[] = {" + ",".join(f"0x{e:x}" for e in allv) + "};\n" +
        "".join(f"void f_{a:x}(Ctx *c);\n" for a in new) +
        "void (*const rn_fn_ptr[])(Ctx *) = {" + ",".join(f"f_{e:x}" for e in allv) + "};\n")
tail = rest.split("};\n", 2)[2]     # after rn_fn_addr and rn_fn_ptr
open(f"{OUT}/table.c", "w").write(head + body + tail)
print(f"table: {len(allv)} entries ({len(new)} new)")
