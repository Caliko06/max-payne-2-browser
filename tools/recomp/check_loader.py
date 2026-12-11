#!/usr/bin/env python3
"""R2 loader check: every section the native loader mapped (RN_DUMP=<dir> build/maxpayne2 game/mp2) against the
original PE file in the game folder, outside relocated dwords and IAT slots.

For each of the 27 images: the dump holds [base, base + SizeOfImage) after mapping, relocation (images2.py rebases
build/img, main.c maps it) and import binding. Each section's first min(SizeOfRawData, VirtualSize rounded up to
SectionAlignment) bytes must equal the original file bytes, except the 4 bytes at every base relocation (the rebase
changes them) and the IAT slots (binding writes them). Bytes beyond the raw data must be zero (bss).

Usage: python3 tools/recomp/check_loader.py game/mp2 <dump dir>
"""
import json
import os
import sys

import pefile


def main():
    game, dump = sys.argv[1], sys.argv[2]
    man = json.load(open("census/images.json"))["images"]
    ok = 0
    for name, m in man.items():
        pe = pefile.PE(os.path.join(game, m["file"]))
        raw = open(os.path.join(game, m["file"]), "rb").read()
        mem = open(os.path.join(dump, name), "rb").read()
        skip = set()
        for blk in getattr(pe, "DIRECTORY_ENTRY_BASERELOC", []):
            for e in blk.entries:
                if e.type == 3:
                    skip.update(range(e.rva, e.rva + 4))
        for imp in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
            for i in imp.imports:
                rva = i.address - pe.OPTIONAL_HEADER.ImageBase
                skip.update(range(rva, rva + 4))
        al = pe.OPTIONAL_HEADER.SectionAlignment
        bad, checked = [], 0
        for s in pe.sections:
            va, vs, rs, ro = s.VirtualAddress, s.Misc_VirtualSize, s.SizeOfRawData, s.PointerToRawData
            span = -(-vs // al) * al if vs else rs
            n = min(rs, span, len(mem) - va)     # SizeOfImage ends the dump (a last section's raw padding may pass it)
            for k in range(n):
                if va + k in skip:
                    continue
                checked += 1
                if mem[va + k] != raw[ro + k]:
                    bad.append((s.Name.rstrip(b"\0").decode(), va + k))
                    break
            for k in range(n, min(vs, len(mem) - va)):
                if va + k < len(mem) and mem[va + k]:
                    bad.append((s.Name.rstrip(b"\0").decode() + " bss", va + k))
                    break
        sections = len(pe.sections)
        if bad:
            print(f"FAIL {name}: {bad[:3]}")
        else:
            ok += 1
            print(f"ok   {name}: {sections} sections, {checked} bytes equal")
    print(f"R2 loader byte compare: {ok} of {len(man)} images pass")
    sys.exit(0 if ok == len(man) else 1)


if __name__ == "__main__":
    main()
