// Parallel level matrix: every level is an independent job (its own headless headless Chrome via web/player.mjs, its own profile),
// K at a time, so a 24-level sweep costs ~ceil(24/K) level-times instead of 24. Job kinds:
//   ff    : boot ?level=L, take control, run the fast-forward autopilot (web/ffwd.js MPFF.run, the level's own triggers at x4)
//           to the end of the chapter; PASS = the game loaded the next level by itself.
//   load  : boot ?level=L, take control, 10 s of play (walk, fire, bullet time); PASS = control and no error line.
// Usage: node tools/matrix.mjs <base url> <kind> <K> [level ...]   (no levels = the whole story, census/chain.tsv order)
// Out: build/matrix/<kind>.tsv (level, result, seconds, last ffwd line, errors, shots) and build/matrix/<kind>.html (contact sheet).
import { spawn } from 'node:child_process';
import { gateLines } from '../web/gate.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statfsSync } from 'node:fs';
// Disk guard: each job's Chrome profile (OPFS, caches) is deleted when the job ends, and no job starts under MIN_FREE_GB
// (2026-12-09: 4 parallel profiles left behind filled the Mini's disk and stopped every process, ENOSPC).
const MIN_FREE_GB = 4, freeGB = () => { const f = statfsSync('.'); return f.bavail * f.bsize / 2 ** 30; };

const [base, kind = 'ff', K = '3', ...want] = process.argv.slice(2);
const STORY = ['03_First_Hospital', '04_Warehouse', '05_First_Vodka', '06_First_Dream', '07_Maxs_Apartment', '07_Maxs_Apartment_B',
  '08_First_Address_Unknown', '09_Upper_East_Side', '10_Police_Station', '11_Second_Address_Unknown', '12_Condemned_Building',
  '12_Condemned_Building_B', '13_Construction_Site', '13_Construction_Site_B', '13_Construction_Site_C', '14_Second_Dream',
  '15_Second_Hospital', '16_Second_Vodka', '17_Crackhouse', '18_Gognittis_Lot', '19_Third_Address_Unknown', '20_Third_Dream',
  '21_The_Manor', '21_The_Manor_B'];
const levels = want.length ? want : STORY;
mkdirSync('build/matrix/scripts', { recursive: true });

// mode: job spec L@gamelevel (normal | nightmare = Hard-boiled | hell = Dead on Arrival | timedmode = New York Minute), the
// menu's own line (MP2_Data.ras menu.txt L140-172: maxpayne_gamemode->gm_setgamelevel("<x>")), then the chapter re-inits in it.
const script = (L, G) => kind === 'mode' ? [
  'control 150000', `eval window.rnScript('maxpayne_gamemode->gm_setgamelevel("${G}");'); window.rnLevel('${L}'); 'mode ${G}'`,
  'wait 4000', 'control 150000', 'shot start', 'down KeyW', 'wait 1500', 'up KeyW', 'mouse left 200', 'wait 8000', 'state', 'shot end'].join('\n')
  : kind === 'ff' ? [
  'control 150000', 'shot start',
  `eval window.MPFF.ready.then(() => window.MPFF.run('${L}', 99)).then(() => 'route returned')`,
  // The chapter ends in its graphic novel; the next level loads only past it (control skips it like a player's Esc).
  'control 150000', `eval 'LEVEL=' + (window.MPFF.read()?.level || '?')`, 'shot end'].join('\n') : [
  'control 150000', 'shot start', 'down KeyW', 'wait 1500', 'up KeyW', 'mouse left 200', 'wait 400', 'mouse right 200',
  'wait 3000', 'state', 'shot end'].join('\n');

