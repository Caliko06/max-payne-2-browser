#!/bin/bash
# SWEEP lane: one bounded native run of one level, started with RN_JUMP (host/win32_mp2.c):
# the game's own console messages maxpayne_gamemode->gm_init(<levels.txt section>) then x_modeswitch->s_modeswitch(game).
# Usage: tools/sweep2.sh <level> [secs=70] [jump_at=16] [draw_at=secs-4]
# Writes build/sweep/<level>.log, build/sweep/<level>.png (last drawn frame). The native host plays no audio (no RN_WAV).
set -u
lv=$1; secs=${2:-70}; at=${3:-16}; draw=${4:-$((secs - 4))}
cd "$(dirname "$0")/.."
S=build/sweep/save_$lv; rm -rf "$S"; mkdir -p "$S"
J="@t:$at|@m:jump $lv|maxpayne_gamemode->gm_init($lv);|@w:1500|x_modeswitch->s_modeswitch(game);"
# SKIP=<s>: at <s> s of run time switch to game mode again, leaving the level's opening graphic novel (a mode switch).
[ -n "${SKIP:-}" ] && J="$J|@t:$SKIP|@m:skip comic|x_modeswitch->s_modeswitch(game);"
t0=$(date +%s)
RN_SAVE_DIR=$S RN_SECS=$secs RN_DRAW_AT=$draw RN_JUMP="$J" RN_LIFT_PROBES=4d34f0,12c32f6f,403f70,4028a0 \
  nice -n 10 ./build/sweep/${BIN:-maxpayne2} game/mp2 --shot build/sweep/$lv.png > build/sweep/$lv.log 2>&1
echo "level=$lv rc=$? wall=$(( $(date +%s) - t0 ))s"
