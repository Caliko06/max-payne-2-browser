#!/usr/bin/env python3
"""Offline Bink -> .bkm transcode for host/bink.c (binkw32 HLE).

A .bkm is a 64-byte header, an MPEG-1 video elementary stream (one coded picture per Bink frame, no B-frames, so the
decoder hands them out in order with no delay) and an MPEG-1 Layer II audio stream. host/pl_mpeg.h decodes both, natively
and in wasm. Frame count, size and rate come from the Bink header itself; the audio is padded or cut to exactly
frames * fps_den / fps_num seconds, the time the game's player loop runs.

usage: tools/bink2.py <movie.bik> [...] [-o build/movies]  -> build/movies/<name>.bkm
"""
import os, struct, subprocess, sys, tempfile

HDR = struct.Struct('<4s15I')            # magic, version, frames, w, h, fps_num, fps_den, rate, channels, samples,
MAGIC, VERSION = b'BKM1', 1              # v_off, v_len, a_off, a_len, bink_flags, audio_tracks (64 bytes)
GRAY = 0x00020000                        # Bink header 0x24 flag BINK_FLAG_GRAY (libavcodec/bink.c): luma only, no chroma


def bik_header(path):
    with open(path, 'rb') as f:
        h = f.read(44)
    assert h[:3] == b'BIK', path
    frames, w, h_, num, den, flags, tracks = struct.unpack_from('<I', h, 8)[0], *struct.unpack_from('<5I', h, 20), struct.unpack_from('<I', h, 40)[0]
    return dict(frames=frames, w=w, h=h_, fps_num=num, fps_den=den, flags=flags, tracks=tracks)


def audio_params(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels',
                          '-of', 'csv=p=0', path], capture_output=True, text=True, check=True).stdout.strip()
    if not out:
        return 0, 0
    rate, ch = out.split(',')[:2]
    return int(rate), int(ch)


def transcode(bik, outdir):
    b = bik_header(bik)
    rate, ch = audio_params(bik)
    name = os.path.splitext(os.path.basename(bik))[0].lower()
    # A BINK_FLAG_GRAY movie has no chroma planes. ffmpeg's binkvideo decoder leaves U and V at 0 (outside the legal
    # 16..240 range) instead of 128, and RGB of (Y,0,0) is saturated green (0,154,0): credits.bik played green. Keep the
    # luma only, so the MPEG-1 stream carries neutral chroma and the movie plays black and white, as the file says.
    gray = bool(b['flags'] & GRAY)
    vf = ['-vf', 'format=gray'] if gray else []
    with tempfile.TemporaryDirectory() as td:
        m1v, mp2 = os.path.join(td, 'v.m1v'), os.path.join(td, 'a.mp2')
        # -fps_mode passthrough: one coded picture per Bink frame, none dropped or duplicated.
        # The coarsest quantizer whose worst frame stays at or above 40 dB PSNR (ffmpeg psnr filter, YUV) against ffmpeg's
        # binkvideo decode. RGB PSNR runs ~2-3 dB lower (`check`): previously's middle frame 39.11 dB at q2.
        for q in (4, 3, 2, 1):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', bik, '-map', '0:v:0', *vf, '-c:v', 'mpeg1video', '-q:v', str(q),
                            '-mbd', 'rd', '-trellis', '2', '-cmp', '2', '-subcmp', '2', '-g', '15', '-bf', '0', '-threads', '2',
                            '-fps_mode', 'passthrough', '-f', 'mpeg1video', m1v], check=True)
            # the reference goes through the same filter chain as the encode: a gray movie is compared as gray
            graph = '[0:v]format=gray[a];[a][1:v]psnr' if gray else '[0:v][1:v]psnr'
            err = subprocess.run(['ffmpeg', '-i', bik, '-i', m1v, '-lavfi', graph, '-f', 'null', '-'],
                                 capture_output=True, text=True).stderr
            worst = float(err.rsplit('min:', 1)[1].split()[0])
            print(f'{os.path.basename(bik)}: q {q} worst frame {worst:.2f} dB, {os.path.getsize(m1v)} B', flush=True)
            if worst >= 40:
                break
        samples = 0
        if rate:
            samples = b['frames'] * b['fps_den'] * rate // b['fps_num']
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', bik, '-map', '0:a:0', '-af', f'apad,atrim=end_sample={samples}',
                            '-c:a', 'mp2', '-b:a', '256k', '-ar', str(rate), '-ac', str(ch), '-f', 'mp2', mp2], check=True)
        v = open(m1v, 'rb').read()
        if not v.endswith(b'\x00\x00\x01\xb7'):
            v += b'\x00\x00\x01\xb7'   # sequence end: pl_mpeg needs a start code after the last picture to decode it
        a = open(mp2, 'rb').read() if rate else b''
    hdr = HDR.pack(MAGIC, VERSION, b['frames'], b['w'], b['h'], b['fps_num'], b['fps_den'], rate, ch, samples,
                   HDR.size, len(v), HDR.size + len(v), len(a), b['flags'], b['tracks'])
    dst = os.path.join(outdir, name + '.bkm')
    with open(dst, 'wb') as f:
        f.write(hdr + v + a)
    print(f'{name}: frames {b["frames"]} {b["w"]}x{b["h"]} fps {b["fps_num"]}/{b["fps_den"]} audio {rate} Hz x{ch} '
          f'{samples} samples ({samples / rate if rate else 0:.3f} s vs video {b["frames"] * b["fps_den"] / b["fps_num"]:.3f} s) '
          f'video {len(v)} B audio {len(a)} B -> {dst}')


