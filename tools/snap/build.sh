#!/bin/zsh
# Boot snapshot builds (docs/snapshot.md): the shared lifted objects (build/obj, build/wobj; read only) + host/ + the
# return-address continuations host/snap.c resumes through (tools/snap/liftcont.py) + the frame probe 0x4028a0.
#   tools/snap/build.sh native   -> build/snap/mp2n
#   tools/snap/build.sh web      -> build/web_snap/maxpayne2.{js,wasm}  (serve: RN_WEBOUT=build/web_snap web/serve.py game/mp2 <port>)
# CONT: main thread Run -> AfxWinMain -> entry, sndmfc's sound thread 0x10604bd0 -> mfc71 -> msvcr71 (the save logs them).
cd "${0:A:h}/../.."
CONT=(403faa 407557 401479 4014bd 12c32fc5 4d3675 10604c30 12c10ff8 12e09565)
G=build/snap/gen
[[ $G/table.c -nt build/gen/table.c && $G/cont.c -nt tools/snap/liftcont.py ]] || python3 tools/snap/liftcont.py $G $CONT || exit 1
if [[ $1 == native ]]; then
  O=build/snap/obj; mkdir -p $O
  sed 's/^void f_4028a0(Ctx \*c) {$/&\nrn_probe(c,0x4028a0u);/' build/gen/maxpayne2_exe_000.c > $G/maxpayne2_exe_000.c
  objs=()
  for o in build/obj/*.o; do b=${o:t:r}
    if [[ -f $G/$b.c ]]; then [[ $O/$b.o -nt $G/$b.c ]] || clang -O1 -w -Ihost -Ibuild/gen -fno-strict-aliasing -c $G/$b.c -o $O/$b.o || exit 1; objs+=$O/$b.o
    else objs+=$o; fi
  done
  [[ $O/cont.o -nt $G/cont.c ]] || clang -O1 -w -Ihost -Ibuild/gen -fno-strict-aliasing -c $G/cont.c -o $O/cont.o || exit 1
  host=($(python3 -c "import sys; sys.path.insert(0,'tools/recomp'); import build; print(' '.join(build.HOST))"))
  clang -O1 -g -w -ffp-contract=off -Ihost -Ibuild/gen $host build/gen/image_tables.c $objs $O/cont.o -lm -lpthread -o build/snap/mp2n && echo built build/snap/mp2n
elif [[ $1 == web ]]; then
  OUT=build/web_snap; O=$OUT/obj; mkdir -p $O; pids=()
  for f in host/*.c; do
    [[ $O/${f:t:r}.o -nt $f && $O/${f:t:r}.o -nt host/host.h && $O/${f:t:r}.o -nt host/rt.h ]] || { emcc -O3 -w -Ihost -Ibuild/gen -fno-strict-aliasing -pthread -ffp-contract=off -D_GNU_SOURCE -c $f -o $O/${f:t:r}.o & pids+=$! }
  done
  for g in cont table; do [[ $O/$g.o -nt $G/$g.c ]] || { emcc -O2 -w -Ihost -Ibuild/gen -fno-strict-aliasing -pthread -c $G/$g.c -o $O/$g.o & pids+=$! }; done
  for p in $pids; do wait $p || exit 1; done
  gen=(); for s in build/gen/*_[0-9][0-9][0-9].c; do gen+=build/wobj/${s:t:r}.o; done
  EXP=$(python3 -c "import sys; sys.path.insert(0,'tools/recomp'); import build; print(build.WEB_EXPORTS)")
  emcc -O1 -pthread $gen build/wobj/image_tables.o $O/*.o -o $OUT/maxpayne2.js \
    -sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1920MB \
    -sINCOMING_MODULE_JS_API=ENVIRONMENT,arguments,canvas,instantiateWasm,locateFile,noExitRuntime,noInitialRun,onAbort,onExit,onRuntimeInitialized,postRun,preInit,preRun,print,printErr,setStatus,thisProgram,wasm,wasmMemory \
    -sSTACK_SIZE=4MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB -sPROXY_TO_PTHREAD=1 '-sPTHREAD_POOL_SIZE=Module.rnPool||8' \
    -sEXIT_RUNTIME=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 -sMODULARIZE=1 -sEXPORT_NAME=MaxPayne2 \
    -sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,HEAP32,HEAPU32,HEAPF64 -sEXPORTED_FUNCTIONS=$EXP -sFORCE_FILESYSTEM=1 -sENVIRONMENT=web,worker \
    && echo built $OUT/maxpayne2.wasm
else echo "usage: tools/snap/build.sh native|web"; exit 2; fi
