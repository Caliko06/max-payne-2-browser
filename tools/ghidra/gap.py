#!/usr/bin/env python3
"""Functions the Ghidra corpus (build/re, tools/ghidra/mapall.sh) has behind a pointer that nothing lifts: not in
census/fn and not in the continuation lists build.py adds. Each line is a candidate STOP "no lifted function".
Relocated images count only relocated pointers; the exe (no relocations) counts raw dword matches.
Usage: python3 tools/ghidra/gap.py"""
import csv, glob, os, struct
import pefile

os.chdir(os.path.join(os.path.dirname(__file__), "..", ".."))
csv.field_size_limit(10**9)
SKIP = {"binkw32.dll", "oleacc.dll"}     # host HLE, never lifted (tools/recomp/build.py)
extra = {}
for p in ("census/eh/aux_continuations.txt", "census/eh/snap_continuations.txt"):
    for line in open(p):
        a, _, image = line.split()
        extra.setdefault(image, set()).add(int(a, 16))
total = 0
for m in sorted(glob.glob("build/re/rea/map/*.tsv")):
    img = os.path.basename(m)[:-4]
    if img in SKIP:
        continue
    found = {int(r.split("\t")[0], 16) for r in open(m).read().splitlines()[1:]}
    have = {int(r.split()[0], 16) for r in open(f"census/fn/{img}_functions.tsv") if r.strip()} | extra.get(img, set())
    pe = pefile.PE("build/img/" + img)
    base, mem = pe.OPTIONAL_HEADER.ImageBase, pe.get_memory_mapped_image()
    rel = [base + e.rva for b in getattr(pe, "DIRECTORY_ENTRY_BASERELOC", []) for e in b.entries if e.type == 3]
    if rel:
        pointed = {struct.unpack_from("<I", mem, r - base)[0] for r in rel}
    else:
        blob = open("build/img/" + img, "rb").read()
        pointed = {a for a in found - have if struct.pack("<I", a) in blob}
    left = sorted((found - have) & pointed)
    total += len(left)
    if left:
        print(img, len(left), " ".join(f"{a:08x}" for a in left))
print("total", total)
