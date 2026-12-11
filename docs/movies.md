# Movies: the game's own Bink calls play startup, previously and credits (lane MOVIES, 2026-12-08)

The game ships three movies, and all three play in the browser and natively (`tools/bink2.py list`):

| movie | picture | Bink header flags | length | sound | plays |
|---|---|---|---|---|---|
| startup | 640x480 color | 0x00000000 | 714 frames @ 2997/100 = 23.824 s | 44.1 kHz stereo | at boot |
| previously | 1024x640 color | 0x00000000 | 4256 frames @ 30/1 = 141.867 s | 44.1 kHz stereo | menu -> Previously |
| credits | 640x480 **gray** | 0x00020000 BINK_FLAG_GRAY | 6780 frames @ 30/1 = 226.000 s | 44.1 kHz stereo | menu -> Credits |

binkw32.dll stays unlifted. Its 9 exports the driver imports are host functions (`host/bink.c`) that play `.bkm`
packs, made offline from the game's `.bik` files by `tools/bink2.py`: the Bink header's frame count, size and rate, an
MPEG-1 video stream with one picture per Bink frame, and an MP2 soundtrack cut to the video's length. `host/pl_mpeg.h`
(MIT, vendored, one fix below) decodes both, native and wasm. No new library in the host link.

## Reproduce

```sh
python3 tools/bink2.py list                                                  # the three movies, header flags, length, pack size
python3 tools/bink2.py game/mp2/movies/{startup,previously,credits}.bik        # build/movies/*.bkm, ~3.5 min on 2 cores
clang -O2 -Ihost tools/bink_harness.c -o build/movies/bink_harness && build/movies/bink_harness startup previously credits
python3 tools/bink2.py check startup previously credits                        # PSNR vs ffmpeg + build/shots/movie_*.png
RN_JOBS=2 python3 tools/recomp/build.py native && RN_BINKLOG=1 RN_SECS=40 ./build/maxpayne2 game/mp2 --shot build/shots/movie_game_t40.png
tools/bink_menu.sh                                                       # menu -> Previously, menu -> Credits
```

## What the game calls (census/movies/driver_bink_disasm.txt, capstone on e2_d3d8_driver_mfc.dll)

One image imports binkw32: `e2driver/e2_d3d8_driver_mfc.dll` (census/imports.tsv). One player function, 0x10024320:

| call site | call | notes |
|---|---|---|
| 0x10024350 | `BinkSetSoundSystem(BinkOpenDirectSound, 0)` | the IAT value of BinkOpenDirectSound is passed (0x10024346), never called |
| 0x10024371 | `BinkSetSoundTrack(0, 0)` or `(1, &track)` | by the player's 2nd argument |
| 0x10024381 | `BinkOpen(name, 0x4000)` | BINKSNDTRACK; reads Width +0, Height +4, Frames +8, FrameNum +0xc |
| 0x10024257 | `BinkDoFrame` | in 0x10024250, then per locked texture tile: |
| 0x100242d5 | `BinkCopyToBufferRect(bnk, tile, pitch, Height, 0, 0, sx, sy, sw, sh, fmt \| 0x80000000)` | fmt from the table 0x100241e0; the run asks surface 3 (BINKSURFACE32), pitch 1024 |
| 0x1002454f, 0x10024614 | `BinkNextFrame` | loop until FrameNum == Frames: frame Frames is never drawn |
| 0x100245cf | `BinkWait` | nonzero: 0x10024100(500) adds 500 µs and Sleeps whole ms |
| 0x1002463a, 0x10024508 | `BinkClose` | 0x10024508 when the texture cannot be made |

A WM_KEYDOWN, WM_SYSKEYDOWN, mouse button or WM_QUIT from PeekMessage (0x1002456e) ends the movie.

## Choices

- **MPEG-1 + MP2 through pl_mpeg**: a 4.4k-line MIT C decoder that runs the same in native and wasm; ffmpeg encodes it
  offline. Quantizer per movie: the coarsest whose worst frame of the whole movie stays at or above 40 dB YUV PSNR against
  ffmpeg's binkvideo decode (startup q4 44.76 dB, previously q2 41.81 dB, credits q2 42.75 dB; `build/movies/transcode.log`).
  Packs: 2.5 + 96.5 + 58.0 MB (the .bik files: 5.3 + 35.2 + 14.9 MB).
