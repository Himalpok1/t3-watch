// Renders the explainer to frames, then to MP4 with its soundtrack. Needs playwright-core, Chromium and ffmpeg.
//   node render.mjs                      full render to ../t3-watch-explainer.mp4
//   node render.mjs --frames 8.5,20,33   stills to ./stills/, for checking
// Env: CHROME (browser path), WORKERS (default 6), FPS (default 30), OUT (frame folder).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const url = pathToFileURL(join(here, 'index.html')).href + '?render';
const executablePath = process.env.CHROME;
const browser = await chromium.launch({ executablePath });

async function page() {
  const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  p.on('pageerror', (e) => { console.error('page error:', e.message); process.exit(1); });
  await p.goto(url);
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(['680 40px Inter', '40px JBM'].map((f) => document.fonts.load(f)));
    await Promise.all([...document.images].map((i) => i.decode()));
    if (![...document.images].every((i) => i.naturalWidth > 0)) throw new Error('image failed to load');
  });
  return p;
}

const stillsArg = process.argv.indexOf('--frames');
if (stillsArg > 0) {
  const dir = join(here, 'stills');
  mkdirSync(dir, { recursive: true });
  const p = await page();
  for (const t of process.argv[stillsArg + 1].split(',').map(Number)) {
    await p.evaluate((x) => window.seek(x), t);
    await p.screenshot({ path: join(dir, `${String(t).padStart(6, '0')}.jpg`), type: 'jpeg', quality: 80 });
  }
  await browser.close();
  process.exit(0);
}

const fps = Number(process.env.FPS ?? 30);
const out = process.env.OUT ?? join(here, 'frames');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const first = await page();
const duration = await first.evaluate(() => window.VIDEO.duration);
await first.close();
const total = Math.round(duration * fps);
let next = 0;
const workers = Number(process.env.WORKERS ?? 6);
await Promise.all(Array.from({ length: workers }, async () => {
  const p = await page();
  while (next < total) {
    const i = next++;
    await p.evaluate((x) => window.seek(x), i / fps);
    await p.screenshot({ path: join(out, `${String(i).padStart(6, '0')}.jpg`), type: 'jpeg', quality: 97 });
    if (i % 300 === 0) console.log(`frame ${i}/${total}`);
  }
}));
await browser.close();
// With work/mix.wav from mix.py the film gets its soundtrack. The default AAC coder put a loud
// 4-sample spike in this mix, and the fast coder doesn't, so check the true peak on the export.
// CRF keeps it under GitHub's 10 MB attachment limit.
const mix = join(here, 'work', 'mix.wav');
const audio = existsSync(mix) ? ['-i', mix, '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '160k', '-shortest'] : [];
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(out, '%06d.jpg'), ...audio,
  '-c:v', 'libx264', '-preset', 'slow', '-crf', process.env.CRF ?? '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
  join(here, '..', 't3-watch-explainer.mp4')], { stdio: 'inherit' });
rmSync(out, { recursive: true, force: true });
console.log('done');
