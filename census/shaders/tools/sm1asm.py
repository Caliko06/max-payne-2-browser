#!/usr/bin/env python3
"""Minimal D3D8 shader-model-1 assembler for the 11 MP2 shader sources (the opcode subset they use).
Token layout per the DirectX 9 'Shader Code Format' docs (same as D3D8 sm1): version, instruction tokens with
opcode in bits 0-15 and coissue bit 30, dest/src parameter tokens with bit 31 set, end token 0x0000FFFF.
Not D3DX output: no comment/debug tokens; semantics only. usage: sm1asm.py <src> <out.bin>"""
import re, struct, sys
OPS = dict(nop=0, mov=1, add=2, sub=3, mad=4, mul=5, rcp=6, rsq=7, dp3=8, dp4=9, min=10, max=11, slt=12, sge=13,
           exp=14, log=15, lit=16, dst=17, lrp=18, frc=19, m4x4=20, m4x3=21, m3x4=22, m3x3=23, m3x2=24,
           texcoord=64, texcrd=64, texkill=65, tex=66, texld=66, texbem=67, texbeml=68, texreg2ar=69, texreg2gb=70,
           texm3x2pad=71, texm3x2tex=72, texm3x3pad=73, texm3x3tex=74, texm3x3spec=76, texm3x3vspec=77, cnd=80, cmp=88,
           phase=0xfffd)
NSRC = {0: 0, 1: 1, 6: 1, 7: 1, 14: 1, 15: 1, 16: 1, 19: 1, 18: 3, 4: 3, 80: 3, 88: 3}
SHIFT = {'': 0, 'x2': 1, 'x4': 2, 'x8': 3, 'd2': 0xf, 'd4': 0xe, 'd8': 0xd}
C = {'x': 0, 'y': 1, 'z': 2, 'w': 3, 'r': 0, 'g': 1, 'b': 2, 'a': 3}
def reg(name, ps):
    m = re.fullmatch(r'(oPos|oFog|oPts|oD|oT|[rvcta])(\d*)', name)
    k, n = m.group(1), int(m.group(2) or 0)
    t = {'r': 0, 'v': 1, 'c': 2, 't': 3, 'a': 3, 'oD': 5, 'oT': 6}.get(k)
    if k in ('oPos', 'oFog', 'oPts'): t, n = 4, ('oPos', 'oFog', 'oPts').index(k)
    return 0x80000000 | (t & 7) << 28 | (t >> 3 & 3) << 11 | n
def dst(s, ps, sat, shift):
    b, _, m = s.partition('.')
    mask = 0xf if not m else sum(1 << C[c] for c in m)
    return reg(b, ps) | mask << 16 | (1 if sat else 0) << 20 | shift << 24
def src(s, ps):
    mod = 0
    if s.startswith('1-'): mod, s = 6, s[2:]
    if s.startswith('-'): mod, s = 1, s[1:]
    b, _, sw = s.partition('.')
    for suf, (m0, m1) in (('_bx2', (4, 5)), ('_bias', (2, 3)), ('_x2', (7, 8))):
        if b.endswith(suf): b = b[:-len(suf)]; mod = m1 if mod == 1 else m0
    sw = sw or 'xyzw'
    sw = (sw + sw[-1] * 4)[:4]
    return reg(b, ps) | sum(C[c] << (16 + 2 * i) for i, c in enumerate(sw)) | mod << 24
def assemble(text):
    text = re.sub(r'/\*.*?\*/', '', text.replace('\r', ''), flags=re.S)
    lines = [l.split(';')[0].split('//')[0].strip() for l in text.split('\n')]
    lines = [l for l in lines if l]
    ver = lines[0]
    m = re.fullmatch(r'(vs|ps)\.(\d)\.(\d)', ver)
    ps = m.group(1) == 'ps'
    toks = [(0xffff0000 if ps else 0xfffe0000) | int(m.group(2)) << 8 | int(m.group(3))]
    minor = int(m.group(3))
    for l in lines[1:]:
        co = l.startswith('+')
        l = l.lstrip('+').strip()
        mn, _, rest = l.partition(' ') if ' ' in l or '\t' not in l else l.partition('\t')
        mn = l.split()[0]; rest = l[len(mn):].strip()
        parts = mn.split('_')
        op = OPS[parts[0]]
        sat = 'sat' in parts[1:]
        sh = next((SHIFT[p] for p in parts[1:] if p in SHIFT), 0)
        args = [a.strip() for a in rest.split(',')] if rest else []
        toks.append(op | (0x40000000 if co else 0))
        if op == 0xfffd: continue
        if args: toks.append(dst(args[0], ps, sat, sh))
        for a in args[1:]: toks.append(src(a, ps))
    toks.append(0x0000ffff)
    return toks
if __name__ == '__main__':
    t = assemble(open(sys.argv[1], encoding='latin-1').read())
    open(sys.argv[2], 'wb').write(struct.pack('<%dI' % len(t), *t))
    print(sys.argv[1], len(t), 'tokens')