- **Harness** (`tools/bink_harness.c`, the thunks on a fake guest memory and clock, 256x256 tiles, surface 3): 714 of 714,
  4256 of 4256 and 6780 of 6780 pictures; soundtrack 23.8238 / 141.8667 / 226.0000 s = the video's length. RGB PSNR
  against ffmpeg, frames 1 / middle / last: startup inf / 41.77 / inf, previously inf / 39.11 / inf, credits 52.90 / 48.10 /
  52.90 dB (RGB runs ~2-3 dB under YUV; swscale's RGB of the same MPEG-1 frame scores 39.42).
- **GRAY movies are luma only** (`tools/bink2.py`): credits.bik's header carries BINK_FLAG_GRAY (0x00020000) and has no
  chroma planes. ffmpeg's binkvideo decoder leaves U and V at 0, which is outside the legal 16..240 range, so every pixel
  converted to RGB as saturated green (0,154,0): the credits rolled over a green screen, in ffmpeg, in the old pack and in
  the game. bink2.py now reads the flag and encodes `-vf format=gray`, so the MPEG-1 stream carries neutral chroma and the
  movie plays black and white as the file says; the PSNR reference goes through the same filter. The .bkm's luma is the
  .bik's luma: harness frames 1 / middle / last 0 / 49.22 / 0 dB RGB against the gray reference.
- **In the game** (native): startup.bik at boot, previously.bik and credits.bik from the menu (`tools/bink_menu.sh`),
  in sync (`RN_BINKLOG=1`: frame 400 of previously at 13.32 s, due 13.30 s). The boot run's mixer output matches ffmpeg's
  decode of startup.bik's audio, correlation 0.9999 over 23.86 s at a 481-sample lag (the MP2 filterbank delay).
- **Sound is the clock**: the soundtrack starts at BinkOpen and the mixer pulls it in real time (`bink_mix`, called at the
  end of host/dsound.c `mix`). When the renderer is slower than the movie, BinkNextFrame skips to the picture that is due.
  Native renders in software (~5 movie frames/s: `gpu_submit`, `ps_sample` lead a `sample` profile), so it skips.
- **Bink opens its own DirectSound** (`BinkSetSoundSystem(BinkOpenDirectSound, 0)`): startup.bik plays before the game's
  DirectSoundCreate, so BinkOpen starts the mixer (`dsound_start`).
- **pl_mpeg fix**: `plm_buffer_discard_read_bytes` returns on a fixed memory buffer. Upstream memmoves the caller's bytes on
  every picture and shrinks `length` below `total_size`; `has_ended` then never comes and the last picture is never decoded.

## Ledger

| import | state |
|---|---|
| BinkOpen, BinkClose, BinkDoFrame, BinkNextFrame, BinkWait, BinkCopyToBufferRect | implemented (surface types 1-12) |
| BinkSetSoundSystem, BinkSetSoundTrack | recorded; 0 tracks with BINKSNDTRACK = no sound |
| BinkOpenDirectSound | halts if called: the game only takes its address |

Packs: native `build/movies/` (`RN_MOVIES` overrides), web `GET /movies/` (web/serve.py serves build/movies). BinkOpen
reads the 64-byte header and the whole soundtrack (the mixer thread never waits on a read); the video stream is pulled
256 KB at a time as BinkDoFrame needs it (pl_mpeg load callback), so a 96 MB pack starts at once in the browser.

## Browser

```sh
RN_JOBS=2 python3 tools/recomp/build.py web && python3 web/serve.py game/mp2 5290 &
node web/check.mjs http://127.0.0.1:5290/ 150 movie          # startup.bik at boot; build/logs/web_console.log
```

headless Chrome, WebGPU: `bink: BinkOpen(movies\startup.bik ...)` at 1.2 s, `BinkClose: frame 714 of 714 (0 late ones
skipped)` at 24.9 s; the page's AudioWorklet took 1,652,736 of 1,654,055 mixed frames, 0 of silence. Shot:
`build/shots/web_movie_mid.png` (12 s). Menu -> Previously
(`CHECK_KEYS="Down:700,Down:700,Down:700,Enter:20000"`): BinkOpen of the 96 MB previously.bkm at 41.6 s, on the Enter key
(streamed, no download first); `build/shots/web_movie_prev_k4.png` 20 s in.

## The three movies in Chrome, before and after the gray fix (lane MOVIES, 2026-12-08)

Same web build (Release's `build/web`, 19:37), served on port 5297; only the packs under `build/movies` changed.

```sh
python3 web/serve.py game/mp2 5297 &                                    # from the repo root
node web/check.mjs http://127.0.0.1:5297/ 14 mv_startup                                     # startup.bik at boot
CHECK_KEYS="Down:700,Down:700,Down:700,Enter:9000" node web/check.mjs http://127.0.0.1:5297/ 160 mv_previously
CHECK_KEYS="Down:700,Down:700,Down:700,Down:700,Down:700,Enter:9000" node web/check.mjs http://127.0.0.1:5297/ 160 mv_credits_after
```

| movie | Chrome shot | what it shows |
|---|---|---|
| startup | `build/shots/web_mv_startup.png` | Remedy's opening montage, full screen, sound on (`BinkClose: frame 714 of 714`) |
| previously | `build/shots/web_mv_previously.png` | the graphic novel at 1024x640, centred (content rows 63-704 of 768), no colour fault |
| credits before | `build/shots/web_mv_credits_before_k6.png` | green screen: U/V = 0 through ffmpeg, the old 49.6 MB pack |
| credits after | `build/shots/web_mv_credits_after_k6.png` | white text on black, the same frame, the new pack |

Bits of the startup shot compared against `startup.bik` itself: the Chrome frame at 14 s is source frame 365 (MSE 5.0 at
160x120, i.e. one source frame and nothing else), so the streaks in it are the montage's motion blur, not a decode fault.
Contact sheet: `build/shots/movies_lane/movies.html`.

**Watching them yourself**: `http://127.0.0.1:5297/` (server above). startup plays on load. Then, on the main menu, three
ArrowDown + Enter plays Previously, five ArrowDown + Enter plays Credits; Esc/a key/click ends a movie early.

