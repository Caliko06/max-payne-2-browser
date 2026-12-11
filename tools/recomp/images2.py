#!/usr/bin/env python3
"""MP2 image set: the 27 shipped images rebased into the wasm guest below 0x14000000.

Same job as tools/recomp/images.py (MP1): write build/img/*.pe, census/images.json and
build/gen/image_tables.c. Every MP2 DLL prefers 0x10000000, so each is relocated to its own
2 MB slot; the exe keeps 0x400000 (no relocations).

Usage: python3 tools/recomp/images2.py game/mp2
"""
import json
import os
import sys

import pefile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from images import rebase  # noqa: E402

EXE = ("MaxPayne2.exe", 0x00400000)
SLOT = 0x00200000
FIRST = 0x10000000

# Order matters only for readability; each DLL gets its own 2 MB slot. The driver and the X_*
# plugins are LoadLibrary'd by name at runtime, so they are mapped but not initialised.
DLLS = [
    "rlmfc.dll", "grphmfc.dll", "e2mfc.dll", "sndmfc.dll",
    "e2driver/e2_d3d8_driver_mfc.dll", "e2driver/binkw32.dll",
    "X_SharedDBMFC.dll", "X_HelpersMFC.dll", "X_MessageMFC.dll", "X_LevelMFC.dll",
    "X_LevelRuntimeMFC.dll", "X_PhysicalSimulationMFC.dll", "X_AudioMFC.dll",
    "X_ModesMFC.dll", "X_BasicModesMFC.dll", "X_Inputmfc.dll", "X_GameObjectsMFC.dll",
    "KF2MFC.dll", "PSysLibMFC.dll", "T_GraphMFC.dll", "SysInfo.dll", "eax.dll",
    "mfc71.dll", "msvcr71.dll", "msvcp71.dll", "oleacc.dll",
]
PLUGINS = {"e2_d3d8_driver_mfc.dll", "binkw32.dll"} | {d.lower() for d in DLLS if d.startswith("X_")}


def build_map():
    out = [EXE]
    base = FIRST
    for rel in DLLS:
        out.append((rel, base))
        base += SLOT
    return out


