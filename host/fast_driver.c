// Native stand-ins for the four x87 vector leaves of e2_d3d8_driver_mfc.dll's CPU skinning (0x108157e0, R_Profile
// "Skinning"): per vertex and bone it calls point*M4x3 (0x1080e3f0), normal*M3x3 (0x10806a00), scale (0x10806a60) and
// add (0x1080e460). Lifted, each keeps the x87 stack in Ctx (fpush/fset/fpop with tags per op) behind a full register
// spill: 10.5% of the game thread in a 01_Survival firefight (build/perf/air/fight_p_s01.w9.cpuprofile, RN_PROF build).
//
// tools/recomp/build.py renames each lifted definition to f_<va>_lifted (private chunk copies, as the web probes), so
// every direct call and the function table bind to these. Same operations, operand order and rounding as the lifted body
// (FMUL/FADD/fround/fst32/ldfx from rt.h), only the stack lives in locals. State on return is the lifted one: eax = this,
// edx as the body left it, the pushed ecx at [esp_in - 4], every x87 slot it used empty and holding the real indefinite
// (fpop's value), the callee-popped argument gone. Anything unusual (a used slot it would push onto, an address outside
// guest memory) runs the lifted body, which faults or overflows exactly as before. RN_DRVFAST=0: always the lifted body.
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "host.h"

void f_1080e3f0_lifted(Ctx *c);
void f_10806a00_lifted(Ctx *c);
void f_10806a60_lifted(Ctx *c);
void f_1080e460_lifted(Ctx *c);
void f_102038b0_lifted(Ctx *c);
void f_1083d349_lifted(Ctx *c);
void f_1083d8b4_lifted(Ctx *c);
void f_1083e3cd_lifted(Ctx *c);
void f_1083ce2d(Ctx *c);
void f_1083cf27(Ctx *c);
void f_1083cf4a(Ctx *c);

static int drvfast = -1;
static inline int on(void) {
    if (__builtin_expect(drvfast < 0, 0)) { const char *e = getenv("RN_DRVFAST"); drvfast = !e || atoi(e) != 0; }
    return drvfast;
}
static inline int in_mem(Ctx *c, uint32_t a, uint32_t n) { return (uint32_t)(a - LOW) <= c->memsz - LOW - n && !REF_GAP(a, n); }
// The k slots below the top are free (a push onto a used one is a stack fault the lifted body reports).
static inline int slots_free(Ctx *c, int k) {
    uint32_t m = 0;
    for (int i = 1; i <= k; i++) m |= 1u << ((c->ftop - (uint32_t)i) & 7u);
    return !(c->ftag & m);
}
static inline void slots_empty(Ctx *c, int k) {        // what k fpush + k fpop leave
    for (int i = 1; i <= k; i++) c->st[(c->ftop - (uint32_t)i) & 7u] = findef();
}
// push ecx; mov [esp], ecx; mov eax, [esp]: entry common to all four. Returns esp_in, or 0 when the stack is not mapped.
static inline uint32_t enter(Ctx *c) {
    uint32_t sp = c->r[ESP];
    if (!in_mem(c, sp - 4, 12)) return 0;
    st(c, sp - 4, c->r[ECX], 4);
    return sp;
}
// eax = ecx; pop ecx; ret 4
static inline void leave(Ctx *c, uint32_t sp) {
    c->r[EAX] = c->r[ECX];
    c->ret = ld(c, sp, 4);
    c->r[ESP] = sp + 8;
}

