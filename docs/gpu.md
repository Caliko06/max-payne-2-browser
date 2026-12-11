# GPU: Direct3D 8 host contract, shaders, mirrors, cube maps & 32-bit textures

## Live State (`r_67986fa`, 2026-12-09) — supersedes the 2026-12-08 bring-up proposal below

All desktop fidelity features are **LIVE** across WebGPU (Chrome/Safari Metal), WebGL 2 (`web/webgpu_gl.js`), and the native CPU backend (`host/gpu.c`). `GPU_ABI = 4`, `GPU_USTEP = 1792` (`host/gpu.h`, `web/gpu.js`):

| Feature | State | Verified binary & renderer contract | Where |
|---|---|---|---|
| Shaders (VS 1.1, PS 1.0/1.1/1.4) | **LIVE** | All 11 retail shaders (incl. `skin.psh`, `eyes.psh`, `contrastremap.psh` `texm3x2pad/tex`, `kf2_gouraud2.psh` `ps_1_0`) decoded & translated to WGSL + GLSL ES 3.00. Caps report `0xfffe0101` / `0xffff0104`. | `host/sm1.c`, `host/d3d8.c:357` |
| Mirrors / User Clip Planes (0..5) | **LIVE** (desktop; `0` on `RN_LOWMEM`) | `X_Mirror::checkCaps` (`X_GameObjectsMFC 0x12102d20`) checks `D3DCAPS8.MaxUserClipPlanes` (`+0x18`, now `6`). `e2_d3d8_driver_mfc.dll 0x10810fa5..0x108111f2` transforms planes by `inv(V*P)^T` before `SetClipPlane` ONLY when a programmable VS is active (not shadow material); FFP passes **world-space** planes. `host/d3d8.c:draw_cmd` transforms FFP planes by `inv(V*P)^T` into `u->cp[6]`, `u->af[3] = cmask`; `host/sm1.c` computes `dot(o.pos, u.cp[k])` before half-pixel shift and discards in FS after all `textureSample` calls (WebGPU uniformity-safe). | `host/gpu.h`, `host/d3d8.c`, `host/sm1.c`, `host/gpu.c`, `web/gpu.js` |
| Cubic Environment Maps | **LIVE** (desktop; `0` on `RN_LOWMEM`) | `CreateCubeTexture`, `GPU_CUBE`/`GPU_CUBEDATA`, `CAMERASPACEREFLECTIONVECTOR`, `texture_cube<f32>`/`samplerCube` live on WebGPU, WebGL 2, and CPU. Enabled via `Advanced Settings\CubicEnvironmentMaps = 1` (`RN_CUBEMAPS=0` opt-out). | `host/d3d8.c`, `host/ffp.c`, `host/sm1.c`, `web/gpu.js`, `web/webgpu_gl.js`, `host/win32.c` |
| 32-bit Textures (`B43`) | **LIVE** (desktop; `0` on `RN_LOWMEM`) | `MaxPayne2.exe 0x407580` reads `"TextureColorDepth"` (`0x4e7374`, **no spaces** — MP1 had spaces) and forces `0` (16-bit) if `byte [0x556987] == 0` (set only by skipped startup dialog `0x40af2e -> 0x405030`). Fixed via 1-byte patch `0x556987: 00->01` + exact registry key (`RN_TEX32=0` opt-out). | `tools/recomp/patches.py`, `host/win32.c` |
| Widescreen Hor+ (`B41`) | **LIVE** (`?screen=WxH`) | 6 verified `MID_HOOKS` (`0x1041505f`, `0x10419310`, `0x47ab87`, `0x4889f0`, `0x1040f2fc`, plus `0x12101fcf` `rn_ws_mirror` dividing `X_GameObjectsMFC 0x12101f10` mirror projective matrix by `scale_x`/`scale_y`); 3D widens Hor+, planar mirrors/puddles stay aligned, menus/HUD/novels stay centered 4:3; `d3d8_snap_load` re-invokes `rn_ws_size(dev.pp[0], dev.pp[1])`. | `host/widescreen.c`, `tools/recomp/patches.py`, `host/d3d8.c` |
| Full-res textures, 16x AF, NPC shadows, Pixel-Perfect RTs | **LIVE** (desktop; scaled down on `RN_QUALITY` / `RN_LOWMEM` phones) | MP2 `Advanced Settings` uses no-space keys (`MaxPayne2.exe 0x407140..0x407610`, `0x401790`, `0x4186d0`): `TextureResolution=2` (unscales `0x412d80` `shr 1` halving and enables `setDetailTextures(true)`), `TextureFiltering=2` + startup-dialog cap patches `0x556985`/`0x556986` `00->01` (unlocks Trilinear + `web/gpu.js` 16x AF), `CharacterShadows=2` (dynamic shadows for all characters in `X_GameObjectsMFC 0x120411e0`, not player-only), `PostProcessEffects=2` + `D3DCAPS8.TextureCaps` `0x0000ed47` (`+0x100` `NONPOW2CONDITIONAL` when `MAXTEX >= max(1024, DESK_W, DESK_H)` so phone `RN_MAXTEX=512` Bink `DRV_playVideo` `0x10824800` keeps tiling, checked at `e2mfc 0x104256e0`) for native-res post-process & mirror RTs. | `host/win32.c`, `host/d3d8.c`, `tools/recomp/patches.py` |

