#!/usr/bin/env python3
"""build/qa/audio.json (tools/audio_qa.py) + build/qa/audio_diag.json ({"chapter:check": "diagnosis"}) -> build/qa/audio.md, FAILs first."""
import json, sys
j = json.load(open('build/qa/audio.json')); floor = j['floor']
try: diag = json.load(open('build/qa/audio_diag.json'))
except FileNotFoundError: diag = {}
rows = j['rows']
def evid(r, c):
    if c == 'bed': return f"idle RMS {r['bed_rms']} dBFS (floor {floor:.1f}), {r['bed_silent_frac']*100:.0f}% of 50 ms windows silent; beds the game started: {', '.join(r['bed_cues']) or '-'}"
    if c == 'fire': return '; '.join(f"t={f['t']:.1f}: cue {','.join(f['cues']) or 'NONE'}, {f['pre']}->{f['post']} dBFS ({f['rise']:+.1f}), shot file ncc {f['ncc']}" for f in r['fires'])
    if c == 'clip': return f"{r['clip_n']} frames >= 0.999 = {r['clip_pct']}% (limit 0.01%), {r['clip_runs']} runs, longest {r['clip_longest']} frames (limit 24), at s {r['clip_at_s']}, peak {r['peak_dbfs']} dBFS, DC L/R {r['dc'][0]:+.5f}/{r['dc'][1]:+.5f} (limit 0.005)"
    return f"{r['voice_ok']}/{r['voice_n']} heard: " + '; '.join(f"{v['file']} {v['how']} {v['ncc_or_db']} ({v['from']:.0f}-{v['to']:.0f} s)" + ('' if v['ok'] else ' MISSED') for v in r['voices'])
cnt = {c: {'PASS': 0, 'FAIL': 0, 'N/A': 0} for c in ('bed', 'fire', 'clip', 'voice')}
fails, proof = [], []
for r in rows:
    for c, v in r['verdict'].items():
        if r['chapter'].endswith('_muted'): proof.append((r['chapter'], c, v, evid(r, c)))
        else:
            cnt[c][v] += 1
            if v == 'FAIL': fails.append((r['chapter'], c, evid(r, c)))
o = ['# Audio QA: page output recorded per chapter\n',
     f"Method: `tools/audio_qa_run.sh` (web/play.mjs REC, headless headless Chrome, shipped build on :5680, RN_SOUNDLOG=2), `tools/audio_qa.py` verdicts, `tools/audio_qa_md.py` this file. Bed floor {floor:.1f} dBFS = 04_Warehouse idle RMS - 15 dB. Data: audio.tsv.\n",
     '## Counts (24 chapters)\n', '| check | PASS | FAIL | N/A |', '|---|---|---|---|'] + [f"| {c} | {n['PASS']} | {n['FAIL']} | {n['N/A']} |" for c, n in cnt.items()]
o += ['\n## FAIL (evidence, diagnosis)\n'] + ([f"- **{ch} / {c}**: {e}\n  - diagnosis: {diag.get(ch + ':' + c, 'not yet diagnosed')}" for ch, c, e in fails] or ['- none'])
o += ['\n## Proof the checks can fail (page output gain forced to 0, same run)\n'] + [f"- {ch} {c}: **{v}**; {e}" for ch, c, v, e in proof]
o += ['\n## N/A\n', '- fire N/A: ' + ', '.join(r['chapter'] for r in rows if r['verdict']['fire'] == 'N/A' and not r['chapter'].endswith('_muted')) + ' (declared unarmed; fire marks still logged in audio.tsv)',
      '- voice N/A: ' + ', '.join(r['chapter'] for r in rows if r['verdict']['voice'] == 'N/A' and not r['chapter'].endswith('_muted')) + ' (the game reported no audible dialog file in the run: dialog is triggered by level scripts, not by the play actions)']
open('build/qa/audio.md', 'w').write('\n'.join(o) + '\n')
