#!/usr/bin/env node
// Headless-Chrome screenshot helper (software WebGL, so it works without a GPU).
//
//   node dev-tools/shot.mjs <url> <out.png> [options]
//
//   --size 1300x800        window size (default 1300x800)
//   --wait <css selector>  also wait until this element exists (e.g. '#rv-panel' for ?mode=routes,
//                          '#nt-panel' for ?mode=network, '#cs-panel' for ?mode=select)
//   --init '<js>'          run before the page loads (e.g. seed localStorage)
//   --eval '<js>'          run after the app is ready (may be async); its result is printed.
//                          Wait a moment afterwards automatically, so clicks have rendered.
//   --timeout 180          seconds to wait for the app (default 180)
//
// The app counts as ready when #info says "drag ..." (set after all data is loaded) or document.title is "ready"
// (models.html). Exit code 1 if the page threw an exception. Prints the exceptions it saw.
//
// Examples (against `npx vite preview --port 4173` after a build):
//   node dev-tools/shot.mjs 'http://localhost:4173/?z=1.35&lon=12&lat=47' /tmp/europe.png
//   node dev-tools/shot.mjs 'http://localhost:4173/?mode=routes&z=2&lon=100&lat=10' /tmp/r.png --wait '#rv-panel' \
//        --eval "[...document.querySelectorAll('#rv-list .row')].find(r=>r.textContent.includes('Singapore – Medan')).click()"
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const [url, out] = args;
if (!url || !out) { console.error('usage: shot.mjs <url> <out.png> [--size WxH] [--wait sel] [--init js] [--eval js] [--timeout s]'); process.exit(2); }
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const [W, H] = opt('size', '1300x800').split('x').map(Number);
const waitSel = opt('wait', ''), init = opt('init', ''), script = opt('eval', ''), timeout = +opt('timeout', 180);

const port = 9300 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-'));
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  `--remote-debugging-port=${port}`, `--window-size=${W},${H}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanup = () => { try { chrome.kill(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };

let list;
for (let i = 0; i < 60; i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (list.length) break; } catch {} await sleep(200); }
if (!list?.length) { console.error('could not reach Chrome'); cleanup(); process.exit(1); }
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(), errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) pend.get(d.id)(d);
  else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
if (init) await send('Page.addScriptToEvaluateOnNewDocument', { source: init });
await send('Page.navigate', { url });

const ready = `(document.title === 'ready' || (document.getElementById('info') && document.getElementById('info').textContent.startsWith('drag')))` +
  (waitSel ? ` && !!document.querySelector(${JSON.stringify(waitSel)})` : '');
let ok = false;
for (let i = 0; i < timeout * 2; i++) { if (await ev(ready)) { ok = true; break; } await sleep(500); }
if (!ok) console.error('timed out waiting for the app (the screenshot may show a half-loaded page)');
await sleep(1500);
if (script) { console.log('eval ->', await ev(script)); await sleep(1500); }
await sleep(1000);
fs.writeFileSync(out, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
console.log(errors.length ? 'page errors:\n' + errors.slice(0, 5).join('\n') : 'no page errors', '->', out);
ws.close(); cleanup();
process.exit(errors.length ? 1 : 0);