**Still UNKNOWN:** whether `skin.psh` `ps_1_4` `phase` alpha-drop differs visibly from retail DX8 hardware (needs side-by-side PC capture).

---

## Historical bring-up RE & shader census (Lane GPU, 2026-12-08)

Every address/count below is verified against the retail binaries (`X of Y`). Keep as static reference; the "MP1 `sm1.c` today" column reflects the pre-port MP1 baseline before the features above landed.
Tools live in `census/shaders/tools/` (capstone + pefile scripts, a minimal sm1 assembler, a harness that runs MP1's
unchanged `maxpayne-re host/sm1.c`). `$G` = `game/mp2`, `$T` = `census/shaders/tools`.

## Verdict

The assumption "MP2 needs a full SM1 vertex shader path" is false. MP2 has 4 vertex shaders, all `vs.1.1`, using 10
distinct opcodes, and MP1's `sm1.c` already decodes and translates all 4 to WGSL today. The new work is in pixel
shaders (3 shader features) and, separately, cube maps. The shaders are text assembled at run time by a D3DX8
assembler linked into the driver, so the host sees ordinary SM1 token streams.

## Decision table

| option | work | what is lost | evidence |
|---|---|---|---|
| **A. Keep MP1 caps (VS 1.1, PS 1.4), extend `sm1.c`**: accept `ps_1_0`; add `texm3x2pad`/`texm3x2tex`; add the `ps_1_4` subset (`texcrd`, `texld` with dependent read `texld r2, r2`, `phase`, temps r0..r5) | INFERENCE ~120-150 lines in `sm1.c` (WGSL + interpreter + check), 0 vertex shader work | nothing | §1, §2: 7 of 11 shaders decode today, 4 refused with the exact reason |
| **B. Report PS 1.1**, extend `sm1.c` with `ps_1_0` + `texm3x2pad/tex` only | INFERENCE ~30-40 lines | per-pixel skin/eye shading (specular, sheen, back light, exp-map). The game falls back to fixed function on its own | X_GameObjectsMFC 0x10054e54 `cmp [caps+0x14], 0xffff0104`, else prints "Shader lighting caps check FAILED - reverting to fixed function" |
| **C. Report PS 0 (no pixel shaders)** | 1 caps value | B's loss, plus dynamic shadows (static shadows instead), the contrast-remap post effect, the KF2 `texture * gouraud^2` material | gates in §3 |
| D. Hand-written WGSL per shader (11) | more than A: needs shader identification by hash, constant mapping, and still MP1's translator for the 7 it already handles | nothing | rejected: `sm1_wgsl` already emits WGSL for 7 of 11 |
| E. MP1 host as is | 0 | the game cannot start skinned characters | INFERENCE: `sm1_decode` refuses skin.psh, CreatePixelShader returns INVALIDCALL, driver 0x1000418f `test eax,eax` then 0x100041a7 call 0x10002230 (Ghidra: non-returning, throws) |
| Cube maps: implement `CreateCubeTexture`, cube sampling, `D3DTSS_TCI_CAMERASPACEREFLECTIONVECTOR` | INFERENCE: hundreds of lines across d3d8.c, ffp.c and gpu.js | nothing | MP1 host: no `DEV_ENTRY(CreateCubeTexture)`, `d3d8.c:1911` halts "draw with a cube texture", `ffp.c:183` refuses reflection texgen |
| Cube maps: set registry `CubicEnvironmentMaps` = 0 | 1 registry value | environment reflections | MaxPayne2.exe 0x407450 reads "CubicEnvironmentMaps", 0x401825 `X_LevelMaterials::setCubeMaps` |

