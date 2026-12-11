#!/bin/zsh
# Parallel randomized player sessions against a live page; one summary line per seed (error lines, last mode, shots).
# Usage: tools/chaos.sh <url> <seed>...     e.g. tools/chaos.sh http://127.0.0.1:5282/ 11 22 33 44
set -u
cd "$(dirname "$0")/.."; URL=$1; shift; mkdir -p build/chaos
for s in "$@"; do python3 tools/chaos.py $s > build/chaos/s$s.txt
  (timeout 900 node web/player.mjs "$URL" build/chaos/s$s.txt chaos$s > build/chaos/out$s.txt 2>&1) & done; wait
for s in "$@"; do o=build/chaos/out$s.txt
  printf '%s errors=%s last=%s shots=%s\n' $s "$(grep -cE 'ERROR|pageerror|crashed' $o)" "$(grep -o '"mode":"[a-z]*"' $o | tail -1)" "$(grep -c 'shot build' $o)"; done
