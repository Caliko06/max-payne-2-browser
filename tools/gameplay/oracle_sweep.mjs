// Sweep `probe.mjs --plan oracle` over chapters, K browsers at a time (each its own headless headless Chrome, temp profile), then write
// build/qa/oracle.tsv (one row per chapter x checkpoint) and build/qa/oracle.md (FAILs first, then N/A, with the numbers).
// Usage: node tools/gameplay/oracle_sweep.mjs <base url> <K> [--ckpt start,mid] [--win 35] [--outdir build/qa/oracle] [--only] [level ...]
//   --snap starts each chapter from its in-level checkpoint (tools/qa/checkpoints.sh, served from the save dir) instead of a boot.
//   --report-only re-reads <outdir>/*/oracle.json, re-judging every trace with the current thresholds (oracle_checks.mjs).
//   build/qa/oracle_diag.tsv (chapter<TAB>checkpoint<TAB>verdict key<TAB>diagnosis) is merged into the md as the FAIL/N/A diagnosis.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statfsSync } from 'node:fs';
import { judge } from './oracle_checks.mjs';

const args = process.argv.slice(2), flag = (k, d) => { const i = args.indexOf('--' + k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const snap = args.includes('--snap'); if (snap) args.splice(args.indexOf('--snap'), 1);
const reportOnly = args.includes('--report-only'); if (reportOnly) args.splice(args.indexOf('--report-only'), 1);
const ckpt = flag('ckpt', 'start,mid'), win = flag('win', '35'), outdir = flag('outdir', 'build/qa/oracle'), tsvOut = flag('tsv', 'build/qa/oracle.tsv'), mdOut = flag('md', 'build/qa/oracle.md');
const [base, K = '3', ...want] = args;
const STORY = ['03_First_Hospital', '04_Warehouse', '05_First_Vodka', '06_First_Dream', '07_Maxs_Apartment', '07_Maxs_Apartment_B',
  '08_First_Address_Unknown', '09_Upper_East_Side', '10_Police_Station', '11_Second_Address_Unknown', '12_Condemned_Building',
  '12_Condemned_Building_B', '13_Construction_Site', '13_Construction_Site_B', '13_Construction_Site_C', '14_Second_Dream',
  '15_Second_Hospital', '16_Second_Vodka', '17_Crackhouse', '18_Gognittis_Lot', '19_Third_Address_Unknown', '20_Third_Dream',
  '21_The_Manor', '21_The_Manor_B'];
const levels = want.length ? want : STORY;
const KEYS = ['fire', 'hit', 'kill', 'ai', 'dmg', 'sanity', 'gate'];
mkdirSync(outdir, { recursive: true });
const freeGB = () => { const f = statfsSync('.'); return f.bavail * f.bsize / 2 ** 30; };

function job(L) {
  const out = `${outdir}/${L}`; mkdirSync(out, { recursive: true });
  return new Promise(res => {
    const p = spawn('node', ['tools/gameplay/probe.mjs', '--plan', 'oracle', '--url', snap ? `${base}/?snap=load&snapname=${L}&saves=server` : `${base}/?level=${L}`, '--god', '0', '--win', win, '--ckpt', ckpt, '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = setTimeout(() => p.kill('SIGKILL'), 900000);          // bounded: 15 min a level
    p.on('exit', code => { clearTimeout(kill); console.log(`done ${L} exit ${code}`); res(code); });
  });
}
if (!reportOnly) {
  const queue = [...levels], t0 = Date.now();
  await Promise.all(Array.from({ length: +K }, async () => {
    while (queue.length) { if (freeGB() < 4) { console.log('disk low'); break; } await job(queue.shift()); }
  }));
  console.log(`sweep wall ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}

const diag = new Map();
if (existsSync('build/qa/oracle_diag.tsv')) for (const l of readFileSync('build/qa/oracle_diag.tsv', 'utf8').split('\n')) { const [c, k, v, ...d] = l.split('\t'); if (d.length) diag.set(`${c}|${k}|${v}`, d.join(' ')); }
const rows = [];
for (const L of levels) {
  const f = `${outdir}/${L}/oracle.json`;
  if (!existsSync(f)) { for (const ck of ckpt.split(',')) rows.push({ L, ck, na: 'probe produced no oracle.json (page never reached control, crashed or was killed)', v: { gate: { v: 'FAIL', n: 'probe died or hung before writing a verdict: a crash is a FAIL, not an N/A' } } }); continue; }
  const j = JSON.parse(readFileSync(f, 'utf8')); let carry = {};
  for (const c of j.checkpoints) {
    if (c.na) { rows.push({ L, ck: c.ck, na: c.na, step: c.step, v: {} }); continue; }
    const v = judge(c.samples, c.log || [], carry); carry = { floor: v.sanity.floor };
    rows.push({ L, ck: c.ck, step: c.step, ldb: c.ldb, secs: c.secs, foes: c.foes, notes: c.notes.join('; '), shot: c.shot, v, live: c.verdicts });
  }
}
const tsv = ['chapter\tcheckpoint\tstep\tfoes\tnotes\t' + KEYS.map(k => `${k}\t${k}_numbers`).join('\t') + '\tshot'];
for (const r of rows) tsv.push([r.L, r.ck, r.step ?? '', r.foes ?? '', r.na ? 'N/A: ' + r.na : r.notes, ...KEYS.flatMap(k => r.v[k] ? [r.v[k].v, r.v[k].n] : ['N/A', r.na ? 'checkpoint not reached' : '']), r.shot || ''].join('\t'));
writeFileSync(tsvOut, tsv.join('\n') + '\n');

const cnt = {}, before = {}; for (const k of KEYS) { cnt[k] = { PASS: 0, FAIL: 0, 'N/A': 0 }; before[k] = { PASS: 0, FAIL: 0, 'N/A': 0 }; }
for (const r of rows) for (const k of KEYS) { cnt[k][r.v[k]?.v || 'N/A']++; before[k][r.live?.[k]?.v || r.v[k]?.v || 'N/A']++; }   // before = the verdict the probe gave when it ran (older thresholds)
const md = [`# Gameplay oracle, MP2 web build (${rows.length} checkpoints, ${levels.length} chapters)`, '',
  'Verdicts from guest RAM (tools/gameplay/oracle_checks.mjs), player input only inside each window. Thresholds: build/qa/oracle_calib.md.', '',
  '| invariant | PASS | FAIL | N/A | (live verdict when run: PASS / FAIL / N/A) |', '|---|---|---|---|---|', ...KEYS.map(k => `| ${k} | ${cnt[k].PASS} | ${cnt[k].FAIL} | ${cnt[k]['N/A']} | ${before[k].PASS} / ${before[k].FAIL} / ${before[k]['N/A']} |`), ''];
md.push('## FAIL', '');
for (const r of rows) for (const k of KEYS) if (r.v[k]?.v === 'FAIL') md.push(`- **${r.L} ${r.ck} ${k}**: ${r.v[k].n}  `, `  Shot: ${r.shot}  `, `  Diagnosis: ${diag.get(`${r.L}|${r.ck}|${k}`) || diag.get(`*|*|${k}`) || 'TBD'}`);
md.push('', '## Checkpoints not reached', '');
for (const r of rows) if (r.na) md.push(`- ${r.L} ${r.ck}: ${r.na}`);
md.push('', '## N/A (not a PASS)', '');
for (const r of rows) for (const k of KEYS) if (r.v[k]?.v === 'N/A' && !r.na) md.push(`- ${r.L} ${r.ck} ${k}: ${r.v[k].n}`);
md.push('', '## All rows', '', '| chapter | ck | foes | ' + KEYS.join(' | ') + ' |', '|---|---|---|' + KEYS.map(() => '---').join('|') + '|');
for (const r of rows) md.push(`| ${r.L} | ${r.ck} | ${r.foes ?? ''} | ${KEYS.map(k => r.v[k]?.v || 'N/A').join(' | ')} |`);
writeFileSync(mdOut, md.join('\n') + '\n');
console.log(JSON.stringify(cnt));
