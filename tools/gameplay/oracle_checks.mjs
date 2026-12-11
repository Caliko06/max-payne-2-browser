// Verdicts for `probe.mjs --plan oracle`: pure functions over a trace of guest-RAM samples, so every threshold can be re-judged offline
// (node tools/gameplay/oracle_checks.mjs <oracle.json|trace.json>...) without a game run. Each verdict is { v: PASS|FAIL|N/A, n: "numbers" }.
// A sample: { t wall s, ra real game clock, cp camPath, pend, ldb, god, p: {pos,hp,dead,weapon,clip0,clip1}, en: [{C,name,pos,hp,dead,hidden,vis,weapon,clip0,clip1,yaw}],
//             tgt: C|0 aimed foe, on: crosshair on it, btn: fire button intended (held) after this sample, kind: 'idle'|'probe'|'fight' }.
// Thresholds (CFG) come from measurement in 01_Survival and 04_Warehouse at chapter start (build/qa/oracle_calib.md), not from guesses.
import { gateLines } from '../../web/gate.mjs';

export const CFG = {
  idleSecs: 1.0,        // fire: clip must not change over this long with the button up
  fireMinShots: 1,      // fire: clip drop per attempted burst
  firePassRate: 0.8,    // fire: bursts (clip>0 at start) that dropped the clip
  hitRange: 25, hitDy: 3.5, // hit: shots count only when the target is within this many m, and this many m up or down (a foe a storey up is behind the slab)
  hitMinShots: 3,       // hit: shots on a target before it is judged
  hitMinLoss: 5,        // hit: health a judged target must lose in total (one pistol hit takes 8-17 in 01_Survival; 3 hp of noise is not a hit)
  hitPassRate: 0.5,     // hit: judged targets that lost health
  killGrace: 20,        // kill: s between hp<=0 and the dead flag (measured 4.3-4.5 s in 01_Survival, 14.8 s for a body on a chair in 04_Warehouse mid; build/qa/oracle_calib.md)
  corpseSettle: 3, corpseMove: 1.0, // kill: from hp<=0 + this many s a corpse moves at most this many m over >=1 s
  aiRange: 30, aiWithin: 10, aiApproach: 1.5, aiPassRate: 0.5, knock: 1.0, // ai: an armed foe in range+drawn must fire; an unarmed one must close in by this many m, within s; s of knockback ignored after a hit
  killMinLag: 15,       // kill: longest dead-flag lag measured is 14.8 s (04 mid; 4.3-9.8 s elsewhere): a kill watched at least this long without the flag is a FAIL
  dmgMinShots: 10,      // ai damage: foe shots (clip drops) before the player's health is expected to drop
  dmgHpPerShot: 0.25,   // ai damage: hp the player loses per foe shot at least: 25% of the lowest healthy run (0.65 hp/shot, 11_Second_Address_Unknown start; 1.05 in 05, 4.8 in 01_Survival, 12 in 04 mid); 1 hp from 44 shots = 0.02
  dmgMinMortal: 6,      // ai damage: seconds with god off needed to judge
  maxSpeed: 30, maxJump: 3, // sanity: any character, m/s and m per sample that need a script cause
  fall: 5, freeFall: 10, // sanity: m below the lowest floor of the first samples (a drop from its own start is not enough: e03 walked 8.6 m down stairs in 17_Crackhouse) / m/s sustained 0.5 s
  hpMax: 1e5,
};

const fin = v => Number.isFinite(v);
const dxz = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const r1 = x => Math.round(x * 10) / 10, r2 = x => Math.round(x * 100) / 100;
const V = (v, n) => ({ v, n });

const NPC = /hooker|boozehound|e_dead|civil|npc|nurse|bum|cop|officer|winterson|mona|vlad|vinnie|painkiller/i;   // as probe.mjs: not a foe
const isFoe = e => !NPC.test(e.name);
// rounds fired between two samples of one character, both hands (a dual weapon drops clip1 too); refills are not shots
const shotsOf = (a, n) => Math.max(0, a.clip0 - n.clip0) + Math.max(0, (a.clip1 ?? 0) - (n.clip1 ?? 0));
const armedNow = e => e.weapon !== 0 && (e.clip0 > 0 || (e.clip1 ?? 0) > 0);