// v' = v * M (rows of 3: m[0..2] x, m[3..5] y, m[6..8] z) [+ m[9..11]]: thiscall, ecx = v (3 floats), [esp+4] = M.
static inline void mat_rows(Ctx *c, uint32_t v, uint32_t m, double r[3]) {
    double x = ldfx(c, v), y = ldfx(c, v + 4), z = ldfx(c, v + 8);
    double a0 = fround(c, FMUL(x, ldfx(c, m + 0x00))), a1 = fround(c, FMUL(x, ldfx(c, m + 0x04))), a2 = fround(c, FMUL(x, ldfx(c, m + 0x08)));
    double b0 = fround(c, FMUL(y, ldfx(c, m + 0x0c))), b1 = fround(c, FMUL(y, ldfx(c, m + 0x10))), b2 = fround(c, FMUL(y, ldfx(c, m + 0x14)));
    double s0 = fround(c, FADD(a0, b0)), s1 = fround(c, FADD(a1, b1)), s2 = fround(c, FADD(a2, b2));
    double c0 = fround(c, FMUL(z, ldfx(c, m + 0x18))), c1 = fround(c, FMUL(z, ldfx(c, m + 0x1c))), c2 = fround(c, FMUL(z, ldfx(c, m + 0x20)));
    r[0] = fround(c, FADD(s0, c0)); r[1] = fround(c, FADD(s1, c1)); r[2] = fround(c, FADD(s2, c2));
}
static void mat(Ctx *c, int affine, void (*lifted)(Ctx *)) {
    uint32_t sp = c->r[ESP], v = c->r[ECX], m;
    if (!on() || !slots_free(c, 6) || !in_mem(c, sp - 4, 12) || !in_mem(c, v, 12) ||
        !in_mem(c, m = ld(c, sp + 4, 4), affine ? 48 : 36)) { lifted(c); return; }
    enter(c);
    c->r[EDX] = m;
    double r[3];
    mat_rows(c, v, m, r);
    if (affine) {
        r[0] = fround(c, FADD(r[0], ldfx(c, m + 0x24)));
        r[1] = fround(c, FADD(r[1], ldfx(c, m + 0x28)));
        r[2] = fround(c, FADD(r[2], ldfx(c, m + 0x2c)));
    }
    stf(c, v, fst32(c, r[0])); stf(c, v + 4, fst32(c, r[1])); stf(c, v + 8, fst32(c, r[2]));
    slots_empty(c, 6);
    leave(c, sp);
}
void f_1080e3f0(Ctx *c) { mat(c, 1, f_1080e3f0_lifted); }
void f_10806a00(Ctx *c) { mat(c, 0, f_10806a00_lifted); }

// v *= s: thiscall, ecx = v, [esp+4] = float s (edx = its address).
void f_10806a60(Ctx *c) {
    uint32_t sp = c->r[ESP], v = c->r[ECX];
    if (!on() || !slots_free(c, 3) || !in_mem(c, sp - 4, 12) || !in_mem(c, v, 12)) { f_10806a60_lifted(c); return; }
    enter(c);
    c->r[EDX] = sp + 4;
    double s = ldfx(c, sp + 4);
    double r0 = fround(c, FMUL(s, ldfx(c, v))), r1 = fround(c, FMUL(s, ldfx(c, v + 4))), r2 = fround(c, FMUL(s, ldfx(c, v + 8)));
    stf(c, v, fst32(c, r0)); stf(c, v + 4, fst32(c, r1)); stf(c, v + 8, fst32(c, r2));
    slots_empty(c, 3);
    leave(c, sp);
}

// v += w: thiscall, ecx = v, [esp+4] = w (3 floats).
void f_1080e460(Ctx *c) {
    uint32_t sp = c->r[ESP], v = c->r[ECX], w;
    if (!on() || !slots_free(c, 3) || !in_mem(c, sp - 4, 12) || !in_mem(c, v, 12) || !in_mem(c, w = ld(c, sp + 4, 4), 12)) {
        f_1080e460_lifted(c); return;
    }
    enter(c);
    c->r[EDX] = w;
    double r0 = fround(c, FADD(ldfx(c, v), ldfx(c, w))), r1 = fround(c, FADD(ldfx(c, v + 4), ldfx(c, w + 4))),
           r2 = fround(c, FADD(ldfx(c, v + 8), ldfx(c, w + 8)));
    stf(c, v, fst32(c, r0)); stf(c, v + 4, fst32(c, r1)); stf(c, v + 8, fst32(c, r2));
    slots_empty(c, 3);
    leave(c, sp);
}

