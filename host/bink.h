// binkw32.dll HLE: the 9 exports e2_d3d8_driver_mfc.dll imports (census/imports.tsv), played from the .bkm packs
// tools/bink2.py transcodes offline from the game's own .bik files (docs/movies.md).
#pragma once
#include "host.h"

extern const Api bink_apis[];
extern const int bink_api_count;

// The dsound mixer thread adds the playing movie's soundtrack (44100 Hz stereo float, the mixer's rate) into out[n].
void bink_mix(float *out, uint32_t n);
