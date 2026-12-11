# Campaign chain: 24 levels in one browser session (2026-12-09)

Single-session parity check with MP1 (`WORKLIST #20`): one headless Chrome tab loads `03_First_Hospital` and advances
through all 23 real end-of-level transitions to `21_The_Manor_B` with zero page reloads.

Verdict: **24 of 24 levels, 23 of 23 transitions `ok`** (`census/chain.tsv`, build `r_8d55de1` wasm md5 `2730a4bb`,
415.6 s total, 0 `STOP` / `pageerror` / `RuntimeError` / `Aborted(` / `Exception` / `MessageBoxA`, guest heap peak
483 MB, wasm heap 1721 / 1920 MB). This proves end-to-end campaign transitions and multi-level memory stability; full
room-by-room combat playability stays tracked in `census/browser_levels.tsv`.

## Reproduce

```sh
RN_WEBOUT=build/release/current/build/web python3 web/serve.py game/mp2 5311 &
node tools/chain.mjs http://127.0.0.1:5311 full2 24
```

Options:
- Smoke N levels: `node tools/chain.mjs http://127.0.0.1:5311 smoke3 3`
- Start from index `i` (0..23): `START_IDX=10 node tools/chain.mjs http://127.0.0.1:5311 slice 4`
- Capture in-game console proof shot on the first transition: `SHOT_CONSOLE=1`
- Opt-in ending probe (`21_The_Manor_B -> credits.bik -> menu`, unverified, see Failures below): `WITH_CREDITS=1`

Outputs: `build/logs/web_chain_<tag>.log`, `build/logs/chain_<tag>.tsv`, `build/shots/chain_<tag>_NN_<level>.png`.
Use a private port (`5300+`); leave the maintainer server (`5282`) untouched.

## Real transition mechanism (FACT)

Verified across all 24 `.ldb` files (`MP2_Levels_{A,B,C}.ras`) and `MP2_Init.ras/messagebatches.txt`:

1. Every campaign `.ldb` (`03_First_Hospital` .. `21_The_Manor`) ends by sending
   `MaxPayne_GameMode->GM_SendMessageBatch(<level>_end);`.
2. Each `*_end` section in `MP2_Init.ras/messagebatches.txt` runs the game's own script sequence:
   - **17 transitions** pick up end graphic novel pages, call `x_modeswitch->s_modeswitch(graphicnovel);`, and queue
     `maxpayne_gamemode->gm_init(<next>);`.
   - **6 transitions** (`Maxs_Apartment_end`, `Upper_East_Side_end`, `Condemned_Building_B_end`,
     `Construction_Site_end`, `Construction_Site_B_end`, `Crackhouse_end`) call `maxpayne_gamemode->gm_init(<next>);`
     directly with no end graphic novel.
   - `Maxs_Apartment_B_branch_end` also targets `08_First_Address_Unknown`.
   - `[Manor_B_end]` has its `graphicnovel` line commented out (0 active lines).
3. When `MP_GameMode` becomes active (immediately, or once the end graphic novel exits), `0x4688b0`
   (`MP_GameMode::handlePendingLoad`) sees `[MP_GameMode + 0xe8] == 1` (`0x4688cf`) and loads the level named in
   `std::string` at `[MP_GameMode + 0x128]` (`0x468952`).
4. `21_The_Manor_B.ldb` (`0x32a50..0x32e50`) ends via `::end_combat::end_message_machine`:
   `start_end_sequence` (`MPHM_FadeToColor`, `FSM_StartTimer(end_timer1)`) -> `end_timer1`
   (`GM_SendEndOfGameMessages()`, `FSM_StartTimer(end_timer2)`) -> `end_timer2`
   (`MPS_PlayVideo("movies\credits.bik", 0)`, `GM_SetStoryEventOccured(exitlastlevel, true)`, `S_ModeSwitch(menu)`).

## New York Minute and Dead Man Walking (FACT, 2026-12-09)