// ---- B44: grphmfc.dll G_Image::copyWithScale (0x102038b0) ---------------------------------------------------
// Bit-exact 4-channel (RGBA) native stand-in for copyWithScale (0x102038b0) + areaSample (0x102036e0) +
// triangle setup (0x10203270) + span rasterizer (0x10202cc0) + scale4 (0x10203630). Eliminates the ~210 ms F5
// quicksave thumbnail freeze (maxpayne2.exe 0x0041b0ad) and accelerates level-load G_Image resizes (0x10204290,
// 0x10204590). Instantiated for 24-bit (float, D3D8 default fcw 0x003f) and 53/64-bit (double) x87 precision,
// matching MSVC 7.1's exact float spill points and writing back the 13 scratch globals at 0x1021b748..0x1021b77b.
// All writes go to a temp buffer first; any edge case falls back to f_102038b0_lifted before touching guest RAM.
typedef struct { float x, y, u, v; } CwsV;
typedef struct { float b0, b4, b8, bc, c0, c4, c8, cc, d0, d4, d8; int32_t dc, e0; } CwsG;  // 0x1021b748..0x1021b77b
typedef struct { const uint32_t *pix; int32_t w, h; } CwsS;
#define CWS_GLOBALS 0x1021b748u
#define CWS_CH(p, sh) ((T)(float)(int32_t)(((p) >> (sh)) & 0xffu))

static inline int cws_ftol_ok(double v, int32_t *out) {
    if (!isfinite(v)) return 0;
    double r = trunc(v);
    if (r < -2147483648.0 || r >= 2147483648.0) return 0;
    *out = (int32_t)(int64_t)r;
    return 1;
}

static inline int cws_overlap(uint64_t a, uint64_t an, uint64_t b, uint64_t bn) {
    return a < b + bn && b < a + an;
}

