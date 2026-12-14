// Windows real-browser smoke (Node 22+): node test/workspace-preview-browser.mjs [path-to-Chromium]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformWithEsbuild } from 'vite';
// The backend imports TypeScript siblings via their ESM .js specifiers.
const { tsImport } = createRequire(new URL('../../server/package.json', import.meta.url))('tsx/esm/api');
const { WorkspacePreviews } = await tsImport('../../server/src/workspace-preview.ts', import.meta.url);

const browser = process.argv[2] ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const root = await mkdtemp(join(tmpdir(), 'static-preview-browser-'));
const previews = new WorkspacePreviews();
const profile = await mkdtemp(join(tmpdir(), 'static-preview-profile-'));
const transform = await transformWithEsbuild(
  await readFile(new URL('../src/lib/workspace-preview-document.ts', import.meta.url), 'utf8'), 'isolated.ts',
  { loader: 'ts', format: 'esm' },
);
let child, browserSocket;
let cssLoads = 0;
let unexpectedLoads = 0;
let verified = false, harnessLoaded = false;
let preview;
const app = createServer(async (request, response) => {
  if (request.url === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><body><script type="module" src="/harness.js"></script></body>');
  } else if (request.url === '/isolate.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(transform.code);
  } else if (request.url === '/harness.js') {
    harnessLoaded = true;
    response.setHeader('Content-Type', 'text/javascript');
    response.end("import { isolatedPreview } from '/isolate.js'; const input = " + JSON.stringify(preview) +
      ';const src=isolatedPreview(input.html,input.assetBase);' +
      'const frame=document.createElement("iframe"); frame.setAttribute("sandbox",""); frame.srcdoc=src;' +
      'frame.onload=()=>{if(frame.contentDocument===null&&src.includes("Preview title")&&!src.includes("/otherwise")' +
      '&&src.includes("<details open")&&src.includes("<summary>Proof</summary>")&&!src.includes("ontoggle"))' +
      'fetch("/verified",{method:"POST",keepalive:true});};document.body.append(frame);');
  } else if (request.url === '/verified' && request.method === 'POST' && request.headers['sec-fetch-site'] === 'same-origin') {
    // A same-origin receipt works even on Edge builds without --dump-dom output.
    verified = true;
    response.writeHead(204).end();
  } else if (request.url !== '/favicon.ico') {
    unexpectedLoads++;
    response.writeHead(404).end();
  } else response.writeHead(404).end();
});
try {
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Local browser smoke');
  git('config', 'user.email', 'smoke@example.test');
  await writeFile(join(root, 'index.html'), '<h1>Preview title</h1>' +
    '<details open ontoggle="invalid()"><summary>Proof</summary><p>Details</p></details>' +
    '<link rel="stylesheet" href="./page.css"><script src="' + origin + '/otherwise"></script>' +
    '<img src="' + origin + '/otherwise"><meta http-equiv="refresh" content="0;URL=' + origin + '/otherwise">');
  // This request is also blocked by the frame CSP even though the committed CSS itself loads.
  await writeFile(join(root, 'page.css'), '@import url("' + origin + '/otherwise"); h1 { color: #123456; }');
  git('add', '.');
  git('commit', '-qm', 'Static fixture');
  const commit = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/orchestrator/published/run-test/node-test/commit', commit);
  preview = await previews.open(root, 'run-test', 'node-test', commit);
  const assetOrigin = new URL(preview.assetBase).origin;
  // Observe actual Chromium server requests without weakening production isolation.
  const assets = previews.active.get(preview.id).server;
  assets.on('request', (req, res) => {
    if (req.url?.endsWith('/page.css') && res.statusCode === 200) cssLoads++;
  });
  assert.notEqual(origin, assetOrigin);
  child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, origin], {
    windowsHide: true, stdio: 'ignore',
  });
  // The Windows launcher can exit before the browser. Close the browser that
  // owns our disposable profile rather than terminating an unrelated Edge.
  const deadline = Date.now() + 20_000;
  let debug;
  while (!debug && Date.now() < deadline) {
    await delay(100);
    debug = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
  }
  const [port, path] = (debug ?? '').split(/\s+/);
  assert.match(port, /^\d+$/);
  assert.match(path, /^\/devtools\/browser\/[a-z0-9-]+$/i);
  browserSocket = new WebSocket('ws://127.0.0.1:' + port + path);
  await once(browserSocket, 'open', { signal: AbortSignal.timeout(5000) });
  while (!verified && Date.now() < deadline) await delay(100);
  assert.equal(harnessLoaded, true, 'isolated browser loaded preview test');
  assert.equal(cssLoads, 1, 'Chromium fetched the stylesheet from the capability listener');
  assert.equal(verified, true, 'sanitized HTML including native disclosure displayed in an opaque sandbox');
  assert.equal(unexpectedLoads, 0, 'no candidate-supplied cross-origin requests reached the parent');
  console.log('Preview smoke passed: pinned HTML, real CSS load, opaque iframe, no outbound candidate requests.');
} finally {
  if (browserSocket?.readyState === WebSocket.OPEN) {
    const closed = once(browserSocket, 'close', { signal: AbortSignal.timeout(5000) }).catch(() => {});
    browserSocket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await closed;
    await delay(600);
  } else child?.kill();
  previews.close();
  app.closeAllConnections();
  app.close();
  await Promise.all([root, profile].map(path => rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 })));
}
