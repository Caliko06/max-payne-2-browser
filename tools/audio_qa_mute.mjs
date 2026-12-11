// Failing-check proof for tools/audio_qa.py: preload for web/play.mjs (NODE_OPTIONS=--import=tools/audio_qa_mute.mjs) that
// serves web/audio.js with its 0.67 output gain at 0, so the page's own output is silent while the game keeps logging cues.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...a) => {
  const b = await launch(...a), nc = b.newContext.bind(b);
  b.newContext = async (...o) => {
    const c = await nc(...o);
    await c.route(u => /\/audio\.js(\?|$)/.test(new URL(u).pathname + new URL(u).search), async route => {
      const r = await route.fetch(), t = await r.text();
      if (!t.includes('out.gain.value = 0.67')) throw new Error('audio_qa_mute: output gain line not found');
      console.log('[mute] audio.js served with output gain 0');
      await route.fulfill({ response: r, body: t.replace('out.gain.value = 0.67', 'out.gain.value = 0') });
    });
    return c;
  };
  return b;
};
