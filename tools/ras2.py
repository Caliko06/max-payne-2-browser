#!/usr/bin/env python3
"""Max Payne 2 RAS archives: MP1's tools/ras.py (maxpayne-re) copied unchanged in format; MP1's cheats/menu code dropped.
MP2 v1.01 rlmfc.dll (capstone, this repo): archive header loader 0x10008bf0 reads 0x2c bytes (cmp eax,0x2c at 0x10008c85),
decrypts 0x24 with the seed via 0x10006760 (rol i%5, s*0xab-(s/0xb1)*0x763d, xor (i+3)*6, add s: same cipher as MP1),
CRCs the 0x2c header with its CRC field [esi+0x20] zeroed (0x10008cbe..0x10008cf4) and checks version 1.2
(cmp dword [esi+0x1c],0x3f99999a at 0x10008d12). MP2-only addition: census (extents, zero-filled damage, seeded magic sample).

Notes from MP1:

Format (REA on rlmfc.dll, rea/c/rlmfc.dll): R_File::loadArchiveHeader 0x100103a0 / FUN_1001088b, R_File::load 0x10011e20,
R_File::decryptWithSeed 0x100134a0, R_File::decompress 0x100138e0, R_File::CRC32 0x10013a40.
- Header 0x2c bytes: magic, seed, then 0x24 bytes encrypted with that seed: file count, dir count, file table size,
  dir table size, version (float 1.2), header CRC (computed with itself zeroed), file table CRC, dir table CRC, (unused).
- File table (encrypted, same seed): per file "name\\0" + 0x28 bytes: original size, stored size, ?, dir index, seed,
  method (1 LZSS, 2 encrypted + LZSS, 3 stored), 16 bytes (time). Data follow the tables in table order.
- A stored LZSS blob: 12-byte header (+8 = length of the code that follows), then Okumura LZSS (N 4096, F 18, fill 0x20).
write() builds a stored-only archive (cipher inverse, CRCs as read above); cheats_archive() makes a_cheats.ras for tools/serve.py.
Usage: python3 tools/ras.py <archive.ras> [list | extract <out dir> [suffix]]   |   python3 tools/ras.py <game dir> cheats <out.ras>
"""
import os, struct, sys


def _key(n, seed):
    """Per byte i of the cipher (R_File::decryptWithSeed 0x100134a0): (i % 5, (i + 3) * 6 & 0xff, s & 0xff)."""
    s = seed or 1
    for i in range(n):
        # s = s * 0xab + (s / 0xb1) * -0x763d, 32-bit signed, division truncating toward zero
        q = int(s / 0xb1) if s >= 0 else -int(-s / 0xb1)
        s = (s * 0xab + q * -0x763d) & 0xffffffff
        if s >= 1 << 31:
            s -= 1 << 32
        yield i % 5, ((i + 3) * 6) & 0xff, s & 0xff


def decrypt(buf, seed):
    out = bytearray(len(buf))
    for i, (b, (r, k, a)) in enumerate(zip(buf, _key(len(buf), seed))):
        b = ((b << r) | (b >> (8 - r))) & 0xff
        out[i] = ((k ^ b) + a) & 0xff
    return bytes(out)


def encrypt(buf, seed):
    """The inverse of decrypt: un-add, un-xor, rotate right."""
    out = bytearray(len(buf))
    for i, (o, (r, k, a)) in enumerate(zip(buf, _key(len(buf), seed))):
        b = ((o - a) & 0xff) ^ k
        out[i] = ((b >> r) | (b << (8 - r))) & 0xff
    return bytes(out)


def lzss(blob, size):
    n = struct.unpack_from("<I", blob, 8)[0]
    src, end = 12, 12 + n
    text = bytearray(b" " * 4096)
    r, out, flags = 0xfee, bytearray(), 0
    while True:
        flags >>= 1
        if not flags & 0x100:
            if src >= end:
                break
            flags = blob[src] | 0xff00
            src += 1
        if flags & 1:
            if src >= end:
                break
            c = blob[src]; src += 1
            out.append(c); text[r] = c; r = (r + 1) & 0xfff
        else:
            if src + 1 >= end:
                break
            i, j = blob[src], blob[src + 1]
            src += 2
            i |= (j & 0xf0) << 4
            for k in range((j & 0xf) + 3):
                c = text[(i + k) & 0xfff]
                out.append(c); text[r] = c; r = (r + 1) & 0xfff
    return bytes(out[:size]) if size else bytes(out)


