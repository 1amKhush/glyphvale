#!/usr/bin/env node
// Headless checks for glyphvale: starts its own Vite dev server, drives Chrome over the DevTools
// protocol (no extra dependencies), and fails on page errors.
//
//   npm run shot  -- [query] [out.png] [WxH]   screenshot (default shots/shot.png), e.g. npm run shot -- "?play&time=21" night.png
//   npm run bench -- [query] [WxH]             frame cost (ms, GPU-synchronised) and CPU submit time
//   npm run soak  -- [seconds] [query]         random input for N s: fps, worst frame, errors
//
// Chrome: set CHROME=/path/to/chrome if it is not found on PATH.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'vite';

const [mode = 'shot', ...args] = process.argv.slice(2);

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
  for (const n of names) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [n], { encoding: 'utf8' });
    if (r.status === 0) return r.stdout.split('\n')[0].trim();
  }
  const fixed = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const hit = fixed.find((p) => existsSync(p));
  if (hit) return hit;
  throw new Error('Chrome not found: install Chrome or Chromium, or set CHROME=/path/to/chrome');
}

const size = (s, d) => (s ?? d).split('x').map(Number);

async function main() {
  const server = await createServer({ server: { port: 0, open: false }, logLevel: 'error' });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const profile = mkdtempSync(join(tmpdir(), 'glyphvale-chrome-'));
  const [w, h] = mode === 'bench' ? size(args[1], '1920x1080') : mode === 'shot' ? size(args[2], '1280x720') : [1280, 720];
  const chrome = spawn(findChrome(), [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', `--window-size=${w},${h}`,
    '--ignore-gpu-blocklist', '--enable-gpu', '--autoplay-policy=no-user-gesture-required',
    ...(process.platform === 'linux' ? ['--use-angle=gl'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const cleanup = async () => {
    const exited = chrome.exitCode !== null ? Promise.resolve() : new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    await server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
      chrome.on('exit', () => reject(new Error('Chrome exited early:\n' + buf)));
    });
    const port = new URL(wsUrl).port;
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let id = 0;
    const pending = new Map();
    const errors = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    });
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const open = async (query) => {
      await send('Runtime.enable');
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url: base + query.replace(/^\/?/, '') });
      // Ready once the loading text is gone and a few frames have run.
      for (let i = 0; i < 120; i++) {
        await sleep(250);
        if (await evaluate(`!!document.querySelector('canvas') && document.getElementById('hud')?.textContent !== 'loading…'`)) break;
      }
      await sleep(1500);
    };

    if (mode === 'shot') {
      await open(args[0] ?? '?play');
      await sleep(1500);
      const out = args[1] ?? 'shots/shot.png';
      mkdirSync(dirname(resolve(out)), { recursive: true });
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
      console.log(`wrote ${out}`);
    } else if (mode === 'bench') {
      const q = args[0] ?? '?play&time=21&rain=0';
      await open(q + (q.includes('?') ? '&' : '?') + 'bench');
      let r;
      for (let i = 0; i < 120 && !(r = await evaluate('document.body.dataset.benchCpu && JSON.stringify(document.body.dataset)')); i++) await sleep(500);
      const { bench, benchCpu } = JSON.parse(r);
      console.log(`${w}x${h}: ${bench} ms/frame synchronised (budget 16.6), ${benchCpu} ms CPU submit`);
    } else if (mode === 'soak') {
      const secs = Number(args[0] ?? 30);
      await open(args[1] ?? '?play&fresh&pos=-4,24');
      const r = await evaluate(`(async () => {
        const keys = ['KeyW','KeyA','KeyS','KeyD','Space','KeyJ','KeyE','KeyQ','ShiftLeft'];
        let frames = 0, worst = 0, last = performance.now(), run = true;
        const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; frames++; if (run) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        const t0 = performance.now();
        while (performance.now() - t0 < ${secs * 1000}) {
          const code = keys[Math.floor(Math.random() * keys.length)];
          document.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
          await new Promise((r) => setTimeout(r, 150 + Math.random() * 400));
          document.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
        }
        run = false;
        return { fps: +(frames / ${secs}).toFixed(1), worstMs: +worst.toFixed(1) };
      })()`);
      console.log(`soak ${secs}s: ${r.fps} fps, worst frame ${r.worstMs} ms`);
    } else {
      throw new Error(`unknown mode ${mode}: use shot, bench or soak`);
    }
    if (errors.length) {
      console.error(`page errors (${errors.length}):\n` + errors.join('\n'));
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
