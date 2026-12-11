// tools/eq/run.sh: host/fast_driver.c against the lifted bodies, 100000 random states per function.
#include <stdio.h>
#include <stdlib.h>
#include "host.h"
void f_1080e3f0(Ctx*); void f_10806a00(Ctx*); void f_10806a60(Ctx*); void f_1080e460(Ctx*);
void f_1080e3f0_lifted(Ctx*); void f_10806a00_lifted(Ctx*); void f_10806a60_lifted(Ctx*); void f_1080e460_lifted(Ctx*);
static uint64_t s = 88172645463325252ull;
static uint32_t rnd(void) { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return (uint32_t)s; }
static uint32_t rf(void) {      // float bits: mostly ordinary values, sometimes edge cases
    switch (rnd() % 12) {
    case 0: return rnd();                                         // any bits (NaNs, denormals, inf)
    case 1: return (rnd() & 0x807fffffu);                         // denormal / zero
    case 2: return 0x7f800000u | (rnd() & 0x80000000u);          // inf
    case 3: return 0x7f800000u | (rnd() & 0x803fffffu) | 1;       // signaling NaN
    case 4: return (rnd() & 0x80000000u) | ((100 + rnd() % 60) << 23) | (rnd() & 0x7fffff);   // ~1e-8 .. 1e10
    case 5: return (rnd() & 0x80000000u) | ((240 + rnd() % 14) << 23) | (rnd() & 0x7fffff);   // near overflow
    default: return (rnd() & 0x80000000u) | ((120 + rnd() % 16) << 23) | (rnd() & 0x7fffff); // ~1e-3 .. 1e2
    }
}
enum { MEM = 1 << 20, V = 0x20000, M = 0x20100, SP = 0x20800 };
int main(void) {
    uint8_t *ma = calloc(1, MEM), *mb = calloc(1, MEM);
    void (*fa[4])(Ctx*) = {f_1080e3f0, f_10806a00, f_10806a60, f_1080e460};
    void (*fb[4])(Ctx*) = {f_1080e3f0_lifted, f_10806a00_lifted, f_10806a60_lifted, f_1080e460_lifted};
    const char *nm[4] = {"1080e3f0", "10806a00", "10806a60", "1080e460"};
    long bad[4] = {0}, fast[4] = {0}, N = 400000;
    for (long t = 0; t < N; t++) {
        int k = t & 3;
        Ctx a; memset(&a, 0, sizeof a);
        for (int i = 0; i < 8; i++) a.r[i] = rnd();
        a.r[ECX] = V; a.r[ESP] = SP; a.memsz = MEM;
        a.cf = rnd() & 1; a.zf = rnd() & 1;
        uint32_t pc = (uint32_t[]){0, 2, 3}[rnd() % 3], rc = rnd() & 3;
        if (rnd() % 4) rc = 0;
        a.fcw = 0x7f | (pc << 8) | (rc << 10);
        a.fsw = rnd() & 0x4700u; a.ftop = rnd() & 7;
        a.ftag = (rnd() % 8 == 0) ? (rnd() & 0xff) : (1u << a.ftop) * (rnd() & 1);   // usually only st0 maybe used
        for (int i = 0; i < 8; i++) { uint64_t b = ((uint64_t)rnd() << 32) | rnd(); memcpy(&a.st[i], &b, 8); }
        memset(ma + 0x20000, 0xcd, 0x1000);
        for (int i = 0; i < 3; i++) { uint32_t f = rf(); memcpy(ma + V + 4 * i, &f, 4); }
        for (int i = 0; i < 12; i++) { uint32_t f = rf(); memcpy(ma + M + 4 * i, &f, 4); }
        uint32_t ra = 0x10816123, arg = k == 2 ? rf() : M;
        memcpy(ma + SP, &ra, 4); memcpy(ma + SP + 4, &arg, 4);
        if (rnd() % 50 == 0) { uint32_t badp = 0xfffff000u; memcpy(ma + SP + 4, &badp, 4); }   // fault path
        memcpy(mb + 0x20000, ma + 0x20000, 0x1000);
        Ctx b = a; a.mem = ma; b.mem = mb;
        uint32_t tag0 = a.ftag;
        fa[k](&a); fb[k](&b);
        int ok = !memcmp(a.r, b.r, sizeof a.r) && a.ret == b.ret && a.fcw == b.fcw && a.fsw == b.fsw && a.ftop == b.ftop &&
                 a.ftag == b.ftag && !memcmp(a.st, b.st, sizeof a.st) && a.halt == b.halt && a.halt_at == b.halt_at &&
                 a.cf == b.cf && a.zf == b.zf && !memcmp(ma + 0x20000, mb + 0x20000, 0x1000);
        if (a.r[ESP] == SP + 8 && !a.halt && tag0 == a.ftag) fast[k]++;
        if (!ok && bad[k]++ < 3) {
            printf("MISMATCH %s fcw %x ftop %u ftag %x: r %d st %d fsw %x/%x mem %d halt %u/%u\n", nm[k], a.fcw, a.ftop, tag0,
                   !memcmp(a.r, b.r, sizeof a.r), !memcmp(a.st, b.st, sizeof a.st), a.fsw, b.fsw, !memcmp(ma + 0x20000, mb + 0x20000, 0x1000), a.halt, b.halt);
            for (int i = 0; i < 3; i++) { uint32_t x, y; memcpy(&x, ma + V + 4 * i, 4); memcpy(&y, mb + V + 4 * i, 4); printf("  out[%d] %08x %08x\n", i, x, y); }
        }
    }
    for (int k = 0; k < 4; k++) printf("%s: %ld trials, %ld native, %ld mismatches\n", nm[k], N / 4, fast[k], bad[k]);
    return 0;
}
