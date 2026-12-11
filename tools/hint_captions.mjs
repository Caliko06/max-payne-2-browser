// Prints every chapter's stuck-hint caption(s): ff steps in order, then the exit. Output: census/hint_captions.tsv
// node tools/hint_captions.mjs > census/hint_captions.tsv
import fs from 'node:fs'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url'; import path from 'node:path';
const d = path.dirname(fileURLToPath(import.meta.url)), root = path.join(d, '..');
const win = { addEventListener() {} }, el = () => ({ appendChild() {}, classList: { add() {}, remove() {} }, style: {}, setAttribute() {} });
vm.runInNewContext(fs.readFileSync(path.join(root, 'web/hint.js'), 'utf8'), { window: win, document: { createElement: el, head: el(), body: el() }, setInterval() {}, performance: { now: () => 0 } });
const R = JSON.parse(fs.readFileSync(path.join(root, 'tools/ghost/exits.json'), 'utf8'));
console.log('chapter\tstep\ttarget\tcaption');
let bad = 0;
for (const [lv, r] of Object.entries(R)) {
  const steps = [...(r.ff || []).map((f, i) => ({ n: 'ff' + i, t: f.t, exit: false })), { n: 'exit', t: (r.exit || [])[0], exit: true }];
  for (const s of steps) {
    const c = win.MPHint.caption(lv, s.t, s.exit);
    if (/::|t_\d|_|\d{3}/.test(c)) bad++;
    console.log([lv, s.n, s.t, c].join('\t'));
  }
}
if (bad) { console.error('raw tokens in ' + bad + ' captions'); process.exit(1); }
