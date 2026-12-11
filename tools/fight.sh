#!/bin/bash
# Firefight frame times of a web build (web/play.mjs FIGHT_S) on this machine.
#   tools/fight.sh <where: local> <tag> <out dir, e.g. build/web> <port> <level[&query]> [secs=30] [ENV=V ...]
# Extra ENV=V pairs go to play.mjs (PROF=1: CPU profile of every thread).
# Prints play.mjs's FIGHT/PROF lines; build/perf/fight_<tag>.json holds the rest.
set -eu
[ $# -ge 5 ] || { sed -n 2,6p "$0" >&2; exit 2; }
WHERE=$1 TAG=$2 OUT=$3 PORT=$4 LEVEL=$5 SECS=${6:-30}; shift 5; if [ $# -gt 0 ]; then shift; fi
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
run='pkill -f "serve.py .* $PORT\$" 2>/dev/null; sleep 0.3
RN_WEBOUT=$OUT nohup python3 web/serve.py game/mp2 $PORT </dev/null >build/logs/serve$PORT.log 2>&1 & SP=$!; sleep 1.5
mkdir -p build/perf build/logs build/shots
env FIGHT_S=$SECS "$@" $NODE $PLAY "http://127.0.0.1:$PORT/?level=$LEVEL" 400 $TAG | grep -E "^(FIGHT|PROF)" || echo "no FIGHT line: build/logs/web_play_$TAG.log"
kill $SP 2>/dev/null || true'
OUT=$OUT PORT=$PORT LEVEL=$LEVEL TAG=$TAG SECS=$SECS NODE=node PLAY=web/play.mjs bash -c "$run" _ "$@"
