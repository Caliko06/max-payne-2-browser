#!/usr/bin/env python3
"""Sound at the moment of each play action: web/play.mjs REC=x.wav writes x.wav, x.marks.json ([what, rec seconds]) and
x.sounds.txt (dsound console lines on the same clock; 'dsound voice:' = a sound written into a channel). For each mark: RMS dBFS per 50 ms from -0.5 s to +1.5 s, the
level before (mean of -0.5..0 s) against the loudest 50 ms after (0..1 s), the cues the game started within 0..1 s, and a
clip x_NN_<what>.wav (-0.5..+2 s) to listen to. Also the census of the whole run (sound file -> times started).

Usage: python3 tools/audio_events.py build/audio/x.wav [--assets DIR [--bed NAME=SECONDS ...]]
   -> table on stdout, x.events.json, clips next to x.wav
--assets DIR (the game's own files: tools/ras2.py game/mp2/MP2_Sounds.ras extract DIR .wav) also finds them in the
recording, by normalized cross-correlation (1 = nothing else sounds): every logged start against its file, resampled to the
pitch the game asked for, in -0.1..+0.45 s; --bed finds the recording's 1.5 s at SECONDS inside a long loop (rain, music).
Pitched-down starts (bullet time) are also tried at the file's own rate, which must fit worse.
"""
import json, os, re, subprocess, sys, wave
from collections import Counter
import numpy as np

WIN = 0.05
VOICE = re.compile(r'dsound voice: (.*?) buf \d+')


