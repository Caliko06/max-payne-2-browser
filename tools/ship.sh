#!/bin/zsh
# Ship HEAD to the local release page (http://127.0.0.1:5282, build/release/keep.sh) in about a minute, one command:
#   1. HEAD's host, tools, census and web go into the persistent release source tree build/release/src by checksum, so
#      only files that changed get a new mtime and build.py recompiles just those; build/release/src/build/gen is relifted
#      first when a lift input changed (build.lift_all: its stamp covers census/, build/img and the emitter).
#   2. The live release is cloned (APFS clonefile, instant) and gets the new engine, page and guest images.
#   2b. build.py web-check: the release's wasm must be the link of objects built from HEAD's sources and stamps, else refused.
#   3. One smoke play on a private port (web/play.mjs, LEVEL, default 03_First_Hospital): 0 lines of web/gate.mjs (the one list: STOP, Aborted, RuntimeError, JS/page error, failed save, refused pipeline) and
#      player control; the page's boot snapshot (tools/snap/reload.mjs): a fresh profile boots to the menu and stores
#      it, a reload restores it and shows the menu, 0 errors; and a fresh phone boot to menu (web/phone.mjs). Any fails: nothing is swapped.
#   4. Atomic swap of build/release/current, the 5282 server restarts (keep.sh), the served wasm is checked byte for byte.
#   5. Only the live release and the one before it are kept.
# Usage: tools/ship.sh            SMOKE=0 tools/ship.sh (skip 3)       LEVEL=01_Survival tools/ship.sh
#        tools/ship.sh rollback   (back to the previous release)
set -euo pipefail; zmodload zsh/datetime
cd "$(dirname "$0")/.."
R=build/release; SRC=$R/src; LIVE=5282; PRIV=5289
# One ship at a time: a second one waits here (two at once shared $SRC and port $PRIV and swapped a mixed build, 2026-12-08).
zmodload zsh/system; : >> $R/ship.lock; zsystem flock -t 900 $R/ship.lock || { echo "no lock on $R/ship.lock in 15 min"; exit 1; }
T0=$EPOCHREALTIME; lap() { printf '%s %.1fs\n' "$1" $((EPOCHREALTIME - T0)); }
up() { for i in {1..60}; do curl -sf -o /dev/null "http://127.0.0.1:$1/" && return 0; sleep 0.25; done; echo "port $1 not up"; return 1; }
restart_live() {
  lsof -tiTCP:$LIVE -sTCP:LISTEN | xargs kill 2>/dev/null || true; sleep 0.5; up $LIVE
  local f=$R/current/build/web/maxpayne2.wasm
  [ "$(curl -s http://127.0.0.1:$LIVE/out/maxpayne2.wasm | md5 -q)" = "$(md5 -q $f)" ] || { echo "5282 serves other bytes than $f"; exit 1; }
}
swap() { ln -s "$1" $R/current.new && mv -h $R/current.new $R/current; }

if [ "${1:-}" = rollback ]; then
  prev=$(cat $R/previous); cur=$(readlink $R/current); swap "$prev"; echo "$cur" > $R/previous; restart_live
  echo "5282: $prev (was $cur)"; exit 0
fi

SHA=$(git rev-parse --short HEAD)
TMP=$(mktemp -d); git archive HEAD host tools census web | tar -x -C "$TMP"
rsync -rc --delete --exclude /build/ "$TMP"/ $SRC/; rm -rf "${TMP:?}"
(cd $SRC && python3 tools/recomp/build.py lift-web) \
  > $R/build_$SHA.log 2>&1 || { tail -15 $R/build_$SHA.log; exit 1; }
lap "build ($(grep -oE 'compiled [0-9]+ files|lift inputs unchanged|: lifted' $R/build_$SHA.log | sort -u | sed 's/^: lifted/relifted/' | tr '\n' ' '))"