def listing(bikdir='game/mp2/movies', outdir='build/movies'):
    """Every .bik the game ships: what bink2.py makes of it and how big the pack is."""
    for n in sorted(os.listdir(bikdir)):
        if not n.lower().endswith('.bik'):
            continue
        src = os.path.join(bikdir, n)
        b = bik_header(src)
        rate, ch = audio_params(src)
        name = os.path.splitext(n)[0].lower()
        pack = os.path.join(outdir, name + '.bkm')
        secs = b['frames'] * b['fps_den'] / b['fps_num']
        kind = 'gray' if b['flags'] & GRAY else ('alpha' if b['flags'] & 0x00100000 else 'color')
        print(f'{name:10s} {b["w"]}x{b["h"]} {b["flags"]:08x} {kind:5s} {b["frames"]:5d} frames @ {b["fps_num"]}/{b["fps_den"]} = '
              f'{secs:7.3f} s {rate and f"{rate} Hz x{ch}" or "no audio"} | .bik {os.path.getsize(src) / 1e6:6.1f} MB'
              f' -> {name}.bkm {os.path.getsize(pack) / 1e6:6.1f} MB' if os.path.exists(pack) else
              f'{name:10s} {b["w"]}x{b["h"]} {b["flags"]:08x} {kind:5s} {b["frames"]:5d} frames @ {b["fps_num"]}/{b["fps_den"]} = '
              f'{secs:7.3f} s {rate and f"{rate} Hz x{ch}" or "no audio"} | .bik {os.path.getsize(src) / 1e6:6.1f} MB'
              f' -> {name}.bkm missing')


if __name__ == '__main__' and sys.argv[1:2] == ['list']:
    listing()
elif __name__ == '__main__' and sys.argv[1:2] != ['check']:
    args, outdir = sys.argv[1:], 'build/movies'
    if '-o' in args:
        i = args.index('-o'); outdir = args[i + 1]; del args[i:i + 2]
    os.makedirs(outdir, exist_ok=True)
    for p in args:
        transcode(p, outdir)


def check(names, bikdir='game/mp2/movies', hdir='build/movies/harness', shots='build/shots'):
    """PSNR of the harness frames (tools/bink_harness.c) against ffmpeg's own decode of the .bik; PNG shots of them."""
    import numpy as np
    os.makedirs(shots, exist_ok=True)
    for name in names:
        b = bik_header(os.path.join(bikdir, name + '.bik'))
        for fn in (1, (b['frames'] + 1) // 2, b['frames']):
            ppm = os.path.join(hdir, f'{name}_{fn:05d}.ppm')
            with open(ppm, 'rb') as f:
                assert f.readline() == b'P6\n'; w, h = map(int, f.readline().split()); f.readline()
                got = np.frombuffer(f.read(), np.uint8).reshape(h, w, 3).astype(np.float64)
            # A gray movie: the reference keeps the luma and the neutral chroma the .bkm carries, so the PSNR measures the
            # MPEG-1 luma, not ffmpeg's uninitialized green U/V planes.
            vf = f'select=eq(n\\,{fn - 1})' + (',format=gray,format=yuv420p' if b['flags'] & GRAY else '')
            raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(bikdir, name + '.bik'), '-vf', vf,
                                  '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True).stdout
            ref = np.frombuffer(raw, np.uint8).reshape(h, w, 3).astype(np.float64)
            mse = ((got - ref) ** 2).mean()
            psnr = float('inf') if mse == 0 else 10 * np.log10(255 ** 2 / mse)
            png = os.path.join(shots, f'movie_{name}_{fn:05d}.png')
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', ppm, '-vf', 'scale=min(1000\\,iw):-2', png], check=True)
            print(f'check {name} frame {fn} of {b["frames"]}: PSNR {psnr:.2f} dB vs ffmpeg binkvideo decode -> {png}')


if __name__ == '__main__' and sys.argv[1:2] == ['check']:
    check(sys.argv[2:])
