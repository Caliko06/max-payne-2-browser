#!/usr/bin/env python3
"""Measure a recording of the page's own audio output (web/rec_tap.mjs or web/audio_rec.mjs):

  * level per second (dBFS), peak, DC offset
  * digital silence runs (a dropout) and flat-topped samples (crackle/clipping)
  * find a game file inside the recording, at the pitch the game asked for (normalized cross-correlation)

Usage:
  python3 tools/audio_scan.py build/audio/x.wav [--from A --to B] [--assets DIR] [--find NAME[,NAME...]] [--all-assets]
  python3 tools/audio_scan.py build/audio/x.wav --find 03_First_Hospital_Begin_02 --assets build/audio/assets/english
With --assets and no --find, every .wav in DIR (up to --limit, longest first) is tried over the whole recording.
"""
import os, re, subprocess, sys, wave
import numpy as np

def load(path):
    w = wave.open(path, 'rb')
    n, ch, rate, sw, = w.getnframes(), w.getnchannels(), w.getframerate(), w.getsampwidth()
    raw = w.readframes(n)
    w.close()
    if sw != 2: raise SystemExit(f'{path}: {sw*8}-bit, expected 16')
    x = np.frombuffer(raw, '<i2').astype(np.float32).reshape(-1, ch) / 32768.0
    return x, rate

def asset(path):
    r = int(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', path]))
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-f', 'f32le', '-'])
    return np.frombuffer(raw, '<f4'), r

def ncc(h, s):
    L, n = len(h), len(s)
    if n < L or L < 64: return 0.0, 0
    size = 1 << (n + L).bit_length()
    c = np.fft.irfft(np.fft.rfft(s, size) * np.conj(np.fft.rfft(h, size)), size)[:n - L + 1]
    e = np.concatenate(([0], np.cumsum(s.astype(np.float64) ** 2)))
    d = np.sqrt(np.maximum(e[L:] - e[:-L], 1e-6) * float((h.astype(np.float64) ** 2).sum()) + 1e-20)
    k = int(np.argmax(np.abs(c / d)))
    return float(abs(c[k] / d[k])), k

def db(v): return -120.0 if v <= 1e-12 else 20 * np.log10(min(v, 1.0))

def main():
    a = sys.argv[1:]
    path = a.pop(0)
    get = lambda k, d=None: (a[a.index(k) + 1] if k in a else d)
    frm = float(get('--from', 0)); to = float(get('--to', 1e9))
    assets = get('--assets'); find = get('--find')
    limit = int(get('--limit', 400))
    x, rate = load(path)
    t0, t1 = int(frm * rate), min(len(x), int(to * rate))
    x = x[t0:t1]
    mono = x.mean(axis=1)
    dur = len(x) / rate
    print(f'{path}: {dur:.2f} s at {rate} Hz, {x.shape[1]} ch, from {frm:.2f} s')
    # per second
    step = rate
    print('  t  dBFS  peak   (one line per second)')
    for k in range(0, len(mono), step):
        s = mono[k:k + step]
        print(f'{frm + k/rate:6.1f} {db(np.sqrt((s.astype(np.float64)**2).mean())):7.1f} {db(np.abs(s).max()):6.1f}')
    # dropouts: digital silence longer than 40 ms
    z = np.abs(mono) < 1e-7
    runs, i = [], 0
    while i < len(z):
        if z[i]:
            j = i
            while j < len(z) and z[j]: j += 1
            if j - i > 0.04 * rate: runs.append((frm + i / rate, (j - i) / rate))
            i = j
        else: i += 1
    print(f'digital silence (>{40} ms): {len(runs)} runs, {sum(r[1] for r in runs):.2f} s total' + ''.join(
        f'\n   {t:7.2f} s for {d:.3f} s' for t, d in runs[:20]))
    flat = np.abs(mono) >= 0.999
    print(f'flat-topped samples: {int(flat.sum())} ({100*flat.sum()/len(mono):.4f} %), DC {mono.mean():+.5f}')
    if not assets: return
    files = [f for f in os.listdir(assets) if f.lower().endswith('.wav')]
    files = {re.sub(r'^\d+_', '', f): os.path.join(assets, f) for f in files}
    names = [f.strip() for f in find.split(',')] if find else sorted(files, key=lambda f: -os.path.getsize(files[f]))[:limit]
    print('\nfile found in the recording          ncc  lag_ms  at_s   (best of: file rate)')
    for nm in names:
        key = nm.lower()
        p = files.get(key) or next((files[f] for f in files if os.path.splitext(f.lower())[0].endswith(key)), None)
        if not p: print(f'{nm:38s} not in {assets}'); continue
        h, ar = asset(p)
        if len(h) < 256: continue
        s = mono if ar == rate else np.interp(np.arange(0, len(mono), rate / ar), np.arange(len(mono)), mono).astype(np.float32)
        v, k = ncc(h[:min(len(h), int(3.0 * ar))], s)
        print(f'{nm:38s} {v:5.2f} {1000*k/ar:7.0f} {frm + k/ar:6.2f}')

if __name__ == '__main__': main()