Recommendation: A, staged as B first. B unblocks characters with about 35 lines and the game's own fallback; A then
adds `ps_1_4` once characters render, measured against the fixed-function look. Keep the translator, not per-shader
WGSL: it already covers 7 of 11, and one decoder serves both WGSL and the CPU interpreter. For cube maps set
`CubicEnvironmentMaps=0` now. INFERENCE: clearing the CUBEMAP caps bit alone is unsafe, because e2mfc throws
"device does not support cube maps" (0x1002575d) when a cube map is requested without the cap.

## 1. Shader inventory and gate: 3 of 3 driver call sites, 11 of 11 sources extracted

**Driver call sites (Y).** FACT: a capstone sweep of `.text` for indirect calls through `IDirect3DDevice8` slot 75
`CreateVertexShader` (+0x12c) and slot 87 `CreatePixelShader` (+0x15c) finds 3. The slot order comes from
`m_device[]` in `maxpayne-re host/d3d8.c:34`.
```
python3 -I $T/scan.py $G/e2driver/e2_d3d8_driver_mfc.dll 0x12c,0x15c
0x10003ee7 dword ptr [ecx + 0x12c]   (push 0x10 = D3DUSAGE_SOFTWAREPROCESSING; log "CreateVertexShader (software)")
0x10003f43 dword ptr [ecx + 0x12c]   (push 0; log "CreateVertexShader (hardware)")
0x10004189 dword ptr [edx + 0x15c]   (log "CreatePixelShader ")
```
All 3 take their tokens from one call, 0x100254ff, made just before them (0x10003e2b, 0x1000410a). Its arguments are
(text, length, 0, &constants, &code, &errors) and the failure strings are "Vertex shader assembly failed" and
"Pixel shader assembly failed". The driver contains "D3DX8 Shader Assembler Version 0.91". INFERENCE: 0x100254ff is
the statically linked `D3DXAssembleShader`. So the driver embeds no token streams, and the shaders are text.

**Where the text lives.** FACT: `KF2MFC.dll` has `\data\shaders.txt`, `VShader`, `PShader` at file offset 0x3a554.
`MP2_Init.ras` holds `shaders.txt` (dir 1) and 10 shader files (dir 4). `MP2_Data.ras` holds the same 10 files
(dir 299), byte-identical (`cmp`, 10 of 10 same). The other 6 `.ras` files hold 0 `.psh`/`.vsh`.
```
python3 -I maxpayne-re tools/ras.py $G/MP2_Init.ras list | grep -iE 'shader|\.vsh|\.psh'   # 11 rows
```
One more pixel shader is a literal in KF2MFC .rdata (0x1003a4b8..0x1003a4ec). Code at
0x10005c51..0x10005ca0 joins it into `ps.1.0 / tex t0 / tex t1 / mul r1, v1, t1 / mad r0, v0, t0, r1`, and
0x10005cb2 passes it to `P_Material::setPixelShader`.

