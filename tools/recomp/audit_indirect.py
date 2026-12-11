#!/usr/bin/env python3
"""Audit indirect-call and continuation targets across all 25 lifted MP2 images (build/img/*).

Scans each lifted image independently for:
  1. RTTI vtable slots (CompleteObjectLocator -> vtables in .rdata, .data, and .text)
  2. EH targets (live FuncInfo unwind/catch/continuations/stubs, SEH scopetables, setjmp returns, snap continuations)
  3. CRT _initterm / _initterm_e initializer tables pushed in .text
  4. Function-pointer / dispatch / MFC message-map tables via base relocations (DLLs) or data/imm scans (exe)

Compares discovered valid .text targets against both census/fn/*_functions.tsv and build.functions()
(which merges census/eh/aux_continuations.txt + snap_continuations.txt), checks whether aux_continuations.txt
is wired into tools/recomp/build.py, and writes census/indirect_audit.tsv.

Usage: python3 tools/recomp/audit_indirect.py [--tsv census/indirect_audit.tsv]
"""
import argparse
import collections
import inspect
import json
import os
import re
import struct
import sys
import pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_32, CS_GRP_CALL, CS_GRP_JUMP, CS_GRP_RET
from capstone import x86

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
import build  # noqa: E402
import eh2    # noqa: E402
import rtti   # noqa: E402

SKIP = {"binkw32.dll", "oleacc.dll"}
BAD_MNEM = {"in", "out", "insb", "insw", "insd", "outsb", "outsw", "outsd", "arpl", "bound", "hlt", "icebp", "int1"}


def check_build_aux_merged():
    """Return True if tools/recomp/build.py functions() already merges census/eh/aux_continuations.txt."""
    src = inspect.getsource(build.functions)
    return "aux_continuations.txt" in src


