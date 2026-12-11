// Save/load across a page reload in headless Chrome (Chrome for Testing (`CHROME_PATH`, else Playwright's own)), one persistent profile so OPFS survives
// like it does in the maintainer's browser. Usage: node web/saveload.mjs <url> "<steps>" [tag]
// steps, comma separated: w:<ms> wait, k:<Key>[:<ms held>] press (Playwright key names: F5, Enter, ArrowDown, Escape),
// s:<name> canvas shot -> build/shots/saveload_<tag>_<name>.png, r reload, g:<url> open url, m:<x>:<y> click on the canvas
// (1024x768 game pixels), u:<regex>:<ms> wait until a console line matches (at most ms). Console -> build/logs/saveload_<tag>.log. FRESH=1 starts from an empty profile (no saves).
import { createRequire } from 'node:module';
import { writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, steps = 'w:60000,s:menu', tag = 'run'] = process.argv.slice(2);
const profile = 'build/chrome-saveload';
if (process.env.FRESH) rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true, executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run',
    '--autoplay-policy=no-user-gesture-required', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking'],
  viewport: { width: 1100, height: 980 },
});
const page = ctx.pages()[0] || await ctx.newPage();
const lines = [], t0 = Date.now();
const note = s => { const l = `${((Date.now() - t0) / 1000).toFixed(1)} ${s}`; lines.push(l); if (/\[saves\]|\[step\]|^STOP|save /.test(s)) console.log(l); };
page.on('console', m => note(m.text()));
page.on('pageerror', e => note('pageerror: ' + e.message));
await page.goto(url);
for (const st of steps.split(',').filter(Boolean)) {
  const [op, a, b] = st.split(':');
  note(`[step] ${st}`);
  if (op === 'w') await page.waitForTimeout(+a);
  else if (op === 'k') { await page.locator('#screen').focus(); await page.keyboard.press(a, { delay: +(b || 120) }); }
  else if (op === 's') await page.locator('#screen').screenshot({ path: `build/shots/saveload_${tag}_${a}.png` });
  else if (op === 'r') await page.reload();
  else if (op === 'u') { const re = new RegExp(a), from = lines.length, end = Date.now() + +b;
    while (Date.now() < end && !lines.slice(from).some(l => re.test(l))) await page.waitForTimeout(500);
    note(`[step] u ${lines.slice(from).some(l => re.test(l)) ? 'matched' : 'TIMEOUT'} after ${((Date.now() - end + +b) / 1000).toFixed(1)} s`); }
  else if (op === 'g') await page.goto(st.slice(2));
  else if (op === 'm') {
    const box = await page.locator('#screen').boundingBox();
    await page.mouse.click(box.x + box.width * +a / 1024, box.y + box.height * +b / 768);
  }
}
writeFileSync(`build/logs/saveload_${tag}.log`, lines.join('\n') + '\n');
await ctx.close();
