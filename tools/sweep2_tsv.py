#!/usr/bin/env python3
"""SWEEP lane: build/sweep/<level>.log (tools/sweep2.sh) -> census/levels/sweep.tsv rows. Usage: sweep2_tsv.py <log dir> <levels...>
Columns: level, archive, jump_sent_s, load_started_s (first 'files: level read'), load_completed (exception = no),
presents_after_load (d3d8 Present counter growth after the first level read; logged every 100), exception, first_trap,
stop_line, run_s."""
import re, sys, os
d, levels = sys.argv[1], sys.argv[2:]
print('\t'.join('level archive jump_sent_s load_started_s load_completed presents_after_load exception first_trap stop run_s'.split()))
for lv in levels:
    p = os.path.join(d, lv + '.log')
    if not os.path.exists(p): print(f'{lv}\t\t\t\t\t\tNOT RUN\t\t\t'); continue
    t = open(p, errors='replace').read()
    js = re.search(r"RN_JUMP: sent 'x_modeswitch->s_modeswitch\(game\);' at ([\d.]+) s", t)
    lr = re.search(r'files: level read game/mp2/(MP2_Levels_\w)\.ras off \d+ n \d+ at ([\d.]+) s', t)
    pres = [(int(n), float(s)) for n, s in re.findall(r'd3d8 Present (\d+): \d+x\d+ at ([\d.]+) s', t)]
    after = None
    if lr:
        t0 = float(lr.group(2)); before = [n for n, s in pres if s <= t0]; aft = [n for n, s in pres if s > t0]
        after = (max(aft) - (max(before) if before else 0)) if aft else 0
    op = re.search(r'game opens C:\\MaxPayne\\data\\database\\Levels\\\w+\\(\S+\.ldb)', t)
    ex = re.search(r'MessageBoxA "Max Payne 2": (.*)', t)
    th = re.search(r'throw (\.\?AV\S+|\.PAV\S+|\S+) \(object [0-9a-f]+\) from ([0-9a-f]+)', t)
    stop = re.search(r'(STOP [^(]*)\(', t) or re.search(r'(halt[^\n]{0,120})', t)
    secs = re.search(r'RN_SECS: stopped after (\d+) s', t)
    done = 'no' if ex else ('UNKNOWN' if lr else '')
    trap = ''
    stk = re.search(r'throw \S+ \(object [0-9a-f]+\) from [0-9a-f]+\n  throw stack: ([0-9a-f ]+)', t)
    if th: trap = f'throw {th.group(1).strip(".")} chain ' + (' '.join(stk.group(1).split()[1:7]) if stk else 'UNKNOWN (no throw stack line)')
    elif stop: trap = stop.group(1).strip()
    print('\t'.join([lv, lr.group(1) if lr else ('opened ' + op.group(1) + ' (MP2_Data.ras)' if op else ''), js.group(1) if js else '', lr.group(2) if lr else ('UNKNOWN time (ldb opened)' if op else ''), done,
                     '' if after is None else str(after), ex.group(1).strip() if ex else '', trap,
                     stop.group(1).strip() if stop else '', f'RN_SECS {secs.group(1)}' if secs else 'exited']))
