# Max Payne 2: every version, what is inside it, and which one to use

Written 2026-12-08. Every hash and size below was measured in this repo unless the row says
otherwise. `census/versions.json` holds the machine-readable version of this page, and
`tools/identify_version.py` decides which build any folder is.

The short answer for the port: the build in `game/mp2` is **1.01 as Steam has shipped it**, and its
executable carries the `MYTH/DEViANCE` no-CD marker. The retail CD 1.0 is the same code, wrapped in
SafeDisc, with one module genuinely rebuilt. There is no official GOG build. There is no mobile, Mac
or Linux release.

## 1. Builds proven by bytes

| build | where it comes from | exe size | exe sha256 (first 16) | PE stamp | FileVersion | protection |
|---|---|---|---|---|---|---|
| `retail-1.0-cd` | retail CD 1.0, English, 4 cabinets on 3 discs | 2,669,317 B | `b8d935bfe6a73c7b` | 2003-09-26 11:49 | `1, 0, 98, 0` | SafeDisc-style wrapper |
| `steam-1.01-myth` | Steam since 2008, and every later bundle that copies it | 1,486,848 B | `1e25cafc37174a60` | 2003-10-17 13:45 | `1, 1, 102, 0` | none; `MYTH/DEViANCE` at file offset `0xb6c` |
| `demo-1.01-2003-10-20` | US demo installer, `MaxPayne2Demo.exe` | 1,486,848 B | `af40dc66fa8b99c3` | 2003-10-20 13:35 | `1, 1, 102, 0` | none; no `MYTH` marker |
| official 1.01 patch | `maxpayne2_v1-01_patch.exe`, 5,494,124 B | n/a | installer `f36b27fd6f83aee3` | InstallShield stub 2002-12-02 | n/a | n/a |

Full hashes:

```
b8d935bfe6a73c7b2dc25759f69f3dd379c0fc077aad209581b4308e2ce2e66b  MaxPayne2.exe      (retail 1.0)
1e25cafc37174a607b58a38dfac796056f0f38f35d253b0b2d7677f9bd7bd010  MaxPayne2.exe      (1.01, Steam/Myth)
af40dc66fa8b99c358441fc11bb4cc68e1cb7b09d17195ae2ef58cfd78b2e8d0  MaxPayne2Demo.exe  (US demo, 2003-10-20)
f36b27fd6f83aee353701a5c6806691ff379e235b6f1f55b3134592ce0e0e20f  maxpayne2_v1-01_patch.exe  (official patch)
```

The patch hash is confirmed twice: a 2026 upload (`max-payne-2-2003` item, inside a RAR) and a 2021
upload (`max-payne-2-v1.01` item, inside a ZIP dated 2003-10-21) are the same file.

### Retail 1.0 is a SafeDisc wrapper

The 1.0 executable has seven sections instead of four:

| section | raw size | note |
|---|---|---|
| `.text` | 929,792 | same size as in 1.01 |
| `.rdata` | 368,640 | |
| `.data` | 102,400 | |
| `.jfwhz` | 278,528 | random name, DRM |
| `.kwllwk` | 741,376 | random name, DRM, holds the entry point |
| `.idata` | 110,592 | rebuilt import table |
| `.rsrc` | 81,920 | |

Entry point `0x194347` sits inside `.jfwhz`, not in `.text`, and there is no `.reloc`. That is the
classic SafeDisc shape, and it is the whole reason the file is 1.18 MB larger than 1.01.

The 1.0 disc set is complete: `unshield t` decompresses and tests all 85 files from the four
cabinets (`data1` `data2` `data3` `data4`), so nothing is missing from this set.

### The demo is the third real build

`maxpayne2demo.exe` (257,534,436 B) is an InstallShield 7 self-extractor. Its cabinets are not
compressed at the front, so they can be carved straight out of the file and unshielded:
`data1.cab` at offset 111,145 (310,221 B), `data1.hdr` at 421,366 (19,903 B), `data2.cab` at 441,269
(257,093,167 B). Inside:

- `MaxPayne2Demo.exe`, 1,486,848 B, PE stamp **2003-10-20**, `FileVersion 1,1,102,0`, entry `0xd35f0`,
  clean sections, no `MYTH` marker. Three days newer than the 1.01 patch.
- 25 of the 26 DLLs are **byte-identical to the Steam 1.01 build**, including the D3D8 driver. The
  only difference is `SysInfo.dll`, which is the older 1.0 one (`eaf7c858...`, not `f82d757c...`).
