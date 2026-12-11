# Tooling, build cache, difftest & agentic workflow (2026-12-09)

Evidence-backed engineering state for `tools/recomp/{build,difftest_full}.py`, `tools/ship.sh`, and multi-agent
verification. Every rejected approach carries its measured falsifier so future agents can challenge it when conditions
change rather than inheriting dogma.

## 1. Web build & lift (`tools/recomp/build.py`, `fdaab19`)

- **Lift determinism (FACT):** lifting `x_messagemfc.dll` (`n=881`) twice at `jobs=4` and once at `jobs=9` produced
  identical SHA-256 (`76189d35ead3afa7`); `maxpayne2.exe` (`n=11,242`) matched byte-for-byte between `jobs=4` and
  `jobs=9` (`b14f30629fc16941`). Downstream output-hash caching is safe as long as this invariant holds.
- **Auto-tuned `JOBS` (`default_jobs()`):** `min(cores - 1, free_ram / 512 MB)` with floor `4`; `RN_JOBS` always wins.
  Note that `JOBS` drives both `run_jobs()` (emcc/clang) and `mp.Pool(JOBS)` in `lift_image()`. Measured on 16 GB M4:
  - Cold `emcc -O2` (16 chunks): `jobs=4` `11.9 s` (`0.79 GB`) -> `jobs=9` `8.4 s` (`1.70 GB`, `1.42x`; `1.6x` on 60 chunks).
  - Largest lift (`maxpayne2.exe`, `11,242` funcs): `jobs=4` `2.66 s` (`1.75 GB`) -> `jobs=9` `2.08 s` (`1.99 GB`, `+0.24 GB`).
  - Under live memory pressure (2 Chrome instances), `default_jobs()` throttled dynamically to `7`.
- **Content-addressed v2 stamps + link-skip (`compile_web`):** keys hash length-prefixed compiler identity
  (`realpath(which("emcc"))`, binary hash, `emcc --version`), cflags, headers (`rt.h`+`funcs.h` for gen; `host/*.h`+`funcs.h`
  for host), source bytes, and actual output `.o` SHA-256; linkstamp verifies link argv, every `.o` hash, and both
  `maxpayne2.js` + `maxpayne2.wasm` hashes. Zero mtime trust (`0/6` adversarial attacks: pre-hash mtime adoption, tampered
  `.o`, compiler version change, missing linkstamp + changed `RN_WEBLINK`, tampered `.wasm`, mtime-preserved header edit).
  Full-tree SHA-256 floor on M4: `370` gen `.c` (`353.9 MB`) `406 ms`, `390` `.o` (`181.2 MB`) `500 ms`, `emcc --version`
  `107 ms` -> ~`1 s` no-op/touch vs `514 s` mtime rebuild. Verified live in `tools/ship.sh` (`r_bf59b35`): editing
  `host/host.h` + 2 host `.c` files compiled only `20` host objects + linked `151 MB` wasm in **`4.1 s`** (`50.5 s` total
  end-to-end ship including smoke + snapshot reload).
- **Content-addressed transform cache + parallel SHA-256 + parallel ship smoke (2026-12-10):**
  - `_web_transform_sources()` caches `web_probe_sources` + `web_iter_self_sources` + `replaced_sources` in `build/wobj/xform.json`
    keyed by `lift_stamp`, probes, replaced set, transform source code, and SHA-256 of every derived `.c` output (eliminating the
    `1.19 s` regex scan over `354 MB` of `build/gen/*.c` on unchanged lifts). Combined with threaded `_sha256_file` and single-process
    `build.py lift-web`, `build.py web` no-op dropped **`2.22 s -> 0.28 s` (`-87.4%`)** and `web-check` dropped **`1.69 s -> 0.27 s` (`-84.0%`)**
    (tamper tests on `.o` and `.js` still exit `1`).
  - `run_jobs()` uses `ThreadPoolExecutor` (removes FIFO head-of-line blocking) and `compile_native()` compiles `HOST` to
    incremental `.o` files instead of recompiling all 22 host files on every native link.
  - `tools/ship.sh` runs `build.py lift-web` (1 Python process), uses APFS `cp -cR` for `build/img` and `build/web`, and runs
    all 3 read-only smoke checks (`web/play.mjs`, `tools/snap/reload.mjs`, `web/phone.mjs`) concurrently against `ThreadingMixIn`
    `serve.py` with isolated profiles: 3-browser smoke dropped **`60.95 s -> 36.55 s` (`-40.0%`)**, all 3 gates `0` errors.
  - `tools/eq/run.sh` scans `build/gen/*.c` once and compiles all 3 `.o` files in parallel: **`1.29 s -> 0.63 s` (`-51.2%`)**.