**Game-side requests.** FACT (`python3 -I $T/calls.py 'setPixelShader@P_Material|ShaderFromFile' $G/*.exe $G/*.dll`):

| shader | version | requested at | for (INFERENCE from source comments) | MP1 `sm1.c` today |
|---|---|---|---|---|
| skin.vsh | vs.1.1 | KF2MFC 0x10006cba (shaders.txt, 14 of 15 sections) | per-pixel character lighting setup | decoded + WGSL |
| skin.psh | ps.1.4 | KF2MFC 0x10006d6a | skin/cloth specular, sheen, back light | REFUSED: texcoord in ps_1_4 |
| eyes.vsh | vs.1.1 | KF2MFC 0x10006cba ([Eyes]) | eyes | decoded + WGSL |
| eyes.psh | ps.1.4 | KF2MFC 0x10006d6a | eye specular | REFUSED: texcoord in ps_1_4 |
| blur.vsh | vs.1.1 | X_GameObjectsMFC 0x100767f7 → X_QuadRenderer (X_HelpersMFC 0x10004afb) | 4-tap blur quad | decoded + WGSL |
| blur.psh | ps.1.1 | same → X_HelpersMFC 0x10004b1a | 4-tap blur | decoded + WGSL |
| shadowreceiver.psh | ps.1.1 | X_GameObjectsMFC 0x10073054 | dynamic shadow, sharp/blurred lerp | decoded + WGSL |
| shadowreceiver_fast.psh | ps.1.1 | X_GameObjectsMFC 0x100730d3 | dynamic shadow, no blur | decoded + WGSL |
| contrastremap.vsh | vs.1.1 | MaxPayne2.exe 0x47b862 → X_QuadRenderer | full-screen post effect | decoded + WGSL |
| contrastremap.psh | ps.1.1 | same | luminance → ramp lookup | REFUSED: opcode 71 (texm3x2pad) |
| kf2_gouraud2.psh | ps.1.0 | KF2MFC 0x10005cb2 | `texture * gouraud^2` material | REFUSED: ps_1_0 |

Each shader has its own file `census/shaders/<name>.txt`: tokens, call sites, gate, MP1 disassembly, source.
Reproduce with:
```
cc -O1 -w -I maxpayne-re host -o /tmp/h $T/harness.c maxpayne-re host/sm1.c -lm
python3 -I $T/sm1asm.py skin.psh skin.bin && /tmp/h skin.bin
```
The tokens are semantics-equivalent to D3DX output but not byte-identical: D3DX may add comment tokens. For the
decoded shaders, MP1's disassembly matches the source line by line (checked for shadowreceiver.psh and skin.vsh).

**Reconciling with codepdbh's runtime count of 8 VS + 6 PS.** The driver creates each vertex shader up to twice: a
software copy when the device is not PURE (0x10003ec6 `test [caps+6]`) and a hardware copy when it has HW T&L and
VertexShaderVersion ≥ 1.0 (0x10003f10 `[caps+5]`, 0x10003f17 `[caps+0x234]&0xffff >= 0x100`). `P_Material` caches
shaders by file name (e2mfc exports `m_vertexShaders`/`m_pixelShaders` maps).
- VS: 4 files × 2 = 8. INFERENCE: codepdbh, running on DXVK d8 (`third_party/dxvk_d3d8/src/d3d8/d3d8_d3d9_util.h:21`,
  VS 1.1, PS 1.4), ran a HW T&L, non-pure level.
- PS: 6 at run time against 7 static sources. Which one was never requested in that run is UNKNOWN. The two
  shadow receivers are requested in sequence in the same function, so both were requested.

## 2. Opcode gap against MP1 `host/sm1.c`

