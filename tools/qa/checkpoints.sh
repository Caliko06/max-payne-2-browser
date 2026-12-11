#!/bin/bash
# QA checkpoint library: one in-level snapshot per chapter (host/snap.c RN_SNAP_GAME=1), saved at player control after the
# opening comic/cutscene, then each one restored in a fresh page and checked (mode game, controls free, its own level, no
# gate line). A probe then starts at ?snap=load&snapname=<level>&saves=server in ~0.4 s instead of a boot and a level load.
# Usage (QA build in build/web_qa): tools/qa/checkpoints.sh [K=4] [level ...]
# Out: build/web_qa_save/<level>.snap, build/qa/checkpoints.tsv (level, saved MB, restore s, state, verdict).
cd "$(dirname "$0")/../.."
K=${1:-4}; shift || true
L=${*:-"03_First_Hospital 04_Warehouse 05_First_Vodka 06_First_Dream 07_Maxs_Apartment 07_Maxs_Apartment_B 08_First_Address_Unknown 09_Upper_East_Side 10_Police_Station 11_Second_Address_Unknown 12_Condemned_Building 12_Condemned_Building_B 13_Construction_Site 13_Construction_Site_B 13_Construction_Site_C 14_Second_Dream 15_Second_Hospital 16_Second_Vodka 17_Crackhouse 18_Gognittis_Lot 19_Third_Address_Unknown 20_Third_Dream 21_The_Manor 21_The_Manor_B"}
P=5691; mkdir -p build/qa build/qa/cp
pkill -f "[s]erve.py game/mp2 $P"; (RN_WEBOUT=build/web_qa nohup python3 web/serve.py game/mp2 $P > build/qa/cp/serve.log 2>&1 &); sleep 2
one() {
  lv=$1; P=$2; U="http://127.0.0.1:$P/"
  printf 'control 150000\nwait 12000\nquit\n' > build/qa/cp/$lv.s1
  node web/player.mjs "$U?level=$lv&snap=save&snapname=$lv&saves=server&sf=120&env=RN_SNAP_GAME=1" build/qa/cp/$lv.s1 cps_$lv > /dev/null 2>&1
  rm -rf build/chrome-player-cps_$lv
  printf 'wait 2500\nstate\neval (()=>{const m=MPFF.read();return "LEVEL="+(m&&m.level)})()\nshot restored\n' > build/qa/cp/$lv.s2
  node web/player.mjs "$U?snap=load&snapname=$lv&saves=server" build/qa/cp/$lv.s2 cpl_$lv > /dev/null 2>&1
  rm -rf build/chrome-player-cpl_$lv
  s=build/logs/player_cps_$lv.log; l=build/logs/player_cpl_$lv.log
  mb=$(grep -o 'uploaded [0-9]*' $s | awk '{printf "%.0f", $2/1048576}')
  rs=$(grep -o 'second restored frame at real [0-9.]*' $l | awk '{print $NF}')
  st=$(grep -o '\[player\] state .*' $l | tail -1 | cut -c16-)
  at=$(grep -o 'LEVEL=[A-Za-z0-9_]\+' $l | tail -1 | cut -c7-)
  gate=$(node web/gate.mjs $l > /dev/null 2>&1 && echo 0 || echo 1)
  v=FAIL; [ -n "$mb" ] && [ -n "$rs" ] && echo "$st" | grep -q '"mode":"game".*"camPath":0,"skipping":0' && [ "$at" = "$lv" ] && [ "$gate" = 0 ] && v=PASS
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$lv" "${mb:-none}" "${rs:-none}" "${at:-?}" "$v" "$st"
}
export -f one
echo -e "level\tsaved_mb\trestore_s\tlevel_read\tverdict\tstate" > build/qa/checkpoints.tsv
printf '%s\n' $L | xargs -P "$K" -I{} bash -c "one {} $P" >> build/qa/checkpoints.tsv
pkill -f "[s]erve.py game/mp2 $P"
cut -f1-5 build/qa/checkpoints.tsv; echo "PASS $(grep -c PASS build/qa/checkpoints.tsv) of $(($(wc -l < build/qa/checkpoints.tsv) - 1))"
