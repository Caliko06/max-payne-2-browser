#!/usr/bin/env python3
"""Per-chapter audio verdicts from recordings of the page's own output (tools/audio_qa_run.sh -> web/play.mjs REC=...).
Checks, each from numbers in the recording and the game's dsound lines on the same clock:
  bed    music/ambience present: RMS dBFS over the 4 s 'idle' mark (nothing pressed, after control) >= FLOOR and < 10 % of its
         50 ms windows digitally silent. FLOOR = the calibration chapter's idle RMS - BED_MARGIN_DB.
  fire   each of the first 3 'fire' marks (bullet time off): a weapons\\*shoot|fire* cue started within 1 s AND the loudest
         50 ms after the click is >= RISE_DB (6) over the 0.5 s before it, or, in a scene already above -20 dBFS (combat masks
         a shot), the shot's own file is found in the recording (ncc >= 0.5). N/A in chapters declared unarmed (NOARMS).
  clip   whole run: frames with a channel at |x| >= 0.999: <= CLIP_PCT % of the recording (0.01 %, 3x the 0.0031 % docs/audio.md
         accepted) and no run longer than CLIP_RUN frames (24 = 0.54 ms flat top); per-channel DC mean <= DC_MAX (0.005).
  voice  dialog files the game reports mixing audibly (dsound channels: vol > -5000, peak >= 0.05; name = dlg / graphic_novel /
         jawbone / cinematic / characters): each must be heard (a 1 s chunk of its game file correlates, ncc >= 0.3, with the
         recording over the reported seconds; no asset: level >= -50 dBFS). PASS >= 80 % heard; N/A when none reported.
Usage: python3 tools/audio_qa.py [--dir build/qa/audio] [--calib 04_Warehouse] chapter|chapter_muted ...
Out: <dir>/../audio.tsv, <dir>/../audio.json (md is written by hand from them + diagnosis)."""
import json, os, re, subprocess, sys, wave
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
from audio_events import ncc

BED_MARGIN_DB, RISE_DB, CLIP_PCT, CLIP_RUN, DC_MAX, WIN, HEARD_NCC = 15.0, 6.0, 0.01, 24, 0.005, 0.05, 0.3
NOARMS = {'03_First_Hospital', '06_First_Dream', '10_Police_Station', '14_Second_Dream', '15_Second_Hospital', '20_Third_Dream'}   # 10, 15: HUD shot shows no weapon, no weapons\\ cue
VOICE_RE = re.compile(r'dsound voice: (.*?) buf (\d+) vol (-?\d+) gain3d ([\d.]+) pan \S+ \((?:2D|3D)\) freq (\d+)')
CHAN_RE = re.compile(r'(?:: |; )(\S[^;]*?) vol (-?\d+) peak ([\d.]+)')
DIALOG = re.compile(r'_dlg_|graphic_novel\\(?!transition)|jawbone|cinematics\\cinematic_', re.I)   # scripted dialog and narration; barks (characters\\) are masked by gunfire
BARK = re.compile(r'characters\\|randomdeath', re.I)
FIRE = re.compile(r'weapons\\.*(shoot|fire)', re.I)
ASSETS = ['build/qa/audio/assets/english', 'build/audio/assets/sounds']

def load(p):
    with wave.open(p) as w:
        r, ch = w.getframerate(), w.getnchannels()
        return np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32).reshape(-1, ch) / 32768, r

def dbv(v): return 20 * np.log10(max(float(v), 1e-9))

def assets():
    f = {}
    for d in ASSETS:
        if os.path.isdir(d):
            for n in os.listdir(d): f.setdefault(re.sub(r'^\d+_', '', n).lower(), os.path.join(d, n))
    return f
