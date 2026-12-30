import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, createConnection } from 'node:net';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
const statusFile = (process.env.WORKFLOW_LAUNCH_STATUS_FILE || '').trim();
const noBrowser = process.env.WORKFLOW_LAUNCH_NO_BROWSER === '1';
const autoInstall = process.env.WORKFLOW_LAUNCH_AUTO_INSTALL === '1';
const dynamicPort = process.env.WORKFLOW_LAUNCH_DYNAMIC_PORT === '1' || Boolean(statusFile);
const smoke = process.argv.includes('--smoke');
const checkOnly = process.argv.includes('--check');
const mode = manifest.mode || 'unsupported';
let finalWritten = false;

function writeStatus(payload) {
  if (!statusFile) return;
  try {
    mkdirSync(dirname(statusFile), { recursive: true });
    const tmp = statusFile + '.tmp';
    writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    renameSync(tmp, statusFile);
  } catch {}
}

function fail(msg) {
  finalWritten = true;
  writeStatus({ state: 'failed', error: msg, pid: process.pid, mode });
  console.error(msg);
  process.exit(2);
}

function openSystemBrowser(url) {
  if (noBrowser) return;
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch {}
}

function canBind(port) {
  return new Promise((done) => {
    const srv = createNetServer();
    srv.once('error', () => done(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => done(true)));
  });
}

async function pickPort(preferred) {
  if (!smoke && await canBind(preferred)) return preferred;
  if (!smoke && !dynamicPort) fail(`Port ${preferred} is in use. Stop the other service first.`);
  return new Promise((done, rej) => {
    const srv = createNetServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => done(addr.port));
    });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};

writeStatus({ state: 'starting', pid: process.pid, mode });
const targetDir = resolve(root, manifest.frontendDir || '.');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function ensureDeps(requireVite) {
  const viteJs = join(targetDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const hasMods = existsSync(join(targetDir, 'node_modules')) && (!requireVite || existsSync(viteJs));
  if (hasMods) return viteJs;
  if (checkOnly || !autoInstall) fail("Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.");
  writeStatus({ state: 'starting', phase: 'install', pid: process.pid, mode });
  const hasLock = existsSync(join(targetDir, 'package-lock.json'));
  let args = [hasLock ? 'ci' : 'install'];
  console.log('[workflow-launch] Installing dependencies via: npm ' + args.join(' '));
  let res = spawnSync(npmBin, args, { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });
  if (res.status !== 0 && hasLock) {
    console.log('[workflow-launch] npm ci failed, retrying with npm install...');
    res = spawnSync(npmBin, ['install'], { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });
  }
  if (res.status !== 0) fail(`Failed to install dependencies (exit code ${res.status}).`);
  if (requireVite && !existsSync(viteJs)) fail("Vite binary not found after installing dependencies.");
  return viteJs;
}

if (checkOnly) {
  if (mode === 'vite') ensureDeps(true);
  else if (mode === 'node') ensureDeps(false);
  else if (mode !== 'static') fail('Unsupported mode for Node launcher.');
  console.log('Entrypoint prerequisites checked; application has not been executed.');
  process.exit(0);
}

if (mode === 'static') {
  const port = await pickPort(8000);
  const server = createServer((req, res) => {
    try { const reqUrl = new URL(req.url || "/", "http://127.0.0.1/");
    const clean = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    let file = resolve(targetDir, clean || "index.html");
    const base = realpathSync(targetDir);
    if (file !== resolve(targetDir) && !file.startsWith(resolve(targetDir) + sep)) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) file = resolve(targetDir, "index.html");
    if (!existsSync(file)) { res.writeHead(404).end(); return; }
    file = realpathSync(file);
    if (!file.startsWith(base + sep) || !statSync(file).isFile()) { res.writeHead(403).end(); return; }
    const ext = extname(file).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(readFileSync(file)); } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
  });
  await new Promise((done, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', done); });
  const url = `http://127.0.0.1:${port}/`;
  writeStatus({ state: 'running', pid: process.pid, childPids: [], mode, url, port });
  console.log('Open ' + url);
  if (smoke) { console.log("HTTP 200: " + url); server.close(); process.exit(0); }
  openSystemBrowser(url);
  const shutdown = () => { server.close(); if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode }); process.exit(0); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
} else if (mode === 'vite' || mode === 'node') {
  const viteJs = mode === 'vite' ? ensureDeps(true) : '';
  const port = await pickPort(5173);
  const child = mode === 'vite'
    ? spawn(process.execPath, [viteJs, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: targetDir, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(npmBin, ['run', manifest.script || 'dev'], { cwd: targetDir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  let discoveredPort = mode === "vite" ? port : null;
  const urlRe = /https?:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})\/?/;
  const forward = (chunk, out) => {
    const text = chunk.toString("utf8");
    out.write(text);
    const hit = urlRe.exec(text);
    if (hit && !discoveredPort) discoveredPort = Number(hit[1]);
  };
  child.stdout?.on('data', (c) => forward(c, process.stdout));
  child.stderr?.on('data', (c) => forward(c, process.stderr));
  let announced = false;
  const probe = setInterval(() => {
    if (announced || !discoveredPort) return;
    const p = discoveredPort;
    const sock = createConnection(p, "127.0.0.1", () => {
      sock.destroy();
      if (announced) return;
      announced = true;
      clearInterval(probe);
      const url = `http://127.0.0.1:${p}/`;
      writeStatus({ state: 'running', pid: process.pid, childPids: child.pid ? [child.pid] : [], mode, url, port: p });
      console.log('Open ' + url);
      openSystemBrowser(url);
    });
    sock.on('error', () => sock.destroy());
  }, 200);
  const stopChild = () => {
    clearInterval(probe);
    if (child.exitCode === null) { try { child.kill(); } catch {} }
    if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode });
    process.exit(0);
  };
  process.on('SIGINT', stopChild); process.on('SIGTERM', stopChild);
  child.once('exit', (code) => {
    clearInterval(probe);
    if (code && code !== 0) fail(`Process exited with code ${code}`);
    if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode });
    process.exit(code || 0);
  });
} else {
  fail('Unsupported mode for Node launcher.');
}
