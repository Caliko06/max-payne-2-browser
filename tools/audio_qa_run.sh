#!/bin/bash
# One recorded play.mjs run per chapter, 2 at a time: tools/audio_qa_run.sh <port> chapter...   (out: build/qa/audio/<chapter>.*)
# MUTE=1: the same run with the page's output gain at 0 (tools/audio_qa_mute.mjs), outputs <chapter>_muted.*
P=$1; shift
one() {
  c=$1; s=''; X=''
  if [ "$MUTE" = 1 ]; then s=_muted; X="--import=$PWD/tools/audio_qa_mute.mjs"; fi
  NODE_OPTIONS="$X" TAIL_S=6 REC=build/qa/audio/$c$s.wav timeout 240 node web/play.mjs "http://127.0.0.1:$P/?level=$c&env=RN_SOUNDLOG=2" 90 qa_$c$s > build/qa/audio/$c$s.out 2>&1
  echo "$c$s exit $?"
}
export -f one; export P MUTE
printf '%s\n' "$@" | xargs -P 2 -I{} bash -c 'one {}'
