#!/usr/bin/env python3
"""Exhaustive differential tester for all 25 lifted Max Payne 2 modules (lane ORACLE-FULL).

Derived from tools/recomp/difftest2.py with identical test semantics (seed=entry, 4 cases/func,
same memory layout, same register/x87/MMX/memory checks, same Unicorn QEMU-5 hooks), optimized
for full-corpus throughput via:
  - uc.mem_map_ptr() zero-copy guest RAM + libc.memcmp() memory diff
  - in-place scratch buffer preparation + dirty-region-only image restore
  - cached single-pass scan of RDTSC / WIDE_RET / INEXACT sites
  - sharded checkpointing (32 shards by default) with parent crash/hang watchdog and resume
  - RN_WARM_UC=1: reuse one Unicorn instance across cases (~2x faster; safe because Unicorn flushes TBs
    per emu_start, issue #1043; discarded after any dirty image restore, out-of-image jump, or timeout)

Usage:
  python tools/recomp/difftest_full.py build
  RN_JOBS=3 python tools/recomp/difftest_full.py run [cases] [--shards 32]
  python tools/recomp/difftest_full.py merge [--shards 32] [--out census/difftest_full/result.json]
  python tools/recomp/difftest_full.py only <hex> [cases] [--live]
"""
import argparse, collections, ctypes, hashlib, json, math, mmap, os, pickle, random, re, shutil, signal, struct, subprocess, sys, time
import pefile
from unicorn import Uc, UcError, UC_ARCH_X86, UC_MODE_32, UC_PROT_ALL, UC_HOOK_INSN, UC_HOOK_CODE, UC_HOOK_BLOCK
from unicorn.x86_const import (
    UC_X86_REG_FPCW, UC_X86_REG_FPSW, UC_X86_REG_FPTAG, UC_X86_REG_FP0,
    UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EBX,
    UC_X86_REG_ESP, UC_X86_REG_EBP, UC_X86_REG_ESI, UC_X86_REG_EDI,
    UC_X86_REG_EIP, UC_X86_REG_EFLAGS, UC_X86_REG_CS, UC_X86_REG_SS,
    UC_X86_REG_FS, UC_X86_REG_GDTR, UC_X86_REG_MXCSR, UC_X86_INS_CPUID,
)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import patches

NOT_LIFTED = ("binkw32.dll", "oleacc.dll")
LIST_PATH = "census/difftest_full/list.tsv"
BUILD_DIR = "build/difftest_full"
GEN = f"{BUILD_DIR}/gen"
HOSTI = f"{BUILD_DIR}/host"
OBJ_DIR = f"{BUILD_DIR}/obj"
SO = f"{BUILD_DIR}/difftest_full.so"
SITES_CACHE = f"{BUILD_DIR}/sites_cache.json"

UREG = [
    UC_X86_REG_EAX, UC_X86_REG_ECX, UC_X86_REG_EDX, UC_X86_REG_EBX,
    UC_X86_REG_ESP, UC_X86_REG_EBP, UC_X86_REG_ESI, UC_X86_REG_EDI,
]

