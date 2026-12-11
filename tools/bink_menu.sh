#!/bin/sh
# Menu -> Previously (Down x3, Return) and Menu -> Credits (Down x5, Return): each movie through the game's own player.
cd "$(dirname "$0")/.."
D=${DOWN:-DOWN}
run() { name=$1 keys=$2; rm -rf build/save
  RN_BINKLOG=1 RN_KEYS="$keys" RN_WAV=build/movies/game_$name.wav RN_SECS=${SECS:-60} ./build/maxpayne2 game/mp2 --shot build/shots/movie_game_$name.png > build/logs/movies_$name.log 2>&1
  echo "== $name"; grep "bink:\|RN_KEYS\|halt" build/logs/movies_$name.log | head -12; }
run previously "30000:$D,30600:$D,31200:$D,31800:RETURN"
run credits "30000:$D,30600:$D,31200:$D,31800:$D,32400:$D,33000:RETURN"
