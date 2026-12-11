#!/bin/bash
# Bit-for-bit check of host/fast_driver.c against the lifted bodies it replaces (registers, x87 stack and tags, fsw,
# memory) over random fcw precision/rounding and float edge cases. Needs build/gen. Prints one line per function.
set -eu
cd "$(dirname "$0")/../.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
python3 - "$T" <<'PY'
import sys, glob, re
need = dict.fromkeys(re.findall(r"^void f_([0-9a-f]+)_lifted\(Ctx \*c\);", open("host/fast_driver.c").read(), re.M))
found = {}
for p in sorted(glob.glob("build/gen/*.c")):
    if len(found) == len(need):
        break
    t = open(p).read()
    for fn in need:
        if fn in found:
            continue
        h = f"void f_{fn}(Ctx *c) {{\n"
        if h in t:
            i = t.index(h)
            m2 = re.search(r"^void f_[0-9a-f]+\(Ctx \*c\) \{", t[i + len(h):], re.M)
            j = i + len(h) + m2.start() if m2 else len(t)
            found[fn] = t[i:j].replace(h, f"void f_{fn}_lifted(Ctx *c) {{\n", 1)
open(sys.argv[1] + "/lifted.c", "w").write('#include "funcs.h"\n' + "\n".join(found[fn] for fn in need if fn in found))
PY
clang -O1 -w -Ihost -Ibuild/gen -c "$T/lifted.c" -o "$T/l.o" & P1=$!
clang -O3 -w -ffp-contract=off -Ihost -Ibuild/gen -c host/fast_driver.c -o "$T/f.o" & P2=$!
clang -O1 -w -Ihost -Ibuild/gen -c tools/eq/fast_driver_eq.c -o "$T/eq.o" & P3=$!
wait $P1 $P2 $P3
clang -O1 -w "$T/eq.o" "$T/l.o" "$T/f.o" -Wl,-undefined,dynamic_lookup -o "$T/eq"
"$T/eq"