- Its own data set: `MP2Demo_Data.ras` 118 MB, `_English` 76 MB, `_Levels` 82 MB, `_Music` 17 MB,
  `_Sounds` 14 MB, `_Init` 393 KB. About 310 MB instead of 1.2 GB.
- It ships `Startup Hang Patch/e2mfc.dll` and `e2driver/e2_d3d8_driver_mfc.dll` that are **not** any of
  the known builds; they are the community startup-hang fix, not game builds.

So the demo is a 1.01-lineage engine with the pre-fix support DLL, wrapped around three levels. It is
a clean, unbranded executable of the same version as the lift target, but its code is laid out
differently (entry `0xd35f0`, 867k of 929k `.text` bytes differ from the Steam exe), so it cannot be
used to byte-locate the Myth crack patch. It can be used to test streaming and level loading on a
250 MB data set.

## 2. What actually changed from 1.0 to 1.01

Measured by diffing the PE sections of all 27 modules, 1.0 CD against the 1.01 in `game/mp2`.

| module | .text | other |
|---|---|---|
| 18 game DLLs (17 engine modules plus `e2_d3d8_driver_mfc.dll`) | **byte-identical** | 3 bytes differ in `.rdata`: a build stamp at `rlmfc.dll+0x284c4`; PE timestamp and checksum differ |
| `eax.dll`, `binkw32.dll`, `mfc71.dll`, `msvcp71.dll`, `msvcr71.dll`, `oleacc.dll` | byte-identical | nothing |
| `SysInfo.dll` | 20,480 → 24,576 B, **94% different** | the one real code change |
| `MaxPayne2.exe` | 93.7% of bytes differ, same section size | 1.0 is the DRM-wrapped copy of the same program: 95 of 200 random 24-byte sequences taken from the 1.01 `.text` appear verbatim inside the 1.0 exe, so this is a relocation, not different source |

`MP2_Init.ras` is byte-identical between the two (`56a4e81a...`), and the 1.01 patch is 5.4 MB while
the data is 1.2 GB, so no level, dialogue or movie data was repacked.

The 1.01 changelog (`help/patch.htm`) is three lines: fix "Exception: Bad Allocation" on Windows
98/Me while loading levels, faster loading on low-end machines, and **"Improved Technical Support
Tool to include CD-ROM Model"**. `SysInfo.dll` is exactly the module that collects machine
information for the support tool, so the byte evidence and the changelog agree: 1.01 is a
`SysInfo.dll` fix plus a version bump, not a different game.

Consequence for the lift: 1.0's DLLs are interchangeable with 1.01's except `SysInfo.dll`, and the
1.0 executable is not worth lifting (the code is the same, only relocated, and half of it is behind
a DRM stub).

## 3. Every distribution found

| release | date | platform | what it is | status here |
|---|---|---|---|---|
| Retail NA | 2003-10-15 | Windows | 1.0, SafeDisc | bytes verified (English set) |
| Retail EU | 2003-10-24 | Windows | 1.0, SafeDisc, same binaries, localized `.ras` | INFERENCE, same engine |
| Official 1.01 patch | 2003-10 (file dated 2003-10-21 in a 2003 ZIP) | Windows | installer that updates a 1.0 install | installer hash verified; resulting exe not extracted |
| US demo | exe built 2003-10-20 | Windows | hospital, warehouse, most of the Vodka chapter, Dead Man Walking on Manor Yard only; 310 MB of `MP2Demo_*` data | bytes verified |
| Bonus disc | 2003-10-24 | Windows | `Bonus Dead Man Walking Chapters.mp2m`, 17,933,781 B | present in `game/mp2` |
| Steam | 2008-01-04 | Windows | 1.01 built on the Myth no-CD exe; depots `12151` base + `12152` en, `12154` it, `12155` de, `12156` ru; public build `252035`, manifest `1390811977241465426`, 1,668,252,304 B | exe verified |
| GOG | never | — | not sold; only a Dreamlist entry exists | verified absent (2026-12-08) |
| "Max Payne 1&2" DVD | files dated 2015-01-28 | Windows | third-party repack (Inno Setup 5.5.0 installer); Max Payne 2 is the Steam 1.01 file set | source of `game/mp2`, verified |
| 1C-SoftClub DVD | 2012 re-release | Windows | Russian DVD, `MP2_DVD.iso` 1,361,313,792 B, 53 files | exists (`archive.org` item `mp-2-dvd`), bytes unverified |
| "XXI век" 2-CD | 2003 | Windows | Russian 2-CD set | exists, bytes unverified |
| French / Spanish retail | 2003 | Windows | localized `.ras` + localized installer | exist, bytes unverified |
| German retail | 2003-10-24 | Windows | USK 18 "Keine Jugendfreigabe"; Schnittberichte lists no cut report | no cut version found |
| Xbox | NA 2003-11-25, EU 2003-12-05 | Xbox | port by Rockstar Vienna | not liftable |
| PS2 | NA 2003-12-02, EU 2003-12-05 | PS2 | port by Rockstar Vienna, visibly weaker | not liftable |
| PS2 Classics | 2013 | PS3 | `SLUS 20814` re-release of the PS2 build | not liftable |
| PS2 Platinum (EU) | 2000s | PS2 | budget re-issue of the same PS2 disc | not liftable |
| Mod tools + example levels | 2003 | Windows | official modding kit and sample levels, not a game build | useful for the level format |
| PS2 pre-release | build dated 2003-11-04 | PS2 | listed in a 2025 leak index (`rggars`), payload not public | lead only |
| Mac / Linux / mobile | — | — | no official release exists; "Max Payne Mobile" (2012) is the first game | verified absent |