def crc32(data):
    import zlib
    return zlib.crc32(data) & 0xffffffff


def read(path):
    f = open(path, "rb")
    hdr = f.read(0x2c)
    if len(hdr) < 0x2c or hdr[:4] != b"RAS\0":     # a truncated or non-RAS file: say which file, not a struct.error from offset 4
        f.close()
        raise ValueError(f"{path}: not a RAS archive ({len(hdr)} header bytes, magic {hdr[:4]!r})")
    seed = struct.unpack_from("<i", hdr, 4)[0]
    h = decrypt(hdr[8:0x2c], seed)
    nfiles, ndirs, ftsize, dtsize = struct.unpack_from("<4I", h, 0)
    ver, = struct.unpack_from("<f", h, 16)
    ft = decrypt(f.read(ftsize), seed)
    files, p, off = [], 0, 0
    for _ in range(nfiles):
        e = ft.index(b"\0", p)
        name = ft[p:e].decode("latin-1")
        d = struct.unpack_from("<6I", ft, e + 1)
        files.append({"name": name, "size": d[0], "stored": d[1], "dir": d[3], "seed": d[4], "method": d[5], "rel": off})
        off += d[1]
        p = e + 0x29
    dt = decrypt(f.read(dtsize), seed)
    base = 0x2c + ftsize + dtsize
    for x in files:
        x["offset"] = base + x["rel"]
    return f, seed, ver, files, dt


def extract(f, x):
    f.seek(x["offset"])
    blob = f.read(x["stored"])
    if x["method"] == 2:
        blob = decrypt(blob, x["seed"])
    if x["method"] in (1, 2):
        return lzss(blob, x["size"])
    return blob[:x["size"]]


def write(entries, dirs, seed=0x1badf00d, time=bytes(16), flags=3):
    """A RAS archive, every file stored (method 3). entries: [(dir index, name, bytes)]; dirs: [b"\\data\\menu\\", ...].
    Layout read by R_File::loadArchiveHeader 0x100103a0 / FUN_1001088b; header CRC over the plain 0x2c bytes, its field zeroed."""
    ft, data, off = bytearray(), bytearray(), 0
    for d, name, blob in entries:
        ft += name.encode("latin-1") + b"\0" + struct.pack("<6I", len(blob), len(blob), 0, d, seed & 0xffffffff, 3) + time
        data += blob
    dt = b"".join(p + b"\0" + bytes(16) for p in dirs)
    head = struct.pack("<4If4I", len(entries), len(dirs), len(ft), len(dt), 1.2, 0, crc32(bytes(ft)), crc32(dt), flags)
    plain = b"RAS\0" + struct.pack("<i", seed) + head
    head = head[:20] + struct.pack("<I", crc32(plain)) + head[24:]
    return b"RAS\0" + struct.pack("<i", seed) + encrypt(head, seed) + encrypt(bytes(ft), seed) + encrypt(dt, seed) + bytes(data)



MAGIC = {  # ext -> (rule, test on decoded prefix). "observed" = derived from intact entries of this copy (census), not a spec.
    ".dds": ("DDS ", lambda b: b[:4] == b"DDS "),
    ".jpg": ("FFD8FF", lambda b: b[:3] == b"\xff\xd8\xff"),
    ".wav": ("RIFF....WAVE", lambda b: b[:4] == b"RIFF" and b[8:12] == b"WAVE"),
    ".ldb": ("LDB2", lambda b: b[:4] == b"LDB2"),
    ".tga": ("TGA type byte 1/2/3/9/10/11, cmap 0/1", lambda b: len(b) > 18 and b[1] in (0, 1) and b[2] in (1, 2, 3, 9, 10, 11)),
    ".pcx": ("0x0A", lambda b: b[:1] == b"\x0a"),
    ".psh": ("ps.", lambda b: b[:3] == b"ps."),
    ".vsh": ("vs.", lambda b: b[:3] == b"vs."),
    ".kf2": ("observed 0C ?? 00 01", lambda b: b[0] == 0x0c and b[2:4] == b"\x00\x01"),
    ".skd": ("observed 0C ?? 00 01", lambda b: b[0] == 0x0c and b[2:4] == b"\x00\x01"),
    ".txt": ("text: no NUL in first 512 bytes, or UTF-16 BOM", None),
    ".h": ("text: no NUL in first 512 bytes, or UTF-16 BOM", None),
    ".dat": ("observed '0' then text or 0C ?? 00 01", lambda b: b[:1] == b"0"),
    ".rps": ("UNKNOWN: no intact sample; only 'not all zero'", lambda b: any(b[:64])),
}


