// The one list of lines that fail a run (web/play.mjs, web/player.mjs, web/phone.mjs, tools/snap/reload.mjs, tools/matrix.mjs and,
// through the CLI below, tools/ship.sh). A page console line or a log line (any `12.3 ` / `12.3 | ` / `[tag] ` prefix) that matches:
// a STOP (web/index.html, gpu.js: includes "host/gpu.h is ABI n, this file m"), a wasm abort or trap, an uncaught JS error or
// rejection, a page error, a snapshot or save that did not write, a render pipeline the GPU refused (its draws are skipped).
// Ported from Max Payne 1 tools/webgate.mjs gateStop; "ignored ..." is another page's error (web/index.html).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import './gate_lines.js';   // sets globalThis.gateStop: the same file crash.js uses in the browser
export const gateStop = globalThis.gateStop;
// The matching lines of a log written by those tools: its own `[tag]` notes and the time prefix are stripped first.
export const gateLines = text => text.split('\n').map(l => l.replace(/^[\d.]+ (?:\| )?/, '')).filter(l => gateStop.test(l));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {     // node web/gate.mjs <log>...: print the lines, exit 1 on any
  const bad = process.argv.slice(2).flatMap(f => gateLines(readFileSync(f, 'utf8')));
  for (const l of bad.slice(0, 5)) console.log(l.slice(0, 200));
  process.exit(bad.length ? 1 : 0);
}