FACT: opcodes used, taken from the sources. They are listed in `census/shaders/index.tsv`, and the decode verdicts
come from the harness.
- VS: add dp3 dp4 m4x4 max mov mul rcp rsq sub. All 10 are in `implemented()` (`sm1.c:188`). No `a0`, no relative
  addressing, constants c0..c17 of 96. The gap is 0.
- PS 1.0/1.1: tex mul mad add lrp (handled), plus `texm3x2pad`/`texm3x2tex` (opcodes 71/72, unknown to the decoder)
  and the version `ps_1_0` (`sm1.c:54` rejects minor < 1).
- PS 1.4 (skin, eyes): `texcrd` and `texld` (refused at `sm1.c:592`), `phase` (decoded, skipped in WGSL), temps r0..r5.
  Today WGSL declares only r0, r1 for PS (`sm1.c:347`). The dependent read `texld r2, r2` samples with computed
  coordinates. Also used: the source modifier `_x2` (mod 7, handled), co-issue `+` (handled), and the shifts
  `_d4`, `_x2`, `_x4` with `_sat` (handled).

## 3. Caps: every read and branch

**Driver (e2_d3d8_driver_mfc.dll).** FACT: P_D3D::P_D3D 0x1001e690 (REA/Ghidra decompile) calls
`IDirect3D8::GetDeviceCaps` (+0x34) for REF (2), SW (3) and HAL (1). For HAL it builds extra levels when DevCaps has
0x10000 (HW T&L, flag [5]) and 0x100000 (PURE, flag [6]). FUN_1001d600 copies the 0x35 dwords of D3DCAPS8 to
`P_DriverCaps+0x170`, sets `+0x10 = VertexShaderVersion` and `+0x14 = PixelShaderVersion`, and sets
`+0x20 = TextureCaps & 0x800` (cube maps; capstone 0x1001df7e `test ah, 8`). A capstone scan of all memory operands
at 0x170 + {0x90, 0x94, 0x98, 0x9c, 0xc4, 0xc8, 0xcc, 0xd0} gives 2 true shader-version reads:

| address | read | branch |
|---|---|---|
| 0x10003ec6 | flag [6] (PURE) | 0: create the software VS (usage 0x10) |
| 0x10003f10, 0x10003f17 | flag [5] (HW T&L), VertexShaderVersion & 0xffff ≥ 0x100 | create the hardware VS |
| 0x10004161 | PixelShaderVersion & 0xffff ≥ 0x100 | create the PS, else none (INFERENCE: null handle, fixed function) |

The other hits of that scan (0x10001380, 0x1000164a, 0x1000166e, 0x1000290a, 0x1000291c) read other objects at
those offsets, not the caps. 4 more compares against 0xffff0104 (0x1002a424, 0x1002b9cf, 0x1002ba14, 0x1002bae2)
are on `[reg+0xb4]` inside the assembler next to the string "texcoord". INFERENCE: these are the assembler's own
version checks, not caps.

FACT: the driver reads MaxVertexShaderConst, MaxSimultaneousTextures and TextureOpCaps only through FUN_1001d600,
which copies them into P_DriverCaps fields: +0x54 = MaxSimultaneousTextures (min 1), +0x58 = MaxTextureBlendStages,
+0x50 = FVFCaps & 0xffff, and per-bit flags +0x74..+0x79 from TextureOpCaps. No driver branch reads
MaxVertexShaderConst.

**Game modules.** Shader-version compares across all 29 PE files in `game/mp2` (`*.exe *.dll e2driver/e2*.dll`): 3 FACT, from
`capstone ... re.search('0xff?f[ef]01[0-4]')`. Plus every `getDriverCaps` user that reads +0x14:

