# Web: Max Payne 2 in Chrome through WebGPU (lane WEB, 2026-12-08)

The same lifted C (build/gen) and host/ as the native build, under emcc 7.0.1, in a browser tab drawing the main menu
with WebGPU. Shot: `build/shots/web_menu.png` (1000 px; native reference `build/shots/r6_1000.png`).

## Reproduce

```sh
python3 tools/recomp/build.py web                     # auto jobs (min(cores-1, free RAM/512MB), RN_JOBS overrides); ~290 s cold, ~1 s no-op/touch
python3 web/serve.py game/mp2 5281 &                  # 127.0.0.1 only: COOP/COEP, Range, /game /img /out /save
node web/check.mjs http://127.0.0.1:5281/ 240 menu    # headless Chrome headless; build/logs/web_console.log, build/shots/web_menu.png
```

`build.py web` never relifts: build/gen has one writer (the native lift). It warns when build/gen/lift.stamp is stale.
Open http://127.0.0.1:5281/ in a browser for the same page; `?env=RN_X=1,RN_Y=2` adds engine env, `?pool=N` the
worker pool.

## What the web target is

| part | what | from |
|---|---|---|
| `tools/recomp/build.py` `compile_web` | gen chunks `-O2`, host `-O3 -ffp-contract=off -D_GNU_SOURCE`, link `-O1` (`RN_WEBLINK`), `ERROR_ON_UNDEFINED_SYMBOLS=1`, PROXY_TO_PTHREAD, MODULARIZE `MaxPayne2`; content-addressed v2 stamps + link-skip (hashes compiler, flags, headers, source, `.o`, `.js`, `.wasm`; zero mtime trust, see `docs/tooling.md`) | MP1 compile_web |
| `RN_WEB_PROBES` | default `4d34f0,12c32f6f,403f70,4028a0`: the `rn_probe` line lift.py emits under RN_LIFT_PROBES, put into private copies of the 3 chunks that hold them (`build/wobj/probe/`) | build/run.sh landmarks |
| `web/index.html` | 5-rung shared `WebAssembly.Memory` ladder with automatic allocation step-down + 2-strike Jetsam crash-ratchet (`full 1920` desktop -> `medium 1024` tablet -> `low 640` -> `compact 512` phone -> `ultralite 448`), zero-waterfall parallel boot (overlaps `WebAssembly.instantiate` with OPFS gzip snapshot inflate and skips `/img/*` on restore), device auto-detect (`?device=phone\|tablet\|desktop`, `?profile=`, `?mem=`, `?gl=webgl2`), `arguments ['/game']`, startGpu, startInput, startMenuPad, startTouch | MP1 index.html boot core |
| `web/gpu.js`, `web/webgpu_gl.js`, `web/input.js`, `web/touch.js`, `web/coi-serviceworker.js`, `web/manifest.json` | MP1 web runtime + `ring[8+1024]` mode word (`host/input.c:input_mouse_frame`) driving 1:1 desktop menu pointer (`B26`), `startMenuPad` and `web/touch.js`, plus static-host COOP/COEP rescue & fullscreen PWA manifest | maxpayne-re web |
| `web/serve.py` | minimal MP1 tools/serve.py: listings, Range, `/packs.tsv` & `/packs/<id>/<k>.br` (`Content-Encoding: br`, immutable), save PUT/DELETE into build/web_save | MP1 tools/serve.py |
| `web/check.mjs` | Playwright (MP1's node_modules) on `Chrome for Testing (`CHROME_PATH`, else Playwright's own)`, ends at Present 100+ and frame call 100 | MP1 tools/webgate.mjs |

## Game files come from the server (maintainer 2026-12-09)

The page plays the game the server holds (`web/serve.py game/mp2`, or the R2 package from `tools/build_public.py`):
no folder picking. The own-folder picker (d75cb8e: OPFS copy, `web/versions.json` check, `web/pick.mjs`) was rejected by
the maintainer and removed; `git show d75cb8e` has it. Saves stay in this browser's OPFS `save/` (`web/saves.js`).

## Quick Context Map: URL params, env knobs & player shortcuts (`r_67986fa`)

| Knob / Shortcut | Effect | Owner |
|---|---|---|
| `?screen=1280x720\|1920x1080\|2560x1080` | Hor+ widescreen (`RN_WS=0` disables; menus/HUD/novels stay 4:3) | `web/index.html`, `host/widescreen.c`, `tools/recomp/patches.py` |
| `?cheats=god,ammo,weapons,noclip,fps,coder,btinf` | Persistent cheats auto-reapplied on every `rn_level_loads` | `web/index.html`, `host/cheats.c`, `host/d3d8.c` |
| `F10` / top-right `MP2` badge / `?debug=1` | Noir Deck: 29 chapters (in-place `rnLevel()` + Boot), cheats, aspect, mouse scale, console | `web/cheats.js`, `host/cheats.c` |
| `~` (`Backquote` / `IntlBackslash`) | Native Remedy `-developer` console (cycles full `>_` -> log-only -> off) | `host/win32.c`, `web/input.js` |
| `F3` / `F4` / `F6` (in gameplay) | Quick-toggle God / All Weapons / Noclip | `host/cheats.c` |
| `?mouse=<f>` / slider (`localStorage['mp2.mouse']`) | Locked mouse sensitivity scale (default `0.4`, 1000 Hz `pointerrawupdate` + spike guard) | `web/input.js` |
| `?device=phone\|tablet\|desktop`, `?profile=full\|medium\|low\|compact\|ultralite`, `?gl=webgl2` | Memory/perf ladder (`1920 -> 1024 -> 640 -> 512 -> 448 MB`) & WebGL 2 fallback | `web/index.html`, `web/webgpu_gl.js` |
| `RN_CUBEMAPS=0`, `RN_MIRRORS=0`, `RN_TEX32=0`, `RN_DRVFAST=0` | Opt-out switches (desktop defaults `1`; `RN_LOWMEM=1` phones default `0` for visuals) | `host/win32.c`, `host/fast_driver.c` |
| `window.__mpInput`, `window.rnCheat`, `window.rnLevel`, `window.rnScript`, `window.__pad` | Live runtime hooks for controls, cheats, chapter jump, gamepad stats | `web/input.js`, `web/cheats.js`, `web/gamepad.js` |

## Phone light mode: verified invariants & open unknowns (`r_293fbbc`)

- **Check dormant host/web knobs before writing C:** MP2 inherited MP1's `RN_COMPACT=1`, `RN_LOWMEM=1`, `RN_MAXTEX`,
  `RN_TEXDETAIL`, `RN_FILECACHE_MB`, `RN_QUALITY`, `RN_AUTOAIM`, and `MP_DEVICE !== 'desktop'` (`30 fps` pacing,
  `maxAnisotropy <= 8`). Enabling 512 MB phone mode required zero C edits (`web/` only).
- **Why 512 MB WASM fits:** `RN_COMPACT=1` (`host/win32.c:2134-2147`) places the guest heap in the unused `250.5 MB` gap
  `0x00570000..0x10000000` between `MaxPayne2.exe` and the first rebased DLL. With `RN_GUEST_MB=352`, even the peak level
  `21_The_Manor` runs inside `512 MB` WASM (`wasm heap 378 MB`, `30.0 fps`, `0` errors on headless `headless Chrome` mobile
  emulation, `844x390` `hasTouch: true`).
- **Unified host mode word (`bf59b35`):** `host/input.c:input_mouse_frame` publishes the active mode in `ring[8+1024]`
  and writes `ring[6]/[7]` into the menu cursor sprite (`0x11c05f00`), replacing the earlier JS RAM fallback. Both
  desktop `inMenu()` and phone `startMenuPad` / `web/touch.js` read `Atomics.load(H(), base + 8 + RING)`.
- **Streaming gzip OPFS snapshots & 448 MB `ultralite` floor (2026-12-09):** `host/snap.c` Format v2 + `web/saves.js`
  streaming gzip worker (100% `createSyncAccessHandle()`, zero `createWritable()`, zero MEMFS `/snap.bin`, `-1.00 MiB`
  `snap.o` BSS) broke the 32 MB MEMFS truncation ceiling and re-enabled `<0.5 s` reload on `512 MB` (`0.45 s`) and
  `448 MB` `ultralite` (`0.46 s`), with zero `/img/*` fetch on restore (`host/main.c`) and single-call bulk guest run blit
  (`16 ms` for `55.8 MB`). `host/win32.c:96` `heap_peak` clamp fix restored real `RN_HEAPPEAK=1` reporting under `RN_COMPACT=1`
  (`32 -> 64 -> 96 -> 128 MB`, `wasm heap 459 -> 474 MB` across `03_First_Hospital -> 04_Warehouse -> 05_First_Vodka`).
- **Safari / WebKit compatibility (`tools/safari_check.mjs`, 2026-12-09):** verified 6/6 on Playwright `webkit-2388`
  (`Safari/605.1.15`, Apple Metal WebGPU + WebGL2 + AudioWorklet `44.1 kHz` 0 silence/resyncs): `desktop_snap` (`0.76 s`),
  `phone512_snap` (`0.68 s`), `ultralite448_snap` (`0.88 s`), `phone512_webgl2` (`01_Survival`, 0 errors),
  `ultralite448_hospital` (`03_First_Hospital`, 0 errors), and `private_opfs` (`1.45 s`, graceful Private Mode fallback).
  Fixes landed: `web/gpu.js` `needRepeatPresent` `lastQ` idle re-present, `web/input.js` `lockPointer(true)` fallback +
  `metaKey` guard, `web/index.html` `coi-serviceworker` `ready` wait + `.mp-notice` CSS + 2-strike Jetsam crash-ratchet.
- **WebKit/Safari `21_The_Manor` JSC 512 KB worker stack limit — CLOSED (`r_67986fa`, 2026-12-09):** Root cause was
  direct self-recursion in `f_4aca40` (`MaxPayne2.exe 0x004aca40`, graph DFS reaching depth `337` on `21_The_Manor`;
  JSC ARM64 Wasm frames blew the 512 KB worker stack at depth `293`). `tools/recomp/build.py:web_iter_self_sources()`
  flattens all 45 heavy (`>=350`-line) self-recursive lifted functions across 33 chunks into O(1) iterative `goto` loops
  using guest `esp`. Verified LIVE on `5282` (`r_67986fa`): `tools/safari_check.mjs` **6/6 PASS** (`0.32-0.35 s` snapshot
  reloads, 0 silence/resyncs) plus `21_The_Manor` **2/2 PASS** on Playwright `webkit-2388` (`512 MB`: `13.56 s`, 0 errors;
  `448 MB ultralite`: `14.68 s`, 0 errors).
- **UNKNOWN (challengeable):** physical iOS Safari / Android hardware behavior, macOS Safari 26.3 via `safaridriver`
  (blocked on macOS `Allow remote automation` user toggle), and the full 24-level single-session chain under `?device=phone`.

## Phone verification (2026-12-09, web/phone.mjs)

`node web/phone.mjs <url> "<steps>" <tag>` runs the build as a phone: Playwright `isMobile + hasTouch` with an iPhone
(844x390) or Pixel 7 (915x412) landscape viewport, dsf 3/2.625, phone UA, and every touch as a trusted
`Input.dispatchTouchEvent`; `BROWSER=webkit` drives the same page with dispatched pointer events (no CDP there).
Steps (`wait`, `waitctrl`, `ctrl`, `tap/hold/stick/look/tapxy`, `sticklook`, `stickfire`, `texkb/mem/frames`, `dismiss`)
and the guest state (mode, level, player x/y/hp/weapon/ammo/bullet time, facing) come from `rn_telem.guest_mem`
(tools/ghost/ghost.mjs map); logs `build/logs/phone_<tag>.log`, shots `build/shots/phone_<tag>_NN_*.png`.

Verified on 2026-12-09 (laptop, `r_d70aacf`/`r_4d61879` wasm with `web/` at `bd3dd57`, Android + iPhone viewports,
WebKit WebGL 2):

| What | Evidence |
|---|---|
| light mode 512 MB compact, 30.0 fps in a level | `build/logs/air/mem_a5401.out`, `mem_b5402.out`, `suite_controls.out` (`frames 90 in 3000 ms = 30.0 fps`) |
| walk, strafe, look (facing `[-1,0,0]` -> `[0.923,0,0.385]`), fire (ammo 16 -> 13), bullet time (bt 0 -> 1), jump (y 5.975 -> 7.456), crouch, reload (0 -> 30), weapon switch (12 -> 13) | `suite_controls.out`, `suite_weapons.out`, `build/shots/air/phone_air_ctrl_0*.png` |
| two thumbs at once: stick + look (x moved, facing turned), stick + fire (x 12.32 -> 9.99 while holding FIRE) | `suite_controls.out` states `sticklook`, `stickfire` |
| menus by tap: New Game -> Select Game Mode, pause -> Options (in-game), graphic novel page taps | `phone_air_lvl_02_chapters.png`, `phone_air_meny_02_after_options_tap.png`, `phone_p_novel_02..06_n*.png` |
| fullscreen by tap | `document.fullscreenElement` = HTML, root class `full` (`suite_fullscreen.out`), `phone_air_fs_01_fullscreen.png` |
| portrait prompt | `#rotate` display `flex` at 390x844 (`suite_portrait.out`), `phone_air_port_01_portrait.png` |
| quick save by touch writes OPFS saves | `suite_saveload.out`: `Max Payne 2 Savegames/savegame000/001.mp2s 1256135/1258344 B` |
| WebKit (iPhone Safari engine, `?gl=webgl2`) runs the level at 30.0 fps | `suite_webkit.out`, `build/shots/air/phone_air_wk_01_ctrl.png` (the Add-to-Home-Screen guide over a running game) |
| RAM: d70aacf lower than r_4d61879, not higher | 21_The_Manor at control, same page: texture uploads 117,939 KB vs 127,159 KB; `measureUserAgentSpecificMemory` 1054.7 vs 1054.5 MB; 30.0 fps both |

Two defects found on the phone and their state:

1. **Fixed (`bd3dd57`)**: a menu tap was two clicks. `web/touch.js` slammed the game's *relative* cursor into the corner,
   moved it to the tap and clicked, while `web/input.js` already wrote the touch as the menu's 640x480 cursor 1:1 and
   clicked (B26/B27). Every tap cost up to 4 game frames and the mode change aborted the second move, leaving the drawn
   arrow in the corner (`build/shots/phone_p_menutap_02_options.png`). Now the menu has one click path (`web/input.js`),
   a finger held on a menu drags the cursor (options sliders), and the graphic novel keeps its page keys
   (`build/shots/phone_p_menutap2_02_options.png`: cursor under the finger, page opens).
2. **Update 2026-12-09, desktop r_799e16e (Air, player.mjs):** menu Save, page reload, then Load lists the saves and loads the manual one at its saved position (census/browser_levels.tsv rows from a032d06, `build/shots/c/player_c1_31_loadlist.png`, `_32_menuloaded.png`). The phone/touch case below is not retested.
   **Was open**: the game's **Load** menu item is enabled (same text brightness as Options) but does nothing on every build,
   device and engine tried, the owner's 5282 `r_d70aacf` included: the page object does not change and no save list
   appears (`build/logs/player_mp5.log`, `build/logs/player_rel5282_01_rel_clicked_load.png`). Save is dim (disabled) in
   the same menus. Quick save (F5, the tray) does write saves, so save works and load is what is missing; this is the
   save/load lane, not phone input.