Notes that matter:

- **Steam's executable is a crack.** Kotaku (2010-05-12) reported that the Steam exe displays the
  `MYTH/DEViANCE` logo, that the same logo appears in a Myth no-CD hack, and that Rockstar never
  explained it. Our target exe contains that exact string at `0xb6c`, and it is byte-identical to
  the `maxpayne2_v1-01_crack.rar` executable that circulates with the 1.0 CDs. Whatever the
  official 1.01 exe looks like, every 1.01 copy we could obtain is this one file.
- **Steam says two dates.** The store page prints 6 January 2011; Steam's appinfo says the game went on
  sale 4 January 2008 and its public build has not changed since 2014-05-01. The 2008 date is the
  release; the 2011 one is store metadata.
- **`ref/rv4102/tools/game-hashes.txt` says "Steam / GOG 1.01".** The GOG half is wrong: Max Payne 2
  is not and has never been on GOG. The hash list itself matches our Steam/Myth build.
- The 1.0 English installer puts `mfc71.dll`, `msvcp71.dll` and `msvcr71.dll` in the Windows system
  folder, not in the game folder. A "1.0 install" is therefore not a flat folder; the 2015 bundle and
  Steam are.

## 4. Which version is worth what

| version | use |
|---|---|
| `steam-1.01-myth` | the lift target: 27 modules, no CD check, no DRM to emulate, `SysInfo.dll` fixed |
| `retail-1.0-cd` | second data point with identical code for 17 DLLs; good for differential tests of the loader and level streaming; its `SysInfo.dll` and exe should not be mixed into the 1.01 build |
| official 1.01 patch | provenance only, until someone applies it on Windows and hashes the result |
| `demo-1.01-2003-10-20` | same engine as the target (25/26 modules identical), 310 MB of data; test streaming and level loading without the 1.2 GB set; its exe is a clean 1.1.102.0 sample |
| Bonus disc content | extra Dead Man Walking maps, data only |
| Xbox / PS2 | different engines; useful only as reference for assets or behavior, never for the x86 lift |

## 5. Open, and how to close it

- **Official 1.01 exe.** Needs the patch run against a 1.0 install on Windows (or Wine, not installed
  here). Until then, "1.01" in this repo means the Steam/Myth file.
- **Where exactly the Myth crack patches.** Locating it needs the official 1.01 exe. The demo exe is
  the same version but a different layout, so it cannot stand in.
- **Localized binaries.** Steam keeps English, Italian, German and Russian language depots
  (`12152`, `12154`, `12155`, `12156`) over one base depot, which is what a localized-`.ras` release
  looks like. The retail French, Spanish, German and Russian discs are assumed to work the same way.
  Unverified; one hash of one localized exe would settle it.
- **Steam today.** Public build `252035` (2014-05-01) is the current depot, so the 2010 exe has had
  time to be replaced. Confirming it still ships `1e25cafc...` needs an owned copy or the manifest.
- **PS2 2003-11-04 build.** Exists in a leak index, not public. Not needed for the port.

## 6. Identifying any copy

```
python3 tools/identify_version.py            # defaults to game/mp2
python3 tools/identify_version.py /path/to/copy --json
```

It prints the executable fingerprint (size, PE stamp, FileVersion, entry, sections, DRM wrapper,
MYTH marker) and then, per known build, how many of the 27 modules match, which differ, and which
files belong to no known build. It never guesses: an unmatched copy is reported as unknown.