| address | test | if lower |
|---|---|---|
| X_GameObjectsMFC 0x10054e54 | PS ≥ 1.4 | "Shader lighting caps check FAILED - reverting to fixed function": skin/eyes shaders off |
| X_GameObjectsMFC 0x1007227e | PS ≥ 1.1 | "Dynamic shadow caps check FAILED - reverting to static shadows" |
| MaxPayne2.exe 0x47b752 | PS ≥ 1.1 (after `getPostProcessEffects` 0x47b733) | "Contrast Remap caps check FAILED" |
| KF2MFC 0x1000725f, 0x100076b7 | PS & 0xffff ≥ 0x100 | INFERENCE: the gouraud^2 PS path is skipped |
| MaxPayne2.exe 0x404c1e | TextureOpCaps (P_DriverCaps+0x200 = 0x170+0x90) & 0x10 MODULATE2X | not traced |

No game module reads VertexShaderVersion. The answers that matter:
- VS < 1.1 (or no HW T&L): the driver still makes the software copy on a non-pure device, so nothing is lost
  (INFERENCE).
- PS < 1.4: skin and eyes go to fixed function.
- PS < 1.1: dynamic shadows and contrast remap are also lost.
- PS < 1.0: the KF2 gouraud^2 material is also lost.

The game never refuses to run.

The user-option gates are registry values read by MaxPayne2.exe: `PixelShaderSkinning` 0x407500,
`PostProcessEffects` 0x4074c0, `CubicEnvironmentMaps` 0x407450. The host can set any of them.

## 4. D3D8 surface against the MP1 host

FACT: MP1's census, adapted to MP2 (the device is at `P_D3D+0x100`, from 0x10003ed0), is
`python3 -I $T/d3d8_census_mp2.py $G/e2driver/e2_d3d8_driver_mfc.dll out.json`. It finds 77 device calls over
39 methods, against 69 in MP1's driver (`maxpayne-re build/img/e2_d3d8_driver_mfc.dll`):
- Method present only in MP2: `DeletePixelShader`. MP1's host implements it.
- Methods of the 39 missing from MP1's `DEV_ENTRY` list: `Reset` (MP1's driver calls it too).
- Raw slot scan (`scan.py ... 0x58`): `CreateCubeTexture` is called at 0x10011404, 0x10023560, 0x10029b8e and
  0x10029bff. MP1's host does not implement it.
- The driver adds a DDS cube path that MP1's driver lacks (`strings`):
  "compressed cubemap texture:D3DXCreateCubeTextureFromFileInMemoryEx", `DRV_isDDSTextureCubeMap`.
- MP1's host advertises TextureCaps 0xec47 (`d3d8.c:349`), which includes CUBEMAP 0x800. On today's host MP2 would
  therefore request cube maps and fail. This is the second gap beside pixel shaders.
- Formats: DXT1..5 are handled by MP1's host (`d3d8.c:199-220`). Render targets: `CreateRenderTarget` and
  `SetRenderTarget` are both implemented.
- SetRenderState / SetTextureStageState go through one cache wrapper each (0x10023e20, 0x10023eb0). These are
  virtual methods (REA xrefs of 0x10023e20: only the vtable entries 0x1005a420 and 0x100688d0), called from e2mfc by
  virtual dispatch. The wrapper special-cases state 0x99 = D3DRS_SOFTWAREVERTEXPROCESSING (0x10023e8c). MP1's host
  stores all 256 render states generically (`d3d8.c:729`).

## UNKNOWN

- The set of render-state and texture-stage-state values MP2 sets. The calls are virtual from e2mfc, so the static
  immediate census found 0 direct callers. Next: a runtime histogram from the host's `TR` log.
- Whether the WGSL that `sm1_wgsl` emits for the 7 decoded shaders compiles. No WGSL validator was run.
- Whether `CubicEnvironmentMaps` defaults on when the registry value is absent: 0x40746c returns 1 when 0x4063d0
  also answers -1, and 0x4063d0 was not traced.
- Which of the 7 pixel shaders codepdbh's run did not create.
- The ps_1_4 phase rule (r.a lost across `phase`) and its effect on skin.psh. It needs a reference render.