#define CWS_BODY(S)                                                                                                   \
/* 0x10202cc0: scanlines dc..e0, 4-channel bilinear taps summed into acc[4] (R, G, B, A). */                          \
static int cws_span_##S(const CwsS *s, int32_t *cnt, float acc[4], CwsG *g, long *bud) {                              \
    _Pragma("clang fp contract(off)")                                                                                 \
    const int32_t w = s->w, h = s->h;                                                                                 \
    const int64_t lim = (int64_t)w * h;                                                                               \
    if (g->dc >= g->e0) return 0;                                                                                     \
    if ((int64_t)g->e0 - g->dc > (1 << 20)) return -1;                                                                \
    for (int32_t row = g->e0 - g->dc; row > 0; row--) {                                                               \
        int32_t xl, xr;                                                                                               \
        if (!cws_ftol_ok((double)g->b0, &xl) || !cws_ftol_ok((double)g->b4, &xr)) return -1;                          \
        float fxl = (float)xl;                                                                                        \
        float mt = (float)(((T)1.0f - ((T)g->b0 - (T)fxl)) - ((T)g->d8 - (T)g->b0));                                  \
        float mu = (float)((T)g->d0 * (T)mt + (T)g->c0);                                                              \
        float mv = (float)((T)g->d4 * (T)mt + (T)g->c4);                                                              \
        mu = (float)((T)mu - (T)0.5f);                                                                                \
        mv = (float)((T)mv - (T)0.5f);                                                                                \
        if (xl < xr) {                                                                                                \
            int64_t n = (int64_t)xr - xl;                                                                             \
            if (n > (1 << 20)) return -1;                                                                             \
            float fw = (float)w, fh = (float)h;                                                                       \
            for (; n > 0; n--) {                                                                                      \
                if (!isfinite(mu) || !isfinite(mv)) return -1;                                                        \
                if (mu < 0.0f) { do { if (--*bud < 0) return -1; mu = (float)((T)fw + (T)mu); } while (mu < 0.0f); }  \
                if (mv < 0.0f) { do { if (--*bud < 0) return -1; mv = (float)((T)fh + (T)mv); } while (mv < 0.0f); }  \
                if (mu >= fw)  { do { if (--*bud < 0) return -1; mu = (float)((T)mu - (T)fw); } while (mu >= fw); }   \
                if (mv >= fh)  { do { if (--*bud < 0) return -1; mv = (float)((T)mv - (T)fh); } while (mv >= fh); }   \
                int32_t x0, x1, y0, y1, fx_i, fy_i;                                                                   \
                if (!cws_ftol_ok((double)((T)mu + (T)0.0f), &x0) || !cws_ftol_ok((double)((T)mu + (T)1.0f), &x1) ||   \
                    !cws_ftol_ok((double)((T)mv + (T)0.0f), &y0) || !cws_ftol_ok((double)((T)mv + (T)1.0f), &y1) ||   \
                    !cws_ftol_ok((double)mu, &fx_i) || !cws_ftol_ok((double)mv, &fy_i)) return -1;                    \
                int32_t a0 = x0 % w, a1 = x1 % w, r0 = y0 % h, r1 = y1 % h;                                           \
                int64_t iA = (int64_t)r0 * w + a0, iB = (int64_t)r0 * w + a1;                                         \
                int64_t iC = (int64_t)r1 * w + a0, iD = (int64_t)r1 * w + a1;                                         \
                if (iA < 0 || iB < 0 || iC < 0 || iD < 0 || iA >= lim || iB >= lim || iC >= lim || iD >= lim) return -1; \
                uint32_t pA = s->pix[iA], pB = s->pix[iB], pC = s->pix[iC], pD = s->pix[iD];                          \
                float fx = (float)((T)mu - (T)(float)fx_i);                                                           \
                float fy = (float)((T)mv - (T)(float)fy_i);                                                           \
                float ifx = (float)((T)1.0f - (T)fx);                                                                 \
                float ify = (float)((T)1.0f - (T)fy);                                                                 \
                static const int sh[4] = {16, 8, 0, 24};                                                              \
                for (int k = 0; k < 4; k++) {                                                                         \
                    float r1_ = (float)(CWS_CH(pA, sh[k]) * (T)ifx + CWS_CH(pB, sh[k]) * (T)fx);                      \
                    float r2_ = (float)(CWS_CH(pC, sh[k]) * (T)ifx + CWS_CH(pD, sh[k]) * (T)fx);                      \
                    acc[k] = (float)(((T)ify * (T)r1_ + (T)r2_ * (T)fy) + (T)acc[k]);                                 \
                }                                                                                                     \
                (*cnt)++;                                                                                             \
                mu = (float)((T)g->d0 + (T)mu);                                                                       \
                mv = (float)((T)g->d4 + (T)mv);                                                                       \
            }                                                                                                         \
        }                                                                                                             \
        g->b0 = (float)((T)g->b8 + (T)g->b0); g->b4 = (float)((T)g->bc + (T)g->b4);                                   \
        g->c0 = (float)((T)g->c8 + (T)g->c0); g->c4 = (float)((T)g->cc + (T)g->c4);                                   \
    }                                                                                                                 \
    return 0;                                                                                                         \
}                                                                                                                     \
/* 0x10203270: sort triangle (a=edi, b=ebp, c=ebx) and rasterize top & bottom halves. */                              \
static int cws_tri_##S(const CwsS *s, int32_t *cnt, float acc[4], CwsG *g,                                            \
                       const CwsV *a, const CwsV *b, const CwsV *c, long *bud) {                                      \
    _Pragma("clang fp contract(off)")                                                                                 \
    const CwsV *edi = a, *ebp = b, *ebx = c, *t;                                                                      \
    float dx1, dy1, dx2, dy2, dx21, dy21, inv;                                                                        \
    for (int it = 0;; it++) {                                                                                         \
        if (it > 8) return -1;                                                                                        \
        if (ebp->y < edi->y) {                                                                                        \
            t = ebx;                                                                                                  \
            if (ebx->y > ebp->y) { ebx = edi; edi = ebp; ebp = t; }                                                   \
            else { ebx = ebp; ebp = edi; edi = t; }                                                                   \
        }                                                                                                             \
        if (ebx->y < edi->y) { t = ebx; ebx = ebp; ebp = edi; edi = t; }                                              \
        dx1 = (float)((T)ebp->x - (T)edi->x); dy1 = (float)((T)ebp->y - (T)edi->y);                                   \
        dx2 = (float)((T)ebx->x - (T)edi->x); dy2 = (float)((T)ebx->y - (T)edi->y);                                   \
        dx21 = (float)((T)ebx->x - (T)ebp->x); dy21 = (float)((T)ebx->y - (T)ebp->y);                                 \
        inv = (float)((T)1.0f / ((T)dy2 * (T)dx1 - (T)dx2 * (T)dy1));                                                 \
        if (!(inv < 0.0f)) break;                                                                                     \
        t = ebx; ebx = ebp; ebp = t;                                                                                  \
    }                                                                                                                 \
    int32_t y0, y1, y2;                                                                                               \
    if (!cws_ftol_ok((double)ebp->y, &y1) || !cws_ftol_ok((double)ebx->y, &y2) ||                                     \
        !cws_ftol_ok((double)edi->y, &y0)) return -1;                                                                 \
    g->dc = y0; g->e0 = y2 > y1 ? y1 : y2;                                                                            \
    g->d8 = edi->x;                                                                                                   \
    float fv7 = (float)((T)1.0f - ((T)edi->y - (T)(float)y0));                                                        \
    g->b8 = (float)((T)dx2 / (T)dy2);                                                                                 \
    g->bc = (float)((T)dx1 / (T)dy1);                                                                                 \
    g->b0 = (float)((T)g->b8 * (T)fv7 + (T)edi->x);                                                                   \
    g->b4 = (float)((T)g->bc * (T)fv7 + (T)edi->x);                                                                   \
    g->d0 = (float)((((T)dy2 * (T)ebp->u - (T)dy21 * (T)edi->u) - (T)dy1 * (T)ebx->u) * (T)inv);                      \
    g->d4 = (float)((((T)dy2 * (T)ebp->v - (T)dy21 * (T)edi->v) - (T)dy1 * (T)ebx->v) * (T)inv);                      \
    g->c8 = (float)((((T)dx21 * (T)edi->u - (T)dx2 * (T)ebp->u) + (T)dx1 * (T)ebx->u) * (T)inv);                      \
    g->cc = (float)((((T)dx21 * (T)edi->v - (T)dx2 * (T)ebp->v) + (T)dx1 * (T)ebx->v) * (T)inv);                      \
    g->c0 = (float)((T)g->c8 * (T)fv7 + (T)edi->u);                                                                   \
    g->c4 = (float)((T)g->cc * (T)fv7 + (T)edi->v);                                                                   \
    if (cws_span_##S(s, cnt, acc, g, bud)) return -1;                                                                 \
    if (y2 == y1) return 0;                                                                                           \
    float slope = (float)((T)dx21 / (T)dy21);                                                                         \
    if (y2 > y1) {                                                                                                    \
        g->bc = slope; g->dc = y1; g->e0 = y2;                                                                        \
        float f1 = (float)((T)1.0f - ((T)ebp->y - (T)(float)y1));                                                     \
        g->b4 = (float)((T)g->bc * (T)f1 + (T)ebp->x);                                                                \
    } else {                                                                                                          \
        g->b8 = slope; g->dc = y2; g->e0 = y1;                                                                        \
        float f2 = (float)((T)1.0f - ((T)ebx->y - (T)(float)y2));                                                     \
        g->b0 = (float)((T)g->b8 * (T)f2 + (T)ebx->x);                                                                \
    }                                                                                                                 \
    return cws_span_##S(s, cnt, acc, g, bud) ? -1 : 0;                                                                \
}                                                                                                                     \
/* 0x102036e0: areaSample over 4-vertex quad q[4] -> RGBA word in *out. */                                            \
static int cws_area_##S(const CwsS *s, float scale, const float q[4][2], CwsG *g, uint32_t *out, long *bud) {         \
    _Pragma("clang fp contract(off)")                                                                                 \
    const float fw = (float)s->w, fh = (float)s->h;                                                                   \
    float acc[4] = {0.0f, 0.0f, 0.0f, 0.0f};                                                                          \
    int32_t cnt = 0;                                                                                                  \
    CwsV v[4];                                                                                                        \
    for (int i = 0; i < 4; i++) {                                                                                     \
        v[i].u = (float)((T)fw * (T)q[i][0]); v[i].x = (float)((T)v[i].u * (T)scale);                                 \
        v[i].v = (float)((T)fh * (T)q[i][1]); v[i].y = (float)((T)v[i].v * (T)scale);                                 \
    }                                                                                                                 \
    for (int i = 1; i < 3; i++)                                                                                       \
        if (cws_tri_##S(s, &cnt, acc, g, &v[0], &v[i], &v[i + 1], bud)) return -1;                                    \
    float fcnt = (float)cnt;                                                                                          \
    float k = (fcnt == 0.0f) ? 0.0f : (float)((T)1.0f / (T)fcnt);                                                     \
    for (int i = 0; i < 4; i++) acc[i] = (float)((T)k * (T)acc[i]);                                                   \
    int32_t cr, cg, cb, ca;                                                                                           \
    if (!cws_ftol_ok((double)acc[0], &cr) || !cws_ftol_ok((double)acc[1], &cg) ||                                     \
        !cws_ftol_ok((double)acc[2], &cb) || !cws_ftol_ok((double)acc[3], &ca)) return -1;                            \
    *out = ((uint32_t)cb & 0xffu) | (((uint32_t)cg & 0xffu) << 8) |                                                   \
           (((uint32_t)cr & 0xffu) << 16) | (((uint32_t)ca & 0xffu) << 24);                                           \
    return 0;                                                                                                         \
}                                                                                                                     \
/* 0x102038b0: copyWithScale body into out[dw * dh]. */                                                               \
static int cws_copy_##S(const CwsS *s, int32_t dw, int32_t dh, float scale, uint32_t *out, CwsG *g) {                 \
    _Pragma("clang fp contract(off)")                                                                                 \
    long bud = 1l << 26;                                                                                              \
    float dx = (float)((T)1.0f / (T)(float)dw), dy = (float)((T)1.0f / (T)(float)dh);                                 \
    float q[4][2] = {{0.0f, 0.0f}, {0.0f, 0.0f}, {0.0f, dy}, {0.0f, dy}};                                             \
    for (int32_t row = 0, i = 0; row < dh; row++) {                                                                   \
        q[0][0] = 0.0f; q[1][0] = dx; q[2][0] = dx; q[3][0] = 0.0f;                                                   \
        for (int32_t col = 0; col < dw; col++, i++) {                                                                 \
            if (cws_area_##S(s, scale, q, g, &out[i], &bud)) return -1;                                               \
            for (int k = 0; k < 4; k++) q[k][0] = (float)((T)q[k][0] + (T)dx);                                        \
        }                                                                                                             \
        for (int k = 0; k < 4; k++) q[k][1] = (float)((T)q[k][1] + (T)dy);                                            \
    }                                                                                                                 \
    return 0;                                                                                                         \
}

#define T double
CWS_BODY(d)
#undef T
#define T float
CWS_BODY(f)
#undef T

void f_102038b0(Ctx *c) {
    uint32_t sp = c->r[ESP], dst = c->r[ECX];
    int pc = (c->fcw >> 8) & 3, rc = (c->fcw >> 10) & 3;
    if (!on() || rc || pc == 1 || !slots_free(c, 5) || !in_mem(c, sp, 12) || !in_mem(c, dst, 0x22)) {
        f_102038b0_lifted(c); return;
    }
    uint32_t src = ld(c, sp + 4, 4), fbits = ld(c, sp + 8, 4);
    float scale;
    memcpy(&scale, &fbits, 4);
    if (!isfinite(scale) || !in_mem(c, src, 0x22)) { f_102038b0_lifted(c); return; }
    int32_t dw = (int32_t)ld(c, dst + 0x19, 4), dh = (int32_t)ld(c, dst + 0x1d, 4);
    int32_t sw = (int32_t)ld(c, src + 0x19, 4), sh = (int32_t)ld(c, src + 0x1d, 4);
    uint32_t dp = ld(c, dst + 5, 4), spx = ld(c, src + 5, 4);
    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 ||
        (int64_t)dw * dh > (1 << 24) || (int64_t)sw * sh > (1 << 26) || (spx & 3u)) {
        f_102038b0_lifted(c); return;
    }
    uint64_t dn = (uint64_t)dw * (uint64_t)dh * 4u, sn = (uint64_t)sw * (uint64_t)sh * 4u;
    if (!in_mem(c, dp, (uint32_t)dn) || !in_mem(c, spx, (uint32_t)sn) ||
        !in_mem(c, CWS_GLOBALS, sizeof(CwsG)) || cws_overlap(dp, dn, spx, sn) ||
        cws_overlap(dp, dn, dst, 0x22) || cws_overlap(dp, dn, src, 0x22) ||
        cws_overlap(dp, dn, CWS_GLOBALS, sizeof(CwsG))) {
        f_102038b0_lifted(c); return;
    }
    uint32_t *out = (uint32_t *)malloc((size_t)dn);
    if (!out) { f_102038b0_lifted(c); return; }
    CwsS s = {(const uint32_t *)(c->mem + spx), sw, sh};
    CwsG g;
    int bad = pc == 0 ? cws_copy_f(&s, dw, dh, scale, out, &g) : cws_copy_d(&s, dw, dh, scale, out, &g);
    if (bad) { free(out); f_102038b0_lifted(c); return; }
    c->mem[dst + 0x21] = c->mem[src + 0x21];
    memcpy(c->mem + dp, out, (size_t)dn);
    memcpy(c->mem + CWS_GLOBALS, &g, sizeof g);
    free(out);
    slots_empty(c, 5);
    c->ret = ld(c, sp, 4);
    c->r[ESP] = sp + 12;
}