The game level (`X_DifficultyLevelContainer::GameLevel`, `1 normal / 2 nightmare / 3 hell / 4 timedmode`) is set by a
script row and then decides how a level is initialized. The original never starts a timedmode chapter with `gm_init`:

| menu (MP2_Data.ras) | rows |
|---|---|
| New Game -> normal/nightmare/hell | `gm_resetlevelitems` + `gm_setgamelevel(<level>)` + `gm_resetperformancemeasurements` + `gm_clearallstoryevents` + `gm_init(03_First_Hospital)` + `S_ModeSwitch(game)` |
| Jump to Chapter (`GCID_LEVELSELECTOR`) | `gm_setgamelevel("normal")` + `S_ModeSwitch(game)` + `GM_InitSingleLevel(<chapter>)` |
| New York Minute `[NYMItem]` chapters | `gm_setgamelevel("timedmode")` + `S_ModeSwitch(game)` + `gm_resetlevelitems` + `GM_InitSingleLevel(<chapter>)` |
| Dead Man Walking `01_Survival`..`05_Survival` | same as New York Minute, with the arena name |

`GM_InitSingleLevel` (MP_GameModeMessage setter `0x454230`: `pendingLoad = 1`, level name, `[MP_GameMode + 0x1356] = 1`)
loads the level through the same `handlePendingLoad` (`0x4688b0`) but makes the game skip its end-of-attempt path
`0x4530e0`, which runs only for `pendingLoad == 1 && [MP_GameMode + 0x1356] == 0 && GameLevel == 4`: it writes the
`Records` / `LastAttempts` profile values for the current level, clears `pendingLoad` and posts
`S_ModeSwitch("menu")`. A story `gm_init` inside timedmode therefore does **not** load the chapter; the game returns to
the menu. Our chapter jump (`web/cheats.js rnLevel`, `host/cheats.c CMD_LEVEL`) used `gm_init` for every chapter, and
then its delayed `S_ModeSwitch(game)` re-entered MP_GameMode after deinit with `[MP_GameMode + 0x10a8] = 0` (no player);
`MP_GameMode::update` (`0x46a890`) calls the FOV/zoom update unconditionally (`0x46a954 -> 0x42af20`), whose first line
reads `[[this + 0x10a8] + 4]` and stopped at `0x42af2c` (B54).

`CMD_LEVEL` now reads the game level (`[MP_GameMode + 0xba]` -> `+0x129`, `X_GameObjectsMFC 0x120faaf0`) and, in
timedmode, sends the `[NYMItem]` rows (`gm_resetlevelitems` + `gm_initsinglelevel`); the delayed mode switch is kept
for jumps started from the menu or a novel. `rnLevel(id, mode)` can name the level explicitly. Verified: the mode sweep
`tools/matrix.mjs mode` 4/4 PASS (all three story difficulties unchanged), New York Minute entered by real menu keys
(NEW GAME -> New York Minute -> Part I -> Chapter One) with the mode timer and control, and a chapter jump inside a
live New York Minute run (`04_Warehouse` -> `05_First_Vodka`) with no fault (`census/browser_levels.tsv` rows).

## Developer console and guest RAM oracle (FACT)

All addresses checked with capstone / pefile on `build/img/{MaxPayne2.exe,X_ModesMFC.dll,X_SharedDBMFC.dll}`.