def _text(b):
    return b[:2] in (b"\xff\xfe", b"\xfe\xff") or (len(b) > 0 and b"\0" not in b[:512])


def lzss_prefix(blob, want):
    """Decode only the first `want` bytes of an LZSS entry (pure Python is ~1 MB/s; level entries are 35-64 MB)."""
    import struct as s
    b = bytearray(blob[:12 + 2 * want + 64]); s.pack_into("<I", b, 8, len(b) - 12)
    return lzss(bytes(b), 0)[:want]


def dir_names(dt):
    """Directory table: per dir "path\\0" + 16 bytes (MP1 write() layout)."""
    out, p = [], 0
    while p < len(dt):
        e = dt.index(b"\0", p); out.append(dt[p:e].decode("latin-1")); p = e + 17
    return out


def entry_check(f, x, zero_runs):
    """One entry: extent, overlap with zero-filled damage, decode in memory, magic."""
    import struct as s
    s0, e0 = x["offset"], x["offset"] + x["stored"]
    zero = sum(max(0, min(e0, b) - max(s0, a)) for a, b in zero_runs)
    r = {"name": x["name"], "dir": x["dir"], "offset": s0, "stored": x["stored"], "size": x["size"], "method": x["method"],
         "zero_bytes": zero, "state": "intact" if zero == 0 else ("zeroed" if zero == x["stored"] else "partial")}
    f.seek(s0)
    if x["method"] == 3:
        out = f.read(x["stored"])[:x["size"]]
        r["decoded"] = len(out)
    elif x["method"] == 1:
        blob = f.read(x["stored"])
        magic, size, code = s.unpack_from("<3I", blob, 0)
        r["lzss_header_ok"] = magic == 0x3e2d4152 and size == x["size"] and code == x["stored"] - 12  # "RA->"
        if r["state"] == "intact":       # whole stream (~6 MB/s in Python): decoded length must equal the directory's size
            out = lzss(blob, 0); r["decoded"] = len(out); r["full_decode_ok"] = len(out) == x["size"]
            r["lzss_header_ok"] = r["lzss_header_ok"] and r["full_decode_ok"]
        else:                            # damaged entry: first 64 KiB only
            out = lzss_prefix(blob, 65536); r["decoded"] = len(out)
    else:
        out = b""; r["decoded"] = 0
    ext = os.path.splitext(x["name"])[1].lower()
    rule, test = MAGIC.get(ext, ("UNKNOWN extension", lambda b: any(b[:64])))
    ok = _text(out) if test is None else bool(out) and test(out)
    if x["method"] == 1:
        ok = ok and r["lzss_header_ok"]
    if ext == ".wav" and ok and x["method"] == 3:
        ok = s.unpack_from("<I", out, 4)[0] + 8 <= len(out)       # RIFF size fits the entry
    r.update(rule=rule, magic_ok=ok, head=out[:8].hex())
    return r


