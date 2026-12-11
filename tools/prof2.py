#!/usr/bin/env python3
"""Symbolizes RN_PROF samples (host/main.c) with proper upper bound (system/dylib PCs stay separate)
and annotates lifted functions f_<hex> with guest image name from census/images.json.
Usage: python3 tools/prof2.py <prof file> [from_s] [to_s] [top] [binary]"""
import bisect, collections, json, os, struct, subprocess, sys

raw = open(sys.argv[1], "rb").read()
lo = int(sys.argv[2]) if len(sys.argv) > 2 else 0
hi = int(sys.argv[3]) if len(sys.argv) > 3 else 1 << 30
top = int(sys.argv[4]) if len(sys.argv) > 4 else 40
binary = sys.argv[5] if len(sys.argv) > 5 else "build/maxpayne2"

# Load guest image ranges.
imgs = []
if os.path.exists("census/images.json"):
    m = json.load(open("census/images.json"))
    for name, info in m["images"].items():
        b = int(info["base"], 16) if isinstance(info["base"], str) else info["base"]
        s = int(info["size"], 16) if isinstance(info["size"], str) else info["size"]
        imgs.append((b, b + s, name))

def guest_img(sym):
    s = sym.lstrip("_")
    if s.startswith("f_"):
        try:
            a = int(s[2:], 16)
            for b, e, name in imgs:
                if b <= a < e:
                    return f"{name}+0x{a-b:x}"
        except ValueError:
            pass
    return "host"

syms = []
for ln in subprocess.run(["nm", "-n", "--defined-only", binary], capture_output=True, text=True).stdout.splitlines():
    parts = ln.split()
    if len(parts) < 3:
        continue
    a, t, n = parts[:3]
    if t in "tTwW":
        syms.append((int(a, 16), n))
addrs = [a for a, _ in syms]
# Upper bound of binary text: last symbol + 64 KB.
max_addr = addrs[-1] + 0x10000

_, _, mark = struct.unpack_from("<IIQ", raw, 0)
base = mark - next(a for a, n in syms if n.lstrip("_") == "prof_write")

cnt = collections.Counter()
by_img = collections.Counter()
total = 0
for k in range(16, len(raw) // 16 * 16, 16):
    sec, _, rip = struct.unpack_from("<IIQ", raw, k)
    if lo <= sec < hi:
        rel = rip - base
        if rel < addrs[0] or rel > max_addr:
            name = "(ext/system)"
            img = "system"
        else:
            i = bisect.bisect_right(addrs, rel) - 1
            name = syms[i][1] if i >= 0 else "?"
            img = guest_img(name).split("+")[0]
        cnt[name] += 1
        by_img[img] += 1
        total += 1

print(f"{total} samples in [{lo}, {hi}) s")
if not total:
    sys.exit(0)
print("\nBy image / bucket:")
for k, c in by_img.most_common(12):
    print(f"  {c:7d} {100 * c / total:5.1f}%  {k}")
print(f"\nTop {top} functions:")
for n, c in cnt.most_common(top):
    tag = guest_img(n) if n != "(ext/system)" else "system"
    print(f"  {c:7d} {100 * c / total:5.1f}%  {n:28s}  [{tag}]")
