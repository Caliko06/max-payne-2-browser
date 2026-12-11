# Audio: the page's own output, measured

Sound path: the game (sndmfc.dll) decodes its .ras WAVs (ADPCM or PCM) into 16 channel buffers and plays them as
DirectSound buffers; `host/dsound.c` mixes those into one 44.1 kHz stereo ring in the shared heap; `web/audio.js` plays
the ring through an AudioWorklet (dynamic rate control, 0.67 output gain); `web/rec_tap.mjs` records what is sent to the
speakers (after that gain), so a measurement is of the page's real output, not of the game's intent.

## Record and measure

```sh
# whole play actions, with marks on the recording's clock (web/play.mjs); sounds are named by RN_SOUNDLOG
REC=build/audio/x.wav node web/play.mjs "http://127.0.0.1:5391/?level=01_Survival&env=RN_SOUNDLOG=2" 90 x
python3 tools/audio_events.py build/audio/x.wav --assets build/audio/assets/sounds
# any script path, the developer console's own lines (tools/audio_probe.mjs), one boot per run
STEPS=build/audio/steps_tv.json node tools/audio_probe.mjs "http://127.0.0.1:5391/?level=07_Maxs_Apartment&env=RN_SOUNDLOG=2" 100 p_tv
# one WAV: levels, digital silence (a dropout), flat-topped samples, and a game file inside it (ncc, 1.0 = sample exact)
python3 tools/audio_scan.py build/audio/x.wav --assets build/audio/assets/english --find 03_First_Hospital_Begin_02
```

`build/audio/assets` comes from `python3 tools/ras2.py game/mp2/MP2_Sounds.ras extract build/audio/assets/sounds .wav`
(and `MP2_English.ras` -> `english`, `MP2_Music.ras` -> `music`). The archive's streamed WAVs carry `0xFFFFFF` RIFF/data
sizes: the loader counts bytes, not the header, so do not trust ffprobe's duration for the jawbone tracks (a 15.4 s track
reports 30.8 s).

The console (`window.rnScript`, host/cheats.c CMD_LINE -> host/win32_mp2.c jump_send) takes the level script's own message
paths, so a real level object can be addressed:
`::StartRoom::TV_Button->A_Play3DSound(generic, tv_switch_on, "");` plays at the TV. An unknown command **closes the game**
(the console's parser throws), so use names copied from the .ldb.

## Measured (headless Chrome, `--mute-audio`, release `r_b2a3980` and the same source with the ds3d/pan log)

| category | evidence |
|---|---|
| comic narration | 03_First_Hospital: `02_Intro_End_02` ncc 1.00, `_03` 0.96, `_04` 0.98, `03_First_Hospital_Begin_02` 0.99 (`build/logs/web_play_bnovel.log`); the first panel starts 2.9 s after the novel mode, its 0.65 s in-run stream hold leaves the first second at ncc 0.99 |
| cutscene music + voice | 07: `cinematic_210` ncc 0.99; the two jawbone tracks are **inside that mix** (`Cinematic_210_max/_mona` vs `Cinematic_210` ncc 0.92-0.96 at the spoken seconds). The jawbone sounds alone run at JAWBONE_VOLUME 0.01 (MP2_Init.ras soundid.h), a lip-sync reference, not the audible dialogue |
| in-level voice | `maxs_apartment_dlg_1090` ncc 0.98; `first_hospital_dlg_1000` ncc 0.96 right after a savegame load |
| TV shows | `tv_ad_07_max_heat` ncc 0.97 (`A_PlaySound`); the real TV prefab's `A_Play3DSound` arrives as a 3D source at listener-space `1.22 -0.29 0.90`, pan +0.89 |
| music | `Max_Payne_Theme` ncc 0.996 at the slider's top; `Music_Mona` 0.998. The menu default is 50% (buffer volume -1003 = -10 dB), so the quiet intro is correct |
| weapons / world | `shoot_pumpshotgun` ncc 0.97, `shoot_beretta` 0.95, `shoot_kalashnikov` 0.95 at +31..+37 ms; enemy fire is 3D (below) |
| positional | TV switch at d = 3.38 m, min 1 m: gain 0.296 = 1/(1+(d-min)), pan +0.770 -> recorded L/R -12.7..-14.3 dB; camera turned -> pan +0.915 -> -20..-21.7 dB; turned back -> pan -0.825 -> **+15.5 dB** (left). Pan sign, distance gain and the listener transform all agree with the view |
| bullet time | world sounds are resampled by SetFrequency: kalashnikov 44 888 Hz, in bullet time 29 003 Hz on a 44 100 Hz buffer (0.66x); ncc 0.95 at the shifted rate against 0.25 at the file's own rate |
| volume options | Music slider 50% -> buffer -1003, 0% -> -10000 (2.72 s of digital silence), 100% -> 0 dB, back to 50% -> -1003; Effects slider moves the slider-move cue from -3597 to -2330 (14 dB) and to 0 the clicks fall to -41 dB. Both reach sndmfc and the mixer |
| Bink | startup.bik soundtrack ncc 0.992 against `build/movies/startup_ref.pcm`, 1,050,025 of 1,050,630 samples played; the credits use the same `bink_mix` |
| crackle / dropouts / drift | 79 s run: 3,360,175 frames mixed and 3,359,190 taken, **0** ring silence (gameplay), **0** resyncs, **0** frames overwritten, **0** clipped, flat-topped samples 0.0000-0.0031 %. The only silence is 456 frames during the initial 12 s level load and a 0.389 s gap on a savegame load (load screen). 62 Plays in a 60 s fight: no host-caused silent cue (not mixed 0, held 0, DS3D max distance 0, never filled 0); 0 sounds asked and never voiced |

## What is silent, and why it is not a bug

- The first Plays of the 12 channel buffers mix zeros (the game writes into a channel before its first sound). The
  accounting reports them as `mixed zero`; they are not lost cues.
- `dsound stream N: held` is the mixer refusing to replay a stale lap of a channel buffer whose data the game has not
  refilled. One-shot channel buffers hold at their tail; a stream holds only when the game itself stopped refilling
  (level load, save) - the audio never replays old data and never clicks.
- The jawbone tracks at 0.01 and the `Cinematic_XXX.wav` at 0.9 are one cutscene: the voice is in the mix.
- `graphic_novel\transition.wav` (the first note of every novel) is **all zeros in MP2_English.ras** (3.0 s, rms -inf):
  the page plays it, it is the game's own silent page-change cue.

## Touched

`host/dsound.c`: `RN_SOUNDLOG` prints the 3D pan with each named fill and the game's DS3D positions (`ds3d pos`), the
values that make the positional table above checkable from the log alone. No behavior change.

`tools/audio_scan.py`: levels, silence runs, flat tops, and a game file inside a recording (resamples correctly when the
file's rate differs from 44.1 kHz). `tools/audio_probe.mjs`: boots a level, skips the novel/cutscene, then runs a step
list (console lines, keys, clicks, marks, shots) against `web/rec_tap.mjs`.

## Open

- Safari: not measured in this pass (Chrome evidence only).
- The fingerprint of the *credits* Bink audio is not recorded separately; it is the same host path as startup.bik.
