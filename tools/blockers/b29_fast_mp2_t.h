#include <stdlib.h>
// Fast native C stand-ins for hot standard C library exports in msvcr71.dll (Max Payne 2 v1.01, rebased at 0x12e00000).
// Hooked once on rn_call cache miss (zero overhead on cache hits; disabled by RN_NOFAST=1). Every function validates guest
// memory ranges and domain conditions and falls back to the lifted body on any edge case (NaN, Inf, domain error, bad ptr).
#pragma once
#include <math.h>
#include <string.h>
#include "rt.h"
uint32_t host_addr_of(const char *dll, const char *name);
void rn_log(const char *fmt, ...);
extern const uint32_t rn_fn_count;
extern const uint32_t rn_fn_addr[];
extern void (*const rn_fn_ptr[])(Ctx *);


static inline int fast_ok(Ctx *c, uint64_t p, uint64_t n) { return p >= LOW && p + n <= c->memsz; }
static inline void fast_ret(Ctx *c) { uint32_t sp = c->r[ESP]; c->ret = ld(c, sp, 4); c->r[ESP] = sp + 4; }

// Fallback helper: invoke the real lifted function by binary search (only on rare edge cases).
static void fast_fallback(Ctx *c, uint32_t target) {
    uint32_t lo = 0, hi = rn_fn_count;
    while (lo < hi) { uint32_t mid = (lo + hi) >> 1; if (rn_fn_addr[mid] < target) lo = mid + 1; else hi = mid; }
    if (lo < rn_fn_count && rn_fn_addr[lo] == target) rn_fn_ptr[lo](c);
}

// x87 precision control: Direct3D 8 drops the FPU to 24-bit precision (fcw 0x003f), and msvcr71 computes in that
// precision. RN_FASTCHK on 21_The_Manor_B: every pow and sqrt in play differed from the lifted body (sqrt(378089600)
// = 19444.629078 vs the binary's 19444.62890625), and Max died where the lifted CRT lets him live. So: exact = 2, one
// correctly rounded step (sqrt): round to the precision in use; exact = 1 (floor, ceil, fabs, fmod: no rounding in any
// precision): as is; exact = 0 (sin, cos, tan: one x87 instruction each): the lifted body unless the FPU is in double or
// extended precision. Any directed rounding: lifted. pow, exp, log, log10, acos, asin, atan, atan2 have no stand-in: the
// lifted msvcr71 builds them from fyl2x/f2xm1/fpatan steps, a few ulps from libm even in 53-bit precision (oracle: pow
// 3f70101020000000^7, fcw 023f: libm ...47d2, binary ...47e6), and they are rare (8K pow, 32K acos in 80 s of play).
#define FAST_PC_OK(exact) ((c->fcw & 0xc00u) == 0 && ((exact) || ((c->fcw >> 8) & 3) != 0))
#define FAST_MATH1(name, addr, cfn, domain_ok, exact) \
static void fast_##name(Ctx *c) { \
    uint32_t sp = c->r[ESP]; \
    if (__builtin_expect(!fast_ok(c, sp, 12) || !FAST_PC_OK(exact), 0)) { fast_fallback(c, addr); return; } \
    double x = ldd(c, sp + 4); \
    if (__builtin_expect(!isfinite(x) || !(domain_ok), 0)) { fast_fallback(c, addr); return; } \
    fpush(c, (exact) == 2 ? fround(c, cfn(x)) : cfn(x)); \
    fast_ret(c); \
}

#define FAST_MATH2(name, addr, cfn, domain_ok, exact) \
static void fast_##name(Ctx *c) { \
    uint32_t sp = c->r[ESP]; \
    if (__builtin_expect(!fast_ok(c, sp, 20) || !FAST_PC_OK(exact), 0)) { fast_fallback(c, addr); return; } \
    double a = ldd(c, sp + 4), b = ldd(c, sp + 12); \
    if (__builtin_expect(!isfinite(a) || !isfinite(b) || !(domain_ok), 0)) { fast_fallback(c, addr); return; } \
    fpush(c, (exact) == 2 ? fround(c, cfn(a, b)) : cfn(a, b)); \
    fast_ret(c); \
}