// ---- e2_d3d8_driver_mfc.dll D3DX chop-mode kernel (0x1083d349, 0x1083d8b4, 0x1083e3cd) -----------------------
// Runs under x87 chop mode (f_1083cf27 sets fcw |= 0xc00): 38.4% of boot CPU and 15.5% of level-load CPU in the
// lifted build because every FADD/FMUL/fst32 calls noinline frc_* + Dekker TwoProduct + libm nextafter/nextafterf.
// Here the exact lifted bodies compile at -O3 with inline bit-exact chop helpers:
//   1. 24-bit exact-product theorem: any finite double with bottom 29 mantissa bits zero has <=24 significand bits,
//      so a*b has <=48 bits and is 100% exact in IEEE-754 double (zero error, no Dekker TwoProduct) whenever |a*b| >= 2^-969.
//   2. Inline TwoSum fast-exits when err == 0.0 (almost all 24-bit float sums).
//   3. Integer +-1 ULP step replaces libm nextafter/nextafterf (zero/inf edge cases keep libm for bit-exactness).
static inline RN_AI double fast_frc_move(Ctx *c, double r, double err) {
    switch ((c->fcw >> 10) & 3) {
    case 1: return err < 0 ? (r == 0.0 ? nextafter(r, -INFINITY) : bitsd(r > 0 ? dbits(r) - 1 : dbits(r) + 1)) : r;
    case 2: return err > 0 ? (r == 0.0 ? nextafter(r, INFINITY)  : bitsd(r > 0 ? dbits(r) + 1 : dbits(r) - 1)) : r;
    default: return (r > 0 && err < 0) || (r < 0 && err > 0) ? bitsd(dbits(r) - 1) : r;
    }
}
static inline RN_AI double fast_frc_add(Ctx *c, double a, double b) {
    double s = a + b;
    if (__builtin_expect(!isfinite(s), 0)) return s;
    if (__builtin_expect(s == 0.0, 0) && ((c->fcw >> 10) & 3) == 1 && signbit(a) != signbit(b)) return -0.0;
    double bb = s - a;
    double err = (a - (s - bb)) + (b - bb);
    if (__builtin_expect(err == 0.0, 1)) return s;
    return fast_frc_move(c, s, err);
}
static inline RN_AI double fast_frc_mul(Ctx *c, double a, double b) {
    double r = a * b;
    if (__builtin_expect(!isfinite(r), 0)) return r;
    if (__builtin_expect((((dbits(a) | dbits(b)) & 0x1fffffffULL) == 0) && (a == 0.0 || b == 0.0 || fabs(r) >= 0x1p-969), 1))
        return r;
    double err = mul_err(a, b, r);
    if (__builtin_expect(err == 0.0, 1)) return r;
    return fast_frc_move(c, r, err);
}
static inline RN_AI double fast_frc_div(Ctx *c, double a, double b) {
    double r = a / b;
    if (__builtin_expect(!isfinite(r) || b == 0.0, 0)) return r;
    double e = resid(a, r, b);
    if (__builtin_expect(e == 0.0, 1)) return r;
    return fast_frc_move(c, r, signbit(b) ? -e : e);
}
static inline RN_AI float fast_frc_float(Ctx *c, double v) {
    float f = (float)v;
    if (__builtin_expect(!isfinite(v), 0)) return f;
    double err = v - (double)f;
    if (__builtin_expect(err == 0.0, 1)) return f;
    if (__builtin_expect(isinf(f), 0)) return frc_float(c, v);
    uint32_t b;
    memcpy(&b, &f, 4);
    switch ((c->fcw >> 10) & 3) {
    case 1: if (err < 0) { if (f == 0.0f) return nextafterf(f, -INFINITY); b = f > 0 ? b - 1 : b + 1; } break;
    case 2: if (err > 0) { if (f == 0.0f) return nextafterf(f, INFINITY);  b = f > 0 ? b + 1 : b - 1; } break;
    default: if ((f > 0 && err < 0) || (f < 0 && err > 0)) b -= 1; break;
    }
    memcpy(&f, &b, 4);
    return f;
}
static inline RN_AI double fast_fdiv_(Ctx *c, double a, double b) {
#ifdef RN_REF_QEMU5
    if (b == 0) c->fsw |= FZE;
#else
    if (b == 0 && a == a && a != 0 && !isinf(a)) c->fsw |= FZE;
#endif
    return fx2(c, a, b, RC_ON ? fast_frc_div(c, a, b) : a / b);
}
#undef FADD
#undef FSUB
#undef FMUL
#undef FDIV
#define FADD(a, b) fx2(c, (a), (b), RC_ON ? fast_frc_add(c, (a), (b)) : (a) + (b))
#define FSUB(a, b) fx2(c, (a), (b), RC_ON ? fast_frc_add(c, (a), -(b)) : (a) - (b))
#define FMUL(a, b) fx2(c, (a), (b), RC_ON ? fast_frc_mul(c, (a), (b)) : (a) * (b))
#define FDIV(a, b) fast_fdiv_(c, (a), (b))
#define FAST_FST32(c, v) (RC_ON ? fast_frc_float((c), (v)) : (float)(v))
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-label"
#pragma clang diagnostic ignored "-Wunused-variable"
#include "fast_d3dx_chop.inc"
#pragma clang diagnostic pop
