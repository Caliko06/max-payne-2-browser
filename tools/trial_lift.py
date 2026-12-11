#!/usr/bin/env python3
"""Trial lift of one MP2 image with the Max Payne 1 lifter (no byte patches).

Usage: python3 tools/trial_lift.py game/mp2/rlmfc.dll census/fn/rlmfc_functions.tsv
Prints: functions lifted, Unsupported reasons, TRAP sites inside lifted code.
"""
import collections
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "recomp"))
import patches
from lift import Lifter, Unsupported

patches.apply = lambda *a, **k: None

exe = sys.argv[1]
tsv = sys.argv[2]
funcs = {}
for line in open(tsv):
    addr, kind = line.rstrip("\n").split("\t")
    funcs[int(addr, 16)] = kind

lf = Lifter(exe, funcs)
entries = sorted(funcs)
lifted, bad, traps = set(), collections.Counter(), 0
for e in entries:
    try:
        src = lf.lift(e, lifted=set(entries))
        if "TRAP(" in src:
            traps += src.count("TRAP(")
        lifted.add(e)
    except Unsupported as u:
        bad[str(u)] += 1
    except Exception as u:  # noqa: BLE001 - report anything the lifter chokes on
        bad[f"{type(u).__name__}: {u}"] += 1

print(json.dumps({
    "image": exe,
    "functions": len(entries),
    "lifted": len(lifted),
    "failed": sum(bad.values()),
    "fail_reasons": bad.most_common(10),
    "trap_sites": traps,
}, indent=1))
