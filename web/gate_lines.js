// The one regex of lines that fail a run. A classic script (no exports, no build): web/index.html loads it before crash.js,
// and web/gate.mjs imports it for node (play/player/phone/reload/matrix/ship.sh). Both read globalThis.gateStop.
// A STOP (web/index.html, gpu.js: includes "host/gpu.h is ABI n, this file m"), a wasm abort or trap, an uncaught JS error or
// rejection, a page error, a snapshot or save that did not write, a render pipeline the GPU refused. "ignored ..." is another page's error.
globalThis.gateStop = /^(?!ignored )(?:STOP|Uncaught|.*Aborted\(|.*RuntimeError|JS (?:error|rejection): |(?:\[\w+\] )?pageerror: |\[snap\] (?:save|upload) failed|gpu\.js: pipeline refused)/;