FAST_MATH1(floor, 0x12e0539fu, floor, 1, 1)
FAST_MATH1(ceil,  0x12e05284u, ceil,  1, 1)
FAST_MATH1(sin,   0x12e042ccu, sin,   1, 0)
FAST_MATH1(cos,   0x12e03c02u, cos,   1, 0)
FAST_MATH1(tan,   0x12e04434u, tan,   1, 0)
FAST_MATH1(sqrt,  0x12e0437au, sqrt,  x >= 0.0, 2)
FAST_MATH1(fabs,  0x12e34dc3u, fabs,  1, 1)

FAST_MATH2(fmod,  0x12e03d62u, fmod,  b != 0.0, 1)

static void fast_ftol(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 4), 0)) { fast_fallback(c, 0x12e0525du); return; }
    double v = *fr(c, 0);
    if (__builtin_expect(!isfinite(v) || v < -2147483648.0 || v >= 2147483648.0, 0)) { fast_fallback(c, 0x12e0525du); return; }
    int64_t r = (int64_t)trunc(v);
    fpop(c);
    c->r[EAX] = (uint32_t)r;
    c->r[EDX] = (uint32_t)((uint64_t)r >> 32);
    fast_ret(c);
}

static void fast_memcpy(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 16), 0)) { fast_fallback(c, 0x12e02ebbu); return; }
    uint32_t dst = ld(c, sp + 4, 4), src = ld(c, sp + 8, 4), n = ld(c, sp + 12, 4);
    if (n) {
        if (__builtin_expect(!fast_ok(c, dst, n) || !fast_ok(c, src, n), 0)) { fast_fallback(c, 0x12e02ebbu); return; }
        memmove(c->mem + dst, c->mem + src, n);
    }
    c->r[EAX] = dst;
    fast_ret(c);
}

static void fast_memmove(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 16), 0)) { fast_fallback(c, 0x12e0298eu); return; }
    uint32_t dst = ld(c, sp + 4, 4), src = ld(c, sp + 8, 4), n = ld(c, sp + 12, 4);
    if (n) {
        if (__builtin_expect(!fast_ok(c, dst, n) || !fast_ok(c, src, n), 0)) { fast_fallback(c, 0x12e0298eu); return; }
        memmove(c->mem + dst, c->mem + src, n);
    }
    c->r[EAX] = dst;
    fast_ret(c);
}

static void fast_memset(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 16), 0)) { fast_fallback(c, 0x12e01222u); return; }
    uint32_t dst = ld(c, sp + 4, 4), ch = ld(c, sp + 8, 4), n = ld(c, sp + 12, 4);
    if (n) {
        if (__builtin_expect(!fast_ok(c, dst, n), 0)) { fast_fallback(c, 0x12e01222u); return; }
        memset(c->mem + dst, (int)(ch & 0xffu), n);
    }
    c->r[EAX] = dst;
    fast_ret(c);
}

static void fast_memcmp(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 16), 0)) { fast_fallback(c, 0x12e03234u); return; }
    uint32_t a = ld(c, sp + 4, 4), b = ld(c, sp + 8, 4), n = ld(c, sp + 12, 4);
    int r = 0;
    if (n) {
        if (__builtin_expect(!fast_ok(c, a, n) || !fast_ok(c, b, n), 0)) { fast_fallback(c, 0x12e03234u); return; }
        r = memcmp(c->mem + a, c->mem + b, n);
    }
    c->r[EAX] = r < 0 ? 0xffffffffu : (r > 0 ? 1u : 0u);
    fast_ret(c);
}

static void fast_strcmp(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 12), 0)) { fast_fallback(c, 0x12e02cc0u); return; }
    uint32_t a = ld(c, sp + 4, 4), b = ld(c, sp + 8, 4);
    if (__builtin_expect(a < LOW || b < LOW || a >= c->memsz || b >= c->memsz, 0)) { fast_fallback(c, 0x12e02cc0u); return; }
    const uint8_t *p = c->mem + a, *q = c->mem + b;
    uint32_t lim = c->memsz - (a > b ? a : b);
    for (uint32_t i = 0; i < lim; i++) {
        uint8_t ca = p[i], cb = q[i];
        if (ca != cb) { c->r[EAX] = ca < cb ? 0xffffffffu : 1u; fast_ret(c); return; }
        if (!ca) { c->r[EAX] = 0; fast_ret(c); return; }
    }
    fast_fallback(c, 0x12e02cc0u);
}