// 1. fire: the clip decrements when the fire button is held with a weapon in hand, and not otherwise.
export function fire(S, c = CFG) {
  let unarmed = 0, attempts = 0, passed = 0, drops = 0, heldSecs = 0, incs = 0, idleFlips = 0, idleSecs = 0, emptyBursts = 0;
  let b = null;
  for (let i = 0; i + 1 < S.length; i++) {
    const a = S[i], n = S[i + 1];
    if (a.p.weapon !== n.p.weapon) { b = null; continue; }
    const sh = shotsOf(a.p, n.p), dt = n.t - a.t;
    if ((a.cp || a.pend) && !b) continue;                                // a burst that began under control still closes here; one that would begin under a camera path or a pending load is no verdict                          // a camera path or a pending load takes the player's input: no verdict from it (21_The_Manor start: button pressed inside the cutscene)
    if (a.p.weapon === 0) { b = null; unarmed += dt; continue; }   // weapon id 0 = fists (03_First_Hospital start: id 0, 'clip' 1 is the melee slot)
    if (a.btn) {
      if (!b) b = { c0: a.p.clip0 + Math.max(0, a.p.clip1 ?? 0), drop: 0, secs: 0 };
      b.secs += dt; b.drop += sh; drops += sh;
    } else if (b) {
      if (b.c0 > 0) { attempts++; if (b.drop >= c.fireMinShots) passed++; heldSecs += b.secs; } else emptyBursts++;
      b = null;
    }
    if (n.p.clip0 > a.p.clip0 && a.p.clip0 > 0) incs++;                 // a refill with rounds still in the clip is not a reload
    if (!a.btn && !(i && S[i - 1].btn)) { idleSecs += dt; if (sh > 0) idleFlips++; }
  }
  if (b && b.c0 > 0) { attempts++; if (b.drop >= c.fireMinShots) passed++; heldSecs += b.secs; }
  const n = `attempts ${attempts} dropped ${passed} shots ${drops} held ${r1(heldSecs)}s idle ${r1(idleSecs)}s idleDrops ${idleFlips} incs ${incs} emptyBursts ${emptyBursts} unarmed ${r1(unarmed)}s`;
  if (!attempts) return V('N/A', (unarmed ? 'unarmed (weapon id 0) ' + r1(unarmed) + ' s, no burst with rounds: ' : 'no burst with rounds in the clip: ') + n);
  return V(passed / attempts >= c.firePassRate && idleFlips === 0 && incs === 0 ? 'PASS' : 'FAIL', n);
}

// 2. hit: shots fired with the crosshair on a foe within range make that foe lose health. Only the aimed foe counts, and only health lost
// within `hitLag` s (time, not samples) after the button was held with the crosshair on it.
export function hit(S, c = CFG) {
  const per = new Map(), lag = 1.0;
  let lastShot = new Map();                                         // C -> time the fire button was last held with the crosshair on it
  for (let i = 0; i + 1 < S.length; i++) {
    const a = S[i], n = S[i + 1];
    if (!a.tgt || a.p.weapon !== n.p.weapon) continue;
    const f = a.en.find(e => e.C === a.tgt), g = n.en.find(e => e.C === a.tgt);
    if (!f || !g) continue;
    const o = per.get(a.tgt) || { name: f.name, shots: 0, loss: 0 };
    if (a.btn && a.on && dxz(f.pos, a.p.pos) <= c.hitRange && Math.abs(f.pos[1] - a.p.pos[1]) <= c.hitDy) { o.shots += shotsOf(a.p, n.p); lastShot.set(a.tgt, n.t); }   // intent, not a clip drop: the first round after a reload hides in the refill
    if (g.hp < f.hp - 0.01 && lastShot.has(a.tgt) && n.t - lastShot.get(a.tgt) <= lag) o.loss += f.hp - g.hp;
    per.set(a.tgt, o);
  }
  const judged = [...per.values()].filter(o => o.shots >= c.hitMinShots), hurt = judged.filter(o => o.loss >= c.hitMinLoss);
  const n = `judged ${judged.length} hurt ${hurt.length} ` + judged.slice(0, 4).map(o => `${o.name.split('::').pop()}:${o.shots}shots/-${r1(o.loss)}hp`).join(' ');
  if (!judged.length) return V('N/A', `no foe took >=${c.hitMinShots} shots on the crosshair within ${c.hitRange} m: ` + n);
  return V(hurt.length / judged.length >= c.hitPassRate ? 'PASS' : 'FAIL', n);
}

