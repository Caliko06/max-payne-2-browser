# Max Payne 2 in the browser

Max Payne 2: The Fall of Max Payne (PC, v1.01), running in a browser tab. Desktop and phone, Chrome and Safari.

Play it at **https://maxpayne2.cc**

This isn't a remake or an emulator. `MaxPayne2.exe` and its 26 DLLs are statically recompiled from x86 to C, then
to WebAssembly. A small host layer stands in for Windows, DirectX 8, DirectSound and DirectInput, and draws through
WebGPU (WebGL 2 when WebGPU is missing). The game logic you play is the original code.

Same pipeline as the Max Payne 1 port: https://github.com/Caliko06/maxpayne-re

## What you need

- Your own copy of Max Payne 2 PC, patched to **v1.01**. No game files are in this repo.
  `python3 tools/identify_version.py <your game folder>` tells you which build you have.
- macOS or Linux, `clang`, Python 3.11+, Node 20+, and Emscripten (`emsdk`, built here with 7.0.1).

```sh
git clone <this repo> && cd <it>
python3 -m pip install -r requirements.txt
npm install                     # Playwright, only for the headless test tools
mkdir -p game && ln -s "/path/to/Max Payne 2" game/mp2
```

## Build and play

```sh
python3 tools/recomp/images2.py game/mp2    # rebase the exe and DLLs into build/img
python3 tools/recomp/build.py lift-web      # lift to C and compile to build/web (later runs: `web`)
python3 web/serve.py game/mp2 5281          # then open http://127.0.0.1:5281/
```

`python3 tools/recomp/build.py` without `web` builds a native binary (`build/maxpayne2`), used as the reference
when the web build misbehaves.

The browser tools (`web/play.mjs`, `web/check.mjs`, `tools/matrix.mjs` and the rest) run headless Chrome. They use
Playwright's own Chromium, or the binary in `CHROME_PATH`.

## Host it yourself

`tools/build_public.py --cdn` makes a static folder that any host with HTTPS and Range requests can serve.
`docs/hosting.md` has the Cloudflare R2 setup this project uses, including the COOP/COEP headers it needs.

## Where things are

| | |
|---|---|
| `tools/recomp/` | the lifter: x86 -> C, image set, exception handling, patches to game code (`patches.py`) |
| `host/` | Windows, DirectX 8, sound, input and file stand-ins, in C |
| `web/` | the page, WebGPU/WebGL renderer, audio, touch controls, saves |
| `census/` | facts pulled from the binaries and from test runs (functions, levels, blockers) |
| `docs/` | how each part works, with addresses in the original exe |

`AGENTS.md` is the working guide (checks, commands, traps), for people and coding agents alike.

## Credits

Max Payne 2 is by Remedy Entertainment and Rockstar Games. This project is not affiliated with them.
Facts from `rv4102` (MIT) and `codepdbh` were checked against the v1.01 bytes before use; see `host/NOTICE`.

## License

MIT for the code in this repo (`LICENSE`). The game and its files are not covered and not included.
