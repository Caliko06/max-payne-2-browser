# Max Payne 2 v1.01, in the browser
`MaxPayne2.exe` and its 26 DLLs are statically recompiled x86 -> C -> WebAssembly (tools/recomp); `host/` and `web/` stand in for Windows/DirectX 8/DirectInput.
Files and comments in simple English.

## Goal
A person opens a link and plays Max Payne 2 (PC v1.01) complete, filling the screen, with the game files served
from a static host (R2 or any server that answers Range requests). Chrome and Safari, desktop and phone, in English:
menus, all three parts, enemies and AI, weapons, bullet time, physics, comics and cutscenes, sound, music and voices,
save and load (also after a reload). Desktop 50 fps; a phone plays a light version (30 fps, low memory).
The demo, Xbox and PS2 builds are second sources, never the base. Out of scope: Firefox, LAN play, mods.
Truth = the original binaries and game data. Native (`build/maxpayne2`) is the bench and the oracle for the web build;
Unicorn is the oracle for lifted code. The Max Payne 1 port (maxpayne-re) is the proven machinery: reuse it before writing new.

## How we work
- Product first: a stretch ends in something a person can play on the local release page (5282, `tools/ship.sh`).
  God mode, `RN_JUMP` or `web/play.mjs` prove a level loads and reaches control, not that it can be played through.
- Level truth is `census/browser_levels.tsv` (level, machine, build, what was done, errors). A claim about a level cites a row.
- Runs are not deterministic: compare by events over several runs. 21_The_Manor_B's "regression" was falsified by 7 runs.
- RE serves the fix in hand and lands with it in `docs/<subsystem>.md` or `census/`. Blockers: `census/blockers.tsv`
  (FACT vs INFERENCE per row). No naming or coverage passes for their own sake.
- A change to game code or data is one entry in `tools/recomp/patches.py` with its why (`tools/rules_check.py` enforces it
  as a pre-commit hook).
  A native stand-in for lifted code (`host/fast_*.c`) must be bit-exact: `tools/eq/run.sh` and `RN_FASTCHK=1`
  (`census/fastchk.tsv`), under Direct3D's 24-bit x87 precision.
- Every value from the original carries its address (`/* 0xADDR */`); host code standing in for it: `/* BRIDGE: what, addr */`.
  Debug output behind `RN_*`; default runs print only errors. Bound every run (`RN_SECS`) and per-frame loop.

## Which check can fail
Run the first row the change can break, once.
| Change | Check |
|---|---|
| docs, tsv, comments, logging, web text/CSS | none |
| lifted code vs the original (lift.py, rt.h, patches.py) | `tools/recomp/difftest.py` on the affected functions before any game run; whole set: `difftest_full.py` |
| `host/fast_*.c` stand-ins | `tools/eq/run.sh` + one level with `RN_FASTCHK=1` |
| host/ or web/ a player touches | `tools/ship.sh` (smoke play + reload snapshot; a failure swaps nothing) |
| boot snapshot (host/snap.c, web/index.html) | `node tools/snap/reload.mjs` |
| frame pacing / perf | `tools/fight.sh` on a quiet machine; frame times, never one fps number |
| only Safari can break it | Safari once, at the end of the stretch |

## Commands
- Setup and first build: see README.md.
- Orient (1 call): `git status -sb; git worktree list; readlink build/release/current; lsof -iTCP:5282 -sTCP:LISTEN`
- Native: `python3 tools/recomp/build.py` (relifts only when lift inputs change; `RN_RELIFT=1` forces; incremental host `.o`), `build/run.sh <name>`.
- Web: `python3 tools/recomp/build.py web` (auto-tuned `JOBS`, `<0.5 s` no-op, `lift-web` runs lift+web in one pass); `RN_WEBOUT=build/web_<name>`
  gives an agent its own output on a shared checkout. Serve: `python3 web/serve.py game/mp2 <port>`.
- Browser tools use Playwright from `npm install`; `CHROME_PATH=<binary>` picks a Chrome, else Playwright's own. Headless and muted.
- Sweep levels in parallel (each its own browser, K at a time, profile deleted per job, refuses under 4 GB free):
  `node tools/matrix.mjs http://127.0.0.1:<port> ff|mode|load <K> [level[@difficulty] ...]` -> build/matrix/<kind>.tsv/.html.
  ff PASS = the guest's own level is the next chapter (a second `level load: done` can be the end novel, not a load).
- Gates that can fail: `web/gate.mjs` is the one list of fail lines (STOP, Aborted, RuntimeError, JS/page error, failed save,
  refused pipeline; play/player/phone/reload/matrix/ship use it, `node web/gate.mjs <log>` exits 1 on any). `python3 tools/recomp/build.py web-check [dir]`
  (run in the tree that built it) exits 1 unless `dir`'s wasm is the link of objects built from these sources and census/fn; ship.sh runs it on every release.
- Logic checks faster than real time, no browser: `RN_VCLOCK=1 RN_NODRAW=1 RN_SECS=45 RN_JUMP='@menu|maxpayne_gamemode->gm_init(<level>);|@w:500|x_modeswitch->s_modeswitch(game);' build/maxpayne2 game/mp2`
  (boot->level 36.1 -> 12.4 s, ~6.7x game time per wall second; not deterministic, not for pacing or audio; docs/tooling.md).
- Play a level headless: `node web/play.mjs "http://127.0.0.1:<port>/?level=03_First_Hospital" [secs] [tag]`.
- Native level sweep: `tools/sweep2_all.sh` (docs/sweep.md, one run at a time).
- Which build a copy is: `python3 tools/identify_version.py <folder>`.
- Publish a static build: `tools/build_public.py --cdn`, then `tools/upload_r2.py` (docs/hosting.md).

## Map
| Need | Where |
|---|---|
| Target, addresses, critical chain | docs/target.md, docs/versions.md, census/images.json |
| Boot, chain, exceptions, GPU, movies, data, snapshot, sweep, web, hosting | docs/<name>.md |
| Lifter, image set, EH targets, RTTI | tools/recomp/{lift,images2,frontend,eh2,rtti}.py |
| Build cache, difftest, ship | docs/tooling.md |
| Levels | census/browser_levels.tsv, census/chain.tsv, census/levels/, tools/chain.mjs, web/levels.html |

## Traps that cost time before
- Editing `host/rt.h` recompiles every lifted object, and any `host/*.h` every host object (content-addressed v2 stamps, zero mtime trust):
  put helpers in a .c.
- `tools/ship.sh` runs one at a time (a lock): two concurrent ships shared `build/release/src` and a port.
- A level is up at `level load: done`, not on a timer (play.mjs); on real transitions with an end graphic novel it
  flickers 0.2-0.3 s (`host/d3d8.c:702`), so check guest RAM `[MP_GameMode+0x160]+0x54` with `pendingLoad == 0` (`docs/chain.md`).
- The server dying mid-run looks like a game failure: rerun before believing it.
- A stale root `build/web` (boot STOP `gpu.h is ABI 3, this file 4`) cost two agents a run: `web/serve.py` serves the newer of
  `build/web` and `build/release/current/build/web` and prints which (`engine ...`); `RN_WEBOUT` still picks your own.
- Commit ids quoted in docs and census point into the development history before the public snapshot.

## Hard limits
- `game/`, `ref/`, `build/` and saves stay out of git (`tools/rules_check.py`). No game bytes, home paths, hosts or keys in tracked files.
- Stage your own paths by name when several agents share one checkout.