// 3. kill: a foe whose health reached <= 0 is flagged dead (the flag follows the death animation, 4.3-14.8 s measured) and, once down,
// neither moves nor fires. A foe whose health goes back above 0 (01_Survival recycles the same character) ends its observation there.
// A kill watched at least killMinLag s without the flag is a FAIL; one cut off sooner (window end, recycling) is not judged for the flag.
export function kill(S, c = CFG) {
  const kills = []; const tEnd = S.at(-1).t;
  const idx = new Map();
  S.forEach((s, i) => s.en.forEach(e => { if (!idx.has(e.C)) idx.set(e.C, []); idx.get(e.C).push([i, e]); }));
  for (const [C, seq] of idx) {
    let k = null;
    for (const [i, e] of seq) {
      if (!k && e.hp <= 0) k = { C, name: e.name, t0: S[i].t, flag: null, tEnd, recycled: false, rows: [] };
      if (k) {
        if (e.hp > 0) { k.tEnd = S[i].t; k.recycled = true; kills.push(k); k = null; continue; }
        if (e.dead && k.flag === null) k.flag = S[i].t - k.t0;
        k.rows.push([S[i].t, e]);
      }
    }
    if (k) kills.push(k);
  }
  const pre = kills.filter(k => k.t0 === S[0].t).length;                // already dead when the window began: not a kill made here
  kills.splice(0, kills.length, ...kills.filter(k => k.t0 !== S[0].t));
  let judged = 0, flagged = 0, late = 0, noFlag = 0, deadWithHp = 0, moved = 0, firedAfter = 0, unjudged = 0;
  for (const k of kills) {
    const watch = k.tEnd - k.t0, still = k.rows.filter(([t]) => t >= k.t0 + c.corpseSettle);
    const watched = still.length >= 2 && still.at(-1)[0] - still[0][0] >= 1, flagJudged = k.flag !== null || (!k.recycled && watch >= c.killMinLag);   // a recycled character (01_Survival) is gone before its flag
    if (!flagJudged && !watched) { unjudged++; continue; }
    judged++;
    if (k.flag !== null) { flagged++; if (k.flag > c.killGrace) late++; } else if (flagJudged) noFlag++;
    if (watched) {
      if (dxz(still[0][1].pos, still.at(-1)[1].pos) > c.corpseMove) moved++;
      if (still.some(([, e]) => shotsOf(still[0][1], e) > 0)) firedAfter++;
    }
  }
  for (const s of S) for (const e of s.en) if (e.dead && e.hp > 0 && !kills.some(k => k.C === e.C) && !s.en.some(x => x.C === e.C && x.hp <= 0)) deadWithHp++;
  const n = `hp<=0 ${kills.length} judged ${judged} flagged ${flagged} (lag s ${kills.filter(k => k.flag !== null).map(k => r1(k.flag)).join('/') || '-'}) noFlag ${noFlag} late ${late} deadWithHp ${deadWithHp} corpsesMoving ${moved} corpsesFiring ${firedAfter} recycled ${kills.filter(k => k.recycled).length} unjudged ${unjudged} preexisting ${pre}`;
  if (!judged) return V('N/A', 'no foe died long enough before the window end or its recycling: ' + n);
  return V(!late && !noFlag && !deadWithHp && !moved && !firedAfter ? 'PASS' : 'FAIL', n);
}