const seen = new Map();                                            // the same level twice (flake check): its own tag, log and profile
function job(spec) {
  const [L, G = ''] = spec.split('@'), n = seen.get(spec) || 0; seen.set(spec, n + 1);
  const tag = `mx_${kind}${process.env.PHONE ? 'p' : ''}_${L}${G ? '_' + G : ''}${n ? '_r' + n : ''}`, sp = `build/matrix/scripts/${tag}.txt`, t0 = Date.now();
  writeFileSync(sp, script(L, G) + '\n');
  return new Promise(res => {
    const p = spawn('node', ['web/player.mjs', `${base}/?level=${L}`, sp, tag], { stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = setTimeout(() => p.kill('SIGKILL'), 420000);                       // bounded: 7 min a job
    p.on('exit', () => {
      clearTimeout(kill);
      rmSync(`build/chrome-player-${tag}`, { recursive: true, force: true });
      const log = existsSync(`build/logs/player_${tag}.log`) ? readFileSync(`build/logs/player_${tag}.log`, 'utf8') : '';
      const ff = log.split('\n').filter(l => /\[ffwd\]/.test(l));
      const errs = [...gateLines(log), ...log.split('\n').filter(l => /page crashed|control TIMEOUT|unknown step/.test(l) && !(kind === 'ff' && L === STORY.at(-1) && /control TIMEOUT \{"mode":"menu"/.test(l)))];
      const st = (log.match(/\[player\] state (.*)/g) || []).pop() || '';
      let result;
      const at = (log.match(/\[eval\] LEVEL=(\S+)/) || [])[1], nextL = STORY[STORY.indexOf(L) + 1] || 'END';
      if (kind === 'ff') {
        // PASS only when the guest's own level ([MP_GameMode+0x160]+0x54, web/ffwd.js read) is the next story level. A second
        // `level load: done` is not enough: the end novel logs a 0.26 s one without loading anything (matrix run 2026-12-09).
        // The last chapter's end novel returns the game to its main menu (21_The_Manor_B, matrix run 2026-12-09).
        const moved = at === nextL || (nextL === 'END' && /control TIMEOUT \{"mode":"menu"/.test(log));
        result = errs.length ? 'ERROR' : moved ? 'PASS' : ff.some(l => /no reaction|did not take/.test(l)) ? 'STUCK' : 'NO-ROUTE';
      } else if (kind === 'mode') result = errs.length ? 'ERROR' : (log.match(/control ready/g) || []).length >= 2 ? 'PASS' : 'FAIL';
      else result = errs.length ? 'ERROR' : /control ready/.test(log) ? 'PASS' : 'FAIL';
      const shots = (log.match(/build\/shots\/\S+\.png/g) || []);
      res({ L: spec, result, secs: ((Date.now() - t0) / 1000).toFixed(0), last: ((at ? `at ${at} (next ${nextL}) ` : '') + (ff.pop() || st)).slice(0, 200), errs: errs.slice(0, 2).join(' | ').slice(0, 200), shots });
    });
  });
}

const out = [], queue = [...levels], t0 = Date.now(), dev = process.env.PHONE ? '_phone' : '';   // PHONE=1: web/player.mjs phone
await Promise.all(Array.from({ length: +K }, async () => {
  while (queue.length) {
    if (freeGB() < MIN_FREE_GB) { console.log(`DISK ${freeGB().toFixed(1)} GB free < ${MIN_FREE_GB}: no new job`); break; }
    const L = queue.shift(); const r = await job(L); out.push(r); console.log(`${r.result.padEnd(8)} ${r.L} ${r.secs}s ${r.last}`); }
}));
out.sort((a, b) => levels.indexOf(a.L) - levels.indexOf(b.L));
const wall = ((Date.now() - t0) / 1000).toFixed(0), pass = out.filter(r => r.result === 'PASS').length;
writeFileSync(`build/matrix/${kind}${dev}.tsv`, 'level\tresult\tsecs\tlast\terrors\tshots\n' + out.map(r => [r.L, r.result, r.secs, r.last, r.errs, r.shots.join(' ')].join('\t')).join('\n') + '\n');
writeFileSync(`build/matrix/${kind}${dev}.html`, `<!doctype html><meta charset=utf-8><title>matrix ${kind}</title><style>body{background:#111;color:#ddd;font:13px system-ui}
.g{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.c{background:#222;padding:6px}.c img{width:49%}.PASS{color:#6d6}.STUCK,.ERROR,.FAIL,.NO-ROUTE{color:#e66}</style>
<h3>${kind}: ${pass}/${out.length} PASS, wall ${wall} s, K=${K}</h3><div class=g>${out.map(r => `<div class=c><b class=${r.result}>${r.result}</b> ${r.L} (${r.secs} s)<br>${r.shots.slice(0, 1).concat(r.shots.slice(-1)).map(s => `<img src="../../${s}">`).join('')}<br><small>${r.last.replace(/</g, '&lt;')}</small></div>`).join('')}</div>`);
console.log(`MATRIX ${kind}: ${pass}/${out.length} PASS, wall ${wall} s, K=${K} -> build/matrix/${kind}${dev}.tsv, build/matrix/${kind}${dev}.html`);