def main():
    game = sys.argv[1]
    imgs = {}
    for rel, base in build_map():
        raw = rebase(os.path.join(game, rel), base)
        pe = pefile.PE(data=bytes(raw))
        pe.__raw = raw
        name = os.path.basename(rel).lower()
        end = base + pe.OPTIONAL_HEADER.SizeOfImage
        assert pe.OPTIONAL_HEADER.SizeOfImage <= SLOT, f"{name}: {pe.OPTIONAL_HEADER.SizeOfImage:#x} > slot"
        imgs[name] = (rel, base, pe, end)
    heap_lo = -(-max(e for *_, e in imgs.values()) // (16 << 20)) * (16 << 20)
    assert heap_lo <= 0x14000000, hex(heap_lo)

    # exports, so an import between two guest images points at a guest address
    exp = {}
    for n, (_, base, pe, _) in imgs.items():
        by_name, by_ord, fwd = {}, {}, {}
        if hasattr(pe, "DIRECTORY_ENTRY_EXPORT"):
            for s in pe.DIRECTORY_ENTRY_EXPORT.symbols:
                if s.forwarder:
                    fwd[s.name.decode() if s.name else s.ordinal] = s.forwarder.decode()
                    continue
                by_ord[s.ordinal] = base + s.address
                if s.name:
                    by_name[s.name.decode()] = base + s.address
        exp[n] = (by_name, by_ord, fwd)

    def resolve(dll, name, ordinal, depth=0):
        dll = dll.lower()
        if dll not in exp or depth > 4:
            return None
        by_name, by_ord, fwd = exp[dll]
        key = name if name is not None else ordinal
        if key in fwd:
            fdll, fname = fwd[key].split(".", 1)
            if fname.startswith("#"):
                return resolve(fdll + ".dll", None, int(fname[1:]), depth + 1)
            return resolve(fdll + ".dll", fname, None, depth + 1)
        return by_name.get(name) if name is not None else by_ord.get(ordinal)

    os.makedirs("build/img", exist_ok=True)
    os.makedirs("build/gen", exist_ok=True)
    slots, deps, man = [], {}, {}
    for n, (rel, base, pe, _) in imgs.items():
        deps[n] = set()
        host_n = guest_n = 0
        for e in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
            dll = e.dll.decode().lower()
            for i in e.imports:
                name = i.name.decode() if i.name else None
                va = resolve(dll, name, i.ordinal)
                if va is None:
                    slots.append((i.address, 0, dll, name if name is not None else f"#{i.ordinal}"))
                    host_n += 1
                else:
                    slots.append((i.address, va, dll, name if name is not None else f"#{i.ordinal}"))
                    deps[n].add(dll)
                    guest_n += 1
        path = f"build/img/{os.path.basename(rel)}"
        open(path, "wb").write(pe.__raw)
        man[n] = {"file": rel, "image": path, "base": hex(base),
                  "size": hex(pe.OPTIONAL_HEADER.SizeOfImage),
                  "entry": hex(base + pe.OPTIONAL_HEADER.AddressOfEntryPoint),
                  "dll": bool(pe.FILE_HEADER.Characteristics & 0x2000),
                  "imports_guest": guest_n, "imports_host": host_n, "relocated": base != 0x10000000}

    order, seen = [], set()

    def visit(n):
        if n in seen:
            return
        seen.add(n)
        for d in sorted(deps[n]):
            visit(d)
        order.append(n)

    for n in imgs:
        if n not in PLUGINS:
            visit(n)

    json.dump({"heap_lo": hex(heap_lo), "plugins": sorted(PLUGINS), "init_order": order,
               "images": man}, open("census/images.json", "w"), indent=1)

    names = list(imgs)
    c = ['#include "host.h"', '#include "images.h"']
    c.append("const RnImage rn_images[] = {")
    for n in names:
        m = man[n]
        c.append(f'  {{"{n}", "{m["image"]}", {m["base"]}u, {m["size"]}u, {m["entry"]}u, {int(m["dll"])}, {int(n in PLUGINS)}}},')
    c.append("};")
    c.append(f"const uint32_t rn_image_count = {len(names)};")
    c.append("const uint32_t rn_init_order[] = {" + ",".join(str(names.index(n)) for n in order) + "};")
    c.append(f"const uint32_t rn_init_count = {len(order)};")
    c.append("const RnSlot rn_slots[] = {")
    for a, va, dll, name in slots:
        c.append(f'  {{0x{a:x}u, 0x{va:x}u, "{dll}", "{name}"}},')
    c.append("};")
    c.append(f"const uint32_t rn_slot_count = {len(slots)};")
    c.append("const RnExport rn_exports[] = {")
    nexp = 0
    for k, n in enumerate(names):
        by_name, by_ord, _ = exp[n]
        named = {}
        for nm, va in by_name.items():
            named.setdefault(va, []).append(nm)
        for o, va in sorted(by_ord.items()):
            for nm in (named.pop(va, None) or [None]):
                c.append(f'  {{{k}, {o}, 0x{va:x}u, {json.dumps(nm) if nm else "0"}}},')
                nexp += 1
        for va, nms in named.items():
            for nm in nms:
                c.append(f'  {{{k}, 0, 0x{va:x}u, {json.dumps(nm)}}},')
                nexp += 1
    c.append("};")
    c.append(f"const uint32_t rn_export_count = {nexp};")
    open("build/gen/image_tables.c", "w").write("\n".join(c) + "\n")
    print(f"images={len(imgs)} guest_imports={sum(m['imports_guest'] for m in man.values())} "
          f"host_imports={sum(m['imports_host'] for m in man.values())} heap_lo={heap_lo:#x}")


if __name__ == "__main__":
    main()
