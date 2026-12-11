#!/usr/bin/env python3
"""Measure a recorded game WAV (native RN_WAV or web/audio_rec.mjs) and draw its waveform + spectrogram.

Usage: python3 tools/audio_measure.py a.wav [b.wav ...]   -> a.png next to each WAV, one stats line per file (and a.json).
Stats over 50 ms windows: RMS dBFS of the whole file, the share of windows under -60 dBFS (silence), dropouts (a silent
run of 1..10 windows with sound on both sides: a starved stream or an underrun, not a pause between cues), the longest
silent run, the first window with sound, and samples at full scale.
"""
import json, subprocess, sys, wave
import numpy as np

WIN = 0.05
SIL_DB = -60.0


def load(path):
    with wave.open(path) as w:
        ch, rate, width, n = w.getnchannels(), w.getframerate(), w.getsampwidth(), w.getnframes()
        raw = w.readframes(n)
    if width == 2:
        x = np.frombuffer(raw, '<i2').astype(np.float32) / 32768
    elif width == 4:
        x = np.frombuffer(raw, '<f4').astype(np.float32)
    else:
        sys.exit(f'{path}: {width * 8}-bit samples not handled')
    return x.reshape(-1, ch), rate


def measure(path):
    x, rate = load(path)
    m = np.abs(x).max(axis=1)
    hop = int(rate * WIN)
    nw = len(x) // hop
    rms = np.sqrt((x[:nw * hop] ** 2).mean(axis=1).reshape(nw, hop).mean(axis=1)) if nw else np.zeros(0)
    db = 20 * np.log10(np.maximum(rms, 1e-9))
    loud = db >= SIL_DB
    runs, k = [], 0
    while k < nw:
        if loud[k]:
            k += 1; continue
        j = k
        while j < nw and not loud[j]:
            j += 1
        runs.append((k, j - k, k > 0 and j < nw))
        k = j
    drop = [(s, l) for s, l, inside in runs if inside and l <= 10]
    total = 20 * np.log10(max(float(np.sqrt((x ** 2).mean())) if len(x) else 0, 1e-9))
    first = int(np.argmax(loud)) * WIN if loud.any() else None
    st = {
        'file': path, 'seconds': round(len(x) / rate, 2), 'rate': rate, 'channels': x.shape[1],
        'rms_dbfs': round(total, 1), 'peak_dbfs': round(20 * np.log10(max(float(m.max()) if len(m) else 0, 1e-9)), 1),
        'silent_pct': round(100 * (1 - loud.mean()) if nw else 100, 1),
        'first_sound_s': first, 'longest_silence_s': round(max([l for _, l, _ in runs], default=0) * WIN, 2),
        'dropouts': len(drop), 'dropout_at_s': [round(s * WIN, 2) for s, _ in drop[:20]],
        'clipped_samples': int((np.abs(x) >= 0.9999).sum()),
    }
    return st, x, rate


def draw(path, png):
    # ffmpeg draws both: the waveform (showwavespic) over the spectrogram (showspectrumpic), one PNG 1000 px wide.
    flt = (f"[0:a]asplit[a][b];[a]showwavespic=s=1000x200:split_channels=1:colors=0x4fc3f7|0xffb74d[w];"
           f"[b]showspectrumpic=s=1000x300:legend=0:scale=log:fscale=log[s];[w][s]vstack")
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', path, '-filter_complex', flt, '-frames:v', '1', png], check=True)


if __name__ == '__main__':
    for p in sys.argv[1:]:
        st, _, _ = measure(p)
        png = p.rsplit('.', 1)[0] + '.png'
        draw(p, png)
        st['png'] = png
        json.dump(st, open(p.rsplit('.', 1)[0] + '.json', 'w'), indent=1)
        print(json.dumps(st))
