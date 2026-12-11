# Target: Max Payne 2 v1.01 in the browser

The goal is the game running in a browser tab from the maintainer's own copy, the way Max Payne 1 runs at
maxpayne.cc: the shipped x86 binaries are translated to C ahead of time, compiled to WebAssembly,
and a small host stands in for Windows, DirectX 8 and DirectInput. No game code is rewritten by hand.

## Which install, and why it matters

The lift is tied to exact bytes, so the target is one install: the 1.01 build (the one a 2015 store
release installs, MFC 7.1 + MSVC 7.1 runtime). Its `MaxPayne2.exe` is 1,486,848 bytes, image base
`0x400000`, entry `0x4d34f0`, and the string `v1.01` sits in the image.

Provenance: the working copy came from the UDF image `MaxPayne1&2.iso` (archive.org item
`max-payne-1-2.`, folder `Max Payne 2/`, installer leftovers from 2015), copied to `game/mp2`.
`census/hashes.json` records the SHA-256 of all 27 modules. Four of them were checked against an
independent pin list written by another MP2 recompilation project (`ref/rv4102/tools/game-hashes.txt`)
and match byte for byte:

| file | sha256 (first 16) |
|---|---|
| `maxpayne2.exe` | `1e25cafc37174a60` |
| `rlmfc.dll` | `68e4d7d99d8db08b` |
| `e2mfc.dll` | `9107267fd91d1017` |
| `mfc71.dll` | `4da5efdc46d126b4` |

The 1.01 executable we hold is the one Steam has shipped since 2011: it carries the `MYTH/DEViANCE`
no-CD marker at file offset `0xb6c`, is byte-identical to the `1.01 crack` executable that circulates
with the retail CDs, and is what the 2015 DVD bundle installs. Kotaku reported the marker in 2010
(`docs/versions.md`). No DRM is emulated for it; the official 1.01 exe produced by the patch installer
has not been extracted yet.

The retail CD install (2003, three discs holding four InstallShield cabinets) is a different target:
its 1.0 exe is 2,669,317 bytes, wrapped by SafeDisc (extra sections `.jfwhz` and `.kwllwk`, entry
`0x194347` inside the wrapper). The set obtained here is complete: all four cabinets are present and
`unshield t` tests 85/85 files. Byte-level comparison against 1.01 (`docs/versions.md`, §2): every game
DLL except `SysInfo.dll` has byte-identical `.text`, and 95 of 200 random 24-byte probes from the 1.01
`.text` appear verbatim in the 1.0 exe, so 1.0 is the same code relocated. Only `SysInfo.dll` was
rebuilt, which is the 1.01 support-tool/CD-ROM-model fix.

## What the binaries contain

Measured with `tools/census.py` (pefile + capstone) on the install in `game/mp2`.

| module | SizeOfImage | base | entry | imports | exports | functions lifted |
|---|---|---|---|---|---|---|
| `maxpayne2.exe` | 1462 KB | 0x400000 | 0x4d34f0 | 1856 | 0 | 11273 |
| `rlmfc.dll` | 388 KB | 0x10000000 | 0x1001ba90 | 136 | 503 | 1402 |
| `grphmfc.dll` | 120 KB | 0x10000000 | 0x10013d1b | 75 | 116 | 549 |
| `e2mfc.dll` | 424 KB | 0x10000000 | 0x1003e65b | 112 | 1264 | 2635 |
| `sndmfc.dll` | 104 KB | 0x10000000 | 0x1000ebca | 137 | 220 | 669 |
| `KF2MFC.dll` | 364 KB | 0x10000000 | 0x10035972 | 221 | 585 | 2539 |
| `PSysLibMFC.dll` | 104 KB | 0x10000000 | 0x1000f876 | 168 | 51 | 672 |
| `T_GraphMFC.dll` | 36 KB | 0x10000000 | 0x10003bcb | 54 | 24 | 170 |
| `SysInfo.dll` | 56 KB | 0x10000000 | 0x10005ea8 | 76 | 69 | 197 |
| `eax.dll` | 132 KB | 0x10000000 | 0x1000e5fb | 67 | 7 | 520 |
| `X_SharedDBMFC.dll` | 440 KB | 0x10000000 | 0x1003314b | 111 | 946 | 3046 |
| `X_HelpersMFC.dll` | 52 KB | 0x10000000 | 0x1000505a | 149 | 93 | 312 |
| `X_MessageMFC.dll` | 132 KB | 0x10000000 | 0x10011b3b | 86 | 240 | 882 |
| `X_LevelMFC.dll` | 124 KB | 0x10000000 | 0x1000f441 | 161 | 310 | 769 |
| `X_LevelRuntimeMFC.dll` | 116 KB | 0x10000000 | 0x1000e26a | 175 | 255 | 796 |
| `X_PhysicalSimulationMFC.dll` | 848 KB | 0x10000000 | 0x1009c132 | 160 | 604 | 3847 |
| `X_AudioMFC.dll` | 220 KB | 0x10000000 | 0x1001cb7e | 295 | 303 | 1498 |
| `X_ModesMFC.dll` | 200 KB | 0x10000000 | 0x1001827e | 179 | 538 | 1342 |
| `X_BasicModesMFC.dll` | 320 KB | 0x10000000 | 0x1002b183 | 278 | 94 | 2108 |
| `X_Inputmfc.dll` | 80 KB | 0x10000000 | 0x100091eb | 73 | 167 | 479 |
| `X_GameObjectsMFC.dll` | 1880 KB | 0x10000000 | 0x10105348 | 1230 | 1154 | 13597 |
| `e2driver/e2_d3d8_driver_mfc.dll` | 540 KB | 0x10000000 | 0x100559b2 | 414 | 278 | 2085 |
| `e2driver/binkw32.dll` | 456 KB | 0x30000000 | 0x30006ab1 | 116 | 85 | not lifted |
| `mfc71.dll` | 1036 KB | 0x7c140000 | 0x7c14f41a | 560 | 6443 | 9621 |
| `msvcp71.dll` | 492 KB | 0x7c3a0000 | 0x7c3a2db0 | 109 | 2903 | 3075 |
| `msvcr71.dll` | 344 KB | 0x7c340000 | 0x7c34229f | 154 | 837 | 1769 |
| `oleacc.dll` | 172 KB | 0x7acc0000 | 0x7acd1730 | 132 | 16 | not lifted |