static void fast_strlen(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (__builtin_expect(!fast_ok(c, sp, 8), 0)) { fast_fallback(c, 0x12e017d5u); return; }
    uint32_t a = ld(c, sp + 4, 4);
    if (__builtin_expect(a < LOW || a >= c->memsz, 0)) { fast_fallback(c, 0x12e017d5u); return; }
    const uint8_t *p = c->mem + a;
    const uint8_t *z = (const uint8_t *)memchr(p, 0, c->memsz - a);
    if (__builtin_expect(!z, 0)) { fast_fallback(c, 0x12e017d5u); return; }
    c->r[EAX] = (uint32_t)(z - p);
    fast_ret(c);
}

// tolower (0x12e12396) = __getptd() (GetLastError, TlsGetValue through the pointer at 0x12e4b428, SetLastError: three
// host calls), then the thread's ptlocinfo (ptd+0x64) against __ptlocinfo (0x12e4ef44), then __tolower_mt (0x12e122ce),
// whose C-locale branch (locinfo+0x14 == 0, or +0x24 set and c < 0x80) maps 'A'..'Z' only. R_ScriptLoader (rlmfc
// 0x10019520) calls it once per byte of every script it preprocesses: ~half of the 6 s boot stall before the menu (web
// CPU profile build/perf/boot_base0.txt). This reads the same guest state; anything else (no ptd yet, a stale or non-C
// locale, a patched TLS pointer) runs the lifted body. Last error: TlsGetValue clears it and __getptd restores it, so
// leaving it alone is the same.
static void fast_tolower(Ctx *c) {
    static uint32_t tls_get;
    if (__builtin_expect(!tls_get, 0)) tls_get = host_addr_of("kernel32.dll", "TlsGetValue");
    uint32_t sp = c->r[ESP], k = ld(c, 0x12e4b430u, 4);
    if (__builtin_expect(!fast_ok(c, sp, 8) || ld(c, 0x12e4b428u, 4) != tls_get || k >= 64, 0)) { fast_fallback(c, 0x12e12396u); return; }
    uint32_t ptd = ld(c, c->fs + 0xe10 + 4 * k, 4);
    if (__builtin_expect(!fast_ok(c, (uint64_t)ptd + 0x64, 4), 0)) { fast_fallback(c, 0x12e12396u); return; }
    uint32_t loc = ld(c, ptd + 0x64, 4);
    if (__builtin_expect(loc != ld(c, 0x12e4ef44u, 4) || !fast_ok(c, (uint64_t)loc, 0x28), 0)) { fast_fallback(c, 0x12e12396u); return; }
    uint32_t ch = ld(c, sp + 4, 4);
    if (__builtin_expect(ld(c, loc + 0x14, 4) != 0 && !(ld(c, loc + 0x24, 4) != 0 && ch < 0x80), 0)) { fast_fallback(c, 0x12e12396u); return; }
    c->r[EAX] = (int32_t)ch > 0x40 && (int32_t)ch < 0x5b ? ch + 0x20 : ch;
    fast_ret(c);
}

