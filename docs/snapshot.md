# Boot snapshot: restore the menu instead of booting (lane SNAP, 2026-12-08)

The page no longer has to run MP2's boot. The whole state at the main menu (guest memory, both guest threads, every host
table, the D3D8 resources) is saved once and restored in a fresh process. On the web (`r_67986fa`, Format v2 streaming
gzip + zero-waterfall boot) the menu is on screen in **0.46 s (Chrome)** and **0.32-0.35 s (WebKit/Safari)** across
desktop (`1920 MB`), phone `compact` (`512 MB`), and phone `ultralite` (`448 MB`), vs `5.7-7.3 s` cold boot. From the
restored menu, levels load and play normally with sound.

## On the page (default on)

Each browser keeps its own snapshot in OPFS `snap/` (web/index.html + web/saves.js). The first load of a build boots
normally; at the 10th menu frame `host/snap.c` (Format v2: contiguous `(addr, count)` page runs, `d3d8` saved first)
streams the process state directly out of WASM via `rnSnapBegin/Chunk/End` (zero MEMFS `/snap.bin`) into `web/saves.js`'s
OPFS worker, which pipes it through `CompressionStream('gzip')` into `snap/menu.snap.gz` (~18.4-18.9 MB on disk from ~55.8-56.6 MB
raw, 100% `createSyncAccessHandle()` with zero `createWritable()` for Safari compatibility), then writes `key.json` =
{wasm ETag, device, profile, mem, env minus RN_FILES/RN_JUMP/RN_SNAP_*, pool, the game's identity (the picked OPFS copy's `build|exe|files|bytes`, or the server listing's count|bytes), SHA-256 of every file in OPFS `save/`}.
On reload, `web/index.html` overlaps `WebAssembly.instantiate` with OPFS gzip inflate, skips all 27 `/img/*` fetches
(`-28` HTTP requests, `-10.0 MB` MEMFS; `host/main.c` skips `map_image`/imports on `RN_SNAP_LOAD`), clears only the 64 KB
low metadata window `0x10000..0x1ffff` (avoiding a 448 MB untouched-page fault scan), and blits all guest runs in one
`rnSnapReadRuns` call directly into `c->mem`. Enabled on all profiles (`1920 MB` desktop, `512 MB` compact phone,
`448 MB` ultralite phone) in both Chrome and Safari/WebKit. A restore that STOPs before its first frame drops `key.json`
and reloads. `?snap=0` always boots; `?level=` and `?saves=server` never use it.
Measured live on `5282` (`r_67986fa`, `tools/snap/reload.mjs`, `tools/safari_check.mjs`): Chrome reloads in **0.46 s**
to the menu on screen (`0.036 s` from `main()` to first restored frame, `16 ms` bulk restore of `55.8 MB`); WebKit/Safari
reloads in **0.32-0.35 s** across `1920`, `512` and `448 MB` (`0` errors). `tools/ship.sh` runs `reload.mjs` on every
release before the swap.

## How it works

| piece | what | where |
|---|---|---|
| quiescent point | entry of the frame function 0x4028a0 called from `CMaxPayneApp::Run` 0x403f70 (`while (frame())`, return address 0x403faa), once the menu is the active mode (theApp 0x556738 [+0xa8] switch, [+0x19] mode, vtable 0x4e9c34). Every register is in the Ctx at a lifted call. | `host/snap.c` snap_frame |
| main thread | restore calls 0x4028a0, then the lifted continuation at each return address the guest stack hands back. 0x403faa holds Run's loop, so the trampoline runs it for the rest of the session. | `host/snap.c` snap_load |
| other guest threads | Under the GIL, every thread except the caller sits inside a host API. Restore issues that API again (a wait that has not succeeded has no effect), then unwinds through continuations. At the menu the only one is sndmfc's sound thread 0x10604bd0, in `WaitForSingleObject` (return 0x10604c30). | `host/threads.c` resume_run |
| continuations | "eh"-kind lifted entries (a dispatch-table entry, never a call boundary) at the 9 return addresses the save logs: 403faa 407557 401479 4014bd 12c32fc5 4d3675 10604c30 12c10ff8 12e09565 | `census/eh/snap_continuations.txt` (read by build.py functions(); tools/snap/liftcont.py for builds lifted before it) |
| host tables | heap and VirtualAlloc cursors, handles (Thread* as an index), atoms, registry, windows (WClass* as an index), message queue, hooks, open files (reopened by name, root rebased), DirectSound buffers (data is guest memory; the mixer restarts), DirectInput devices, gdi DCs, DllMain flags, the host function table (guest memory holds HOST_BASE+16k). The clock goes on from the save: `now_us` and `rn_rdtsc` share a rebased origin. | `*_snap_save/load` in each host file |
| GPU | Every live D3D8 object is replayed in slot order: targets, textures, cube maps, level texels from guest memory, shaders (decoded again from their tokens), declarations, gamma. Levels whose texels were only on the GPU (`evict_levels`) are read back at save. At the menu that is 1 level. | `host/d3d8.c` d3d8_snap_* |

## Measured

| | normal boot | restore |
|---|---|---|
| web, menu frame on screen (page time; headless headless Chrome, localhost, `tools/snap/check.mjs`) | 7.3 to 8.5 s | 0.8 to 1.0 s |
| web, main() to the first menu frame call | 6.95 to 7.95 s | 0.255 to 0.336 s |
| native, main() to the first menu frame call (`RN_GUEST_MB=1280`, mini shared with the other lanes' builds) | 8.2 to 19.2 s | 0.124 to 0.132 s |

Ranges cover runs of the prototype and of the committed code (45d1918). Restore times include reading the file; the
web gzip fetch plus inflate of 18.6 MB took 146 to 272 ms.

The native restored frame is byte-identical to the normal boot's frame (md5 `5c30d246...`, `build/snap/restored.png`).

Snapshot size: 56.6 MB raw. Of that, 52.5 MB is 13,437 non-zero guest pages; 1.5 MB is host sections, mostly
win32 at 0.56 MB (the registry and the regions) and d3d8 at 0.66 MB.

| compression | size | inflate time |
|---|---|---|
| gzip -6 | 18.7 MB | 146 ms in the page (fetch + DecompressionStream) |
| zstd -19 | 14.8 MB | 0.11 s native |
| brotli -q 11 | 13.5 MB | 0.23 s native |

## Reproduce

```sh
tools/snap/build.sh web                                     # build/web_snap (host/ + continuations + the shared build/wobj)
RN_WEBOUT=build/web_snap python3 web/serve.py game/mp2 5320 &
CHECK_UNTIL='^\[snap\] uploaded' node tools/snap/check.mjs 'http://127.0.0.1:5320/?saves=server&snap=save' 150 save
gzip -6 -k build/web_snap_save/menu.snap
node tools/snap/check.mjs 'http://127.0.0.1:5320/?saves=server&snap=load&z=gz' 60 load   # &level=03_First_Hospital
tools/snap/build.sh native                                  # build/snap/mp2n
RN_GUEST_MB=1280 RN_SCREEN=1024x768 RN_MOVIE_SKIP=startup,previously RN_SNAP_FRAME=5 RN_SNAP_SAVE=build/snap/menu.snap ./build/snap/mp2n game/mp2
RN_GUEST_MB=1280 RN_SCREEN=1024x768 RN_SNAP_LOAD=build/snap/menu.snap ./build/snap/mp2n game/mp2 --shot build/snap/restored.png
```

Without `RN_SNAP_SAVE` or `RN_SNAP_LOAD`, host/snap.c does nothing.

## Limits

- **Tied to one build.** The host sections are raw struct dumps, and guest memory follows the lift and the images. A
  snapshot is valid for one build and one `RN_GUEST_MB`, so it is captured again for every release (`?snap=save`, about
  12 s headless). Native and web struct layouts differ (pointer size), so a web snapshot comes from the web build.
- **Settings are frozen at capture.** The registry, the settings the game read from it during boot, and the menu's view
  of the save folder (Resume Game). The page's key hashes OPFS `save/`, so any change there means a boot and a new capture.
- **Render target contents are not saved.** Targets come back empty. The menu redraws every frame.
- **The save refuses** while a timer thread is armed, a movie is open, a state block is recording, or a thread runs
  guest code outside an API. None of these is true at the menu.
- **Boot-bypass invariant (CRITICAL for any new host feature):** on `RN_SNAP_LOAD`, `host/main.c` skips `map_image`,
  `rn_patch`, `DllMain`, `reg_load`, and `IDirect3D8::CreateDevice`/`take_pp`. Any host-side derived static state normally
  initialized during boot or `CreateDevice` (e.g., `rn_ws_size(dev.pp[0], dev.pp[1])` for Hor+ widescreen) **must** be
  re-applied inside the corresponding `*_snap_load()` function, or cold boot works while snapshot reload silently loses it.
- **`snap.o` BSS budget:** Format v2 eliminated `static uint8_t have[1<<20]` (`-1.00 MiB` permanent WASM RAM), keeping
  `ultralite` (`448 MB`) viable on `21_The_Manor`.
- **Dev vs release `build/gen` trap:** restoring a snapshot on a checkout whose `build/gen` predates
  `census/eh/snap_continuations.txt` lacks `f_403faa` and halts on first continuation (`STOP no lifted function at 00403faa`).
  Relift (`RN_RELIFT=1`) or test against `build/release/current`.
- **Level-in-control snapshots measured, deferred (2026-12-09):** `03_First_Hospital` at player control has `72,116` non-zero
  guest 4 KB pages = **`281.7 MB` raw guest RAM alone** (`5.4x` menu's `52.5 MB`, excluding D3D8 level textures/buffers).
  Opening `host/snap.c:101` (`menu_active`) for whole-image level snapshots is deferred: ~2x transient WASM RAM breaks low-mem
  modes, every build invalidates the image (`BUILD_TAG` + ETag), and skipping `.ldb` load in `ship.sh` defeats smoke-testing
  real level loads. Revisit only with dirty-page delta over menu (`< 60%` of full size) plus non-MEMFS streaming.