Totals: 7,284 import entries (5,951 resolved inside the guest, 1,333 host imports), 18,105 exports. The build lift (`tools/recomp/lift2.py`) produces 65,626 functions, 0 Unsupported.

Two modules stay outside the lift on purpose. `binkw32.dll` decodes the three `.bik` movies
(`startup`, `previously`, `credits`); the engine renders everything else itself, and the codec is
4,145 MMX/SSE instructions of the least valuable code in the set. The host plays a transcoded
video instead, which is what MP1 does with its MPEG intro. `oleacc.dll` is accessibility support
that MFC imports and the game never touches; it stays an HLE stub.

Vector code, per `census/opcodes.json`: none in the game modules except the driver (7,573
MMX/SSE, behind its own `cpuid` test), `msvcr71` (708) and 16 in `rlmfc`. Fifteen of those are
MMX quadword copies in `R_Memory`; the sixteenth is `orps xmm7,xmm7` at `0x100022c7`, the
usual float sign test. MP1 had the same shape and its lifter covers MMX.

## Key addresses (checked in this session)

| symbol | address | proof |
|---|---|---|
| entry point | `0x4d34f0` | PE AddressOfEntryPoint 0xd34f0; disassembly starts with the CRT prologue and a PE header self-check |
| `_WinMain` wrapper | `0x4d39d8` -> `0x4d3a06` | `0x4d3a06: jmp dword ptr [0x4e43bc]`; the only reference to that IAT slot in `.text` |
| `AfxWinMain` | MFC71.DLL ordinal 1207 | IAT slot `0x4e43bc` resolves to MFC71 #1207 in the import table |
| `CMaxPayneApp` RTTI | `0x53e5c0` | `. ?AVCMaxPayneApp@@` in `.rdata` |
| `CMaxPayneGameWindow` RTTI | `0x53e94c` | `. ?AVCMaxPayneGameWindow@@` |
| frame function | `0x4028a0` | SEH prologue, called once per iteration of `Run` at `0x403f70` |
| `CMaxPayneApp::Run` | `0x403f70` | SEH prologue + `while (frame())` shape |

Not re-checked here (leads from `ref/rv4102`): `InitInstance` `0x403f00`, settings dialog `0x403c80`,
driver setup `0x401490`, engine setup `0x403d90`.

## Critical chain

```
lift 27 images -> one table.c -> native link -> boot to menu -> D3D8 vs/ps -> level stream -> audio/input -> traps -> web
```

What blocks what:

1. The full lift blocks everything. The lifter itself is proven on these bytes (`census/lift_trial.log`),
   but the guest image set (bases, IAT linking, plugin load order) has to be written for MP2.
2. C++ exceptions block the first boot. The exe has 2,534 functions with SEH and 1,438 `FuncInfo`
   records; the first `R_File` error throws. MP1 solved this with dead frames; MP2 needs the
   continuation scan (`ref/rv4102/tools/continuations.py` is a working starting point) and 19 exe
   catch funclets that the inventory does not seed.
3. The D3D8 driver blocks any picture. Unlike MP1 this driver assembles real vertex and pixel shaders
   (`vs.1.1`, `ps.1.4`, D3DX8 assembler 0.91 compiled into the DLL), so the host needs an SM1 vertex
   path next to MP1's pixel path. A single WGSL interpreter keyed by shader tokens is the cheap
   representation; per-shader transpilation is the expensive one.
4. The data blocks the level. 1.67 GB on disk, 767 MB of it level archives and 355 MB of dialogue
   and UI. Range reads over HTTP and per-level packs already exist for MP1.
5. The unknown-unknowns block the finish. They show up only when the game runs.

## Reuse map

| source | what is taken |
|---|---|
| `maxpayne-re` (MP1) | `tools/recomp` (lift/frontend/images/build), `host/` (win32, user32, gdi32, files, d3d8, ffp, sm1, dsound, dinput8, threads, jump), `web/` (gpu, audio, opfs, touch, publish) |
| `ref/rv4102` | MP2 base assignment, load order, pinned hashes, EH continuation scan, HLE coverage list, bring-up facts |
| `ref/codepdbh` | what a full 27-module lift and a Windows D3D8 host actually hit: registry escape, hardware exceptions, saves, bullet time |
| `m0nstr0/maxpayne_map_compiler` | MP2 `.ldb` level decompilation, for when the level format needs to be read directly |

## Open

- The script command table is not a plain name list in any module. The property-name tables
  (`ActivatorFSMTemplate`, `Bones`, ...) are the class database, not scripts. Next probe: one `.ldb`
  level decompiled with the community tool plus the registration path in `X_SharedDBMFC`.
- How much of the driver's MMX/SSE is reachable once `cpuid` reports no SSE.
- Instantiate time and memory of a 27-image wasm module on a phone.
