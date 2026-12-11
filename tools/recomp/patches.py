"""PATCH table: every change to game code or data, in one place (AGENTS.md contract).

Empty for MP2 until a byte needs to change. Each entry must check the original bytes; the
lifter, the difftest and the loader all read the patched images.
"""

PATCHES = [
    # B43 (MaxPayne2.exe 0x407580..0x4075c1): g_supports32BitTextures flag [0x556987] is written only by the startup
    # dialog (0x40af2e -> 0x405030), which -nodialog skips. Leaving it 0 forces TextureColorDepth (0x4e7374) down to
    # 16-bit even when our HAL adapter supports D3DFMT_A8R8G8B8 (e2_d3d8_driver_mfc.dll 0x1081e244).
    {"addr": 0x00556987, "old": "00", "new": "01", "when": lambda: True},
    # MaxPayne2.exe 0x407610: g_supportsTrilinear [0x556985] (0x405010) and g_supportsAnisotropic [0x556986] (0x405020)
    # are likewise written only by the skipped startup dialog (0x40aea0). Leaving them 0 forces TextureFiltering to
    # Bilinear (0 -> D3DTEXF_POINT mip), disabling trilinear mip blending and web/gpu.js 16x anisotropic filtering.
    {"addr": 0x00556985, "old": "00", "new": "01", "when": lambda: True},
    {"addr": 0x00556986, "old": "00", "new": "01", "when": lambda: True},
]


def active():
    return [p for p in PATCHES if p["when"]()]


def apply(img, base, size=None):
    """Apply the active patches to a memory image at `base`, checking original bytes first."""
    for p in active():
        if size is not None and not base <= p["addr"] < base + size:
            continue
        o, old, new = p["addr"] - base, bytes.fromhex(p["old"]), bytes.fromhex(p["new"])
        if o >= len(img):
            if old.strip(b"\0"):
                raise SystemExit(f"PATCH {p['addr']:#x}: .bss starts as zero")
            continue
        if len(old) != len(new) or bytes(img[o:o + len(old)]) != old:
            raise SystemExit(f"PATCH {p['addr']:#x}: original bytes do not match")
        img[o:o + len(new)] = new


def c_table():
    """C arrays the loader applies to guest memory after mapping the PE images."""
    ps = active()
    return (f"const uint32_t rn_patch_count = {len(ps)};\n"
            "const uint32_t rn_patch_addr[] = {" + "".join(f"0x{p['addr']:x}u," for p in ps) + "0};\n"
            "const char *const rn_patch_hex[] = {" + "".join(f'"{p["new"]}",' for p in ps) + "0};\n")


LIFT_SEEDS = {     # image -> extra function entries (frontend.py seeds them)
    # msvcr71 x87 math error dispatch: 0x12e05604/0x12e0566b classify ST0 with fxam and `jmp [ebx]` through the
    # 4-entry tables at 0x12e501ca/ea/0x12e5020a/4e (the _CI* stubs pass them in edx). These 8 targets were in no
    # census list, so the lifted dispatch halted "no lifted function" (difftest_full: 0x12e03c9c, 0x130074b7, ...).
    "msvcr71.dll": (0x12e05f49, 0x12e05f62, 0x12e05f9b, 0x12e05fc1, 0x12e05fce, 0x12e05fe8, 0x12e062e7, 0x12e0636f),
    # Functions the Ghidra corpus has behind a relocated pointer that no frontend rule reached (tools/ghidra/gap.py,
    # 2026-12-09): mfc71 CRT fallbacks held in .data (0x12ce25f4/f8) or pushed from code nothing else reaches, and one
    # each in e2mfc and the D3D8 driver. 0x12c24700 is also reported but is a table (the dword 0x12c2471c).
    # Plus 13 mfc71.dll AFX_MSGMAP_ENTRY (stride 24) / AFX_DISPMAP_ENTRY (stride 40) handlers in .text (mfc71 has no
    # .rdata) found by tools/recomp/audit_indirect.py (2026-12-11), closing all live missing indirect targets in 25/25 images.
    "mfc71.dll": (
        0x12c48589, 0x12c493c1, 0x12c494c5, 0x12c49aa0, 0x12c945c9, 0x12c94bfe,
        0x12c100f0, 0x12c10ada, 0x12c18492, 0x12c346d1, 0x12c4cbad, 0x12c575c2,
        0x12c575ca, 0x12c575e1, 0x12c575f8, 0x12c5a903, 0x12c5c726, 0x12c5c73e,
        0x12c5c77e,
    ),
    "e2mfc.dll": (0x1042293b,),
    "e2_d3d8_driver_mfc.dll": (0x10851e82,),
}
MID_HOOKS = {     # address -> host hook C function (runs before instruction, x87/regs flushed)
    # host/widescreen.c (Hor+; ThirteenAG MaxPayne2.FusionFix sites, MIT)
    0x1041505f: "rn_ws_camera",         # e2mfc P_Camera::validate: Hor+ tangent scale (dirty path)
    0x10419310: "rn_ws_camera_gone",    # e2mfc P_Camera::~P_Camera: drop freed camera from keep[]
    0x0047ab87: "rn_ws_warp",           # exe: pain/bullet-time warp grid camera keeps 4:3
    0x004889f0: "rn_ws_fade_layer",     # exe: remember MP_HUDFadeLayer's P_Sprite ([ecx+0xad])
    0x1040f2fc: "rn_ws_sprite",         # e2mfc P_Sprite::executeAlways: expand fades & fullscreen P_Sprites
    0x12101fcf: "rn_ws_mirror",         # X_GameObjectsMFC 0x12101f10: Hor+ scale mirror projective texture matrix
}
HOST_FUNCS = {}    # entry -> host function that can answer it


def host_func(entry):
    return HOST_FUNCS.get(entry)