// 4a. ai: a foe in range and drawn acts: an armed one fires, an unarmed one closes in, within N s (movement alone does not count for an armed
// foe; knockback after our hits is ignored; NPCs are not foes). 4b. dmg: with god off, foe shots lower the player's health in proportion.
function aiStats(S, c) {
  const st = new Map();
  for (let i = 0; i + 1 < S.length; i++) {
    const a = S[i], n = S[i + 1], dt = n.t - a.t;
    for (const e of a.en) {
      if (e.dead || e.hidden || e.hp <= 0 || !isFoe(e)) continue;
      const g = n.en.find(x => x.C === e.C); if (!g) continue;
      const d = dxz(e.pos, a.p.pos), near = d <= c.aiRange && Math.abs(e.pos[1] - a.p.pos[1]) < 8 && e.vis;
      let o = st.get(e.C);
      if (!o) { if (!near) continue; o = { name: e.name, obs: 0, d0: d, dmin: d, fired: 0, armed: false, t0: a.t, tAct: null, lastHurt: -9, hurt: false }; st.set(e.C, o); }
      if (!o.hurt) o.obs += dt;                             // undisturbed time only: once our fire hurt it, it is a kill test (a scripted foe shot dead before it reacted was judged 'still', 11_Second_Address_Unknown)
      if (armedNow(e) || armedNow(g)) o.armed = true;
      if (g.hp < e.hp) { o.lastHurt = n.t; o.hurt = true; }
      if (a.t - o.lastHurt > c.knock) o.dmin = Math.min(o.dmin, dxz(g.pos, n.p.pos));
      if (g.weapon === e.weapon) o.fired += shotsOf(e, g);
      if (o.tAct === null && (o.fired > 0 || (!o.armed && o.d0 - o.dmin >= c.aiApproach))) o.tAct = n.t - o.t0;
    }
  }
  return st;
}
export function ai(S, c = CFG) {
  const st = aiStats(S, c), tested = [...st.values()].filter(o => o.obs >= c.aiWithin || o.tAct !== null);   // 'did not act within N s' needs N s of undisturbed view (09_Upper_East_Side: a cleaner walking in was shot dead 8 s in, 13 m out, before it fired)
  const acted = tested.filter(o => o.tAct !== null && o.tAct <= c.aiWithin);
  const n = `in range+drawn ${st.size} tested ${tested.length} acted<=${c.aiWithin}s ${acted.length} ` +
    tested.slice(0, 5).map(o => `${o.name.split('::').pop()}:${o.tAct === null ? 'still' : r1(o.tAct) + 's'}/${o.armed ? 'armed' : 'unarmed'}/fired${o.fired}/closed${r1(o.d0 - o.dmin)}`).join(' ');
  return !tested.length ? V('N/A', 'no foe in ' + c.aiRange + ' m and drawn undisturbed for >=' + c.aiWithin + ' s: ' + n) : V(acted.length / tested.length >= c.aiPassRate ? 'PASS' : 'FAIL', n);
}
// a foe firing at an ally (Mona in 21_The_Manor: yaw 0.00 rad off her, 0.2 off Max) is not firing at the player: yaw = atan2(dx, dz)
const aimErr = (e, pos) => Math.abs(wrap(e.yaw - Math.atan2(pos[0] - e.pos[0], pos[2] - e.pos[2])));
const aimsAtNpc = (e, a) => { const mine = aimErr(e, a.p.pos); return a.en.some(x => !isFoe(x) && !x.dead && x.hp > 0 && dxz(x.pos, e.pos) < 45 && aimErr(e, x.pos) < 0.1 && aimErr(e, x.pos) < mine); };
export function dmg(S, c = CFG) {
  let shots = 0, hpLoss = 0, hits = 0, mortal = 0, rescued = false, hpMin = 1e9, cut = S.length;
  for (let i = 0; i + 1 < S.length; i++) {
    const a = S[i], n = S[i + 1];
    if (a.god || a.p.imm?.[1]) { rescued = true; cut = i; break; }   // god cheat, or the game's own immortal flag (player C+0x346, set by C_SetImmortal) on
    mortal += n.t - a.t;
    hpMin = Math.min(hpMin, a.p.hp);
    for (const e of a.en) { const g = n.en.find(x => x.C === e.C); if (g && isFoe(e) && !e.dead && e.hp > 0 && g.weapon === e.weapon && !aimsAtNpc(e, a)) shots += shotsOf(e, g); }
    if (n.p.hp < a.p.hp - 0.01) { hpLoss += a.p.hp - n.p.hp; hits++; }
  }
  const armedInRange = [...aiStats(S.slice(0, cut + 1), c).values()].filter(o => o.armed && o.obs >= c.aiWithin).length;
  const n = `mortal ${r1(mortal)}s armedFoesInRange ${armedInRange} foeShots ${shots} playerHits ${hits} hpLost ${r1(hpLoss)} (${shots ? r2(hpLoss / shots) : '-'} per shot, need ${c.dmgHpPerShot}) hpMin ${r1(hpMin)}${rescued ? ' (god rescue after)' : ''}`;
  if (mortal < c.dmgMinMortal) return V('N/A', `god off for ${r1(mortal)} s < ${c.dmgMinMortal}: ` + n);
  if (armedInRange && !shots) return V('FAIL', 'armed foes in range and drawn, none fired a round: ' + n);
  if (shots < c.dmgMinShots) return V('N/A', `foe shots < ${c.dmgMinShots}: ` + n);
  return V(hpLoss >= c.dmgHpPerShot * shots ? 'PASS' : 'FAIL', n);
}