_cache = {}
def asset(files, name):
    k = name.split('\\')[-1].lower()
    if k not in _cache:
        p = files.get(k)
        if not p: _cache[k] = None
        else:
            r = int(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', p]))
            _cache[k] = (np.frombuffer(subprocess.check_output(['ffmpeg', '-v', 'error', '-i', p, '-ac', '1', '-f', 'f32le', '-']), '<f4'), r)
    return _cache[k]

def analyse(d, name, files, calib_floor=None):
    x, rate = load(f'{d}/{name}.wav'); mono = x.mean(axis=1)
    marks = json.load(open(f'{d}/{name}.marks.json'))
    sounds = [(float(m[1]), m[2]) for m in (re.match(r'(-?[\d.]+) (.*)', l.rstrip()) for l in open(f'{d}/{name}.sounds.txt')) if m]
    chap = name.replace('_muted', '')
    rms = lambda a, b: dbv(np.sqrt((mono[max(0, int(a * rate)):int(b * rate)].astype(np.float64) ** 2).mean())) if b > a else -120
    r = {'chapter': name, 'wav': f'{d}/{name}.wav', 'seconds': round(len(x) / rate, 1)}
    t = {w: [m[1] for m in marks if m[0] == w] for w in {m[0] for m in marks}}
    # bed
    if 'idle' in t:
        i = t['idle'][0]; w = [rms(i + o, i + o + WIN) for o in np.arange(0, 4.0, WIN)]
        r['bed_rms'] = round(rms(i, i + 4.0), 1); r['bed_silent_frac'] = round(sum(v < -90 for v in w) / len(w), 2)
        r['bed_cues'] = sorted({m.group(1).split('\\')[-1] for ts, s in sounds if i - 20 <= ts <= i + 4 for m in [VOICE_RE.search(s)] if m and re.search(r'noisetracks|Music\\|loop|ambient', m.group(1), re.I)})[:6]
    # fire
    fires = []
    for ft in t.get('fire', [])[:3]:
        pre = rms(ft - 0.5, ft); post = max(rms(ft + o, ft + o + WIN) for o in np.arange(0, 1.0, WIN))
        cues = [m.group(1).split('\\')[-1] for ts, s in sounds if ft <= ts <= ft + 1.0 for m in [VOICE_RE.search(s)] if m and FIRE.search(m.group(1))]
        nc = 0.0                                          # the shot's own file inside 0..+0.5 s (sample-exact = ~1), for a scene already loud
        for ts, s_ in sounds:
            m = VOICE_RE.search(s_)
            if m and ft <= ts <= ft + 1.0 and FIRE.search(m.group(1)) and asset(files, m.group(1)):
                h, own = asset(files, m.group(1)); step = int(m.group(5)) / rate
                seg = mono[max(0, int((ts - 0.1) * rate)):int((ts + 0.6) * rate)]
                nc = max(nc, ncc(np.interp(np.arange(0, min(len(h), int(0.3 * own)), step), np.arange(len(h)), h).astype(np.float32), seg)[0])
        fires.append({'t': ft, 'pre': round(pre, 1), 'post': round(post, 1), 'rise': round(post - pre, 1), 'ncc': round(nc, 2), 'cues': sorted(set(cues))})
    r['fires'] = fires
    # clip + DC
    ax = np.abs(x)
    cl = np.flatnonzero(ax.max(axis=1) >= 0.999); runs = np.split(cl, np.flatnonzero(np.diff(cl) > 1) + 1) if len(cl) else []
    r['peak_dbfs'] = round(dbv(ax.max()), 2); r['clip_n'] = len(cl); r['clip_runs'] = len(runs); r['clip_longest'] = max((len(q) for q in runs), default=0)
    r['clip_pct'] = round(100 * len(cl) / len(x), 4); r['clip_at_s'] = sorted({int(q[0] / rate) for q in runs})[:10]; r['dc'] = [round(float(x[:, c].mean()), 5) for c in range(x.shape[1])]
    # voices: a dialog file is audible when the game's own per-3 s channel report (dsound channels:) lists it with vol > -5000
    # and mixed peak >= 0.05; it is heard when any 1 s chunk of the file correlates (ncc >= HEARD_NCC) with the recording
    # across the seconds the game reported it (the file's chunks, not only its start: a stream is reported mid-file).
    spans, hz, first = {}, {}, {}
    for ts, s in sounds:
        m = VOICE_RE.search(s)
        if m: k_ = m.group(1).split('\\')[-1].lower(); hz[k_] = int(m.group(5)); first.setdefault(k_, ts)
        if s.startswith('dsound channels:'):
            for nm, vol, pk in CHAN_RE.findall(s):
                if DIALOG.search(nm) and int(vol) > -5000 and float(pk) >= 0.05:
                    sp = spans.setdefault(nm.strip(), [ts, ts, 0.0]); sp[1] = ts; sp[2] = max(sp[2], float(pk))
    heard = []
    for nm, (t0, t1, pk) in sorted(spans.items(), key=lambda kv: kv[1][0])[:40]:
        a = asset(files, nm); key = nm.split('\\')[-1].lower(); best, how = 0.0, 'no asset'
        seg = mono[max(0, int((min(t0 - 3.5, first.get(key, t0)) - 0.2) * rate)):int((t1 + 0.5) * rate)]
        if a is not None and len(seg) > rate:
            h, own = a; steps = sorted({hz.get(key, own) / rate, own / rate, 0.5 * own / rate, 0.33 * own / rate})   # logged pitch, file's own, bullet time
            cl_ = min(own, len(h))                                                        # a bark is shorter than 1 s
            for c0 in range(0, max(1, min(len(h), int(30 * own)) - cl_), max(1, own // 2)):
                if best >= HEARD_NCC: break                                               # heard: stop searching
                ch = h[c0:c0 + cl_]
                if len(ch) < 0.1 * own or np.sqrt((ch.astype(np.float64) ** 2).mean()) < 0.02: continue   # (a silent chunk correlates with nothing)          # a silent chunk correlates with nothing
                for step in steps:
                    if best >= HEARD_NCC: break
                    best = max(best, ncc(np.interp(np.arange(0, len(ch), step), np.arange(len(ch)), ch).astype(np.float32), seg)[0])
            how = 'ncc'
        else:
            best = max(rms(t0 + o, t0 + o + WIN) for o in np.arange(-3, max(0, t1 - t0), WIN)); how = 'dBFS'
        ok = best >= HEARD_NCC if how == 'ncc' else best >= -50
        heard.append({'file': key, 'from': t0 - 3, 'to': t1, 'game_peak': pk, 'ncc_or_db': round(float(best), 2), 'how': how, 'ok': bool(ok)})
    r['voice_n'] = len(heard); r['voice_ok'] = sum(h['ok'] for h in heard); r['voices'] = heard
    return r

def verdicts(r, floor):
    chap = r['chapter'].replace('_muted', '')
    v = {}
    v['bed'] = 'N/A' if 'bed_rms' not in r else 'PASS' if r['bed_rms'] >= floor and r['bed_silent_frac'] < 0.10 else 'FAIL'
    if chap in NOARMS: v['fire'] = 'N/A'
    else: v['fire'] = 'FAIL' if len(r['fires']) < 3 else 'PASS' if all(f['cues'] and (f['rise'] >= RISE_DB or (f['pre'] > -20 and f['ncc'] >= 0.5)) for f in r['fires']) else 'FAIL'
    v['clip'] = 'FAIL' if r['clip_pct'] > CLIP_PCT or r['clip_longest'] > CLIP_RUN or max(abs(c) for c in r['dc']) > DC_MAX else 'PASS'
    v['voice'] = 'N/A' if not r['voice_n'] else 'PASS' if r['voice_ok'] >= 0.8 * r['voice_n'] else 'FAIL'
    return v

def main():
    a = sys.argv[1:]; d = a[a.index('--dir') + 1] if '--dir' in a else 'build/qa/audio'
    cal = a[a.index('--calib') + 1] if '--calib' in a else '04_Warehouse'
    names = [n for i, n in enumerate(a) if not n.startswith('--') and (i == 0 or a[i - 1] not in ('--dir', '--calib'))]
    files = assets()
    c = analyse(d, cal, files); floor = c['bed_rms'] - BED_MARGIN_DB
    print(f'calibration {cal}: idle RMS {c["bed_rms"]} dBFS -> bed floor {floor:.1f} dBFS')
    rows, allr = [], []
    for n in names:
        r = c if n == cal else analyse(d, n, files); v = verdicts(r, floor); r['verdict'] = v; allr.append(r)
        fr = ' / '.join(f"{'+'.join(f['cues'][:1]) or 'NOCUE'} {f['rise']:+.1f} ncc {f['ncc']}" for f in r['fires']) or 'no fire marks'
        rows.append([n, r['bed_rms'], r['bed_silent_frac'], ','.join(r['bed_cues']), v['bed'], fr, v['fire'], r['peak_dbfs'], r['clip_n'], r['clip_pct'], r['clip_runs'], r['clip_longest'],
                     r['dc'][0], r['dc'][1], v['clip'], f"{r['voice_ok']}/{r['voice_n']}", v['voice'], r['wav']])
        print(n, v, r['bed_rms'], r['voice_ok'], '/', r['voice_n'])
    hdr = ['chapter', 'bed_rms_dbfs', 'bed_silent_frac', 'bed_cues', 'bed', 'fire_cue_rise_db', 'fire', 'peak_dbfs', 'clip_frames', 'clip_pct', 'clip_runs', 'clip_longest_run', 'dc_L', 'dc_R', 'clip_dc', 'voices_heard/audible', 'voice', 'wav']
    open(os.path.join(d, '..', 'audio.tsv'), 'w').write('\t'.join(hdr) + '\n' + '\n'.join('\t'.join(map(str, x)) for x in rows) + '\n')
    json.dump({'floor': floor, 'rows': allr}, open(os.path.join(d, '..', 'audio.json'), 'w'), indent=1, default=str)

if __name__ == '__main__': main()