def asset(files, name):                                   # mono float at the file's rate, and that rate
    f = files.get(name.split('\\')[-1].lower())
    if not f: return None
    r = int(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', f]))
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', f, '-ac', '1', '-f', 'f32le', '-'])
    return np.frombuffer(raw, '<f4'), r


def ncc(h, s):                                            # best normalized cross-correlation of h inside s, and where
    L, n = len(h), len(s)
    if n < L or L < 64: return 0.0, 0
    size = 1 << (n + L).bit_length()
    c = np.fft.irfft(np.fft.rfft(s, size) * np.conj(np.fft.rfft(h, size)), size)[:n - L + 1]
    e = np.concatenate(([0], np.cumsum(s.astype(np.float64) ** 2)))
    d = np.sqrt(np.maximum(e[L:] - e[:-L], 1e-6) * float((h.astype(np.float64) ** 2).sum()) + 1e-20)
    k = int(np.argmax(np.abs(c / d)))
    return float(abs(c[k] / d[k])), k


def match(x, rate, sounds, assets, beds):
    mono = x.mean(axis=1)
    files = {re.sub(r'^\d+_', '', f).lower(): os.path.join(assets, f) for f in os.listdir(assets)}
    pitched = lambda a, hz: np.interp(np.arange(0, len(a), hz / rate), np.arange(len(a)), a).astype(np.float32)
    cache, found, last = {}, {}, {}
    for t, line in sounds:
        m = re.search(r'dsound voice: (.*?) buf \d+ .*? freq (\d+)', line)
        if not m: continue
        name, hz = m[1].split('\\')[-1], int(m[2])
        if t - last.get(name, -9) < 0.6: continue          # a start fills its buffer more than once
        last[name] = t
        if name not in cache: cache[name] = asset(files, name)
        if not cache[name]: continue
        a, own = cache[name]
        seg = mono[max(0, int((t - 0.10) * rate)):int((t + 0.75) * rate)]
        h = pitched(a, hz)[:int(0.3 * rate)]
        v, k = ncc(h, seg)
        r = {'t': t, 'ncc': round(v, 3), 'lag_ms': round(1000 * (k / rate - 0.10)), 'hz': hz}
        if hz < own * 0.8: r['ncc_at_file_rate'] = round(ncc(pitched(a, own)[:int(0.3 * rate)], seg)[0], 3)
        found.setdefault(name, []).append(r)
    print('\nfile found in the recording        starts  best ncc  starts >= 0.5   (lag of the best, ms)')
    for name, rs in sorted(found.items(), key=lambda kv: -max(r['ncc'] for r in kv[1])):
        best = max(rs, key=lambda r: r['ncc'])
        slow = [r for r in rs if 'ncc_at_file_rate' in r]
        extra = ''
        if slow:
            b = max(slow, key=lambda r: r['ncc'])
            extra = f"   slowed: {b['ncc']:.2f} at {b['hz']} Hz vs {b['ncc_at_file_rate']:.2f} at the file's rate (t={b['t']:.2f})"
        print(f"{name:40.40s} {len(rs):3d}   {best['ncc']:.2f}      {sum(r['ncc'] >= 0.5 for r in rs):3d}        ({best['lag_ms']:+d}){extra}")
    out = {'starts': found, 'beds': []}
    for spec in beds:
        name, at = spec.split('=')
        got = asset(files, name)
        a, own = got
        seg = mono[int(float(at) * rate):int((float(at) + 1.5) * rate)]
        v, k = ncc(seg, pitched(a, own))
        out['beds'].append({'file': name, 'rec_s': float(at), 'ncc': round(v, 3), 'file_s': round(k / rate, 3)})
        print(f"bed {name}: the recording's {float(at):.1f}..{float(at) + 1.5:.1f} s is the file's {k / rate:.2f} s, ncc {v:.2f}")
    return out


def main(path, assets=None, beds=()):
    base = path[:-4]
    with wave.open(path) as w:
        rate, ch = w.getframerate(), w.getnchannels()
        x = np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32).reshape(-1, ch) / 32768
    marks = json.load(open(base + '.marks.json'))
    sounds = []
    for ln in open(base + '.sounds.txt'):
        m = re.match(r'(-?[\d.]+) (.*)', ln.rstrip())
        if m: sounds.append((float(m.group(1)), m.group(2)))
    def db(a, b):
        a, b = max(0, int(a * rate)), min(len(x), int(b * rate))
        return 20 * np.log10(max(float(np.sqrt((x[a:b] ** 2).mean())) if b > a else 0, 1e-9))
    out = []
    for k, (what, t) in enumerate(marks):
        if t < 0: continue
        prof = [round(db(t + o, t + o + WIN), 1) for o in np.arange(-0.5, 1.5, WIN)]
        pre = db(t - 0.5, t)
        post = [db(t + o, t + o + WIN) for o in np.arange(0, 1.0, WIN)]
        pk = int(np.argmax(post))
        names = [n for ts, s in sounds if t <= ts <= t + 1.0 for n in VOICE.findall(s)]
        clip = f'{base}_{k:02d}_{what}.wav'
        a, b = max(0, int((t - 0.5) * rate)), min(len(x), int((t + 2.0) * rate))
        with wave.open(clip, 'w') as w:
            w.setnchannels(ch); w.setsampwidth(2); w.setframerate(rate)
            w.writeframes((np.clip(x[a:b], -1, 32767 / 32768) * 32768).astype('<i2').tobytes())
        r = {'what': what, 't': t, 'pre_db': round(pre, 1), 'post_peak_db': round(post[pk], 1), 'peak_after_s': round(pk * WIN, 2),
             'jump_db': round(post[pk] - pre, 1), 'cues': names, 'clip': clip, 'profile_db_from_-0.5s': prof}
        out.append(r)
        print(f"{what:12s} t={t:7.2f}  before {pre:6.1f} dB  loudest after {post[pk]:6.1f} dB at +{pk * WIN:.2f} s "
              f"(+{post[pk] - pre:4.1f})  cues: {', '.join(names[:6]) or '-'}")
    census = Counter(n for _, s in sounds for n in VOICE.findall(s))
    print('Sounds started:', ', '.join(f'{n} {c}' for n, c in census.most_common(60)))
    found = match(x, rate, sounds, assets, beds) if assets else None
    json.dump({'events': out, 'census': census.most_common(), 'match': found}, open(base + '.events.json', 'w'), indent=1)


if __name__ == '__main__':
    av = sys.argv[1:]
    main(av[0], av[av.index('--assets') + 1] if '--assets' in av else None,
         [av[i + 1] for i, w in enumerate(av) if w == '--bed'])
