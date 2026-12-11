# Boot: Max Payne 2 lifted and linked natively (lane BOOT, 2026-12-08)

Native is the bench and oracle for the web build. One build system: `tools/recomp/build.py` (MP1's, adapted;
`lift2.py` deleted). Host: MP1 `host/` ported, MP2 deltas in `host/win32_mp2.c` and marked edits.

## Reproduce

```sh
python3 tools/recomp/images2.py game/mp2                                    # build/img, census/images.json, image_tables.c
python3 tools/recomp/frontend.py build/img/mfc71.dll census/fn/mfc71.dll.json   # only mfc71 changed this session
build/run.sh <name>          # relift if inputs changed, compile, link build/maxpayne2, run 40 s, log build/logs/<name>.log
RN_DUMP=build/dump ./build/maxpayne2 game/mp2 && python3 tools/recomp/check_loader.py game/mp2 build/dump   # R2
RN_DRAW_FROM=195 RN_SECS=36 ./build/maxpayne2 game/mp2 --shot build/shots/r6.png   # R6 frame dump (last frame)
```

`build/run.sh` sets `RN_LIFT_PROBES=4d34f0,12c32f6f,403f70,4028a0` (landmark counters, `host/dispatch.c`) and starts
each run from an empty `build/save` (a saved `registry.tsv` overrides the seed values).

## Startup dialog

`-nodialog` on the command line (`host/win32.c` COMMAND_ARGS): exe 0x4042f9 `mov byte [0x53e8ab], al`, getter
0x4044b0, read at 0x403837. Video Settings are seeded complete: Driver "RADEON 9800 PRO", HW Acceleration Level 4
("D3D HAL HW T&L", registered at 0x1081e97a, looked up at 0x4133a5; a missing level throws
`X_RendererImplementationException_PlatformNotSelected` at 0x4133d6).

## Ledger: everything excluded, stubbed or bridged

| item | what | why | where |
|---|---|---|---|
| binkw32.dll, oleacc.dll | mapped, not lifted, DllMain skipped | pre-agreed | `host/main.c` rn_not_lifted |
| Bink (9 imports of the driver) | played from .bkm packs (MPEG-1 + MP2 made offline from the .bik files); `BinkOpenDirectSound` halts (address only) | binkw32 not lifted | `host/bink.c`, docs/movies.md |
| FLS | `GetProcAddress(kernel32, Fls*)` = NULL | Windows XP answer; msvcr71 falls back to TLS | `host/win32.c` |
| other unknown `GetProcAddress` | NULL + ERROR_PROC_NOT_FOUND, logged | Windows answer for a missing export | `host/win32.c` |
| host imports without a handler | bound to a host entry that halts on call with its name | counted as "host missing" | `host/dispatch.c` |
| `CreateDialogIndirectParamA` | NULL, logged with the template title | no dialogs in the host | `host/win32_mp2.c` |
| `WaitForSingleObject(NULL)` | WAIT_FAILED, ERROR_INVALID_HANDLE, logged once | Windows answer; sndmfc 0x10607e00 waits on mutex 0x106178ac before CreateMutexA at 0x1060571a | `host/threads.c` |
| Pixel shaders | caps report PS 1.4 (`0xffff0104`), VS 1.1 (`0xfffe0101`); `ps_1_0`, `texm3x2pad`/`texm3x2tex`, and `ps_1_4` (`texcrd`/`texld`/`phase`) live in `sm1.c` | docs/gpu.md (upgraded from initial PS 1.1 bring-up) | `host/d3d8.c`, `host/sm1.c` |
| Cube textures & maps | `CreateCubeTexture`, `GPU_CUBE`/`GPU_CUBEDATA`, `CAMERASPACEREFLECTIONVECTOR`, and `Advanced Settings\CubicEnvironmentMaps = 1` live on desktop (`0` on `RN_LOWMEM=1` phones, `RN_CUBEMAPS=0` opt-out) | full reflections across WebGPU, WebGL 2, CPU | `host/d3d8.c`, `host/ffp.c`, `host/win32.c`, `web/gpu.js` |
| Mirrors / clip planes | `MaxUserClipPlanes = 6`, `D3DRS_CLIPPLANEENABLE` bits 0..5, `Advanced Settings\Mirrors = 1` on desktop (`0` on `RN_LOWMEM=1`, `RN_MIRRORS=0` opt-out) | docs/gpu.md; VS clip-space + FFP `inv(V*P)^T` | `host/d3d8.c`, `host/sm1.c`, `host/gpu.c` |
| CPU Driver | registry `Video Settings\CPU Driver` = 1 (P_D3DCPUDriver) | id 0 is P_ReferenceCPUDriver, whose buffer loaders are empty (`ret 0x10` at e2mfc 0x10435510): every level mesh skipped its data and the .ldb parse threw R_MemoryFileException_DataError; exe 0x4132ba matches the id, driver 0x108067f3 links id 1 | `host/win32.c` |
| 32-bit textures (`B43`) | `patches.py` `0x556987: 00->01` + `Advanced Settings\TextureColorDepth = 1` on desktop (`0` on `RN_LOWMEM=1`) | `-nodialog` left `[0x556987]=0` forcing 16-bit | `tools/recomp/patches.py`, `host/win32.c` |
| Console & unlocks | `-developer` on cmdline (`0x556853`, native `~` console) + `Game Level` 5 unlock DWORDs (`normal`, `nightmare`, `hell`, `timedmode`, `LevelSelector`) | unlocks all difficulties, Dead Man Walking, Jump to Chapter | `host/win32.c` |
| zeroed archive data | every all-zero read from a `.ras` is logged `files: ZERO READ` (0 with the clean data) | data audit | `host/files.c` gf_read |
| Ported MP1 host parts | `cheats.c`, `widescreen.c`, `fast_driver.c` (4 skinning leaves + `B44` `f_102038b0`), `snap.c`, `win32_mp2.c` (`RN_JUMP`) live; `coop`, `gamestate`, `abk` not yet on `main` | MP2 addresses verified | `host/` |

## Lifter and frontend changes

- `frontend.py`: images without `.rdata` (mfc71) keep vtables in `.text`; relocated `.text` dwords outside decoded code
  with a neighbour reloc 4 or 8 bytes away seed functions (`text_table_seeds`, 3,656 in mfc71; 0x12c85980 now lifted).
- `lift.py`: `enter` masks imm16; `neg reg` then `jmp [reg*4+end]` (msvcr71 memcpy 0x12e02b4c) reads the table backward.
- `images2.py`: MP1-format tables (`rn_images`, `rn_slots`, `rn_exports`, init order).