CUR=$(readlink $R/current); NEW=r_$SHA; [ "$NEW" = "$CUR" ] && NEW=r_${SHA}_$(date +%H%M%S)
[ -e $R/$NEW ] && rm -rf "${R:?}/${NEW:?}"
cp -cR $R/$CUR $R/$NEW
rsync -rc --delete $SRC/web/ $R/$NEW/web/
rm -rf $R/$NEW/build/img $R/$NEW/build/web
cp -cR $SRC/build/img $R/$NEW/build/img; cp -cR $SRC/build/web $R/$NEW/build/web
[ -d "$PWD/build/packs" ] && ln -sfn "$PWD/build/packs" "$R/$NEW/build/packs"
mkdir -p $R/$NEW/tools/ghost; cp $SRC/tools/ghost/exits.json $R/$NEW/tools/ghost/   # web/serve.py serves it as /route.json (web/ffwd.js)
echo "$NEW: HEAD $SHA ($(git log -1 --format=%s | cut -c1-90)); tools/ship.sh $(date '+%F %T') from $CUR" > $R/$NEW/RELEASE
lap "release $NEW"
# Freshness: the release's wasm must be the link of objects built from HEAD's host/, census/fn and build inputs (build.py web-check,
# against the stamps the build wrote in $SRC); a stale or foreign engine is refused with SMOKE=0 too (it ran as 'ABI 3, this file 4').
REL=$PWD/$R/$NEW
FR=$(cd $SRC && python3 tools/recomp/build.py web-check $REL/build/web 2>&1) || { echo "$FR" | tail -2; echo "STALE ENGINE in $NEW; 5282 untouched"; exit 1; }
lap "fresh ($NEW wasm = HEAD's host/, census/fn, build inputs)"

if [ "${SMOKE:-1}" != 0 ]; then
  LV=${LEVEL:-03_First_Hospital}; L=build/logs/web_play_ship_$SHA.log
  S=build/logs/snap_reload_ship_$SHA.txt
  PP=build/chrome-phone-ship-$SHA; PL=build/logs/phone_ship_$SHA.log
  rm -rf "$PP"
  lsof -tiTCP:$PRIV -sTCP:LISTEN | xargs kill 2>/dev/null || true
  python3 $R/$NEW/web/serve.py game/mp2 $PRIV > build/logs/serve$PRIV.log 2>&1 & SP=$!
  up $PRIV
  # All three smoke checks hit read-only ThreadingMixIn serve.py with isolated Chrome profiles and logs: run in parallel.
  node web/play.mjs "http://127.0.0.1:$PRIV/?level=$LV" 150 ship_$SHA > /dev/null 2>&1 & P_PLAY=$!
  node tools/snap/reload.mjs "http://127.0.0.1:$PRIV/" ship_$SHA > $S 2>&1 & P_SNAP=$!
  PROFILE="$PP" node web/phone.mjs "http://127.0.0.1:$PRIV/" 'waitmode:menu:90000;state;shot:menu' ship_$SHA > /dev/null 2>&1 & P_PHONE=$!
  wait $P_PLAY || true
  snap_rc=0; wait $P_SNAP || snap_rc=$?
  wait $P_PHONE || true
  kill $SP 2>/dev/null || true; rm -rf "$PP"
  err=$(node web/gate.mjs $L | wc -l | tr -d ' ' || true); ctl=$(grep -m1 -oE '^[0-9.]+ \[play\] control ready' $L | cut -d' ' -f1 || true)
  [ "$err" = 0 ] && [ -n "$ctl" ] || { echo "SMOKE FAIL $LV: errors=$err control=${ctl:-never} ($L); 5282 untouched"; exit 1; }
  [ "$snap_rc" = 0 ] || { cat $S; echo "RESTORE SMOKE FAIL; 5282 untouched"; exit 1; }
  perr=$(node web/gate.mjs $PL | wc -l | tr -d ' ' || true)
  pmenu=$(grep -m1 -oE 'waitmode menu -> menu after [0-9.]+ s' $PL || true)
  [ "$perr" = 0 ] && [ -n "$pmenu" ] || { echo "PHONE SMOKE FAIL: errors=$perr (${pmenu:-timeout}) ($PL); 5282 untouched"; exit 1; }
  lap "smoke parallel ($LV ctl ${ctl}s; restore $(head -2 $S | sed 's/ (snapshot read.*//' | tr '\n' ';'); phone $pmenu; 0 errors)"
fi

echo "$CUR" > $R/previous; swap $NEW; restart_live
for d in $R/r*_*(N/); do b=${d:t}; [ "$b" = "$NEW" ] || [ "$b" = "$CUR" ] || rm -rf "${R:?}/${b:?}"; done
lap "live 5282 = $NEW (rollback: tools/ship.sh rollback -> $CUR)"
