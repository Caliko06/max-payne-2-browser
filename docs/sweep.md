# Level sweep: every level of the game started directly (lane SWEEP, 2026-12-08)

Discovery census, not playability: each level is started by the game's own script messages from the main menu, with no
earlier level played. Native build, one run at a time.

## The level list (Y = 29)

`levels.txt` in `MP2_Data.ras` (entry `d47`, 54,793 bytes; `python3 tools/ras2.py game/mp2/MP2_Data.ras extract build/sweep/ras .txt`
-> `build/sweep/ras/47_levels.txt`): 29 sections, 24 story levels `03_First_Hospital` .. `21_The_Manor_B` and 5 survival
levels `01_Survival` .. `05_Survival`. Each section names its database (`Level = 04_Warehouse.ldb;`) and a
`[SingleLevelInit]` message block (the loadout of a level entered directly). The exe probes the same files at boot:
`files: game probes C:\MaxPayne\data\database\Levels\game\03_first_hospital.ldb`.

## How a level is started (FACT, capstone on build/img/MaxPayne2.exe and the X_*MFC.dll exports)

- Command line: the exe's whole switch table is 0x4042cd..0x40447d (`window nodialog screenshot profile developer
  enableloadingstats debugmem disable3dpreloads savecombinationmaps skipstartup developerkeys materialverbose
  runtimeverbose dumpfactories havokvdb showprogress novidmemcheck`). `-developer` sets byte 0x556853 (0x404348),
  `-skipstartup` 0x556858 (0x4043cf), `-developerkeys` 0x556859 (0x4043ea). No switch takes a level name.
- Menu level selector: `GetProfileInt("Game Level", "LevelSelector", byte 0x556ce0)` at 0x424b67..0x424b73, stored by
  setter 0x429580; `MP_GameModeMessage_EnableLevelSelector` (string 0x4edda8) sets it from a script at 0x42a0b9.
  Not used here: it needs menu navigation per level.
- Used: **RN_JUMP** (host/win32_mp2.c, MP1 host/jump.c ported to MP2 addresses). From `IDirectInputDevice8A_GetDeviceState`
  the host parses and sends a script line exactly as the developer console would:
  `X_Message::parseMessage(const char *)` X_MessageMFC 0x11001da0 (fastcall; -> 0x11004d80, the error-logging parse),
  `X_MessageQueue::send(X_Message &, const X_ObjectID &, 0, 0)` 0x1100b270 (`ret 8` at 0x1100b2ee),
  `X_Message::freeParsedMessage` 0x11001d80; sender = default `X_ObjectID` (ctor 0x1100c210 stores 0xffff, 0xffff).
  Lines per level: `maxpayne_gamemode->gm_init(<section>);` then, 1.5 s later, `x_modeswitch->s_modeswitch(game);`
  (message names `GM_Init` 0x4ede2c in the exe; the levels.txt script syntax `maxpayne_gamemode->gm_storeplayerinventory(1);`).
  Proof it works: `RN_JUMP: sent 'maxpayne_gamemode->gm_init(04_Warehouse);'` followed by
  `files: level read game/mp2/MP2_Levels_A.ras off 22004574 ...` and the game opening `04_warehouse.ldb`.

## Rerun

```sh
tools/sweep2_all.sh 50                     # 29 levels, 50 s cap each, ~35 s per level
python3 tools/sweep2_tsv.py build/sweep <the 29 section names, levels.txt order> > census/levels/sweep.tsv
tools/sweep2.sh 04_Warehouse 60 16          # one level: build/sweep/04_Warehouse.{log,png}
```

`BIN=<name>` picks another native binary in build/sweep (default `maxpayne2`; copy `build/maxpayne2` there). The rows in `census/levels/sweep.tsv` come from
`BIN=maxpayne2_diag tools/sweep2_all.sh 40`: the working tree of 19:35 (other lanes' uncommitted host edits included)
plus the throw-stack line this lane added to `RaiseException_` in host/win32.c (`throw stack:` = stack words that
follow a call instruction, first 14).

## Result: 29 of 29 levels attempted, 0 of 29 load, one shared first trap

Gate: 29 of 29 levels of levels.txt have a recorded outcome; 29 of 29 have a first-trap chain; 0 of 29 presented a
frame after the load started, so there are no level screenshots (`presents_after_load` = 0 for the 24 story levels).

| group | levels | archive | first trap |
|---|---|---|---|
| A | 29 of 29 (24 story, 5 survival) | MP2_Levels_A 8, _B 13, _C 3, MP2_Data.ras 5 (survival `..._survival_*.ldb`) | `R_MemoryFileException_DataError`, `Invalid data read from an R_MemoryFile("<level>.ldb")`, 0.0-0.1 s after the first level read |

The chain is identical in all 29 logs (`grep -h "throw stack" build/sweep/*.log | sort | uniq -c`, first line per log):

```
throw stack: 12e19aed 1000d241 1000d41f 1001c6e8 1000d54d 1120ac67 1001c370 12e01601 12e016f8 1120c2ae 112037d9 11203b26 1120f9a0 0046eb24
```

| return address | image | function (exports, capstone) |
|---|---|---|
| 0x1000d41f / 0x1000d241 | rlmfc | `R_MemoryFile::readTag(BasicType)` 0x1000d3c0: in tagged mode (`[esi+0x36]`) reads 1 byte and compares it with the expected type; mismatch -> DataError (ctor 0x1000c4f0, vtable 0x1001ee30, message 0x1001ee94) |
| 0x1000d54d | rlmfc | `operator>>(R_MemoryFile &, unsigned short &)` 0x1000d540 |
| 0x1120ac67 | X_LevelMFC | `X_LevelMesh::construct(R_MemoryFile &, ...)` 0x1120abc0: Vector3 at 0x1120ac1a, int count at 0x1120ac2d (`setPrimitiveCount` 0x1120ac3a), then per primitive the `unsigned short` at 0x1120ac61 that fails |
| 0x1120c2ae | X_LevelMFC | `X_LevelRoom::construct` (export 0x1120c1e0) |
| 0x112037d9 | X_LevelMFC | `X_Level::construct(R_MemoryFile &, const X_SharedDB *)` (export 0x112036b0) |

After the throw: the exe's catch rethrows, `MessageBoxA "Max Payne 2": Exception: ... Closing...`, then
`STOP no lifted function at 12c11117` (mfc71, on the exit path: a second, exit-only gap).

Not in `census/blockers.tsv` (no row names R_MemoryFile tags, X_LevelMesh or 0x12c11117). B38 is the generic
"first R_File/R_MemoryFile error throws" row.

FACT: the archive data are sound offline: `python3 tools/ras2.py game/mp2/MP2_Levels_A.ras extract build/sweep/ldb 04_warehouse.ldb`
gives a 46,558,472-byte file starting `LDB2` and a texture path table. INFERENCE: the stream is already misaligned when
the mesh reads its first (or a later) primitive tag: an earlier read consumed the wrong number of bytes, or the count at
0x1120ac2d is wrong. Either a lifted read helper (rlmfc 0x1000d310 `R_MemoryFile::read`, the `operator>>` family
0x1000d4e0..0x1000dc60, `readTagged` 0x1000d440) or the decompression into the R_MemoryFile. UNKNOWN which primitive
index fails and what tag byte was read.

## Top traps by levels blocked

1. 29 of 29: the DataError chain above (rlmfc readTag 0x1000d3c0 <- X_LevelMesh::construct 0x1120ac61).
2. 29 of 29, after 1: mfc71 0x12c11117 not lifted (exit path after the error box). Only matters for a clean exit.
3. None further: nothing past the first trap is reachable until 1 is fixed.

## Next

Find the first wrong read: difftest rlmfc 0x1000d310/0x1000d3c0/0x1000d440/0x1000d4e0..0x1000dc60 and
X_LevelMesh::construct against Unicorn on the same R_MemoryFile bytes, or log the R_MemoryFile position and the tag
byte at readTag on the first failure. Then rerun `tools/sweep2_all.sh`: the census refreshes in about 9 minutes.

## Round 2 (20:00-20:30): the DataError is fixed; the levels load and play

Root cause of the 29 of 29 DataError (FACT; GAMEPLAY's fix, in host/win32.c `vs_int` seed, verified here on the binary):
registry `Video Settings\CPU Driver` 0 selected `P_ReferenceCPUDriver`, whose
`P_ReferenceVertexBuffer::loadFromMemoryFile` is e2mfc 0x10435510 `ret 0x10` (capstone; export name read from
build/img/e2mfc.dll): every level mesh skipped its vertex data, so `X_LevelMesh::construct`'s next tagged read
(0x1120ac61) met vertex bytes. CPU Driver 1 selects `P_D3DCPUDriver`.

Next trap, 3 of 29 (04_Warehouse, 19_Third_Address_Unknown, 21_The_Manor_B): `STOP d3d8: draw needs user clip planes`
(host/d3d8.c draw_supported, D3DRS_CLIPPLANEENABLE), stack `X_Mirror::update` X_GameObjectsMFC 0x12104ac0 ->
`P_Scene::render` -> `P_D3DOutputPrimitive::render` e2_d3d8_driver 0x10811930. Fix (this lane, host/d3d8.c put_caps):
D3DCAPS8 MaxUserClipPlanes (offset 164) 6 -> 0, the truth for this renderer. The game then takes its own path:
X_GameObjectsMFC 0x12102d42 `P_Driver::getDriverCaps`, `[caps+0x18]` == 0 -> `Mirror caps check FAILED - no user
clipping planes` (0x121262e4), no mirror pass. Cost: mirrors show no reflection until the renderer gets clip planes.
With it, 3 of 3 run to the time cap with no STOP (`d3d8 Present 58400` in 04_Warehouse at 60 s).
*(Update 2026-12-09 `r_67986fa`: User Clip Planes 0..5 are now implemented in `host/d3d8.c`, `host/sm1.c`, `host/gpu.c`, `web/gpu.js`; `MaxUserClipPlanes = 6` and mirrors are live on desktop — see `docs/gpu.md`.)*

Level start without the opening comic: `SKIP=<s> tools/sweep2.sh ...` sends `x_modeswitch->s_modeswitch(game);` again at
<s> s (the graphic novel is a mode; Esc skips one page, RETURN nothing, a click one panel).
