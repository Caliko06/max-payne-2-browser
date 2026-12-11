#!/usr/bin/env python3
"""Freeze the Max Payne 2 install into census/ (hashes, PE facts, imports, opcodes).

Usage: python3 tools/census.py game/mp2 census
Reads only; writes json/tsv under the census directory.
"""
import hashlib
import json
import os
import sys
from collections import Counter

import pefile
from capstone import Cs, CS_ARCH_X86, CS_GRP_JUMP, CS_MODE_32

MODULES = [
    "maxpayne2.exe", "rlmfc.dll", "grphmfc.dll", "e2mfc.dll", "sndmfc.dll",
    "kf2mfc.dll", "psyslibmfc.dll", "t_graphmfc.dll", "sysinfo.dll", "eax.dll",
    "x_shareddbmfc.dll", "x_helpersmfc.dll", "x_messagemfc.dll", "x_levelmfc.dll",
    "x_levelruntimemfc.dll", "x_physicalsimulationmfc.dll", "x_audiomfc.dll",
    "x_modesmfc.dll", "x_basicmodesmfc.dll", "x_inputmfc.dll",
    "x_gameobjectsmfc.dll", "e2driver/e2_d3d8_driver_mfc.dll",
    "e2driver/binkw32.dll", "mfc71.dll", "msvcp71.dll", "msvcr71.dll", "oleacc.dll",
]

X87 = {f"f{op}" for op in "ld st stp ld1 ldpi ldln2 ld2 lg2 l2t lg z patan ptg2 ptg2p "
       "add sub mul div rndint scale sqrt abs chs pren tst ldconst stsw stcw "
       "environ save restore cw sw".split()} | {
    "fbld", "fbstp", "fist", "fistp", "fisttp", "fistpll", "fild", "fildll",
    "ficom", "ficomp", "fcom", "fcomp", "fcompp", "fcomp3", "fcomp5", "fucom",
    "fucomp", "fucompp", "fxch", "fdecstp", "fincstp", "ffree", "fnop", "fwait",
    "wait", "fnstsw", "fstsw", "fnstcw", "fstcw", "fnclex", "fclex", "fninit",
    "finit", "fxsave", "fxrstor", "fxtract", "fpren", "fyl2x", "fyl2xp1",
}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def rva_sections(pe):
    return [s for s in pe.sections if s.Characteristics & 0x20000000]


def census(root, out):
    os.makedirs(out, exist_ok=True)
    hashes = {}
    images = {}
    imports = []
    opcounts = {}
    md = Cs(CS_ARCH_X86, CS_MODE_32)
    md.detail = True

    for rel in MODULES:
        path = os.path.join(root, rel)
        name = os.path.basename(rel).lower()
        hashes[rel] = {"sha256": sha256(path), "size": os.path.getsize(path)}
        pe = pefile.PE(path, fast_load=True)
        pe.parse_data_directories(directories=[
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"],
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_EXPORT"],
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_BASERELOC"],
        ])
        host_imports, guest_names = 0, set()
        for entry in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
            dll = entry.dll.decode(errors="replace")
            for imp in entry.imports:
                sym = imp.name.decode(errors="replace") if imp.name else f"#{imp.ordinal}"
                imports.append((rel, dll, sym, f"{imp.address:#x}"))
                host_imports += 1
        exps = getattr(pe, "DIRECTORY_ENTRY_EXPORT", None)
        n_exp = len(exps.symbols) if exps else 0
        if exps:
            guest_names = {s.name.decode(errors="replace") for s in exps.symbols if s.name}
        n_reloc = 0
        if hasattr(pe, "DIRECTORY_ENTRY_BASERELOC"):
            for b in pe.DIRECTORY_ENTRY_BASERELOC:
                n_reloc += len(b.entries)
        sections = [{
            "name": s.Name.rstrip(b"\0").decode(errors="replace"),
            "va": f"{pe.OPTIONAL_HEADER.ImageBase + s.VirtualAddress:#x}",
            "vsize": s.Misc_VirtualSize,
            "raw": s.SizeOfRawData,
            "flags": f"{s.Characteristics:#010x}",
        } for s in pe.sections]
        images[name] = {
            "file": rel,
            "base": f"{pe.OPTIONAL_HEADER.ImageBase:#x}",
            "image_size": f"{pe.OPTIONAL_HEADER.SizeOfImage:#x}",
            "entry": f"{pe.OPTIONAL_HEADER.ImageBase + pe.OPTIONAL_HEADER.AddressOfEntryPoint:#x}",
            "dll": bool(pe.FILE_HEADER.Characteristics & 0x2000),
            "imports": host_imports,
            "exports": n_exp,
            "relocs": n_reloc,
            "sections": sections,
        }
        # opcode sweep over executable sections
        cnt = Counter()
        for sec in rva_sections(pe):
            data = sec.get_data()
            base = pe.OPTIONAL_HEADER.ImageBase + sec.VirtualAddress
            for ins in md.disasm(data, base):
                m = ins.mnemonic
                cnt["total"] += 1
                if m.startswith("f") or m in ("wait",) or m.startswith("fx"):
                    cnt["x87"] += 1
                if any(m.startswith(p) for p in ("padd", "psub", "pmul", "pand", "por",
                                                 "pxor", "pcmp", "pack", "punc", "punp",
                                                 "pav", "pmax", "pmin", "movq", "movd",
                                                 "psll", "psrl", "psra", "pshuf", "emms",
                                                 "pins", "pext", "pmadd", "psad", "pshufd")):
                    cnt["mmx_sse"] += 1
                if m in ("cpuid", "rdtsc", "int3", "ud2", "syscall", "int"):
                    cnt[m] += 1
        opcounts[rel] = dict(cnt)
        pe.close()

    with open(os.path.join(out, "hashes.json"), "w") as f:
        json.dump(hashes, f, indent=1, sort_keys=True)
    with open(os.path.join(out, "images.json"), "w") as f:
        json.dump(images, f, indent=1, sort_keys=True)
    with open(os.path.join(out, "imports.tsv"), "w") as f:
        f.write("module\tprovider\tsymbol\tiat\n")
        for row in imports:
            f.write("\t".join(row) + "\n")
    with open(os.path.join(out, "opcodes.json"), "w") as f:
        json.dump(opcounts, f, indent=1, sort_keys=True)

    # data files
    data = {}
    for dirpath, _, files in os.walk(root):
        for fn in files:
            p = os.path.join(dirpath, fn)
            rel = os.path.relpath(p, root)
            if os.path.basename(rel).lower() in MODULES:
                continue
            if rel.startswith("Uninstall"):
                continue
            data[rel] = {"size": os.path.getsize(p), "sha256": sha256(p)}
    with open(os.path.join(out, "data_files.json"), "w") as f:
        json.dump(data, f, indent=1, sort_keys=True)

    print(f"modules={len(images)} imports={len(imports)} data_files={len(data)}")


if __name__ == "__main__":
    census(sys.argv[1] if len(sys.argv) > 1 else "game/mp2",
           sys.argv[2] if len(sys.argv) > 2 else "census")