// 5. sanity: finite numbers; nobody under the level's lowest floor (a few m), none in free fall; no character jumps without a script cause.
export function sanity(S, c = CFG, carry = {}) {
  const bad = [], seg = S.filter((s, i) => i < 20), ok = e => !e.hidden && fin(e.pos[1]) && Math.abs(e.pos[1]) < 1e4 && (e.pos[0] || e.pos[1] || e.pos[2]);
  const floor = Math.min(carry.floor ?? 1e9, ...seg.flatMap(s => [s.p.pos[1], ...s.en.filter(ok).map(e => e.pos[1])]));
  const own = new Map(), prev = new Map(); let nan = 0, fall = 0, jump = 0, maxSp = 0, maxFoeSp = 0, ff = 0;
  const flag = (k, s, m) => { if (bad.length < 6) bad.push(`${k}@${r1(s.t)}s ${m}`); };
  const chars = s => [['player', 'player', s.p], ...s.en.map(e => [e.C, e.name.split('::').pop() + '#' + e.C.toString(16), e])];
  for (let i = 0; i < S.length; i++) {
    const s = S[i];
    for (const [key, nm, ch] of chars(s)) {
      if (!ch.pos.every(fin) || !fin(ch.hp) || Math.abs(ch.hp) > c.hpMax || ch.pos.some(x => Math.abs(x) > 1e5)) { nan++; flag('bad number', s, `${nm} pos ${ch.pos} hp ${ch.hp}`); continue; }
      const live = key === 'player' || (!ch.dead && !ch.hidden && ch.hp > 0);
      if (live && (ch.pos[0] || ch.pos[1] || ch.pos[2])) {
        if (!own.has(key)) own.set(key, ch.pos[1]);
        if (ch.pos[1] < floor - c.fall) { fall++; flag('below floor', s, `${nm} y ${r1(ch.pos[1])} floor ${r1(floor)} start ${r1(own.get(key))}`); }
      }
      const pv = prev.get(key);
      if (i && pv && pv.i === i - 1 && live && pv.live) {
        const a = S[i - 1], dt = s.ra - a.ra;
        if (!a.cp && !s.cp && !a.pend && !s.pend && a.ldb === s.ldb && dt > 0 && (key === 'player' || isFoe(ch)) &&   // an NPC (cop, civilian) is moved by its script
           (pv.pos[0] || pv.pos[1] || pv.pos[2]) && pv.hidden === !!ch.hidden) {
          const dd = d3(pv.pos, ch.pos), sp = dd / dt;
          if (key === 'player') maxSp = Math.max(maxSp, sp); else maxFoeSp = Math.max(maxFoeSp, sp);
          if (sp > c.maxSpeed && dd > c.maxJump) { jump++; flag('jump', s, `${nm} ${r1(dd)} m in ${r2(dt)} s`); }
          if ((pv.pos[1] - ch.pos[1]) / dt > c.freeFall) { pv.fallT = (pv.fallT || 0) + dt; if (pv.fallT >= 0.5 && !pv.ffFlag) { ff++; pv.ffFlag = true; flag('free fall', s, `${nm} y ${r1(ch.pos[1])}`); } } else pv.fallT = 0;
        }
      }
      prev.set(key, { i, pos: ch.pos, live, hidden: !!ch.hidden, fallT: pv?.fallT || 0, ffFlag: pv?.ffFlag });
    }
  }
  const n = `samples ${S.length} nonfinite ${nan} belowFloor ${fall} freeFall ${ff} jumps ${jump} maxSpeed player ${r1(maxSp)} foe ${r1(maxFoeSp)} m/s floor ${r1(floor)} ${bad.join(' | ')}`;
  return { ...V(nan || fall || jump || ff ? 'FAIL' : 'PASS', n), floor };
}

// 6. gate: no line of web/gate.mjs in the page log of this window.
export function gate(lines) {
  const bad = gateLines(lines.join('\n'));
  return V(bad.length ? 'FAIL' : 'PASS', `lines ${lines.length} gate ${bad.length}${bad.length ? ': ' + bad.slice(0, 2).join(' | ').slice(0, 160) : ''}`);
}

export function judge(S, logLines, carry = {}, c = CFG) {
  if (S.length < 5) return { fire: V('N/A', 'trace too short'), hit: V('N/A', ''), kill: V('N/A', ''), ai: V('N/A', ''), dmg: V('N/A', ''), sanity: V('N/A', ''), gate: gate(logLines) };
  return { fire: fire(S, c), hit: hit(S, c), kill: kill(S, c), ai: ai(S, c), dmg: dmg(S, c), sanity: sanity(S, c, carry), gate: gate(logLines) };
}

// CLI: re-judge a saved trace (a file with { samples, log } or an oracle.json with .checkpoints[].samples).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const f of process.argv.slice(2)) {
    const j = JSON.parse(readFileSync(f, 'utf8'));
    for (const cp of j.checkpoints || [j]) { if (cp.na) { console.log(f, cp.ck, 'N/A checkpoint:', cp.na); continue; } const r = judge(cp.samples, cp.log || []); console.log(f, cp.ck, Object.entries(r).map(([k, x]) => `${k}=${x.v}`).join(' ')); for (const [k, x] of Object.entries(r)) console.log('  ', k, x.v, x.n); }
  }
}