def mapped_size(pe, sec):
    al = pe.OPTIONAL_HEADER.SectionAlignment
    return min(sec.SizeOfRawData, -(-sec.Misc_VirtualSize // al) * al) or sec.Misc_VirtualSize


def walk_image(pe, img, base, t0, t1, build_fn, md):
    """Single-pass recursive-descent decode matching build.py's real-code vs data-seed separation.

    Walks non-'data' entries first to get `real_inside` (so false 'data' seeds mid-instruction are excluded),
    handles both forward and backward jump tables (lift.py), then walks surviving 'data' entries.
    """
    relocs = {base + e.rva for blk in getattr(pe, "DIRECTORY_ENTRY_BASERELOC", []) for e in blk.entries if e.type == 3}
    in_reloc = (lambda a: any(a - k in relocs for k in range(4))) if relocs else (lambda a: False)
    splits_reloc = (lambda a, n: any(r in relocs and not (a < r and r + 4 <= a + n) for r in range(a - 3, a + n))) if relocs else (lambda a, n: False)

    def in_text(a):
        return t0 <= a < t1

    def in_img(a):
        return base <= a < base + len(img)

    def u32(a):
        return struct.unpack_from("<I", img, a - base)[0]

    def read_table(disp, site, has_neg):
        tgts, lo, hi = [], disp, disp
        # Backward-indexed tables (e.g. msvcrt/LIBCMT memcpy) sit just below `disp`.
        if has_neg or (in_img(disp - 4) and in_text(u32(disp - 4)) and abs(u32(disp - 4) - site) < 0x1000):
            k = 0
            while k < 64 and in_img(disp - 4 * (k + 1)):
                v = u32(disp - 4 * (k + 1))
                if not in_text(v):
                    break
                k += 1
            lo = disp - 4 * k
            tgts.extend(u32(p) for p in range(lo, disp, 4))
        a = disp
        # Tables indexed by nonzero alignment (1..3, `and reg, 3`) leave slot 0 as padding (e.g. 0x90909090).
        if in_img(a + 7) and not in_text(u32(a)) and in_text(u32(a + 4)):
            a += 4
        while len(tgts) < 2048 and in_img(a + 3):
            v = u32(a)
            if not in_text(v):
                break
            tgts.append(v)
            a += 4
        hi = a
        return tgts, lo, hi

    insn_at = {}
    jt_bytes = set()
    imm_ptrs = set()
    seen = set()

    def run_from(seeds):
        work = collections.deque()
        for a in seeds:
            if in_text(a) and a not in seen and a not in insn_at and not in_reloc(a):
                seen.add(a)
                work.append(a)
        while work:
            a = work.popleft()
            has_neg = False
            while in_text(a) and a not in insn_at:
                ins = next(md.disasm(img[a - base:a - base + 16], a), None)
                if ins is None or splits_reloc(a, ins.size):
                    break
                insn_at[a] = ins.size
                m = ins.mnemonic
                ops = ins.operands
                op = ops[0] if ops else None
                if m == "neg":
                    has_neg = True
                for x in ops:
                    if x.type == x86.X86_OP_IMM and x.size == 4 and m in ("push", "mov"):
                        v = x.imm & 0xffffffff
                        if in_text(v):
                            imm_ptrs.add(v)
                if ins.group(CS_GRP_RET) or m in ("hlt", "ud2", "int3"):
                    break
                nxt = a + ins.size
                if ins.group(CS_GRP_CALL):
                    if op and op.type == x86.X86_OP_IMM:
                        t = op.imm & 0xffffffff
                        if in_text(t) and t not in seen and t not in insn_at and not in_reloc(t):
                            seen.add(t)
                            work.append(t)
                    a = nxt
                    continue
                if ins.group(CS_GRP_JUMP):
                    if op and op.type == x86.X86_OP_IMM:
                        t = op.imm & 0xffffffff
                        if in_text(t) and t not in seen and t not in insn_at and not in_reloc(t):
                            seen.add(t)
                            work.append(t)
                        if m != "jmp" and in_text(nxt) and nxt not in seen and nxt not in insn_at and not in_reloc(nxt):
                            seen.add(nxt)
                            work.append(nxt)
                        break
                    mm = next((x.mem for x in ops if x.type == x86.X86_OP_MEM), None)
                    if mm is not None and mm.base == 0 and mm.index != 0 and mm.scale == 4:
                        tgts, lo, hi = read_table(mm.disp & 0xffffffff, a, has_neg)
                        jt_bytes.update(range(lo, hi))
                        for t in tgts:
                            if in_text(t) and t not in seen and t not in insn_at and not in_reloc(t):
                                seen.add(t)
                                work.append(t)
                    break
                a = nxt

    run_from(sorted(e for e, k in build_fn.items() if k != "data"))
    real_inside = set()
    for a, sz in insn_at.items():
        real_inside.update(range(a + 1, a + sz))
    run_from(sorted(e for e, k in build_fn.items() if k == "data" and e not in real_inside))

    covered_bytes = set()
    for a, sz in insn_at.items():
        covered_bytes.update(range(a, a + sz))
    return insn_at, real_inside, covered_bytes, jt_bytes, imm_ptrs, relocs


def looks_like_code(img, base, t0, t1, a, md, relocs):
    """True when `a` in .text decodes like real x86 code rather than merged .rdata strings/tables."""
    if not (t0 <= a < t1):
        return False
    if relocs and any(a - k in relocs for k in range(4)):
        return False
    bs = img[a - base:a - base + 24]
    if len(bs) < 2 or bs[:2] in (b"\x00\x00", b"\xff\xff") or bs[0] == 0xcc:
        return False
    nul = bs.find(b"\x00")
    if 3 <= nul <= 22 and all(32 <= b < 127 for b in bs[:nul]):
        return False
    if len(bs) >= 6 and bs[1] == 0 and bs[3] == 0 and 32 <= bs[0] < 127 and 32 <= bs[2] < 127:
        return False
    cur = a
    for step in range(16):
        if not (t0 <= cur < t1):
            return False
        ins = next(md.disasm(img[cur - base:cur - base + 16], cur), None)
        if ins is None or ins.mnemonic in BAD_MNEM:
            return False
        if relocs and any(r in relocs and not (cur < r and r + 4 <= cur + ins.size) for r in range(cur - 3, cur + ins.size)):
            return False
        if ins.bytes == b"\x00\x00":
            return False
        if ins.mnemonic == "int" and ins.op_str != "3":
            return False
        if ins.group(CS_GRP_RET) or ins.group(CS_GRP_JUMP) or ins.group(CS_GRP_CALL):
            return True
        cur += ins.size
    return True


def scan_crt_initterm(pe, img, base, t0, t1):
    """Discover CRT _initterm / _initterm_e [beg, end) tables from `push end; push beg; call` in .text."""
    data_ranges = [(base + s.VirtualAddress, base + s.VirtualAddress + mapped_size(pe, s))
                   for s in pe.sections if s.Name.rstrip(b"\0") != b".text"]

    def in_data(a):
        return any(lo <= a < hi for lo, hi in data_ranges)

    text_sec = next(s for s in pe.sections if s.Name.rstrip(b"\0") == b".text")
    raw = img[text_sec.VirtualAddress:text_sec.VirtualAddress + mapped_size(pe, text_sec)]
    ptrs = set()
    for o in range(len(raw) - 12):
        if raw[o] == 0x68 and raw[o + 5] == 0x68:
            end_a = struct.unpack_from("<I", raw, o + 1)[0]
            beg_a = struct.unpack_from("<I", raw, o + 6)[0]
            if beg_a <= end_a and end_a - beg_a <= 0x4000 and in_data(beg_a) and in_data(end_a):
                if raw[o + 10] == 0xe8 or (raw[o + 10] == 0xff and raw[o + 11] == 0x15):
                    vals = [struct.unpack_from("<I", img, a - base)[0] for a in range(beg_a, end_a, 4)]
                    if vals and all(p == 0 or t0 <= p < t1 for p in vals):
                        ptrs.update(p for p in vals if p)
    return ptrs


def scan_eh_targets(name, m, snap_by_img):
    """Live EH targets from eh2 (FuncInfo w/ abs_refs>0, SEH scopetables, setjmp returns) + snap_continuations."""
    im = eh2.Img(name, m)
    A, _ = eh2.table_walk(im)
    B = eh2.thunk_scan(im)
    refs = {a: im.mem.count(struct.pack("<I", a)) for a in A}
    live = {a for a in A if refs[a]}
    targets = set(B.keys())
    for a in live:
        fi = A[a]
        for _, act in fi["unwind"]:
            if act:
                targets.add(act)
        for _, _, _, _, hs in fi["tries"]:
            for _, _, _, fn in hs:
                targets.add(fn)
                conts, _ = eh2.funclet_returns(im, fn)
                targets.update(conts)
    sts, _, _ = eh2.seh_scan(im)
    for _, ent in sts.items():
        for _, filt, hand in ent:
            if filt:
                targets.add(filt)
            targets.add(hand)
    for r, _ in eh2.setjmp_scan(im):
        targets.add(r)
    targets.update(snap_by_img.get(name, ()))
    return targets


def load_table_c(path):
    if not os.path.exists(path):
        return None
    txt = open(path).read()
    m = re.search(r"rn_fn_addr\[\]\s*=\s*\{([^}]*)\}", txt)
    if not m:
        return None
    return {int(x.strip().rstrip("u"), 16) for x in m.group(1).split(",") if x.strip()}


def audit_all(tsv_out):
    os.chdir(ROOT)
    man = json.load(open("census/images.json"))["images"]
    md = Cs(CS_ARCH_X86, CS_MODE_32)
    md.detail = True

    aux_merged = check_build_aux_merged()
    snap_by_img = collections.defaultdict(set)
    for l in open("census/eh/snap_continuations.txt"):
        if l.strip():
            a, _, img_n = l.split()
            snap_by_img[img_n].add(int(a, 16))
    table_addrs = load_table_c("build/gen/table.c")

    rows = []
    totals = collections.Counter()
    details = {}

    for name, m in man.items():
        if name in SKIP:
            continue
        pe = pefile.PE(m["image"])
        base = pe.OPTIONAL_HEADER.ImageBase
        img = bytes(pe.get_memory_mapped_image())
        text_sec = next(s for s in pe.sections if s.Name.rstrip(b"\0") == b".text")
        t0 = base + text_sec.VirtualAddress
        t1 = t0 + max(text_sec.Misc_VirtualSize, mapped_size(pe, text_sec))
        has_rdata = any(s.Name.rstrip(b"\0") == b".rdata" for s in pe.sections)

        fn_only = {int(l.split()[0], 16): l.split()[1] for l in open(f"census/fn/{name}_functions.tsv")}
        build_fn = build.functions(name)
        insn_at, real_inside, cov_bytes, jt_bytes, imm_ptrs, relocs = walk_image(pe, img, base, t0, t1, build_fn, md)

        # 1. RTTI vtable slots (filter out false non-relocated tails inside real instructions / non-code)
        rtti_raw = {f for _, _, _, slots in rtti.vtables(pe, img) for f in slots}
        rtti_valid = {
            f for f in rtti_raw
            if (f in build_fn and not (build_fn[f] == "data" and f in real_inside))
            or (f not in cov_bytes and looks_like_code(img, base, t0, t1, f, md, relocs))
        }
        rtti_miss_fn = rtti_valid - set(fn_only)
        rtti_miss_bld = rtti_valid - set(build_fn)

        # 2. EH targets
        eh_targets = scan_eh_targets(name, m, snap_by_img)
        eh_miss_fn = eh_targets - set(fn_only)
        eh_miss_bld = eh_targets - set(build_fn)

        # 3. CRT _initterm tables
        crt_ptrs = scan_crt_initterm(pe, img, base, t0, t1)
        crt_miss_fn = crt_ptrs - set(fn_only)
        crt_miss_bld = crt_ptrs - set(build_fn)

        # 4. Other pointer / dispatch / message-map tables (relocs in DLLs, data/imm scans in exe)
        ptr_text_miss_bld = set()
        ptr_data_miss_bld = set()
        if relocs:
            for r in relocs:
                if r in cov_bytes or (r + 3) in cov_bytes or r in jt_bytes:
                    continue
                v = struct.unpack_from("<I", img, r - base)[0]
                if not (t0 <= v < t1) or v in build_fn or v in cov_bytes:
                    continue
                if looks_like_code(img, base, t0, t1, v, md, relocs):
                    if t0 <= r < t1:
                        ptr_text_miss_bld.add(v)
                    else:
                        ptr_data_miss_bld.add(v)
        else:
            for s in pe.sections:
                sn = s.Name.rstrip(b"\0")
                if sn in (b".text", b".rsrc"):
                    continue
                raw = s.get_data()
                for o in range(0, len(raw) - 3, 4):
                    v = struct.unpack_from("<I", raw, o)[0]
                    if t0 <= v < t1 and v not in build_fn and v not in cov_bytes and looks_like_code(img, base, t0, t1, v, md, relocs):
                        ptr_data_miss_bld.add(v)
            for v in imm_ptrs:
                if v not in build_fn and v not in cov_bytes and looks_like_code(img, base, t0, t1, v, md, relocs):
                    ptr_text_miss_bld.add(v)

        ptr_miss_bld = ptr_text_miss_bld | ptr_data_miss_bld
        # Also include build-vs-fn diff on ptr_table (none beyond rtti/eh/crt, since build_fn only adds eh/snap)
        ptr_miss_fn = ptr_miss_bld

        miss_fn = rtti_miss_fn | eh_miss_fn | crt_miss_fn | ptr_miss_fn
        miss_bld = rtti_miss_bld | eh_miss_bld | crt_miss_bld | ptr_miss_bld

        # Check table.c coverage for live build_fn targets (excluding false data seeds dropped inside insns)
        tbl_miss = set()
        if table_addrs is not None:
            for a in (rtti_valid | eh_targets | crt_ptrs):
                if a not in table_addrs:
                    tbl_miss.add(a)

        note = []
        if not has_rdata:
            note.append("no-.rdata")
        if not relocs:
            note.append("no-relocs")
        if ptr_text_miss_bld:
            note.append(f"text_tbl:{len(ptr_text_miss_bld)}")
        if ptr_data_miss_bld:
            note.append(f"data_unaligned_tbl:{len(ptr_data_miss_bld)}")
        if tbl_miss:
            note.append(f"not_in_table_c:{len(tbl_miss)}")

        row = {
            "image": name,
            "has_rdata": int(has_rdata),
            "relocs": len(relocs),
            "census_fn": len(fn_only),
            "build_fn": len(build_fn),
            "rtti_slots": len(rtti_valid),
            "rtti_miss_fn": len(rtti_miss_fn),
            "rtti_miss_bld": len(rtti_miss_bld),
            "eh_targets": len(eh_targets),
            "eh_miss_fn": len(eh_miss_fn),
            "eh_miss_bld": len(eh_miss_bld),
            "crt_initterm": len(crt_ptrs),
            "crt_miss_fn": len(crt_miss_fn),
            "crt_miss_bld": len(crt_miss_bld),
            "ptr_text_miss_bld": len(ptr_text_miss_bld),
            "ptr_data_miss_bld": len(ptr_data_miss_bld),
            "total_miss_fn": len(miss_fn),
            "total_miss_bld": len(miss_bld),
            "table_c_miss": len(tbl_miss),
            "notes": ",".join(note) or "-",
        }
        rows.append(row)
        for k, v in row.items():
            if isinstance(v, int) and k not in ("has_rdata",):
                totals[k] += v
        if miss_bld or tbl_miss:
            details[name] = {
                "ptr_text": sorted(hex(x) for x in ptr_text_miss_bld),
                "ptr_data": sorted(hex(x) for x in ptr_data_miss_bld),
                "rtti": sorted(hex(x) for x in rtti_miss_bld),
                "eh": sorted(hex(x) for x in eh_miss_bld),
                "crt": sorted(hex(x) for x in crt_miss_bld),
                "table_c": sorted(hex(x) for x in tbl_miss),
            }

    cols = list(rows[0].keys())
    os.makedirs(os.path.dirname(tsv_out), exist_ok=True)
    with open(tsv_out, "w") as f:
        f.write("# " + "\t".join(cols) + "\n")
        for r in rows:
            f.write("\t".join(str(r[c]) for c in cols) + "\n")
        tot_row = {c: totals[c] for c in cols}
        tot_row["image"] = "TOTAL"
        tot_row["has_rdata"] = sum(r["has_rdata"] for r in rows)
        tot_row["notes"] = f"aux_merged_in_build={'yes' if aux_merged else 'no'}"
        f.write("\t".join(str(tot_row[c]) for c in cols) + "\n")

    print(f"aux_continuations.txt merged in build.py: {'YES' if aux_merged else 'NO'}")
    print(f"Audited {len(rows)} lifted images -> {tsv_out}")
    print(f"TOTAL census_fn={totals['census_fn']} build_fn={totals['build_fn']} | "
          f"rtti={totals['rtti_slots']} (miss fn/bld {totals['rtti_miss_fn']}/{totals['rtti_miss_bld']}) | "
          f"eh={totals['eh_targets']} (miss fn/bld {totals['eh_miss_fn']}/{totals['eh_miss_bld']}) | "
          f"crt={totals['crt_initterm']} (miss fn/bld {totals['crt_miss_fn']}/{totals['crt_miss_bld']}) | "
          f"ptr_tbl miss bld: text={totals['ptr_text_miss_bld']} data={totals['ptr_data_miss_bld']} | "
          f"total_miss fn/bld={totals['total_miss_fn']}/{totals['total_miss_bld']} table_c_miss={totals['table_c_miss']}")
    for name, d in details.items():
        print(f"  {name}: " + " ".join(f"{k}={len(v)} {v[:12]}" for k, v in d.items() if v))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--tsv", default=os.path.join(ROOT, "census/indirect_audit.tsv"))
    args = ap.parse_args()
    audit_all(args.tsv)


if __name__ == "__main__":
    main()
