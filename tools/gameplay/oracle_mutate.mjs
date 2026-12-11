// Offline mutation proofs of oracle_checks.mjs on a saved trace (no browser): each mutation must flip its verdict to FAIL.
// Usage: node tools/gameplay/oracle_mutate.mjs <oracle.json> [checkpoint index]
import { readFileSync } from 'node:fs';
import { judge } from './oracle_checks.mjs';
const [f, k = '1'] = process.argv.slice(2), base = JSON.parse(readFileSync(f, 'utf8')).checkpoints[+k];
const NPC = /hooker|boozehound|e_dead|civil|npc|nurse|bum|cop|officer|winterson|mona|vlad|vinnie|painkiller/i, live = e => e.hp > 0 && !e.hidden && !NPC.test(e.name);
const clone = () => structuredClone(base.samples);
const run = (name, mut, key) => { const S = clone(); mut(S); const v = judge(S, base.log || [])[key]; console.log(`${v.v === 'FAIL' ? 'FAIL (proof ok)' : 'NOT FAIL (' + v.v + ')'}  ${name} -> ${key}: ${v.n.slice(0, 110)}`); };
console.log('baseline', Object.entries(judge(clone(), base.log || [])).map(([a, x]) => `${a}=${x.v}`).join(' '));
run('foes never fire (clip frozen)', S => { const z = new Map(); for (const s of S) for (const e of s.en) { if (!z.has(e.C)) z.set(e.C, [e.clip0, e.clip1]); [e.clip0, e.clip1] = z.get(e.C); } }, 'ai');
run('foes never fire (clip frozen)', S => { const z = new Map(); for (const s of S) for (const e of s.en) { if (!z.has(e.C)) z.set(e.C, [e.clip0, e.clip1]); [e.clip0, e.clip1] = z.get(e.C); } }, 'dmg');
run('player loses 1 hp once', S => { let hp = S[0].p.hp, d = false; for (const s of S) { if (!d && s.p.hp < hp) { d = true; hp = s.p.hp; } s.p.hp = d ? S[0].p.hp - 1 : S[0].p.hp; } }, 'dmg');
run('dead flag never set', S => { for (const s of S) for (const e of s.en) e.dead = 0; }, 'kill');
run('foe teleports 50 m', S => { const i = Math.floor(S.length / 2), C = S[0].en.find(live)?.C; for (let j = i; j < S.length; j++) { const e = S[j].en.find(x => x.C === C); if (e) e.pos = [e.pos[0] + 50, e.pos[1], e.pos[2]]; } }, 'sanity');
run('foe sinks 12 m below the floor', S => { const C = S[0].en.find(live)?.C; for (let j = Math.floor(S.length / 2); j < S.length; j++) { const e = S[j].en.find(x => x.C === C); if (e) e.pos = [e.pos[0], e.pos[1] - 40, e.pos[2]]; } }, 'sanity');
run('NaN health', S => { S[10].en[0].hp = NaN; }, 'sanity');
run('hp loss 10 s after the shots', S => { for (const s of S) for (const e of s.en) e.hp = 50; }, 'hit');
{ const v = judge(clone(), ['12.0 | pageerror: page crashed'])['gate']; console.log(`${v.v === 'FAIL' ? 'FAIL (proof ok)' : 'NOT FAIL'}  page crash line -> gate: ${v.n}`); }
