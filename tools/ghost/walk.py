#!/usr/bin/env python3
# Plain-input walker for a warm web/player.mjs session (serve mode) on 127.0.0.1:PORT (lane A2, 2026-12-09).
# Start: node web/player.mjs '<url>?level=08_First_Address_Unknown' serve:PORT tag ; then send 'control 150000' once.
# Steering reads the player's position/heading from guest RAM (A2JS: X_Character +0x5c pos, +0x38 rotation, room name);
# every action it takes is a player.mjs key/look step (W held in bursts, mouse yaw at ~145 counts per radian).
# Only keyboard (key/down/up) and mouse (look) steps; position is read from guest RAM for steering only.
# usage: drv.py "x,z[,tol]" ... | "shot:name" | "key:K:ms" | "look:dx" | "wait:ms" | "face:x,z"
import json, math, os, sys, time, urllib.request
PORT = os.environ.get('PORT', '5503')
LOG = open(os.environ.get('LOG', '/tmp/walk_drv.tsv'), 'a')
def post(steps):
    r = urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}', data=steps.encode()), timeout=900)
    return r.read().decode()
A2JS = "window.A2 = (() => { const C = () => { const M = window.RN_M, g = M.HEAPU32[(M._rn_telem_addr() >>> 2) + 30] >>> 0, dv = new DataView(M.HEAPU8.buffer), H = M.HEAPU8, lim = H.length - g - 64;  const ok = a => a >= 0x10000 && a < lim; const u32 = a => ok(a) ? dv.getUint32(g + a, true) : 0, f32 = a => ok(a) ? dv.getFloat32(g + a, true) : 0, u8 = a => ok(a) ? H[g + a] : 0;  const str = a => { const len = u32(a + 0x14), cap = u32(a + 0x18); if (!ok(a) || len > 120) return ''; const p = cap >= 16 ? u32(a + 4) : a + 4; let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(u8(p + i)); return s; };  const v3 = a => [f32(a), f32(a + 4), f32(a + 8)].map(v => Math.round(v * 100) / 100); return { u32, f32, u8, str, v3, dv, g }; }; const gm = m => { const ms = m.u32(0x556738 + 0xa8), act = ms ? m.u32(ms + 0x19) : 0; return act && m.u32(act) === 0x4ed024 ? act : 0; }; const P = m => { const a = gm(m); const pw = a ? m.u32(a + 0x10a8) : 0; return pw ? m.u32(pw + 4) : 0; }; const rn = (m, R) => { const lr = m.u32(R + 0x14); return lr ? m.str(lr + 4) : ''; }; return {  me() { const m = C(), p = P(m); if (!p) return 'noplayer'; const r = [0,1,2,6,7,8].map(i => Math.round(m.f32(p + 0x38 + 4 * i) * 100) / 100); return JSON.stringify({ pos: m.v3(p + 0x5c), room: rn(m, m.u32(p + 0x34)), right: r.slice(0,3), fwd: r.slice(3), hp: Math.round(m.f32(p + 0x28a)), lvl: (() => { const a = gm(m), db = a ? m.u32(a + 0x160) : 0; return db ? m.str(db + 0x54) : ''; })() }); },  objs(filter) { const m = C(), p = P(m), R0 = m.u32(p + 0x34), K = m.u32(R0 + 0x18), out = [];   for (let q = m.u32(K + 4), e = m.u32(K + 8); q < e; q += 4) { const R = m.u32(q), nm = rn(m, R); if (filter && !new RegExp(filter).test(nm)) continue;    for (let n = m.u32(R + 0x1c), k = 0; n && k < 4000; n = m.u32(n), k++) { const o = m.u32(n + 8); if (!o) continue; const s = m.str(o + 0x64); if (s) out.push(s + ' ' + m.v3(o + 0x2c).join(',')); } }   return out.join('\\n'); }, };})(); 'ok' "
def me():
    out = post('eval A2.me()\n')
    if 'A2 is not defined' in out or '[eval] {' not in out: post('eval ' + A2JS + '\n'); out = post('eval A2.me()\n')
    for l in out.splitlines():
        if '[eval] {' in l:
            return json.loads(l.split('[eval] ', 1)[1])
    print('me failed', out[:300]); return None
def yaw(f): return math.atan2(f[0], f[2])
def say(s):
    l = f'{time.strftime("%H:%M:%S")}\t{s}'; print(l, flush=True); LOG.write(l + '\n'); LOG.flush()
def face(x, z, s=None):
    s = s or me(); p = s['pos']
    d = math.atan2(x - p[0], z - p[2]) - yaw(s['fwd'])
    d = (d + math.pi) % (2 * math.pi) - math.pi
    post(f'look {round(d * 145)} 0\nwait 60\n'); return d
def walk(x, z, tol=0.6, tmax=25, run=True):
    t0 = time.time(); last = None; still = 0
    while time.time() - t0 < tmax:
        s = me(); p = s['pos']; dist = math.hypot(x - p[0], z - p[2])
        say(f'{p[0]:.2f}\t{p[1]:.2f}\t{p[2]:.2f}\t{s["room"]}\thp {s["hp"]}\t-> {x},{z} d {dist:.2f}')
        if s['lvl'] and 'first_address' not in s['lvl'] and os.environ.get('LVL', '') not in s['lvl']: say('LEVEL ' + s['lvl']); return 'level'
        if dist < tol: return 'ok'
        if last and math.hypot(p[0] - last[0], p[2] - last[2]) < 0.05: still += 1
        else: still = 0
        if still >= 4: say('STUCK'); return 'stuck'
        last = p
        face(x, z, s)
        ms = max(120, min(600, int(dist / 4.3 * 1000 * 0.8)))
        post(f'key KeyW {ms}\n')
    return 'timeout'
for a in sys.argv[1:]:
    if a.startswith('shot:'): print(post(f'shot {a[5:]}\n').strip())
    elif a.startswith('key:'): _, k, ms = a.split(':'); post(f'key {k} {ms}\n')
    elif a.startswith('look:'): post(f'look {a[5:]} 0\n')
    elif a.startswith('wait:'): post(f'wait {a[5:]}\n')
    elif a.startswith('face:'): x, z = map(float, a[5:].split(',')); face(x, z)
    elif a.startswith('raw:'): print(post(a[4:].replace('|', '\n') + '\n'))
    elif a == 'me': say(json.dumps(me()))
    elif a.startswith('probe'):
        ms = int(a[6:] or 350); s0 = me(); p0 = s0['pos']; res = []
        for k in range(12):
            ang = k * math.pi / 6; face(p0[0] + 10 * math.sin(ang), p0[2] + 10 * math.cos(ang))
            post(f'key KeyW {ms}\n'); s1 = me(); p1 = s1['pos']
            dd = math.hypot(p1[0] - p0[0], p1[2] - p0[2]); res.append(f'{k*30:3d}deg {dd:.2f}m y{p1[1]-p0[1]:+.2f}')
            post(f'key KeyS {ms}\n'); s2 = me(); p0 = s2['pos'] if math.hypot(s2['pos'][0]-p0[0], s2['pos'][2]-p0[2]) < 0.6 else p0
        say('probe from %.2f,%.2f,%.2f (0deg=+z, 90deg=+x): ' % tuple(s0['pos']) + ' | '.join(res))
    else:
        v = list(map(float, a.split(','))); r = walk(v[0], v[1], v[2] if len(v) > 2 else 0.6)
        say(f'walk {a}: {r}')
        if r != 'ok' and not os.environ.get('GO'): break
