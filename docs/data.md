# MP2 data: same RAS format as MP1

> 2026-12-08, later the same day: the damage below is history. The 21 damaged files were replaced from the archive.org
> ISO (md5 a9606ad965b4fb8d2eaf39f51972de4d, equal to the item's published md5); game/mp2 now equals the ISO's `Max Payne 2`
> folder (83 of 83 files), 0 zero blocks, and `tools/ras2.py game/mp2 census census/ras` gives 6,390 of 6,390 entries intact.
> The zeros were an interrupted chunked download, not the ISO. Tables below describe the old copy.

Verdict: the archive format is MP1's, byte for byte. `tools/ras2.py` is MP1's `tools/ras.py` with the reader untouched
(only MP1's cheats/menu code dropped and a `census` added). MP2's data can ride MP1's machinery. **The blocker is the copy,
not the format**: 861,601,792 of 1,600,519,534 `.ras` bytes in `game/mp2` are zero, in 64 KiB-aligned runs, and
`MP2_Music.ras` lost its header. A clean copy of the 6 damaged archives is needed before any pack is built.

## Format (FACT)

- Reader in MP2 v1.01 `rlmfc.dll` (capstone, this session): header loader `0x10008bf0` reads 0x2c bytes
  (`cmp eax,0x2c` at `0x10008c85`), decrypts 0x24 bytes with the seed via `0x10006760` (rol `i%5`, `s*0xab-(s/0xb1)*0x763d`
  as magic-divide `0xb92143fb>>7`, xor `(i+3)*6`, add `s`), CRCs the header with its CRC field zeroed (`0x10008cbe..0x10008cf4`)
  and checks version 1.2 (`cmp dword [esi+0x1c],0x3f99999a` at `0x10008d12`). Same cipher and layout as MP1's reader.
- The lead string "Archive version check" does not exist in any MP2 module (ASCII or UTF-16 search of `game/mp2/*.dll,*.exe`).
- Methods: levels LZSS (method 1, 24 of 24 entries), everything else stored (method 3); method 2 (encrypted entry) 0 entries.
  MP1 shows the same split (`x_level*.ras` method 1, the rest method 3; `tools/ras.py` on `an MP1 install`).
- LZSS entries carry the 12-byte `RA->` header (`0x3e2d4152`, size, code length = stored - 12).

| archive | entries listed | dirs | methods | intact / partial / zeroed | sample magic (intact) |
|---|---|---|---|---|---|
| MP2_Data.ras | 3228 of 3228 | 302 of 302 | m3 | 1604 / 2 / 1622 | 10 of 20 (10 of 10) |
| MP2_English.ras | 2379 of 2379 | 49 of 49 | m3 | 1413 / 2 / 964 | 13 of 20 (13 of 13) |
| MP2_Init.ras | 27 of 27 | 5 of 5 | m3 | 27 / 0 / 0 | 20 of 20 (20 of 20) |
| MP2_Levels_A.ras | 8 of 8 | 2 of 2 | m1 | 2 / 2 / 4 | 3 of 8 (2 of 2) |
| MP2_Levels_B.ras | 13 of 13 | 2 of 2 | m1 | 2 / 4 / 7 | 4 of 13 (2 of 2) |
| MP2_Levels_C.ras | 3 of 3 | 2 of 2 | m1 | 0 / 2 / 1 | 1 of 3 (0 of 0) |
| MP2_Music.ras | header zeroed | - | - | bytes 0..57,475,072 zero | 0 (not parsed) |
| MP2_Sounds.ras | 686 of 686 | 16 of 16 | m3 | 686 / 0 / 0 | 20 of 20 (20 of 20) |

Out-of-range entries: 0 in 7 parsed archives; every archive's data ends exactly at EOF (`contiguous_to_eof`).
Sample: seeded (`2003:<archive>`), `min(20, entries)` per archive = 104 possible (Levels hold 8/13/3), 71 of 104 pass,
**67 of 67 intact entries pass**; all 33 failures sit in zero-filled extents (29 zeroed, 4 partial). The 4 intact level
entries decode in full to their directory size (03, 09, 10, 19). Music tail: 36 chained `RIFF/WAVE` (fmt tag 2, MS ADPCM)
from 63,051,741 to 167,062,351, so it is a stored archive like MP1's `x_music.ras` (INFERENCE).

## Range reads and packs

- Every entry is one contiguous extent `[offset, offset+stored)`. Stored entries (m3) are directly range-readable at any
  sub-offset, as in MP1. Level `.ldb` (m1) is a sequential LZSS stream: the whole extent is fetched and decoded, as MP1 levels.
- No startup level: `levels.txt` (Data.ras dir 47) has `StartupLevel = FALSE` for all 29 levels. First level is
  `03_First_Hospital` (LNID_PART1_PROLOGUE). Note `12_Condemned_Building_b.ldb` in levels.txt vs `_B` in the archive: lookup must be case-insensitive.
- Boot static leads (INFERENCE, no runtime trace): `MP2_Init.ras` whole (584,059 B, 27 config/shader files incl.
  `globalconfig.txt`, `StartupVideoName = "movies\startup.bik"`), exe strings `data\dialogtexts.txt`, `data\dialogdefaults.txt`,
  `globalconfig.txt`, `console.txt`, plus Data/English `\data\menu\bitmaps` (1,316,736 + 786,816 B).

### First-level cold budget (03_First_Hospital)

| piece | bytes | basis |
|---|---|---|
| Init.ras whole | 584,059 | FACT |
| 03_First_Hospital.ldb, one range | 22,003,961 LZSS (35,018,816 decoded) | FACT |
| same as MP1 pack format (brotli q9 lgwin 24, whole file) | 17,437,232 | FACT (q11: 14,952,279) |
| shared Data/English reads at level init (skins, skeletons, particles, sounds, graphic novel) | UNKNOWN | needs an RN_FILELOG run (MP1 `level_pack.py record`) |

Part I (03..09, all of Levels_A): 241,280,016 B LZSS on the wire as ranges, 367,127,643 B decoded.

## Reproduce (each under 1 min except where noted)

```
python3 tools/ras2.py game/mp2 zeros census/ras/zero_runs.json      # damage map, ~1 s
python3 tools/ras2.py game/mp2 census census/ras                    # archives.json + gate lines, ~30 s
python3 tools/ras2.py game/mp2/MP2_Levels_A.ras list                # extents of one archive
```

## UNKNOWN

- The real read set of boot and of the first level (shared Data/English bytes): needs the running port with a file log.
- Whether the damage came from the archive.org ISO itself or from the copy step (`docs/target.md` provenance). A clean
  install's hashes would settle it; `census/data_files.json` hashes describe this damaged copy.
- Music archive directory (lost).