| symbol / field | module & address | verified behaviour |
|---|---|---|
| `-developer` flag (`u8`) | `MaxPayne2.exe 0x00556853` | Set at `0x404348`; getter `0x4044e0` is read live on every `DIK_GRAVE` (`0x29`) press in `0x41ec90` (`0x41ecb4`..`0x41ecd8`). Writing `1` in guest RAM enables the console mid-session without restarting with `-developer`. |
| `-developerkeys` flag (`u8`) | `MaxPayne2.exe 0x00556859` | Getter `0x404530`. |
| `X_ConsoleMode*` | `[modeSwitch + 0x90]` (`MaxPayne2.exe 0x418caa`) | Constructed unconditionally at boot (`0x418ca5 -> 0x414c80 -> 0x4241e0`), loads `console\console.txt`. |
| `X_OverlaidModeBase::getState` / `isActive` | `X_ModesMFC.dll 0x11a0dca0` / `0x11a0dc90` | Reads `u32` at `[console + 0x98]`; `isActive` returns `state != 0`. States: `0` closed, `1` interactive open, `2` passive. |
| `pendingLoad` (`u32`) | `[MP_GameMode + 0xe8]` (`MaxPayne2.exe 0x4688cf`) | `1` new level, `2` saved game, `0` idle. |
| `pendingLevel` (`std::string`) | `[MP_GameMode + 0x128]` (`MaxPayne2.exe 0x468952`) | MSVC71 `std::string`: `+0x04` inline buf or `char*` if `cap >= 16`, `+0x14` len, `+0x18` cap. |
| `X_SharedDBLevel*` -> `levelFilename` | `[MP_GameMode + 0x160]` (`MaxPayne2.exe 0x4674ef`, IAT `0x4e5780`) -> `+0x54` (`X_SharedDBMFC.dll 0x10c109c0`) | `lea eax, [ecx + 0x54]; ret`. Authoritative loaded `.ldb` filename in live RAM. |

**Input bypass**: `web/input.js:24-26` remaps DOM `Backquote` / `IntlBackslash` -> `DIK_F3`, `Minus` -> `DIK_F4`,
`Equal` -> `DIK_F6` so Mac players get cheat keys without `fn`. Typing console commands via DOM keyboard events drops
`~`, `-`, `_`, `=` or triggers cheats. Pushing raw US-layout DIK codes directly into `M._rn_input_ring()`
(`host/input.c:13-30`) reaches `dinput8_key` + `user32_key` -> `WM_CHAR` verbatim (`build/shots/chain_full2_00_console_proof.png`).

## Measured profile (`build/logs/web_chain_full2.log`, `r_8d55de1`)

- **Runtime**: 415.6 s for all 24 levels (23 transitions). Real `.ldb` load sum: 111.81 s (min 2.18 s `06_First_Dream`,
  max 9.05 s `15_Second_Hospital`).
- **Heap (`RN_HEAPPEAK=1`)**: guest `320 -> 355 -> 387 -> 419 -> 451 MB` (flat across 16 consecutive levels
  `07_Maxs_Apartment` .. `20_Third_Dream`) `-> 483 MB` (`brk 0x1e2f6f30`, `virtual 1 MB`); wasm heap **1721 / 1920 MB**
  (199 MB headroom, no growth leak across transitions).
- **Threads & audio**: 1 `CreateThread` total (`12e094f6`, sound thread at boot); audio `silence 0`, `clipped 0`
  (last report at 211.3 s: 9,223,889 mixed / 9,222,579 played frames).

## Failures, falsified assumptions, and conditions

Recorded with their exact conditions so future changes can challenge or supersede them:

1. **`level load: done` flickers 0.20-0.28 s on graphic-novel transitions (17 of 17).**
   *Cause*: `host/d3d8.c:631-634,695-704` defines `level_loading(c)` as `activeMode == MP_GameMode && pendingLoad != 0`.
   When a `*_end` batch queues both `gm_init(next)` and `s_modeswitch(graphicnovel)`, `activeMode` stays `MP_GameMode`
   for ~0.2 s while fading out, then switches to `MP_GraphicNovelMode`; `level_loading(c)` turns false and logs a short
   `level load: done` (`0.20..0.28 s`) before the `.ldb` actually loads. `web_chain_full2.log` has 41 `level load: done`
   lines = 24 real loads (`>= 2.18 s`) + 17 short flickers (`0.20..0.28 s`), matching the 17 graphic-novel batches 1:1.
   *Alternative*: gate transition completion on guest RAM (`levelFile === expected.ldb` and `pendingLoad === 0`), not on
   `level load: done` counts. (If `host/d3d8.c` later narrows `level_loading`, re-verify.)

