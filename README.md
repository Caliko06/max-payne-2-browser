# Max Payne 2 in the browser

**Max Payne 2: The Fall of Max Payne (PC, 2003, v1.01)**, playable start to finish in a browser tab. Desktop and phone, Chrome and Safari, no download or install.

**Play now at [maxpayne2.cc](https://maxpayne2.cc)** · [How to play & controls](https://maxpayne2.cc/guide.html) · [Max Payne 1 port (`maxpayne-re`)](https://github.com/Caliko06/maxpayne-re)

![Max Payne 2 main menu running in the browser](docs/screens/menu.jpg)

This is not a remake and not an emulator. The original `MaxPayne2.exe` and its 26 DLLs are statically recompiled ahead of time from x86 machine code to C, then compiled to WebAssembly (`~13.9 MB` Brotli). A compact C/JS host layer stands in for Windows, DirectX 8, DirectSound and DirectInput, drawing through **WebGPU** (with an automatic **WebGL 2** fallback). The AI, combat, Bullet Time 2.0, and Havok ragdoll physics you play are the original 2003 PC code.

## What works

- **Complete game:** all 24 campaign chapters across Parts I–III (playing as both Max Payne and Mona Sax) plus all 5 Dead Man Walking survival arenas, graphic-novel panels, cutscenes, music, and voices.
- **Desktop and phone:** Hor+ widescreen, keyboard + mouse or gamepad on desktop, and a 30 fps low-memory phone mode with landscape touch controls.
- **Fast startup & persistent saves:** game assets stream on demand over HTTP Range requests with a cold-start boot snapshot straight to the menu. Saves stay in your browser's OPFS and survive reloads.
- **Supported browsers:** Chrome and Safari (desktop and mobile). Firefox is not currently supported.

| Max's Apartment (Hor+ widescreen, Havok props) | Playing as Mona Sax (Part II, Construction Site) |
|---|---|
| ![Max Payne in his apartment](docs/screens/max-apartment.jpg) | ![Mona Sax at the Construction Site](docs/screens/mona-construction.jpg) |
| **Graphic novel panels** | **Phone touch controls (30 fps light mode)** |
| ![Graphic novel panel](docs/screens/graphic-novel.jpg) | ![Phone touch controls in rainy New York](docs/screens/phone-play.jpg) |

---

## Build and run locally

You need your own copy of **Max Payne 2 (PC) v1.01**. No game binaries or assets are included in this repository. Run `python3 tools/identify_version.py <your game folder>` to verify which build you have.

Requirements: macOS or Linux, `clang`, Python 3.11+, Node 20+, and [Emscripten](https://emscripten.org) (`emsdk`, tested with 7.0.1).

```sh
git clone https://github.com/Caliko06/max-payne-2-browser.git
cd max-payne-2-browser
python3 -m pip install -r requirements.txt
npm install                     # Playwright, only needed for headless browser checks
mkdir -p game && ln -s "/path/to/Max Payne 2" game/mp2
```

Rebase the binaries, lift to C, compile to WebAssembly, and serve locally:

```sh
python3 tools/recomp/images2.py game/mp2    # rebase exe + 26 DLLs into build/img
python3 tools/recomp/build.py lift-web      # lift to C and compile to build/web (later runs: `web`)
python3 web/serve.py game/mp2 5281          # open http://127.0.0.1:5281/
```

Running `python3 tools/recomp/build.py` without `web` compiles a native binary (`build/maxpayne2`), used as a fast local benchmark and ground-truth oracle whenever the browser build diverges.

The headless verification tools (`web/play.mjs`, `web/check.mjs`, `tools/matrix.mjs`) use Playwright's Chromium or the binary pointed to by `CHROME_PATH`.

## Self-hosting

`python3 tools/build_public.py --cdn` produces a self-contained static directory that any HTTPS host supporting HTTP `Range` (`206 Partial Content`) requests can serve. Because the engine uses `SharedArrayBuffer` (`-pthread`), the host must send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. See [docs/hosting.md](docs/hosting.md) for the exact Cloudflare R2 and zone rules used by `maxpayne2.cc`.

## Around the repo

| Path | What is in there |
|---|---|
| `tools/recomp/` | Static recompiler: x86 -> C (`lift.py`), PE image rebasing (`images2.py`), function discovery (`frontend.py`), SEH/C++ EH (`eh2.py`), patches (`patches.py`), Unicorn difftest (`difftest.py`) |
| `host/` | C host runtime: Win32, Direct3D 8 (`d3d8.c`, `ffp.c`, `sm1.c`), DirectSound, DirectInput, Bink playback, widescreen hooks, boot snapshot, and bit-exact Havok/driver fast paths |
| `web/` | Browser shell: WebGPU renderer (`gpu.js`), WebGL 2 fallback (`webgpu_gl.js`), AudioWorklet, OPFS saves, touch HUD, gamepad, and headless test runners |
| `census/` | Machine-generated facts from the binaries and test sweeps: PE hashes, lifted function counts, level chain (`chain.tsv`), browser runs (`browser_levels.tsv`), and fast-path checks (`fastchk.tsv`) |
| `docs/` | Subsystem notes with original binary addresses: [target](docs/target.md), [boot](docs/boot.md), [gpu](docs/gpu.md), [audio](docs/audio.md), [exceptions](docs/exceptions.md), [movies](docs/movies.md), [snapshot](docs/snapshot.md), [hosting](docs/hosting.md), [tooling](docs/tooling.md) |
| [AGENTS.md](AGENTS.md) | Working guide (checks, build commands, known traps) for contributors and coding agents |

---

## Under the hood (Reverse Engineering & Static Recompilation)

```text
27 PE binaries (MaxPayne2.exe + 26 DLLs, PC v1.01)
  -> tools/recomp/images2.py + frontend.py   rebase to 0x00400000..0x1322b000, link IATs, discover functions
  -> tools/recomp/lift.py + eh2.py           x86 / x87 / MMX -> C (68,725 functions, 0 failed) + SEH/C++ EH
  -> build/gen/*.c + host/*.c                Win32, D3D8 (FFP -> SM1 -> WGSL), DSound, DInput, Havok fast paths
  -> Emscripten (-pthread)                   out/maxpayne2.wasm (~13.9 MB Brotli)
  -> web/*.js                                WebGPU (WebGL 2 fallback), AudioWorklet, OPFS, touch/gamepad
```

<details>
<summary>All 27 PE binaries (25 lifted, 68,725 functions, 0 failed)</summary>

| PE image | Rebased base | Role | Lifted functions |
|---|---:|---|---:|
| `X_GameObjectsMFC.dll` | `0x12000000` | Actors, AI, weapons, vehicles, scripting, gameplay objects | 13,440 |
| `mfc71.dll` | `0x12c00000` | Visual C++ 7.1 MFC runtime | 12,686 |
| `MaxPayne2.exe` | `0x00400000` | Main loop, menus, HUD, graphic novels, game modes | 11,241 |
| `X_PhysicalSimulationMFC.dll` | `0x11600000` | Havok physics integration, ragdolls, rigid bodies | 3,847 |
| `msvcp71.dll` | `0x13000000` | Visual C++ 7.1 C++ standard library | 3,072 |
| `X_SharedDBMFC.dll` | `0x10c00000` | Shared game database and resource tables | 3,045 |
| `e2mfc.dll` | `0x10400000` | MAX-FX 2 scene graph, portals, camera, sprites | 2,632 |
| `KF2MFC.dll` | `0x12200000` | Keyframe and skeletal animation (`KF2`) | 2,538 |
| `X_BasicModesMFC.dll` | `0x11c00000` | Base game/menu/loading mode machinery | 2,108 |
| `e2_d3d8_driver_mfc.dll` | `0x10800000` | Direct3D 8 render driver and D3DX helpers | 2,085 |
| `msvcr71.dll` | `0x12e00000` | Visual C++ 7.1 C runtime | 1,783 |
| `X_AudioMFC.dll` | `0x11800000` | High-level sound, music, and voice management | 1,496 |
| `rlmfc.dll` | `0x10000000` | Remedy math, memory allocator, MP2M/RAS archive I/O | 1,401 |
| `X_ModesMFC.dll` | `0x11a00000` | Mode switching and state transitions | 1,341 |
| `X_MessageMFC.dll` | `0x11000000` | In-game message dispatch and FSM triggers | 881 |
| `X_LevelRuntimeMFC.dll` | `0x11400000` | Active level runtime state | 795 |
| `X_LevelMFC.dll` | `0x11200000` | Level geometry and `.ldb` loader | 768 |
| `PSysLibMFC.dll` | `0x12400000` | Particle system library | 672 |
| `sndmfc.dll` | `0x10600000` | Low-level 3D audio engine | 669 |
| `grphmfc.dll` | `0x10200000` | Texture/image decoding | 550 |
| `eax.dll` | `0x12a00000` | Creative EAX audio extensions | 520 |
| `X_Inputmfc.dll` | `0x11e00000` | Input bindings and controller abstraction | 476 |
| `X_HelpersMFC.dll` | `0x10e00000` | Shared engine helpers | 312 |
| `SysInfo.dll` | `0x12800000` | Hardware capability probe | 197 |
| `T_GraphMFC.dll` | `0x12600000` | Graph/UI primitives | 170 |
| `binkw32.dll` | `0x10a00000` | Bink video decoder (host-handled via `host/bink.c`) | — |
| `oleacc.dll` | `0x13200000` | Accessibility import from MFC (host-stubbed) | — |
| **Total** | | | **68,725** |

Counts and bases come from `census/lift_report.json` and `census/images.json`.

</details>

### Technical highlights

- **Flat 32-bit guest space, SEH & Unicorn oracle (`tools/recomp/lift.py`, `eh2.py`, `difftest.py`):** All 27 PEs are rebased into a single contiguous 32-bit address space (`0x00400000`–`0x1322b000`) and IAT-linked ahead of time. Direct x86 calls compile to direct C calls; indirect calls and COM vtables dispatch through `rn_call`. Win32 SEH and MSVC 7.1 C++ exception frames are recovered in `eh2.py` ([docs/exceptions.md](docs/exceptions.md)). `difftest.py` verifies lifted functions against the original x86 bytes in Unicorn.
- **Direct3D 8 -> SM1 -> WGSL (`host/d3d8.c`, `host/ffp.c`, `host/sm1.c`, `web/gpu.js`, `web/webgpu_gl.js`):** D3D8 COM objects live inside guest memory as `[vtable][host index]` and dispatch directly into C host methods. Fixed-function pipeline state is lowered to Shader Model 1 tokens and translated to WGSL for WebGPU, with an automatic WebGL 2 translation layer when WebGPU is unavailable ([docs/gpu.md](docs/gpu.md)). Six mid-function hooks in `host/widescreen.c` implement Hor+ widescreen scaling across cameras, mirrors, and fullscreen sprites.
- **Only 3 byte patches (`tools/recomp/patches.py`):** Every binary patch asserts the original bytes at build time. Only three 1-byte capability flags in `MaxPayne2.exe` are touched (`0x556985` trilinear filtering, `0x556986` anisotropic filtering, `0x556987` 32-bit textures) because `-nodialog` skips the 2003 startup dialog that normally writes them.
- **Bit-exact Havok & driver stand-ins (`host/fast_phys.c`, `host/fast_driver.c`, `census/fastchk.tsv`):** Hot Havok physics (`X_PhysicalSimulationMFC.dll`) and D3D8 driver loops have native C stand-ins that match the lifted x87 code bit-for-bit, preserving both Direct3D's 24-bit x87 precision and Havok's 53-bit IEEE double control word (`0x27f`). Verified with `tools/eq/run.sh` and `RN_FASTCHK=1`: **0 mismatches across 29 levels and over 1 billion checked calls**.
- **Audio, Bink movies & boot snapshot (`host/dsound.c`, `host/bink.c`, `host/snap.c`):** A C mixer pthread feeds a `SharedArrayBuffer` ring buffer read by an AudioWorklet ([docs/audio.md](docs/audio.md)). The three `.bik` movies (`startup`, `previously`, `credits`) are decoded in the host via `pl_mpeg` ([docs/movies.md](docs/movies.md)). A serialized boot snapshot skips cold initialization and lands straight at the main menu ([docs/snapshot.md](docs/snapshot.md)).

---

## Credits & License

Max Payne 2: The Fall of Max Payne is by Remedy Entertainment and Rockstar Games. This is a fan research and preservation project, not affiliated with or endorsed by Remedy Entertainment, Rockstar Games, or Take-Two Interactive.

Facts from `rv4102` (MIT) and `codepdbh` were checked against the v1.01 binaries before use; Hor+ widescreen hook sites follow ThirteenAG's `MaxPayne2.FusionFix` (MIT). See [host/NOTICE](host/NOTICE).

The code in this repository is licensed under the **MIT License** ([LICENSE](LICENSE)). The game binaries and assets are not covered and are not included.