// RN_FASTCHK=1: parity oracle. Each stand-in runs on a copy of the context, then the lifted msvcr71 body runs on the
// real one (so the game follows the binary), and every output the caller can read is compared bit for bit: st(0), the
// x87 top and tags, eax/edx, esp and the return address. The first mismatches per function are logged with their inputs.
// RN_FASTOFF=name,name: those stand-ins only stay off (the lifted body runs).
enum { FK_X87 = 1, FK_INT = 2, FK_MEM = 4 };
static void fast_check(Ctx *c, uint32_t addr, void (*fn)(Ctx *), const char *name, int kind) {
    static uint32_t calls[32], bad[32]; static const char *names[32]; static int n;
    if (kind & FK_MEM) { fn(c); return; }
    int k = 0; while (k < n && names[k] != name) k++;
    if (k == n && n < 32) names[n++] = name;
    uint32_t sp = c->r[ESP];
    uint64_t a0 = ld64(c, sp + 4), a1 = ld64(c, sp + 12);
    double st0 = *fr(c, 0);
    Ctx f = *c; fn(&f);
    fast_fallback(c, addr);
    calls[k]++;
    int diff = f.r[ESP] != c->r[ESP] || f.ret != c->ret || f.fcw != c->fcw;
    if (f.fsw != c->fsw && bad[k]++ < 8) rn_log("FASTCHK %s #%u fsw: fast %04x lifted %04x (fcw %04x)", name, calls[k], f.fsw, c->fsw, c->fcw);
    if (kind & FK_X87) {
        uint64_t x, y; double dx = *fr(&f, 0), dy = *fr(c, 0); memcpy(&x, &dx, 8); memcpy(&y, &dy, 8);
        diff |= f.ftop != c->ftop || f.ftag != c->ftag || (x != y && !(dx != dx && dy != dy));
        if (!strcmp(name, "ftol")) diff |= f.r[EAX] != c->r[EAX] || f.r[EDX] != c->r[EDX];
        if (diff && bad[k]++ < 8) rn_log("FASTCHK %s #%u args %016llx %016llx st0in %.17g fcw %04x: fast %.17g (%016llx top %u tag %02x eax %08x edx %08x) lifted %.17g (%016llx top %u tag %02x eax %08x edx %08x)",
            name, calls[k], (unsigned long long)a0, (unsigned long long)a1, st0, c->fcw, dx, (unsigned long long)x, f.ftop, f.ftag, f.r[EAX], f.r[EDX],
            dy, (unsigned long long)y, c->ftop, c->ftag, c->r[EAX], c->r[EDX]);
    } else {
        diff |= f.r[EAX] != c->r[EAX];
        if (diff && bad[k]++ < 8) rn_log("FASTCHK %s #%u args %016llx %016llx: fast eax %08x esp %08x lifted eax %08x esp %08x",
            name, calls[k], (unsigned long long)a0, (unsigned long long)a1, f.r[EAX], f.r[ESP], c->r[EAX], c->r[ESP]);
    }
    if ((calls[k] & (calls[k] - 1)) == 0 && calls[k] >= 4096) rn_log("FASTCHK %s: %u calls, %u mismatches", name, calls[k], bad[k]);
}
#define FAST_LIST(X) \
    X(floor, 0x12e0539fu, FK_X87) X(ceil, 0x12e05284u, FK_X87) X(sin, 0x12e042ccu, FK_X87) X(cos, 0x12e03c02u, FK_X87) \
    X(tan, 0x12e04434u, FK_X87) X(sqrt, 0x12e0437au, FK_X87) \
    \
    X(fabs, 0x12e34dc3u, FK_X87) X(fmod, 0x12e03d62u, FK_X87) \
    X(ftol, 0x12e0525du, FK_X87) X(memcpy, 0x12e02ebbu, FK_MEM) X(memmove, 0x12e0298eu, FK_MEM) X(memset, 0x12e01222u, FK_MEM) \
    X(memcmp, 0x12e03234u, FK_INT) X(strcmp, 0x12e02cc0u, FK_INT) X(strlen, 0x12e017d5u, FK_INT) X(tolower, 0x12e12396u, FK_INT)
#define FAST_CHK(nm, ad, kd) static const char fname_##nm[] = #nm; static void chk_##nm(Ctx *c) { fast_check(c, ad, fast_##nm, fname_##nm, kd); }
FAST_LIST(FAST_CHK)

static void (*rn_fast_lookup(uint32_t target))(Ctx *) {
    static int off = -1, chk; static const char *offs;
    if (__builtin_expect(off < 0, 0)) { const char *e = getenv("RN_NOFAST"); off = e && atoi(e); e = getenv("RN_FASTCHK"); chk = e && atoi(e); offs = getenv("RN_FASTOFF"); }
    if (off) return NULL;
#define FAST_PICK(nm, ad, kd) if (target == ad) { if (offs && strstr(offs, #nm)) return NULL; return chk ? chk_##nm : fast_##nm; }
    FAST_LIST(FAST_PICK)
    return NULL;
}