def census(game, out_dir, seed=2003, per=20):
    """All *.ras in `game`: header, directory, extents, damage, seeded sample. Writes out_dir/archives.json + per-archive entries."""
    import json, random
    zfile = os.path.join(out_dir, "zero_runs.json")
    Z = json.load(open(zfile)) if os.path.exists(zfile) else {}
    res = {}
    for a in sorted(n for n in os.listdir(game) if n.lower().endswith(".ras")):
        p, size = os.path.join(game, a), os.path.getsize(os.path.join(game, a))
        runs = Z.get(a, {}).get("zero_runs", [])
        try:
            f, seed_, ver, files, dt = read(p)
        except ValueError as exc:
            res[a] = {"file_bytes": size, "parsed": False, "reason": str(exc), "zero_runs": runs}
            continue
        hdr = struct.unpack("<4If4I", decrypt(open(p, "rb").read(0x2c)[8:], seed_))
        oor = [x["name"] for x in files if x["offset"] < 0x2c or x["offset"] + x["stored"] > size]
        state, meth = {}, {}
        for x in files:
            s0, e0 = x["offset"], x["offset"] + x["stored"]
            z = sum(max(0, min(e0, b) - max(s0, a_)) for a_, b in runs)
            k = "intact" if z == 0 else ("zeroed" if z == x["stored"] else "partial")
            state[k] = state.get(k, 0) + 1
            meth[str(x["method"])] = meth.get(str(x["method"]), 0) + 1
        pick = sorted(random.Random(f"{seed}:{a}").sample(range(len(files)), min(per, len(files))))
        sample = [entry_check(f, files[i], runs) for i in pick]
        f.close()
        last = files[-1]["offset"] + files[-1]["stored"] if files else 0x2c
        res[a] = {"file_bytes": size, "parsed": True, "version": round(ver, 3), "seed": seed_,
                  "header": {"files": hdr[0], "dirs": hdr[1], "file_table": hdr[2], "dir_table": hdr[3], "flags": hdr[8]},
                  "entries_listed": len(files), "entries_header": hdr[0], "out_of_range": oor,
                  "dirs_listed": len(dir_names(dt)), "dir_index_max": max(x["dir"] for x in files),
                  "data_end": last, "contiguous_to_eof": last == size,
                  "bytes_stored": sum(x["stored"] for x in files), "bytes_original": sum(x["size"] for x in files),
                  "methods": meth, "damage": state, "zero_runs": runs,
                  "sample_pass": sum(r["magic_ok"] for r in sample), "sample_n": len(sample),
                  "sample_pass_intact": sum(r["magic_ok"] for r in sample if r["state"] == "intact"),
                  "sample_n_intact": sum(r["state"] == "intact" for r in sample),
                  "sample": sample}
    os.makedirs(out_dir, exist_ok=True)
    json.dump(res, open(os.path.join(out_dir, "archives.json"), "w"), indent=1)
    for a, r in res.items():
        if r["parsed"]:
            print(f"{a}: v{r['version']} listed {r['entries_listed']} of {r['entries_header']}, out-of-range {len(r['out_of_range'])}, "
                  f"dirs {r['dirs_listed']} of {r['header']['dirs']}, methods {r['methods']}, damage {r['damage']}, sample magic {r['sample_pass']} of {r['sample_n']} "
                  f"(intact {r['sample_pass_intact']} of {r['sample_n_intact']})")
        else:
            print(f"{a}: NOT PARSED: {r['reason']}")
    return res


def zero_scan(game, out, B=65536):
    """64 KiB-aligned all-zero blocks per archive (the damage map census() uses)."""
    import json
    Zb, res = bytes(B), {}
    for a in sorted(n for n in os.listdir(game) if n.lower().endswith(".ras")):
        runs, i = [], 0
        with open(os.path.join(game, a), "rb") as f:
            while (b := f.read(B)):
                if b == Zb:
                    if runs and runs[-1][1] == i * B: runs[-1][1] += B
                    else: runs.append([i * B, i * B + B])
                i += 1
        res[a] = {"size": os.path.getsize(os.path.join(game, a)), "zero_runs": runs, "zero_bytes": sum(e - s for s, e in runs)}
        print(a, res[a]["size"], "zero bytes", res[a]["zero_bytes"], runs)
    json.dump(res, open(out, "w"), indent=1)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("usage: ras2.py <archive.ras> list | <archive.ras> extract <out dir> [suffix] | <game dir> zeros <out.json> | <game dir> census <out dir>")
    if sys.argv[2] == "zeros":
        zero_scan(sys.argv[1], sys.argv[3]); sys.exit(0)
    if sys.argv[2] == "census":
        census(sys.argv[1], sys.argv[3]); sys.exit(0)
    try:
        f, seed, ver, files, dt = read(sys.argv[1])
    except (OSError, ValueError, struct.error) as exc:
        sys.exit(f"ras: {exc}")
    cmd = sys.argv[2]
    print(f"{sys.argv[1]}: version {ver:.1f}, {len(files)} files", file=sys.stderr)
    if cmd == "list":
        names = [s.decode("latin-1") for s in dt.split(b"\0") if s.startswith(b"\\")]
        for x in files:
            print(f"{x['offset']}\t{x['stored']}\t{x['size']}\tm{x['method']}\td{x['dir']}\t{x['name']}")
    elif cmd == "extract":   # never the whole game to disk: pass a suffix or a name
        out, suffix = sys.argv[3], (sys.argv[4] if len(sys.argv) > 4 else "").lower()
        os.makedirs(out, exist_ok=True)
        for x in files:
            if suffix and not x["name"].lower().endswith(suffix):
                continue
            open(os.path.join(out, f"{x['dir']}_{x['name']}"), "wb").write(extract(f, x))
