// Widescreen (Hor+): the 3D view shows more at the sides instead of stretching 4:3; 2D (menus, HUD, graphic novels)
// stays centered 4:3. Sites and math: ThirteenAG WidescreenFixesPack source/MaxPayne2.FusionFix (MIT): e2mfc.ixx
// P_Camera::validate and the fade fix, GameMode.ixx PostProcessWarpHook and the fade-layer hook. MP1 counterpart:
// maxpayne-re host/widescreen.c. tools/recomp/patches.py MID_HOOKS runs these before each verified instruction.
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "rt.h"
#include "host.h"

static float scale_x = 1.f, scale_y = 1.f;
static uint32_t fade_sprite;          // MP_HUDFadeLayer's P_Sprite (exe 0x004889f0, [ecx + 0xad])
static uint32_t keep[16];             // cameras that keep 4:3 projection (warp grid camera, exe 0x0047ab87)

static inline int ws_ok(const Ctx *c, uint32_t a, uint32_t n) {
    return a >= LOW && n <= c->memsz && a <= c->memsz - n;
}

// Back buffer size, called from CreateDevice/Reset (host/d3d8.c take_pp) and snapshot restore (d3d8_snap_load).
// Always resets scale_x/scale_y to 1.f first so Reset() back to 4:3 or RN_WS=0 never retains stale widescreen scale.
void rn_ws_size(uint32_t w, uint32_t h) {
    scale_x = 1.f;
    scale_y = 1.f;
    const char *off = getenv("RN_WS");      // RN_WS=0: game's original stretched 4:3 view (before/after comparison)
    if (!w || !h || (off && !strcmp(off, "0"))) return;
    float aspect = (float)w / (float)h;
    if (aspect > 4.f / 3.f + 1e-4f) scale_x = aspect * 3.f / 4.f;
    else if (aspect < 4.f / 3.f - 1e-4f) scale_y = 4.f / (3.f * aspect);
    rn_log("widescreen: %ux%u, tangent scale x %.4f y %.4f", w, h, scale_x, scale_y);
}

static int kept(uint32_t cam) {
    for (int i = 0; i < 16; i++) if (keep[i] == cam) return 1;
    return 0;
}

// BRIDGE: e2mfc.dll P_Camera::validate 0x10415000 (?validate@P_Camera@@QAEXXZ), hook before 0x1041505f
// (`fstp dword ptr [esi + 0x210]`). Only the dirty path (bit 6 / 0x40 of [esi + 0xec]) reaches here:
// 0x1041503b stored tan(fov/2) at [esi + 0x20c] (X); st(0) holds tanY. Scaling tanX by aspect*(3/4) gives Hor+.
void rn_ws_camera(Ctx *c) {
    if (scale_x == 1.f && scale_y == 1.f) return;
    uint32_t cam = c->r[ESI];
    if (!ws_ok(c, cam, 0x214) || kept(cam)) return;
    float x = ldf(c, cam + 0x20c) * scale_x;
    memcpy(c->mem + cam + 0x20c, &x, 4);
    *fr(c, 0) *= scale_y;
}

// BRIDGE: MaxPayne2.exe 0x0047ab87 (`call 0x479a50`, ecx = [esi + 0x9c]): pain/bullet-time post-process warp grid,
// rendered through camera [ecx + 0x10] (verified 0x00479d9d). Wider tangents would shrink the grid into the 4:3 middle,
// so keep its 4:3 projection and set dirty bit 0x40 at [cam + 0xec] so validate recomputes it unscaled.
void rn_ws_warp(Ctx *c) {
    uint32_t obj = c->r[ECX];
    if (!ws_ok(c, obj, 0x14)) return;
    uint32_t cam = ld(c, obj + 0x10, 4);
    if (!cam || !ws_ok(c, cam, 0xed) || kept(cam)) return;
    for (int i = 0; i < 16; i++) {
        if (!keep[i]) {
            keep[i] = cam;
            c->mem[cam + 0xec] |= 0x40;
            rn_log("widescreen: warp camera %08x keeps 4:3", cam);
            return;
        }
    }
}

// BRIDGE: e2mfc.dll P_Camera::~P_Camera 0x10419310 (??1P_Camera@@UAE@XZ, ecx = this): drop freed camera from keep[].
void rn_ws_camera_gone(Ctx *c) {
    uint32_t cam = c->r[ECX];
    for (int i = 0; i < 16; i++) if (keep[i] == cam) keep[i] = 0;
}

