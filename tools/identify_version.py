#!/usr/bin/env python3
"""Tell which Max Payne 2 build a folder holds, by hashing its modules.

    python3 tools/identify_version.py [GAME_DIR] [--json]

GAME_DIR defaults to game/mp2. Every PE in the folder is hashed with SHA-256 and
compared against census/versions.json. The report says, per known build, how many
of its 27 modules match, which ones differ, and what the executable itself is
(size, PE timestamp, FileVersion, entry point, DRM wrapper, MYTH/DEViANCE marker).

Known builds, as of this writing:
  retail-1.0-cd      retail CD 1.0, English, SafeDisc-wrapped exe
  steam-1.01-myth    1.01 as shipped by Steam; exe carries the MYTH/DEViANCE
                     no-CD signature and is what later bundles copy

Anything not listed is reported as unknown instead of guessed.
"""
import argparse
import hashlib
import json
import os
import sys

try:
    import pefile
except ImportError:  # pragma: no cover
    sys.exit("pefile is required: python3 -m pip install pefile")

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, os.pardir, "census", "versions.json")

# Sections an untouched 1.01 image has. Anything else is something (usually DRM).
CLEAN_SECTIONS = {".text", ".rdata", ".data", ".rsrc", ".reloc", ".idata", ".data1"}
MYTH_MARKER = b"MYTH/DEViANCE"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pe_info(path):
    pe = pefile.PE(path, fast_load=True)
    info = {
        "path": path,
        "size": os.path.getsize(path),
        "sha256": sha256(path),
        "pe_timestamp": pe.FILE_HEADER.TimeDateStamp,
        "image_base": pe.OPTIONAL_HEADER.ImageBase,
        "entry": pe.OPTIONAL_HEADER.AddressOfEntryPoint,
        "sections": [s.Name.rstrip(b"\0").decode("latin1") for s in pe.sections],
        "file_version": "",
    }
    try:
        pe.parse_data_directories(
            directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"]]
        )
        for group in getattr(pe, "FileInfo", []) or []:
            for st in group:
                if hasattr(st, "StringTable"):
                    entries = {k.decode(): v.decode() for k, v in st.StringTable[0].entries.items()}
                    info["file_version"] = entries.get("FileVersion", "")
    except Exception:
        pass
    # The crack marker sits in the DOS stub area, so read the raw file.
    with open(path, "rb") as f:
        head = f.read(0x2000)
    info["myth_marker"] = MYTH_MARKER in head
    info["odd_sections"] = [s for s in info["sections"] if s.lower() not in CLEAN_SECTIONS]
    return info


def find_modules(root):
    """Return (by_relpath, by_basename), both lowercase.

    A catalog key with a slash (e2driver/binkw32.dll) is matched by relative path;
    a bare key is matched by file name, because the retail installer drops the
    MSVC runtime into the system folder and bundles differ in layout.
    """
    by_rel, by_name = {}, {}
    for base, dirs, files in os.walk(root):
        depth = os.path.relpath(base, root).count(os.sep)
        if depth > 2:
            dirs[:] = []
            continue
        for name in files:
            if not name.lower().endswith((".dll", ".exe")):
                continue
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root).replace(os.sep, "/").lower()
            by_rel.setdefault(rel, path)
            by_name.setdefault(name.lower(), path)
    return by_rel, by_name


def lookup(key, by_rel, by_name):
    return by_rel.get(key) or by_name.get(os.path.basename(key))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("game_dir", nargs="?", default=os.path.join(HERE, os.pardir, "game", "mp2"))
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    args = ap.parse_args()

    catalog = json.load(open(CATALOG))
    builds = catalog["builds"]
    root = args.game_dir
    if not os.path.isdir(root):
        sys.exit(f"no such folder: {root}")

    by_rel, by_name = find_modules(root)
    hashes = {}
    for rel, path in by_rel.items():
        hashes[rel] = sha256(path)

    # Score every known build by how many of its modules are present byte for byte.
    scores = {}
    for bid, build in builds.items():
        want = {k.lower(): v["sha256"] for k, v in build["modules"].items()}
        present = {}
        for k in want:
            p = lookup(k, by_rel, by_name)
            if p:
                present[k] = hashes[os.path.relpath(p, root).replace(os.sep, "/").lower()]
        matched = sorted(k for k, h in want.items() if present.get(k) == h)
        missing = sorted(k for k in want if k not in present)
        wrong = sorted(k for k in want if k in present and present[k] != want[k])
        scores[bid] = {"matched": matched, "missing": missing, "wrong": wrong,
                       "score": len(matched), "total": len(want)}

    exe_path = by_name.get("maxpayne2.exe") or by_name.get("maxpayne2demo.exe")
    exe = pe_info(exe_path) if exe_path else None

    known_hashes = {}
    for bid, build in builds.items():
        known_hashes[build["exe"]["sha256"]] = f"{bid}:exe"
        for k, v in build["modules"].items():
            known_hashes[v["sha256"]] = f"{bid}:{k}"
    unknown = sorted(rel for rel, h in hashes.items() if h not in known_hashes)
    extras = sorted(rel for rel in unknown if os.path.basename(rel) not in
                    {os.path.basename(k.lower()) for b in builds.values() for k in b["modules"]})

    if args.json:
        print(json.dumps({"dir": os.path.abspath(root), "exe": exe,
                          "scores": scores, "unknown": unknown,
                          "not_part_of_any_build": extras}, indent=1))
        return

    print(f"folder: {os.path.abspath(root)}")
    if exe:
        print(f"exe:    {os.path.basename(exe['path'])}  {exe['size']:,} B  sha256 {exe['sha256'][:16]}...")
        print(f"        PE stamp 0x{exe['pe_timestamp']:08x}  FileVersion {exe['file_version'] or '?'}"
              f"  base 0x{exe['image_base']:x}  entry 0x{exe['entry']:x}")
        print(f"        sections {', '.join(exe['sections'])}")
        if exe["odd_sections"]:
            print(f"        DRM wrapper: unexpected sections {', '.join(exe['odd_sections'])}")
        if exe["myth_marker"]:
            print("        no-CD marker present: MYTH/DEViANCE")
    else:
        print("exe:    no MaxPayne2.exe or MaxPayne2Demo.exe found")

    print("\nbuild match")
    for bid in sorted(scores, key=lambda b: -scores[b]["score"]):
        s = scores[bid]
        verdict = "exact" if not s["wrong"] and not s["missing"] else f"{s['score']}/{s['total']} modules"
        print(f"  {bid:18} {verdict}")
        if s["wrong"]:
            if len(s["wrong"]) <= 4:
                print(f"    differs: {', '.join(s['wrong'])}")
            else:
                print(f"    differs: {len(s['wrong'])} of {s['total']} modules (different build)")
        if s["missing"] and s["score"] >= s["total"] - 4:
            print(f"    missing: {', '.join(s['missing'])}")
    if unknown:
        print(f"\n{len(unknown)} module(s) not in any known build: {', '.join(unknown)}")
    elif extras:
        print(f"\nappended installer files: {', '.join(extras)}")


if __name__ == "__main__":
    main()