- **Level packs (`tools/level_pack.py`, `2a64938`):** builds 4 MB Brotli segments served by `web/serve.py` (`/packs.tsv`,
  `/packs/<id>/<k>.br`) and auto-triggered by `host/win32.c:1010` on every `.ldb` open. Keys in `packs.tsv` must use the
  actual `.ldb` stem (survival sections differ from `.ldb` names, e.g. `01_Survival` -> `01_survival_manor_frontyard`);
  `level_pack.py` detects the stem automatically from `files: game opens <stem>.ldb`. Pack missing levels with
  `python3 tools/level_pack.py record build/packs hd missing --jobs 2`.
- **Rejected build-cache designs (challenge if assumptions change):**
  - *mtime adoption fallbacks:* silently bless stale `.o`/`.wasm` when source mtime is backdated or link flags change.
  - *Per-function build cache:* `69,355` keys x verify cost exceeds the ~`0.8 s` chunk lift payoff (Build Systems a la
    Carte ICFP'18; ccache/ThinLTO cache at invocation granularity). Revisit only if p95 single-chunk lift exceeds `2 s`.
  - *Custom Python cross-worktree CAS (`swarm_cas.py`):* failed `3/3` key/integrity attacks (untracked headers, literal flag
    strings, unverified blob read). If cross-worktree C object caching becomes a real bottleneck, install and use `ccache`
    instead of maintaining a custom preprocessor/dependency tracker.

## 2. Differential testing (`tools/recomp/difftest_full.py`, `fdaab19`)

- **Parallelism already exists:** `difftest_full.py run --shards 32 --jobs N` forks COW workers with a crash/hang watchdog.
  The `8040.76 s` in `census/difftest_full/result.json` is `total_worker_cpu_secs`, not serial wall clock.
- **`stub.c` dispatch symbols (`fdaab19`):** lifted chunks call `rn_call_fast` (`host/rt.h`), requiring `rn_call_cache`,
  `rn_call_dbg`, and `rn_call_slow` in `stub.c` (routing to `difftest_rt.c`'s binary-search `rn_call`).
- **`RN_WARM_UC=1` (`~1.84-2.01x`):** reuses one Unicorn instance across cases, resetting GPRs, segments, EFLAGS, x87, and
  `MXCSR` (`0x1F80`), and discarding the instance on `only_hook`, dirty image restore, `left[0]`, `jump`, or timeout.
  Verified `0` diffs across 32 `ret`-bearing functions x 8 cases (cold vs warm forward vs warm reverse).
  **Load-bearing invariant:** warm reuse is sound only because Unicorn flushes translation blocks at the end of every
  `uc_emu_start` (issue `#1043`); inside one `emu_start`, chained TBs ignore both `memmove` and `uc_mem_write` patches.
  Never remove or bypass that flush.
- **Oracle limitation:** Unicorn and QEMU share TCG lineage (Examiner ASPLOS'22: `8.0%` Unicorn / `6.2%` QEMU divergence
  from real silicon on ARM). Treat `difftest_full` as a necessary filter against lifter regressions, not absolute x86 proof.
- **Rejected difftest designs (with measured falsifiers):**
  - *`RN_SITES=capstone` linear PE sweep:* matched `rdtsc` (`79/79`), but missed `81%` of `wide_ret` (`11/58` overlap,
    `47` missed, `24` false) and `63%` of `inexact` (`76/205` overlap, `129` missed) while falsely marking `566` exact
    `fldz`/`fld1` instructions as `inexact`, which silently masks real lifter bugs as `reference_inexact`. Only viable with
    CFG-following disassembly and exact constants (`fldz`, `fld1`) excluded.
  - *`RN_VEC_CACHE` per-case memory-hash cache:* slower than `RN_WARM_UC=1` alone (`0.487 s` warm / `0.761 s` cold vs
    `0.333 s` warm on 24x4) because hashing regions costs more than emulating fast functions.
  - *Static call-graph incremental difftest:* per-function C-text digest is fast (`3 us` vs `32 ms` emulate), but a static
    census of `build/gen/*_NNN.c` (`70,049` functions) found `59.6%` (`41,736`) direct `f_<hex>(c)` callers and **`41.8%`
    (`29,284`) indirect `rn_call`/`rn_call_fast` callers**. A static call graph misses indirect vtable callees, omits
    `rt.h`/`difftest_rt.c`/`difftest_full.py`/`table.c`, and ignores the `742 MB difftest_full.so` relink cost. Better
    representation if incremental full-corpus reruns are ever needed: record the **dynamic callee set** actually hit per
    function inside `difftest_rt.c` during deterministic runs.

## 3. Ship & sweep traps (`tools/ship.sh`, `tools/sweep2_all.sh`)

Verified failure modes from an attempted parallel-ship rewrite (`swarm/100x`, rejected):

- **Keep `build/release/src` persistent:** cloning `$R/src` into ephemeral `$R/src_$$` and deleting on exit leaves `$R/src`
  frozen at its initial state, regressing every subsequent ship after a `host/` or lift edit to a full rebuild/relift.
- **Never prune sibling releases mid-smoke:** `rm -rf $R/r_*` under a swap-only lock deletes another concurrent ship's
  `$R/r_*` directory while its smoke `serve.py` is reading from it.
- **`SNAP_PROFILE` reuse is dead in `ship.sh`:** OPFS is scoped per origin (incompatible with ephemeral ports), and every
  new release changes the wasm ETag in `key.json`. Even same-port/same-release reuse failed live (`profile-reuse: 61.5 s
  rc=1` on `r_293fbbc`).
- **Sweep concurrency:** `tools/sweep2.sh` triggers `RN_JUMP` on a hardcoded wall-clock `@t:16`; parallelizing
  `tools/sweep2_all.sh` risks boot taking `> 16 s` under CPU contention and missing the jump.

## 4. Agentic workflow: high-leverage habits verified in this repo

1. **Check active worktrees and dormant engine flags first:** run `git worktree list` before picking a lane (avoids
   colliding with active `t3/*` branches), and grep `host/` + `web/` for inherited MP1 env flags (`RN_COMPACT`, `RN_MAXTEX`,
   `RN_FASTCHK`, etc.) before writing new C.
2. **Pair builder work with an adversarial pass, never trust happy-path benches alone:** builder benchmarks missed `4/5`
   stamp attacks, `3/3` CAS attacks, `566` false-positive `inexact` sites, and a line-52 `set -u` crash (`$R/build_$SHA_$$.log`
   expands undefined `$SHA_` in zsh, which `zsh -n` does not catch).
3. **Test real coverage, not failing/trivial slices:** a difftest probe where `7/8` sampled functions hit immediate `mem`
   faults does not validate warm reuse; sample `ret`-bearing functions across modules and compare cold vs warm forward vs
   warm reverse (`B4` order-dependence check).
4. **Python verification harness traps on macOS:**
   - `mp.Pool` defaults to `spawn`: scripts calling `build.lift_image()` must guard entry with `if __name__ == "__main__":`
     and use lowercase keys from `census/images.json` (`x_messagemfc.dll`, not `X_MessageMFC.dll`); an exception inside
     `Pool(initializer=...)` spins in an infinite worker-respawn deadlock.
   - Reassigning `os.environ = dict(...)` does not update C `environ` for `subprocess.run(..., env=None)`; mutate
     `os.environ[k] = v` (restoring in `finally`) or pass `env=` explicitly.
   - `tools/rules_check.py` inspects only staged diffs (`git diff --cached`). When auditing another branch or worktree,
     grep its full `git diff <merge-base>..HEAD` for private paths or names instead of trusting `rules_check.py` on a clean tree.
5. **Reconcile live vs HEAD before and after changes:** verify `readlink -f build/release/current` and `curl -sI http://127.0.0.1:5282/`,
   and leave pre-existing uncommitted files of concurrent sessions untouched by staging only named paths (`git add -- <paths>`).

## 5. 2026-12-09 RSI: Disproven Assumptions, Transferable Breakthroughs & Open Frontier

### Disproven assumptions (EMPIRICAL — never repeat)
- **"MP1 code/keys/structs transfer verbatim to MP2" (DISPROVEN twice):**
  1. `B43`: MP1 registry key `"Texture Color Depth"` (spaces) is `"TextureColorDepth"` in MP2 (`0x4e7374`, no spaces), and `-nodialog` leaves `byte [0x556987] == 0`, silently forcing 16-bit textures (`0x4075b1`).
  2. `B44`: `G_Image::copyWithScale` (`0x102038b0`) is 3-channel RGB in MP1 (`0xff000000` alpha) but **4-channel RGBA** in MP2 with scratch globals moved to `0x1021b748..0x1021b77b`. Always disassemble the MP2 target bytes first.
- **"Compiler flags (`-Os`/`-Oz`) fix WebKit JSC worker stack overflows" (DISPROVEN):** on `f_4aca40`, `-O2` = `5,319` insns / `31` locals, `-Os` = `5,300` / `31`, `-Oz` = `5,167` / `27`, `-O1` = `7,881` / `42` — all blow JSC's 512 KB native worker stack at depth `~293` (true peak on `21_The_Manor` is `337`).
- **"Zero log errors / passing smoke = visual & input correctness" (DISPROVEN twice):**
  1. `RN_MAXTEX=256` in `ultralite` had 0 log errors but zoomed `640x480` menu backdrop tiles 2x (`512px` tiles); caught only by inspecting the PNG.
  2. `web/input.js` synthesized phantom `Esc` on spurious Chrome `pointerlockchange` from `LOCK_FREE` — silently paused `fe03aa9` at `27.2 s` (after `control ready`) and only tripped smoke in `b5c3bbc` when `B27` shifted the lock timing earlier (`15.2 s`). Fixed with `if (prev !== LOCK_ACTIVE)`.
- **"Root `build/wobj` reflects release build speed" (DISPROVEN):** `tools/ship.sh` archives `HEAD` into persistent `build/release/src` (immune to dirty working tree edits in `host/rt.h`/`lift.py`), compiling JS-only changes in `2.6 s` and 62 mixed C/relifted files in `50.6 s`. Root `build/wobj` can hold older v1 stamps; never judge cache health from root without checking `.o.flags`.

### Transferable breakthroughs (generalizable to any static x86->C->WASM port)
1. **O(1) Iterative Self-Recursion Flattening for WebKit/Safari (`tools/recomp/build.py:web_iter_self_sources`):**
   - Because all caller frame state already lives in guest `c->mem[esp]` and no C locals survive across a lifted call, direct self-recursion collapses to `_rd++` + `goto L<entry>` (1 WASM frame instead of `N`, bit-exact). Flattening the 45 heavy (`>=350`-line) self-recursive functions across 33 chunks made `21_The_Manor` pass WebKit `512 MB` (`13.56 s`) and `448 MB` (`14.68 s`) with 0 errors.
   - **Forward-compat invariant:** preserves any pre-save `fx_flush` before `goto L<entry>` and executes `done:`'s `if (ftd!=99u)` + `ftd=99u` reset before `if (_rd)` so future `lift.py` `fx`-mode merges cannot silently corrupt x87 state.
2. **Zero-MEMFS Streaming Gzip OPFS Snapshots + Zero-Waterfall Boot (`host/snap.c` Format v2 + `web/saves.js` + `web/index.html`):**
   - 100% `createSyncAccessHandle()` (Safari <27 safe), `CompressionStream('gzip')`, skipping `/img/*` + `map_image` + import binding on restore, clearing only `0x10000..0x1ffff` (no 448 MB zero-page fault scan), overlapping `WebAssembly.instantiate` with OPFS gzip inflate via `preRun addRunDependency`, single-call `rnSnapReadRuns` (`55.8 MB` in `16 ms`). Result: `0.32-0.35 s` WebKit / `0.46 s` Chrome on `1920`, `512`, and `448 MB`.
   - **Coupled invariant:** anything initialized only in `CreateDevice`/boot must be re-applied inside `*_snap_load` (e.g. `rn_ws_size(dev.pp[0], dev.pp[1])`).
3. **Cross-Backend D3D8 User Clip Planes Without Extensions (`host/d3d8.c`, `host/sm1.c`, `host/gpu.c`):**
   - Transforming FFP world-space planes by `inv(V*P)^T` unifies FFP and programmable VS (`dot(o.pos, u.cp[k])` before half-pixel shift, FS `discard` after all `textureSample` calls) — passes WebGPU Uniformity Analysis (Chrome + Safari Metal), WebGL 2 GLSL ES 3.00, and software rasterization with zero optional extensions.
4. **AudioWorklet Dynamic Rate Control (`web/audio.js`) + Single-Frame Input Edge Latch (`B50`) + `pointerrawupdate`:**
   - Proportional `±0.4%` rate nudge locks ring fill at `23 ms` (`1024` frames) with `0` silence and `0` resyncs over sustained play; 1-frame `key_latch`/`btn_latch` prevents dropped rapid taps/clicks without adding release latency.

### Parallel orchestration pattern that worked (6 fronts shipped in 26 min, 0 merge conflicts)
- Assign disjoint new/isolated files per subagent; have subagents return exact line-verified diffs for shared hot files (`host/d3d8.c`, `host/win32.c`, `tools/recomp/build.py`, `tools/recomp/patches.py`, `web/index.html`) to the coordinator.
- Require local pre-verification BEFORE handing back (`cc -fsyntax-only`, `node --check`, standalone bit-exact eq test, Node `compileWgsl()` check, isolated `/tmp` WebKit repro) -> 62 files compiled on first `ship.sh` with 0 C/JS errors.

### Open frontier / unresolved hypotheses (not yet verified)
- `RN_WEBHOT=-O3` on the 9 hot DLLs (`~78%` active WASM CPU) — unbenchmarked (`tools/fight.sh`).
- Havok level-load hotspots in `X_PhysicalSimulationMFC.dll` (`f_11695d40` 10.4%, `f_1163f4b0` 9.7%, top 6 = `~34%` load CPU in `build/perf/load_after.w9.cpuprofile`).
- Full 24-level single-session campaign chain at `512 MB` (`?device=phone`), physical iOS/Android devices, and macOS Safari 26.3 via `safaridriver` (needs `Allow remote automation`).
- Remaining 25 Brotli level packs (`tools/level_pack.py record build/packs hd missing`), BYOC OPFS launcher, static CDN `.wasm.br` packager, and online co-op (`t3/mp2-online-coop`).

## RN_VCLOCK: game time off the wall clock (2026-12-10)
Every guest clock read (GetTickCount, QueryPerformanceCounter, timeGetTime, RDTSC, Bink, DirectSound) goes through
`now_us()` (host/win32.c). `RN_VCLOCK=1` makes it virtual: +1/60 s per Present, Sleep(ms) adds ms without sleeping,
+1 us per read. With `RN_NODRAW=1` on the native bench, 03_First_Hospital via RN_JUMP (desktop bench, build/logs/vclock_*):
| | real clock | RN_VCLOCK |
|---|---|---|
| boot -> `level load: done` (wall) | 36.1 s | 12.4 s |
| the level load itself | 4.07 s | 0.50 s |
| in-level game time per wall second | 1.0x | ~6.7x (13,300 frames in 45 s wall, 1/60 s each) |
0 STOP lines in both. Use it for logic checks (AI, damage, triggers, chapter routes); never for frame pacing or audio.
Not verified yet: same-input determinism across two runs, and the web build with the switch.