2. **`files: game opens *.ldb: missing as a loose file` stops after 8 lines (`host/win32.c:1010`).**
   *Failure*: `web_chain_full.log` timed out at `06_First_Dream -> 07_Maxs_Apartment` waiting for an `opens` log line
   while `07_maxs_apartment.ldb` had already loaded and reached live control (`st.levelFile === "07_maxs_apartment.ldb"`).
   *Cause*: `host/win32.c:1010` caps that message at `static int n; if (n++ < 8)` (2 probes per `.ldb` = 4 levels).
   *Alternative*: read `[MP_GameMode + 0x160] + 0x54` directly from guest RAM.

3. **Interactive console state is `1`, not `2`.**
   *Failure*: `web_chain_smoke3.log` failed on `03_First_Hospital` waiting for `conState === 2` while RAM reported
   `conState: 1`.
   *Cause*: `X_ModesMFC.dll 0x11a0dc90` (`isActive`) checks `[ecx + 0x98] != 0`; `1` is interactive open, `2` is passive.

4. **Do not push `DIK_GRAVE` while `pendingLoad != 0`.**
   `0x4688b0` blocks the guest thread for the whole `.ldb` load; extra toggle events queued into `rn_input_ring` drain
   after load completion and leave the console stuck open over gameplay. `closeConsole` polls until `pendingLoad === 0`.

5. **Finale (`21_The_Manor_B -> ending graphic novel -> credits.bik -> menu`) VERIFIED LIVE (2026-12-09).**
   *Why the earlier `WITH_CREDITS=1` timed out*: `GM_SendEndOfGameMessages()` switches into the **ending epilogue graphic
   novel** (`MP_GraphicNovelMode 0x4eea24`), and `end_timer2` stays paused until the ending graphic novel exits.
   *Verified live on `5282`* (`build/logs/manor_b_ending.log`, `0` errors): enabling `player->c_setinvulnerable(true);` and
   sending `::end_combat::end_message_machine->fsm_send(start_end_sequence);` opened the ending graphic novel (`21.9 s`,
   `build/shots/manor_b_ending_novel.png`), skipping the novel with `Escape` returned to `MP_GameMode` (`24.0 s`) and fired
   `bink: BinkOpen(movies\credits.bik, 00004000) -> movies/credits.bkm, 6780 frames 640x480 at 30/1 fps, sound on` (`24.3 s`,
   `build/shots/manor_b_credits.png`, `0` late frames skipped, `164,736` sound samples played), and pressing `Escape` exited
   cleanly back to the Main Menu (`0x4e9c34`, `29.7 s`, `build/shots/manor_b_menu.png`).

6. **RE & inspection ergonomics from this session.**
   - REA `open_binary` fails under `provider_id: "auto"` when both `ghidra` and `hopper` are available: pass
     `provider_id: "ghidra"` explicitly. For quick export/offset checks on `build/img/*.dll`, `pefile` + `capstone`
     runs in < 1 s and avoids `file_offset_unmapped` on non-function data xrefs.
   - `tools/ras2.py` `read()` returns a 5-tuple `(f, seed, ver, files, dt)` with entry keys
     `offset`, `stored`, `size`, `seed`, `method` (decode method 1 via `ras2.lzss(stored, e['size'])`).
   - Python `PIL` is not installed here; visual audit contact sheets (<= 1000 px wide) can be rendered with Playwright
     on `Chrome for Testing (`CHROME_PATH`, else Playwright's own)` over an inline HTML grid.

## Strategies that worked

- **Smoke 3 levels before a 7-minute full sweep**: `count=3` (~83 s) caught the `conState === 1` bug in 44 s;
  `START_IDX` isolates any single transition without re-running earlier chapters.
- **Guest RAM as primary state oracle**: polling `levelFile`, `pendingLoad`, `conState`, `camPath`/`camState`, and
  `skipping` removed every timer guess and log-cap dependency.
- **MD5 uniqueness + 4x3 contact sheets for multi-level visual audits**: verifying 24 distinct PNG hashes plus two
  1000 px contact sheets audits all 24 frames accurately at ~2 image reads instead of 24.
