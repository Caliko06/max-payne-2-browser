#!/bin/sh
# Ghidra headless on all images in build/img: function map + decompiled C (ExportMap.java, from maxpayne-re).
# Out: build/re/rea/c/<image>/<addr>.c and build/re/rea/map/<image>.tsv (gitignored; regenerate with this script).
# Three lanes: the exe, then mfc71 + X_GameObjectsMFC, then every other image smallest first.
cd "$(dirname "$0")/../.." || exit 1
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home}"
G=/opt/homebrew/opt/ghidra/libexec/support/analyzeHeadless; R="$PWD/build/re"; mkdir -p "$R/proj" "$R/log"
one() { b=$(basename "$1"); [ -s "$R/log/$b.done" ] && return
  GHIDRA_MAXMEM=3G "$G" "$R/proj" "$b" -import "$1" -overwrite -scriptPath "$PWD/tools/ghidra" \
    -postScript ExportMap.java "$R" -log "$R/log/$b.log" > "$R/log/$b.out" 2>&1
  if grep -q "ExportMap $b done" "$R/log/$b.out"; then date > "$R/log/$b.done"; echo "done $b"; else echo "FAIL $b ($R/log/$b.out)"; fi; }
if [ $# -gt 0 ]; then for n; do one "build/img/$n"; done; exit; fi
one build/img/MaxPayne2.exe &
( one build/img/mfc71.dll; one build/img/X_GameObjectsMFC.dll ) &
( for f in $(ls -Sr build/img/*.dll | grep -vE '/(mfc71|X_GameObjectsMFC)\.dll$'); do one "$f"; done ) &
wait; echo ALLDONE