MAN = json.load(open("census/images.json"))
IMGS = [
    (n, int(m["base"], 16), -(-int(m["size"], 16) // 0x1000) * 0x1000, m["image"])
    for n, m in MAN["images"].items()
]
SCRATCH = int(MAN["heap_lo"], 16)
STACK = SCRATCH + 0x100000
STACK_TOP, RET = STACK + 0xF0000, STACK + 0xFFFF0
MEMSZ = STACK + 0x100000
REGIONS = [(b, sz) for _, b, sz, _ in IMGS] + [(SCRATCH, 0x100000), (STACK, 0x100000)]
TEB, GDT = SCRATCH + 0xF8000, SCRATCH + 0xFF000
HOST = 0xE0000000
INDEF_MANT = 0xC000000000000000
INDEF = struct.unpack("<d", struct.pack("<Q", 0xFFF8000000000000))[0]
TEB_PAGE = bytes(0x18) + TEB.to_bytes(4, "little") + bytes(0x1000 - 0x1C)


def seg_desc(base, access):
    return (
        0xFFFF
        | (base & 0xFFFF) << 16
        | (base >> 16 & 0xFF) << 32
        | access << 40
        | 0xCF << 48
        | (base >> 24 & 0xFF) << 56
    ).to_bytes(8, "little")


GDT_BYTES = bytes(8) + seg_desc(0, 0x9B) + seg_desc(0, 0x93) + seg_desc(TEB, 0x93)


class Ctx(ctypes.Structure):
    _fields_ = [
        ("r", ctypes.c_uint32 * 8), ("mem", ctypes.c_void_p), ("memsz", ctypes.c_uint32),
        ("ret", ctypes.c_uint32), ("halt", ctypes.c_uint32), ("halt_at", ctypes.c_uint32),
        ("why", ctypes.c_char_p), ("fs", ctypes.c_uint32),
        ("flags", ctypes.c_int32 * 7), ("eflx", ctypes.c_uint32),
        ("fcw", ctypes.c_uint32), ("fsw", ctypes.c_uint32), ("ftop", ctypes.c_uint32),
        ("ftag", ctypes.c_uint32), ("st", ctypes.c_double * 8),
        ("mb", ctypes.c_uint32), ("mm", ctypes.c_uint64 * 8),
        ("uw", ctypes.c_uint32), ("skipped", ctypes.c_uint32),
    ]


def load_list():
    rows = []
    for line in open(LIST_PATH):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        rows.append((parts[0], int(parts[1], 16), parts[2] if len(parts) > 2 else "?"))
    return rows


def chunks_in_gen():
    return sorted(f for f in os.listdir(GEN) if re.match(r".+_\d{3}\.c$", f))


def table_sha1():
    return hashlib.sha1(open(f"{GEN}/table.c", "rb").read()).hexdigest()


def ensure_frozen():
    os.makedirs(GEN, exist_ok=True)
    os.makedirs(HOSTI, exist_ok=True)
    os.makedirs(OBJ_DIR, exist_ok=True)
    if not os.path.exists(f"{GEN}/table.c"):
        for f in os.listdir("build/gen"):
            shutil.copy2(f"build/gen/{f}", f"{GEN}/{f}")
        shutil.copy2("host/rt.h", f"{HOSTI}/rt.h")
        shutil.copy2("host/cpu.c", f"{HOSTI}/cpu.c")
        shutil.copy2("tools/recomp/lift.py", f"{BUILD_DIR}/lift_snapshot.py")


def build_so(opt=None, max_jobs=None):
    ensure_frozen()
    opt = opt or os.environ.get("RN_OPT", "-O0")
    max_jobs = max_jobs or min(3, int(os.environ.get("RN_JOBS", 3)))
    chunks = chunks_in_gen()
    jobs, objs = [], []
    rt_mtime = os.path.getmtime(f"{HOSTI}/rt.h")
    for f in chunks + ["table.c"]:
        src = f"{GEN}/{f}"
        o = f"{OBJ_DIR}/{f[:-2]}{opt}.o"
        objs.append(o)
        if not os.path.exists(o) or os.path.getmtime(o) < max(os.path.getmtime(src), rt_mtime):
            jobs.append([
                "clang", opt, "-w", f"-I{HOSTI}", f"-I{GEN}",
                "-fno-strict-aliasing", "-fPIC", "-DRN_REF_QEMU5", "-DRN_REF_MAP",
                "-c", src, "-o", o,
            ])
    if jobs:
        print(f"[build] compiling {len(jobs)} objects with {opt} (jobs={max_jobs})...", flush=True)
        running = []
        for j in jobs:
            while len(running) >= max_jobs:
                rc = running.pop(0).wait()
                if rc:
                    sys.exit(f"compile failed (rc={rc})")
            running.append(subprocess.Popen(j))
        for p in running:
            rc = p.wait()
            if rc:
                sys.exit(f"compile failed (rc={rc})")

    stub_c = f"{BUILD_DIR}/stub.c"
    # Lifted chunks call rn_call_fast (host/rt.h) -> rn_call_cache/rn_call_dbg/rn_call_slow;
    # dispatch.c is not linked here (its rn_call clashes with difftest_rt.c's table rn_call).
    stub_src = ('#include "rt.h"\n'
                'void rn_probe(Ctx *c, uint32_t a) { (void)c; (void)a; }\n'
                'RnCallSlot rn_call_cache[1 << 16];\n'
                'int rn_call_dbg = 1;\n'
                'void rn_call(Ctx *c, uint32_t target);\n'
                'void rn_call_slow(Ctx *c, uint32_t target) { rn_call(c, target); }\n')
    if not os.path.exists(stub_c) or open(stub_c).read() != stub_src:
        open(stub_c, "w").write(stub_src)

    need_link = not os.path.exists(SO)
    if not need_link:
        so_m = os.path.getmtime(SO)
        deps = objs + ["tools/recomp/difftest_rt.c", f"{HOSTI}/cpu.c", f"{HOSTI}/rt.h", stub_c]
        need_link = any(os.path.getmtime(d) > so_m for d in deps)
    if need_link:
        print(f"[build] linking {SO} ({len(objs)} objects)...", flush=True)
        t0 = time.time()
        subprocess.run(
            ["clang", "-O1", "-shared", "-fPIC", "-w", f"-I{HOSTI}",
             "-DRN_REF_QEMU5", "-DRN_REF_MAP", "-o", SO, *objs,
             "tools/recomp/difftest_rt.c", f"{HOSTI}/cpu.c", stub_c],
            check=True,
        )
        print(f"[build] linked {SO} in {time.time() - t0:.1f}s", flush=True)

    load_sites()


def load_sites():
    sha = table_sha1()
    if os.path.exists(SITES_CACHE):
        d = json.load(open(SITES_CACHE))
        if d.get("sha1") == sha:
            return set(d["rdtsc"]), set(d["wide_ret"]), set(d["inexact"])
    t0 = time.time()
    rdtsc, wide_ret, inexact = set(), set(), set()
    pat = re.compile(
        r"rn_rdtsc\(|c->ret=ld\(c,esp,4\); esp\+=4\+(\d+);|\bfprem\(c|\bexp2\(|\blog2\(|\btan\(|\batan2\(|\bsin\(|\bcos\(|\bld80\(c|fpush\(c,[0-9]\.[0-9]{20}"
    )
    lbl = re.compile(r"(?m)^L([0-9a-f]+):;")
    for f in chunks_in_gen():
        txt = open(f"{GEN}/{f}").read()
        for m in pat.finditer(txt):
            pos = m.start()
            # Find nearest preceding label L<hex>:;
            start = max(0, pos - 4096)
            lm = None
            for lm in lbl.finditer(txt, start, pos):
                pass
            if lm is None:
                continue
            a = int(lm.group(1), 16)
            s = m.group(0)
            if s == "rn_rdtsc(":
                rdtsc.add(a)
            elif m.group(1) is not None:
                if int(m.group(1)) >= 0x8000:
                    wide_ret.add(a)
            else:
                inexact.add(a)
    json.dump(
        {"sha1": sha, "rdtsc": sorted(rdtsc), "wide_ret": sorted(wide_ret), "inexact": sorted(inexact)},
        open(SITES_CACHE, "w"),
    )
    print(f"[sites] scanned in {time.time() - t0:.1f}s: rdtsc={len(rdtsc)} wide_ret={len(wide_ret)} inexact={len(inexact)}", flush=True)
    return rdtsc, wide_ret, inexact


def load_images():
    images = []
    slots = [
        (int(a, 16), int(v, 16))
        for a, v in re.findall(r"\{0x([0-9a-f]+)u, 0x([0-9a-f]+)u, \"", open(f"{GEN}/image_tables.c").read())
    ]
    for name, base, size, path in IMGS:
        img = bytearray(pefile.PE(path).get_memory_mapped_image()[:size].ljust(size, b"\0"))
        patches.apply(img, base, size)
        images.append(img)
    for k, (a, va) in enumerate(slots):
        j = next(j for j, (_, b, sz, _) in enumerate(IMGS) if b <= a < b + sz)
        o = a - IMGS[j][1]
        images[j][o:o + 4] = (va or HOST + 16 * k).to_bytes(4, "little")
    return [bytes(i) for i in images]


def f80(v):
    m, e = v
    if e & 0x7FFF == 0x7FFF:
        return (e >> 15) << 63 | 0x7FF << 52 | (m >> 11) & ((1 << 52) - 1)
    try:
        x = (-1) ** (e >> 15) * math.ldexp(m, (e & 0x7FFF) - 16383 - 63)
    except OverflowError:
        x = (-1) ** (e >> 15) * float("inf")
    return struct.unpack("<Q", struct.pack("<d", x))[0]


def dbits(x):
    return struct.unpack("<Q", struct.pack("<d", x))[0]


def setup_lib():
    lib = ctypes.CDLL(os.path.abspath(SO))
    gap = (ctypes.c_ubyte * (1 << 20)).in_dll(lib, "rn_ref_unmapped")
    ctypes.memset(gap, 1, 1 << 20)
    for b, sz in REGIONS:
        ctypes.memset(ctypes.addressof(gap) + (b >> 12), 0, (sz + 0xFFF) >> 12)
    lib.rn_call.argtypes = [ctypes.POINTER(Ctx), ctypes.c_uint32]
    lib.rn_call.restype = None
    lib.rn_cpu_ident.argtypes = [ctypes.c_uint32, ctypes.c_uint32 * 4]
    lib.rn_cpu_ident.restype = None
    lib.rn_mix_pointers.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32]
    lib.rn_quiet_snans.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    n = ctypes.c_uint32.in_dll(lib, "rn_fn_count").value
    lifted = set((ctypes.c_uint32 * n).in_dll(lib, "rn_fn_addr"))
    return lib, lifted


def make_runner(lib, images, rdtsc, wide_ret, inexact, warm=None):
    libc = ctypes.CDLL(None)
    libc.memcmp.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    libc.memcmp.restype = ctypes.c_int

    ucmem = ctypes.create_string_buffer(MEMSZ)
    hostmem = ctypes.create_string_buffer(MEMSZ)
    cleanmem = ctypes.create_string_buffer(MEMSZ)
    ub = ctypes.addressof(ucmem)
    hb = ctypes.addressof(hostmem)
    cb = ctypes.addressof(cleanmem)

    for (b, sz), d in zip(REGIONS[:-2], images):
        ctypes.memmove(cb + b, d, sz)
        ctypes.memmove(ub + b, d, sz)
        ctypes.memmove(hb + b, d, sz)

    if warm is None:
        warm = os.environ.get("RN_WARM_UC") == "1"
    uc_holder, uc_dirty = [None], [True]
    hit, left, inx = [False], [None], [False]

    def on_cpuid(uc, _):
        out = (ctypes.c_uint32 * 4)()
        lib.rn_cpu_ident(uc.reg_read(UC_X86_REG_EAX), out)
        for r, v in zip((UC_X86_REG_EAX, UC_X86_REG_EBX, UC_X86_REG_ECX, UC_X86_REG_EDX), out):
            uc.reg_write(r, v)
        return 1

    def on_rdtsc(uc, addr, size, _):
        uc.reg_write(UC_X86_REG_EAX, 0x56789ABC)
        uc.reg_write(UC_X86_REG_EDX, 0x1234)
        uc.reg_write(UC_X86_REG_EIP, addr + 2)

    def on_wide_ret(uc, addr, size, _):
        hit[0] = True

    def on_left_images(u, addr, size, _):
        left[0] = addr
        u.emu_stop()

    def on_inexact(u, addr, size, _):
        inx[0] = True

    def make_uc():
        u = Uc(UC_ARCH_X86, UC_MODE_32)
        for b, sz in REGIONS:
            u.mem_map_ptr(b, sz, UC_PROT_ALL, ub + b)
        u.hook_add(UC_HOOK_BLOCK, on_left_images, None, SCRATCH, STACK + 0xF0000 - 1)
        for n, b, sz, _ in IMGS:
            if n in NOT_LIFTED:
                u.hook_add(UC_HOOK_BLOCK, on_left_images, None, b, b + sz - 1)
        u.hook_add(UC_HOOK_INSN, on_cpuid, None, 1, 0, UC_X86_INS_CPUID)
        for a in rdtsc:
            u.hook_add(UC_HOOK_CODE, on_rdtsc, None, a, a)
        for a in wide_ret:
            u.hook_add(UC_HOOK_CODE, on_wide_ret, None, a, a)
        for a in inexact:
            u.hook_add(UC_HOOK_CODE, on_inexact, None, a, a)
        return u

    rng = random.Random(1)

    def val():
        p = rng.random()
        if p < 0.6:
            return SCRATCH + rng.randrange(0, 0xF0000) & ~3
        if p < 0.85:
            return rng.randrange(0, 64)
        return rng.getrandbits(32)

    def test_func(e, cases, only_hook=None, only_call=None):
        """Run `cases` random inputs on function `e`. Returns (case_counts, stop_counts, bad_list, is_inexact, compared_bool, failed_bool, fcw_diffs)."""
        c_res = collections.Counter()
        c_stops = collections.Counter()
        c_bad = []
        is_inx = False
        was_compared = False
        was_failed = False
        fcw_diffs = []

        rng.seed(e)
        for case_idx in range(cases):
            regs = [val() for _ in range(8)]
            regs[4] = STACK_TOP
            raw = rng.randbytes(0x100000)
            ctypes.memmove(ub + SCRATCH, raw, 0x100000)
            lib.rn_mix_pointers(ctypes.c_void_p(ub + SCRATCH), 0x80000, SCRATCH, 0xF0000)
            lib.rn_quiet_snans(ctypes.c_void_p(ub + SCRATCH), 0x100000)
            ctypes.memmove(ub + TEB, TEB_PAGE, len(TEB_PAGE))
            ctypes.memmove(ub + GDT, GDT_BYTES, len(GDT_BYTES))
            ctypes.memmove(hb + SCRATCH, ub + SCRATCH, 0x100000)

            ctypes.memset(ub + STACK, 0, 0x100000)
            stack_args = [val() for _ in range(16)]
            sbuf = RET.to_bytes(4, "little") + b"".join(x.to_bytes(4, "little") for x in stack_args)
            ctypes.memmove(ub + STACK_TOP, sbuf, len(sbuf))
            ctypes.memmove(hb + STACK, ub + STACK, 0x100000)

            # Restore any dirty image regions from cleanmem
            restored = False
            for b, sz in REGIONS[:-2]:
                if libc.memcmp(ub + b, cb + b, sz) != 0:
                    ctypes.memmove(ub + b, cb + b, sz)
                    restored = True
                if libc.memcmp(hb + b, cb + b, sz) != 0:
                    ctypes.memmove(hb + b, cb + b, sz)
                    restored = True

            if only_hook is not None:
                uc = make_uc()
                uc_holder[0], uc_dirty[0] = None, True
            elif not warm or uc_holder[0] is None or uc_dirty[0]:
                uc = make_uc()
                uc_holder[0] = uc
            else:
                uc = uc_holder[0]
            if only_hook is not None:
                only_hook(uc)

            for r, v in zip(UREG, regs):
                uc.reg_write(r, v)
            uc.reg_write(UC_X86_REG_GDTR, (0, GDT, 0xFF, 0))
            uc.reg_write(UC_X86_REG_CS, 0x08)
            uc.reg_write(UC_X86_REG_SS, 0x10)
            uc.reg_write(UC_X86_REG_FS, 0x18)
            uc.reg_write(UC_X86_REG_EFLAGS, 0x202)
            uc.reg_write(UC_X86_REG_FPCW, 0x27F)
            uc.reg_write(UC_X86_REG_FPSW, 0)
            uc.reg_write(UC_X86_REG_FPTAG, 0xFFFF)
            uc.reg_write(UC_X86_REG_MXCSR, 0x1F80)
            for j in range(8):
                uc.reg_write(UC_X86_REG_FP0 + j, (0xC000000000000000, 0xFFFF))

            ustop = "ret"
            hit[0], left[0], inx[0] = False, None, False
            timed_out = False
            try:
                uc.emu_start(e, RET, count=200000)
                if left[0] is not None:
                    ustop = f"jump {left[0]:x}"
                elif uc.reg_read(UC_X86_REG_EIP) != RET:
                    timed_out = True
            except UcError as x:
                eip = uc.reg_read(UC_X86_REG_EIP)
                if eip >= HOST:
                    ustop = f"import {eip:x}"
                elif "FETCH" in str(x):
                    ustop = f"jump {eip:x}"
                elif "UNMAPPED" in str(x):
                    ustop = f"mem {eip:x}"
                elif "INSN_INVALID" in str(x) or "Invalid instruction" in str(x):
                    ustop = "invalid"
                else:
                    ustop = "fault"

            # Safe only because Unicorn flushes TBs per emu_start (#1043); discard after code/image dirtying or timeout.
            uc_dirty[0] = bool(left[0] is not None or restored or timed_out or ustop.startswith("jump"))
            if timed_out:
                c_res["skip_timeout"] += 1
                continue

            if hit[0] or (ustop == "invalid" and uc.reg_read(UC_X86_REG_EIP) in wide_ret):
                c_res["skip_ret_imm16_sign"] += 1
                continue

            c = Ctx()
            for j, v in enumerate(regs):
                c.r[j] = v
            c.mem, c.memsz = hb, MEMSZ
            c.fcw = 0x27F
            for j in range(8):
                c.st[j] = INDEF
                c.mm[j] = INDEF_MANT
            c.fs = TEB

            if only_call is not None:
                only_call(c)
            else:
                lib.rn_call(ctypes.byref(c), e)

            why = (c.why or b"").decode()
            if why == "no lifted function" and not any(struct.pack("<I", c.halt_at) in img for img in images):
                # A random pointer reached code that is no function entry and that no image references: Unicorn runs
                # whatever bytes sit there. A target some image does reference stays a mismatch (a missing census seed,
                # like msvcr71's x87 handler tables).
                c_res["skip_random_target"] += 1
                continue
            if not c.halt:
                if c.ret != RET:
                    c_res["skip_not_a_function"] += 1
                    continue
                lstop = "ret"
            elif why == "import":
                lstop = f"import {c.halt_at:x}"
            elif why.startswith("not lifted"):
                c_res["skip_pinned_cpu_path"] += 1
                continue
            elif why == "memory fault" and ustop.startswith("mem"):
                lstop = f"mem {c.halt_at:x}"
            elif why == "no lifted function" and ustop.startswith("jump"):
                lstop = f"jump {c.halt_at:x}"
            elif why.startswith("return address") and ustop.startswith(("jump", "import")):
                lstop = f"{ustop.split()[0]} {c.ret:x}"     # a smashed return: Unicorn classes a target >= HOST as an import
            elif why in ("memory fault", "divide error"):
                lstop = "fault"
            elif why == "cannot decode":
                lstop = "invalid"
            else:
                lstop = why

            if ustop == lstop and ustop in ("fault", "invalid"):
                ok = True
            elif ustop != lstop:
                ok = False
            else:
                tag = uc.reg_read(UC_X86_REG_FPTAG)
                mmx_fault = (
                    ustop.startswith("mem")
                    and ustop == lstop
                    and (tag in (0, 0xAAAA) and c.ftag == 0xFF or c.ftag == 0)   # Unicorn derives the full tag from the contents: MMX values (exponent 0xffff) read back as special (0xaaaa); any instruction can fault while MMX is live
                )
                top = (uc.reg_read(UC_X86_REG_FPSW) >> 11) & 7
                ok = top == c.ftop and (
                    mmx_fault or
                    (top == 0 and not (c.ftag & 1))
                    or f80(uc.reg_read(UC_X86_REG_FP0 + top)) == dbits(c.st[c.ftop])
                )
                ok = ok and (
                    mmx_fault or all((tag >> 2 * j & 3 != 3) == bool(c.ftag >> j & 1) for j in range(8))
                )
                fp = [uc.reg_read(UC_X86_REG_FP0 + j) for j in range(8)]
                ok = ok and all(
                    fp[j][0] == c.mm[j] or f80(fp[j]) == dbits(c.st[j])
                    for j in range(8)
                    if fp[j][1] == 0xFFFF and tag >> 2 * j & 3 != 3
                )
                ok = ok and all(uc.reg_read(r) == c.r[j] for j, r in enumerate(UREG))
                ok = ok and all(libc.memcmp(ub + b, hb + b, sz) == 0 for b, sz in REGIONS)

                if ok and uc.reg_read(UC_X86_REG_FPCW) != c.fcw:
                    fcw_diffs.append({
                        "func": hex(e), "case": case_idx,
                        "uc_fcw": hex(uc.reg_read(UC_X86_REG_FPCW)), "lift_fcw": hex(c.fcw),
                    })

            if not ok and inx[0]:
                c_res["reference_inexact"] += 1
                is_inx = True
                continue

            c_stops[ustop.split()[0]] += 1
            c_res["match" if ok else "mismatch"] += 1
            was_compared = True

            if not ok:
                was_failed = True
                mem_diffs = []
                for b, sz in REGIONS:
                    if libc.memcmp(ub + b, hb + b, sz) != 0:
                        u_bytes = ctypes.string_at(ub + b, sz)
                        h_bytes = ctypes.string_at(hb + b, sz)
                        idx = next(i for i in range(sz) if u_bytes[i] != h_bytes[i])
                        mem_diffs.append({
                            "addr": hex(b + idx),
                            "uc": u_bytes[idx & ~3:(idx & ~3) + 4][::-1].hex(),
                            "lift": h_bytes[idx & ~3:(idx & ~3) + 4][::-1].hex(),
                        })
                ut = (uc.reg_read(UC_X86_REG_FPSW) >> 11) & 7
                c_bad.append({
                    "func": hex(e), "case": case_idx,
                    "unicorn": ustop, "lifted": lstop, "why": why, "at": hex(c.halt_at),
                    "in_regs": [hex(x) for x in regs],
                    "uc": [hex(uc.reg_read(r)) for r in UREG],
                    "lift": [hex(x) for x in c.r],
                    "uc_fcw": hex(uc.reg_read(UC_X86_REG_FPCW)), "lift_fcw": hex(c.fcw),
                    "uc_top": ut, "lift_top": c.ftop,
                    "uc_tag": hex(uc.reg_read(UC_X86_REG_FPTAG)), "lift_tag": hex(c.ftag),
                    "uc_st0": f"{f80(uc.reg_read(UC_X86_REG_FP0 + ut)):016x}",
                    "lift_st0": f"{dbits(c.st[c.ftop]):016x}",
                    "mem_diff": mem_diffs,
                })
                if only_hook is not None:
                    # Extra callback info handled by caller via returned uc/c snapshot
                    c_bad[-1]["_uc_raw_st0"] = repr(uc.reg_read(UC_X86_REG_FP0 + ut))

        return c_res, c_stops, c_bad, is_inx, was_compared, was_failed, fcw_diffs

    # ub/hb/cb are bare addresses: the closure must own the buffers, or they are freed when
    # make_runner returns and every case runs on freed memory (nondeterministic SIGSEGV/corruption).
    test_func.buffers = (ucmem, hostmem, cleanmem)
    return test_func


def shard_path(shard_id, n_shards):
    return f"{BUILD_DIR}/shard_{shard_id:02d}_of_{n_shards:02d}.pkl"


def run_shard_worker(shard_id, n_shards, shard_entries, cases, lib, lifted, images, rdtsc, wide_ret, inexact, now_in_slot, crashed_set):
    sp = shard_path(shard_id, n_shards)
    start = 0
    res = collections.Counter()
    stops = collections.Counter()
    bad = []
    fcw_diffs = []
    compared = set()
    failed = set()
    inexact_funcs = set()
    not_lifted = set()
    per = {}
    elapsed = 0.0

    if os.path.exists(sp):
        st = pickle.load(open(sp, "rb"))
        if st.get("complete"):
            return
        start = st["done"]
        res = st["res"]
        stops = st["stops"]
        bad = st["bad"]
        fcw_diffs = st.get("fcw_diffs", [])
        compared = st["compared"]
        failed = st["failed"]
        inexact_funcs = st["inexact_funcs"]
        not_lifted = st.get("not_lifted", set())
        per = st["per"]
        elapsed = st.get("elapsed", 0.0)

    test_func = make_runner(lib, images, rdtsc, wide_ret, inexact)
    t_seg = time.time()

    def save(done, complete=False):
        nonlocal elapsed, t_seg
        now = time.time()
        elapsed += now - t_seg
        t_seg = now
        tmp = sp + f".tmp.{os.getpid()}"
        with open(tmp, "wb") as f:
            pickle.dump({
                "shard": shard_id, "n_shards": n_shards, "total": len(shard_entries),
                "done": done, "complete": complete, "elapsed": elapsed,
                "res": res, "stops": stops, "bad": bad, "fcw_diffs": fcw_diffs,
                "compared": compared, "failed": failed, "inexact_funcs": inexact_funcs,
                "not_lifted": not_lifted, "per": per, "crashed": dict(crashed_set),
            }, f)
        os.replace(tmp, sp)

    for idx in range(start, len(shard_entries)):
        e = shard_entries[idx]
        if idx > start and (idx - start) % 200 == 0:
            save(idx, complete=False)
        now_in_slot(e, idx)
        if e in crashed_set:
            continue
        if e not in lifted:
            not_lifted.add(e)
            per[e] = {"not_lifted": 1}
            continue
        c_res, c_stops, c_bad, is_inx, was_comp, was_fail, c_fcw = test_func(e, cases)
        res.update(c_res)
        stops.update(c_stops)
        if c_bad:
            bad.extend(c_bad)
        if c_fcw:
            fcw_diffs.extend(c_fcw)
        if is_inx:
            inexact_funcs.add(e)
        if was_comp:
            compared.add(e)
        if was_fail:
            failed.add(e)
        per[e] = dict(c_res)

    save(len(shard_entries), complete=True)


def cmd_run(args):
    build_so()
    rows = load_list()
    all_entries = [e for _, e, _ in rows]
    n_shards = args.shards
    jobs = min(int(os.environ.get("RN_JOBS", args.jobs)), n_shards)
    cases = args.cases
    hang_secs = args.hang

    # Partition entries round-robin across shards so every shard has a balanced mix of modules
    shards = [all_entries[i::n_shards] for i in range(n_shards)]

    # Determine which shards remain incomplete
    pending = []
    for i in range(n_shards):
        sp = shard_path(i, n_shards)
        if os.path.exists(sp):
            st = pickle.load(open(sp, "rb"))
            if st.get("complete"):
                continue
        pending.append(i)

    if args.only_shards is not None:
        want = {int(x) for x in args.only_shards.split(",")}
        pending = [i for i in pending if i in want]

    print(f"[run] total={len(all_entries)} shards={n_shards} pending={len(pending)} jobs={jobs} cases={cases}", flush=True)
    if not pending:
        print("[run] all shards complete!", flush=True)
        return

    # Load shared read-only state ONCE before fork (COW across workers!)
    lib, lifted = setup_lib()
    images = load_images()
    rdtsc, wide_ret, inexact = load_sites()

    # Shared memory for child heartbeats: per worker slot -> (cur_addr, cur_idx)
    shm = mmap.mmap(-1, 8 * max(jobs, 1))
    slot_free = list(range(jobs))
    kids = {}  # pid -> dict(slot, shard_id, last_addr, last_time, crashed)
    shard_crashed = {i: {} for i in range(n_shards)}
    t_start = time.time()
    completed_count = n_shards - len(pending)

    def spawn_shard(shard_id, slot):
        crashed_copy = dict(shard_crashed[shard_id])
        struct.pack_into("<II", shm, 8 * slot, 0, 0)
        pid = os.fork()
        if pid == 0:
            def beat(addr, idx):
                struct.pack_into("<II", shm, 8 * slot, addr, idx)
            try:
                run_shard_worker(
                    shard_id, n_shards, shards[shard_id], cases,
                    lib, lifted, images, rdtsc, wide_ret, inexact,
                    beat, crashed_copy,
                )
            except BaseException as exc:
                import traceback
                traceback.print_exc()
                os._exit(2)
            os._exit(0)
        kids[pid] = {
            "slot": slot, "shard": shard_id, "last_addr": 0, "last_time": time.time(),
        }

    while pending or kids:
        while pending and slot_free:
            sid = pending.pop(0)
            slot = slot_free.pop(0)
            spawn_shard(sid, slot)

        time.sleep(0.5)
        now = time.time()
        for pid, info in list(kids.items()):
            slot = info["slot"]
            sid = info["shard"]
            cur_addr, cur_idx = struct.unpack_from("<II", shm, 8 * slot)
            if cur_addr != info["last_addr"]:
                info["last_addr"] = cur_addr
                info["last_time"] = now
            done_pid, st = os.waitpid(pid, os.WNOHANG)
            why = None
            if done_pid:
                del kids[pid]
                if st == 0:
                    completed_count += 1
                    sp = shard_path(sid, n_shards)
                    sdata = pickle.load(open(sp, "rb"))
                    rate = sdata["total"] / max(sdata["elapsed"], 1e-6)
                    print(
                        f"[shard {sid:02d}/{n_shards:02d}] DONE ({completed_count}/{n_shards}) "
                        f"n={sdata['total']} fail={len(sdata['failed'])} "
                        f"comp={len(sdata['compared'])} rate={rate:.1f} fn/s "
                        f"wall={now - t_start:.0f}s",
                        flush=True,
                    )
                    slot_free.append(slot)
                else:
                    why = f"status {st}"
            elif now > info["last_time"] + hang_secs:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
                del kids[pid]
                why = "hang"

            if why is not None:
                print(f"[shard {sid:02d}] {why} at 0x{cur_addr:08x} (idx={cur_idx}), skipping & resuming", flush=True)
                if cur_addr:
                    shard_crashed[sid][cur_addr] = why
                # Advance saved checkpoint past crashed idx if needed
                sp = shard_path(sid, n_shards)
                if os.path.exists(sp):
                    sdata = pickle.load(open(sp, "rb"))
                    sdata["crashed"] = dict(shard_crashed[sid])
                    tmp = sp + ".fix"
                    pickle.dump(sdata, open(tmp, "wb"))
                    os.replace(tmp, sp)
                spawn_shard(sid, slot)

    print(f"[run] finished in {time.time() - t_start:.1f}s", flush=True)


def cmd_merge(args):
    rows = load_list()
    n_shards = args.shards
    mod_of = {e: m for m, e, _ in rows}
    seed_of = {e: s for _, e, s in rows}

    res = collections.Counter()
    stops = collections.Counter()
    bad = []
    fcw_diffs = []
    compared = set()
    failed = set()
    inexact_funcs = set()
    not_lifted = set()
    per = {}
    crashed = {}
    total_done = 0
    total_cpu_secs = 0.0
    shards_complete = 0
    shards_present = 0

    for i in range(n_shards):
        sp = shard_path(i, n_shards)
        if not os.path.exists(sp):
            continue
        shards_present += 1
        st = pickle.load(open(sp, "rb"))
        if st.get("complete"):
            shards_complete += 1
        total_done += st["done"]
        total_cpu_secs += st.get("elapsed", 0.0)
        res.update(st["res"])
        stops.update(st["stops"])
        bad.extend(st["bad"])
        fcw_diffs.extend(st.get("fcw_diffs", []))
        compared |= st["compared"]
        failed |= st["failed"]
        inexact_funcs |= st["inexact_funcs"]
        not_lifted |= st.get("not_lifted", set())
        per.update(st["per"])
        crashed.update(st.get("crashed", {}))

    verdict = {}
    for mod, e, _ in rows:
        if e in crashed:
            verdict[e] = ("not-testable", "crashed:" + crashed[e])
        elif e in not_lifted:
            verdict[e] = ("not-testable", "not_lifted")
        elif e in failed:
            verdict[e] = ("fail", "")
        elif e in compared:
            verdict[e] = ("pass", "")
        else:
            k = per.get(e, {})
            verdict[e] = ("not-testable", max(k, key=k.get) if k else "not-run")

    table = collections.defaultdict(collections.Counter)
    nt_by_mod = collections.defaultdict(collections.Counter)
    for e, (v, why) in verdict.items():
        m = mod_of[e]
        table[m][v] += 1
        if v == "not-testable":
            nt_by_mod[m][why] += 1

    out = {
        "list_rows": len(rows),
        "functions_tested": total_done,
        "shards_complete": shards_complete,
        "shards_present": shards_present,
        "shards_total": n_shards,
        "total_worker_cpu_secs": round(total_cpu_secs, 2),
        "avg_worker_fn_per_sec": round(total_done / max(total_cpu_secs, 1e-6), 2),
        "gen_table_sha1": table_sha1() if os.path.exists(f"{GEN}/table.c") else None,
        "functions_compared": len(compared),
        "functions_all_match": len(compared - failed),
        "functions_with_mismatch": len(failed),
        "functions_not_lifted": len(not_lifted),
        "crashed": {hex(e): w for e, w in sorted(crashed.items())},
        "cases": dict(res),
        "compared_stop_kinds": dict(stops),
        "not_testable_reasons": dict(collections.Counter(w for v, w in verdict.values() if v == "not-testable")),
        "per_module": {m: dict(c) for m, c in sorted(table.items())},
        "per_module_not_testable": {m: dict(c) for m, c in sorted(nt_by_mod.items())},
        "reference_inexact_funcs_count": len(inexact_funcs),
        "mismatch_funcs": sorted(hex(e) for e in failed),
        "mismatches": bad,
        "fcw_diffs_on_pass": fcw_diffs[:200],
        "fcw_diffs_on_pass_count": len(fcw_diffs),
        "all_match_by_seed": dict(collections.Counter(seed_of.get(e, "?") for e in compared - failed)),
    }

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(out, f, indent=1)

    print(f"MERGED: {total_done}/{len(rows)} functions ({shards_complete}/{n_shards} shards complete)")
    print(f"  compared={len(compared)} pass={len(compared - failed)} fail={len(failed)} not-testable={len(rows) - len(compared)}")
    print(f"  worker throughput={out['avg_worker_fn_per_sec']:.2f} fn/s per worker (cpu_secs={total_cpu_secs:.1f}s)")
    print(f"  not-testable reasons: {out['not_testable_reasons']}")
    print(f"  cases: {out['cases']}")
    print(f"  fcw_diffs_on_pass: {len(fcw_diffs)}")
    print(f"  mismatch_funcs ({len(failed)}): {out['mismatch_funcs'][:30]}")
    print("  per_module:")
    for m, c in sorted(table.items()):
        print(f"    {m:30s} pass={c.get('pass',0):5d} fail={c.get('fail',0):4d} nt={c.get('not-testable',0):4d}")


def cmd_only(args):
    import importlib.util
    ensure_frozen()
    e = int(args.addr, 16)
    lib, lifted = setup_lib()
    images = load_images()
    rdtsc, wide_ret, inexact = load_sites()

    lift_path = "tools/recomp/lift.py" if args.live else f"{BUILD_DIR}/lift_snapshot.py"
    spec = importlib.util.spec_from_file_location("lift_mod", lift_path)
    lift_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(lift_mod)
    Lifter = lift_mod.Lifter

    seed = {}
    for name, *_ in IMGS:
        fname = os.path.basename(MAN["images"][name]["file"])
        p = f"census/fn/{fname}_functions.tsv"
        if os.path.exists(p):
            for l in open(p):
                if l.strip() and not l.startswith("#"):
                    seed[int(l.split()[0], 16)] = l.split()[1]

    in_img = lambda a: any(b <= a < b + sz for _, b, sz, _ in IMGS)
    name = next(n for n, b, sz, _ in IMGS if b <= e < b + sz)
    LT = Lifter(MAN["images"][name]["image"], {a: k for a, k in seed.items() if in_img(a)})
    LT.trace = True
    code = LT.lift(e, {e})
    code = code.replace(f"void f_{e:x}(Ctx *c)", f"void t_{e:x}(Ctx *c)", 1)
    host_inc = "host" if args.live else HOSTI
    open(f"{BUILD_DIR}/trace.c", "w").write(
        '#include "rt.h"\nvoid (*rn_trace_cb)(Ctx *, uint32_t);\n'
        "void rn_trace_step(Ctx *c, uint32_t a) { rn_trace_cb(c, a); }\n" + code
    )
    subprocess.run(
        ["clang", "-O1", "-shared", "-w", f"-I{host_inc}", "-DRN_REF_QEMU5", "-DRN_REF_MAP",
         "-fPIC", "-o", f"{BUILD_DIR}/trace.so", f"{BUILD_DIR}/trace.c", SO],
        check=True,
    )
    tlib = ctypes.CDLL(os.path.abspath(f"{BUILD_DIR}/trace.so"))
    CB = ctypes.CFUNCTYPE(None, ctypes.POINTER(Ctx), ctypes.c_uint32)
    blocks, ustep, lstep = [], [], []

    def l_step(cp, a):
        c = cp.contents
        lstep.append((
            a, tuple(c.r), c.ftop,
            f"{dbits(c.st[c.ftop]):016x}" if c.ftag >> c.ftop & 1 else "empty",
            hex(c.fcw), hex(c.ftag),
        ))

    cb = CB(l_step)
    ctypes.c_void_p.in_dll(tlib, "rn_trace_cb").value = ctypes.cast(cb, ctypes.c_void_p).value
    tfn = getattr(tlib, f"t_{e:x}")
    tfn.argtypes = [ctypes.POINTER(Ctx)]

    def u_step(u, a, sz, _):
        if a not in LT.labels:
            return
        top = (u.reg_read(UC_X86_REG_FPSW) >> 11) & 7
        tag = (u.reg_read(UC_X86_REG_FPTAG) >> (2 * top)) & 3
        ustep.append((
            a, tuple(u.reg_read(r) for r in UREG), top,
            "empty" if tag == 3 else f"{f80(u.reg_read(UC_X86_REG_FP0 + top)):016x}",
            hex(u.reg_read(UC_X86_REG_FPCW)),
            hex(sum((1 << j) for j in range(8) if ((u.reg_read(UC_X86_REG_FPTAG) >> 2 * j) & 3) != 3)),
        ))

    test_func = make_runner(lib, images, rdtsc, wide_ret, inexact)

    # Run case by case so we print traces per failing case
    import capstone
    cs = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    mod_base = int(MAN["images"][name]["base"], 16)
    mod_img = next(img for (n, _, _, _), img in zip(IMGS, images) if n == name)

    def dis(a):
        off = a - mod_base
        if 0 <= off < len(mod_img):
            ins = list(cs.disasm(mod_img[off:off + 16], a, 1))
            if ins:
                return f"{ins[0].mnemonic} {ins[0].op_str}"
        return "?"

    def hook(u):
        blocks.clear(); ustep.clear(); lstep.clear()
        u.hook_add(UC_HOOK_BLOCK, lambda u, a, sz, _: blocks.append(a))
        u.hook_add(UC_HOOK_CODE, u_step)

    def call(c):
        tfn(ctypes.byref(c))

    c_res, c_stops, c_bad, is_inx, was_comp, was_fail, c_fcw = test_func(e, args.cases, only_hook=hook, only_call=call)
    print(f"func=0x{e:08x} ({name}) res={dict(c_res)} stops={dict(c_stops)} inexact={is_inx} fail={was_fail} fcw_diffs={len(c_fcw)}")
    for b in c_bad:
        print("MISMATCH:", json.dumps({k: v for k, v in b.items() if not k.startswith("_")}, indent=2))
    if was_fail:
        # Re-run ONLY up to the first failing case to dump exact step trace of that case
        first_case = c_bad[0]["case"]
        rng = random.Random(e)
        # Re-run full sequence of first_case + 1 cases so final ustep/lstep is the first failing case!
        test_func(e, first_case + 1, only_hook=hook, only_call=call)
        print(f"\n--- Step trace for first failing case #{first_case} (len u={len(ustep)} l={len(lstep)}) ---")
        diff_at = None
        for k, (us, ls) in enumerate(zip(ustep, lstep)):
            if us != ls:
                diff_at = k
                break
        if diff_at is not None:
            if diff_at > 0:
                pa = ustep[diff_at - 1][0]
                print(f"  prev insn [{diff_at-1}]: 0x{pa:08x}  {dis(pa)}")
                print(f"    state before prev: {ustep[diff_at-1]}")
            ca = ustep[diff_at][0]
            print(f"  diff at   [{diff_at}]: 0x{ca:08x}  {dis(ca)}")
            print(f"    unicorn: {ustep[diff_at]}")
            print(f"    lifted : {lstep[diff_at]}")
        else:
            print("  steps matched up to min(len(u), len(l)); last 5 unicorn / lifted:")
            for s in ustep[-5:]:
                print(f"    U 0x{s[0]:08x} ({dis(s[0])}): {s[1:]}")
            for s in lstep[-5:]:
                print(f"    L 0x{s[0]:08x} ({dis(s[0])}): {s[1:]}")


def cmd_recheck(args):
    build_so()
    if args.addrs:
        ents = [int(a, 16) for a in args.addrs]
    else:
        ents = [int(a, 16) for a in json.load(open(args.result))["mismatch_funcs"]]
    lib, lifted = setup_lib()
    images = load_images()
    rdtsc, wide_ret, inexact = load_sites()
    test_func = make_runner(lib, images, rdtsc, wide_ret, inexact)
    still = []
    for e in ents:
        c_res, _, c_bad, _, _, was_fail, _ = test_func(e, args.cases)
        if was_fail:
            still.append(e)
        print(f"{e:#x} {'FAIL' if was_fail else 'ok  '} {dict(c_res)}", flush=True)
    print(f"[recheck] {len(ents)} functions, {len(still)} still fail: {[hex(e) for e in still]}")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    pb = sub.add_parser("build")
    pb.add_argument("--opt", default=None)
    pb.add_argument("--jobs", type=int, default=3)

    pr = sub.add_parser("run")
    pr.add_argument("cases", nargs="?", type=int, default=4)
    pr.add_argument("--shards", type=int, default=32)
    pr.add_argument("--jobs", type=int, default=3)
    pr.add_argument("--hang", type=int, default=60)
    pr.add_argument("--only-shards", default=None)

    pm = sub.add_parser("merge")
    pm.add_argument("--shards", type=int, default=32)
    pm.add_argument("--out", default="census/difftest_full/result.json")

    po = sub.add_parser("only")
    po.add_argument("addr")
    po.add_argument("cases", nargs="?", type=int, default=4)
    po.add_argument("--live", action="store_true")

    pc = sub.add_parser("recheck")
    pc.add_argument("addrs", nargs="*")
    pc.add_argument("--cases", type=int, default=4)
    pc.add_argument("--result", default="census/difftest_full/result.json")

    args = p.parse_args()
    if args.cmd == "build":
        build_so(opt=args.opt, max_jobs=args.jobs)
    elif args.cmd == "run":
        cmd_run(args)
    elif args.cmd == "merge":
        cmd_merge(args)
    elif args.cmd == "recheck":
        cmd_recheck(args)
    elif args.cmd == "only":
        cmd_only(args)


if __name__ == "__main__":
    main()