// BRIDGE: MaxPayne2.exe 0x004889f0 (`call 0x4872b0`, ecx = [esi + 0x2f0], MP_HUDFadeLayer): P_Sprite at [ecx + 0xad]
// (verified 0x0048753b/0x00487554).
void rn_ws_fade_layer(Ctx *c) {
    uint32_t l = c->r[ECX];
    if (l && ws_ok(c, l + 0xad, 4)) fade_sprite = ld(c, l + 0xad, 4);
}

// BRIDGE: e2mfc.dll P_Sprite::executeAlways 0x1040ef20, hook before 0x1040f2fc (`fld dword ptr [esp + 0x4c]`).
// Stack holds corners relative to pivot in 640x480 units: [esp+0x30] left, [esp+0x1c] right, [esp+0x2c] top,
// [esp+0x20] bottom; screen position is at [esi+0x1a0]/[esi+0x1a4]. Because the 2D camera uses the widened tangents,
// full-screen fades (fade_sprite) and full-screen plain P_Sprites (vtable 0x10442dac, `.?AVP_Sprite@@`: bullet-time /
// post-process frame copy) expand to the screen edges; X_PictureViewer (loading screens) and X_AdvSprite (menus, HUD,
// graphic novels) have different vtables and stay centered 4:3 with exact proportions.
static void addf(Ctx *c, uint32_t a, float d) {
    float v = ldf(c, a) + d;
    memcpy(c->mem + a, &v, 4);
}

static int full_screen(Ctx *c, uint32_t sp, uint32_t s) {
    if (!ws_ok(c, sp, 0x1a8) || ld(c, sp, 4) != 0x10442dacu) return 0;
    float l = ldf(c, s + 0x30), r = ldf(c, s + 0x1c), t = ldf(c, s + 0x2c), b = ldf(c, s + 0x20);
    float x = ldf(c, sp + 0x1a0), y = ldf(c, sp + 0x1a4);
    return fabsf(x + l) < .5f && fabsf(x + r - 640.f) < .5f && fabsf(y + t) < .5f && fabsf(y + b - 480.f) < .5f;
}

void rn_ws_sprite(Ctx *c) {
    static int wslog = -1;
    if (wslog < 0) wslog = getenv("RN_WSLOG") != NULL;
    uint32_t s = c->r[ESP], sp = c->r[ESI];
    if (!sp || !ws_ok(c, s, 0x34)) return;
    if (wslog && ws_ok(c, sp, 4)) {
        static uint32_t seen[64];
        static int n;
        float l = ldf(c, s + 0x30), r = ldf(c, s + 0x1c), t = ldf(c, s + 0x2c), b = ldf(c, s + 0x20);
        int known = 0;
        for (int i = 0; i < n; i++) known |= seen[i] == sp;
        if (!known && n < 64 && r - l >= 600.f) {
            seen[n++] = sp;
            rn_log("widescreen: sprite %08x vt %08x corners %.1f %.1f %.1f %.1f%s",
                   sp, ld(c, sp, 4), l, r, t, b, sp == fade_sprite ? " (fade)" : "");
        }
    }
    if ((scale_x == 1.f && scale_y == 1.f) || (sp != fade_sprite && !full_screen(c, sp, s))) return;
    float ex = (scale_x - 1.f) * 320.f, ey = (scale_y - 1.f) * 240.f;
    addf(c, s + 0x30, -ex);
    addf(c, s + 0x1c, ex);
    addf(c, s + 0x2c, -ey);
    addf(c, s + 0x20, ey);
}

// BRIDGE: X_GameObjectsMFC.dll 0x12101f10 (called by X_Mirror::update 0x12104ac0 with hardcoded 0.75 aspect),
// hook before 0x12101fcf (`call 0x12101790`, esi = matrix): [esi+0x00] = 1/tanX, [esi+0x14] = 1/tanY.
// rn_ws_camera widens the mirror camera's tangents by scale_x/scale_y, so divide the mirror projective texture
// matrix by the same factors to keep planar reflections (mirrors, wet puddles) aligned in widescreen.
void rn_ws_mirror(Ctx *c) {
    if (scale_x == 1.f && scale_y == 1.f) return;
    uint32_t m = c->r[ESI];
    if (!ws_ok(c, m, 0x40)) return;
    float mx = ldf(c, m) / scale_x, my = ldf(c, m + 0x14) / scale_y;
    memcpy(c->mem + m, &mx, 4);
    memcpy(c->mem + m + 0x14, &my, 4);
}
