// Windows real-browser smoke: node test/workspace-preview-browser.mjs [path-to-Chromium]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformWithEsbuild } from 'vite';
import { WorkspacePreviews } from '../../server/src/workspace-preview.ts';

const browser = process.argv[2] ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const root = await mkdtemp(join(tmpdir(), 'static-preview-browser-'));
const previews = new WorkspacePreviews();
const profile = await mkdtemp(join(tmpdir(), 'static-preview-profile-'));
const transform = await transformWithEsbuild(
  await readFile(new URL('../src/lib/workspace-preview-document.ts', import.meta.url), 'utf8'), 'isolated.ts',
  { loader: 'ts', format: 'esm' },
);
let child;
let cssLoads = 0;
let unexpectedLoads = 0;
let preview;
const app = createServer(async (request, response) => {
  if (request.url === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><body><script type="module" src="/harness.js"></script></body>');
  } else if (request.url === '/isolate.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(transform.code);
  } else if (request.url === '/harness.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end("import { isolatedPreview } from '/isolate.js'; const input = " + JSON.stringify(preview) +
      ';const src=isolatedPreview(input.html,input.assetBase);' +
      'const frame=document.createElement("iframe"); frame.setAttribute("sandbox",""); frame.srcdoc=src;' +
      'frame.onload=()=>{if(frame.contentDocument===null&&src.includes("Preview title")&&!src.includes("/otherwise")) document.body.dataset.verified="yes";};document.body.append(frame);');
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
  child = spawn(browser, ['--headless=new', '--no-first-run', '--disable-background-networking',
    '--dump-dom', '--virtual-time-budget=3000', '--user-data-dir=' + profile, origin], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000,
  });
  let html = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { html += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.match(html, /data-verified="yes"/, 'sanitized HTML displayed in an opaque sandbox');
  assert.equal(cssLoads, 1, 'Chromium fetched the stylesheet from the capability listener');
  assert.equal(unexpectedLoads, 0, 'no candidate-supplied cross-origin requests reached the parent');
  console.log('Preview smoke passed: pinned HTML, real CSS load, opaque iframe, no outbound candidate requests.');
} finally {
  child?.kill();
  previews.close();
  app.closeAllConnections();
  app.close();
  await Promise.all([root, profile].map(path => rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 })));
}
