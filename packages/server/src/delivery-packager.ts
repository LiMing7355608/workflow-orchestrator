import { packageVerifiedDesktop, type VerifiedDesktopInputs } from './verified-desktop-packager.js';
import { asciiSlug, readDeliveryIdentity } from './delivery-identity.js';
import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { connect as netConnect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectLaunchLayout, type LauncherMode } from './project-launch.js';
import { killProcessTree } from './process-tree.js';
import { silentLog } from './log.js';

const execFileAsync = promisify(execFile);
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

export type PackageStrategy = 'project-script' | 'electron-wrapper' | 'verified-windows' | 'unsupported';

export interface PackagePlan {
  supported: boolean;
  strategy: PackageStrategy;
  strategyLabel: string;
  mode: LauncherMode;
  detectedScript?: string;
  packageFingerprint?: string;
  reason?: string;
}

export interface PackageResult {
  strategy: Exclude<PackageStrategy, 'unsupported'>;
  outputDir: string;
  artifactPath: string;
  artifactKind: 'app' | 'exe' | 'dir' | 'zip';
  zipPath?: string;
}

export interface PackageDeliveryOptions {
  verified?: VerifiedDesktopInputs;
  deliveryDir: string;
  outputBaseDir: string;
  title: string;
  revision: string;
  signal: AbortSignal;
  onLog: (source: string, line: string) => void;
}

const DESKTOP_SCRIPT_CANDIDATES_MAC = [
  'desktop:make',
  'electron:build:mac',
  'package:mac',
  'electron:build',
  'electron:package',
  'build:electron',
  'package',
  'make',
];

const DESKTOP_SCRIPT_CANDIDATES_WIN = [
  'desktop:make',
  'electron:build:win',
  'package:win',
  'electron:build',
  'electron:package',
  'build:electron',
  'package',
  'make',
];

const DESKTOP_TOOL_DEPS = new Set([
  'electron',
  'electron-builder',
  '@electron/packager',
  '@electron-forge/cli',
  'electron-packager',
  '@tauri-apps/cli',
]);

async function readJsonFile(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 512_000) return undefined;
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export async function inspectPackageStrategy(deliveryDir: string): Promise<PackagePlan> {
  const pkg = await readJsonFile(join(deliveryDir, 'package.json'));
  const layout = await inspectLaunchLayout(deliveryDir);

  if (pkg) {
    const scripts =
      pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)
        ? (pkg.scripts as Record<string, unknown>)
        : {};
    const depNames = new Set<string>([
      ...Object.keys((pkg.dependencies as Record<string, unknown> | undefined) ?? {}),
      ...Object.keys((pkg.devDependencies as Record<string, unknown> | undefined) ?? {}),
    ]);
    const hasDesktopDep = [...depNames].some((name) => DESKTOP_TOOL_DEPS.has(name));
    const candidates = isWin ? DESKTOP_SCRIPT_CANDIDATES_WIN : DESKTOP_SCRIPT_CANDIDATES_MAC;
    const hit = candidates.find((name) => {
      const cmd = scripts[name];
      if (typeof cmd !== 'string' || !cmd.trim()) return false;
      if (name.includes('desktop') || name.includes('electron')) return true;
      return hasDesktopDep;
    });
    if (hit) {
      return {
        supported: true,
        strategy: 'project-script',
        strategyLabel: '项目 npm 桌面打包脚本（npm run ' + hit + '）',
        mode: layout.mode,
        detectedScript: hit,
      };
    }
  }

  if (
    layout.mode === 'static' ||
    layout.mode === 'vite' ||
    layout.mode === 'fullstack' ||
    layout.mode === 'node' ||
    layout.mode === 'fastapi'
  ) {
    return {
      supported: true,
      strategy: 'electron-wrapper',
      strategyLabel: 'npm + Electron 桌面壳一键打包',
      mode: layout.mode,
    };
  }

  return {
    supported: false,
    strategy: 'unsupported',
    strategyLabel: '暂不支持桌面打包',
    mode: layout.mode,
    reason:
      layout.mode === 'python'
        ? '当前交付为命令行 Python 脚本，暂不支持自动打包为网页桌面端。'
        : '当前交付未包含可运行的应用入口（如网页、Vite、FastAPI 或带桌面脚本的 package.json）。',
  };
}

function safeAppName(title: string): string {
  const cleaned = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
    .replace(/[. ]+$/, '');
  return cleaned || 'WorkflowApp';
}

async function resolveNodeAndNpm(): Promise<{ node: string; npmCli: string; binDirs: string[] }> {
  const candidateDirs: string[] = [];
  for (const part of (process.env.PATH ?? '').split(delimiter)) {
    const clean = part.trim().replace(/^"(.*)"$/, '$1');
    if (clean && isAbsolute(clean)) candidateDirs.push(clean);
  }
  if (isMac) {
    const nvmRoot = join(homedir(), '.nvm', 'versions', 'node');
    try {
      const versions = (await readdir(nvmRoot))
        .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const v of versions) candidateDirs.push(join(nvmRoot, v, 'bin'));
    } catch {
      // nvm optional
    }
    candidateDirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  } else if (isWin) {
    for (const root of [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA]) {
      if (root) candidateDirs.push(join(root, 'nodejs'));
    }
  } else {
    candidateDirs.push('/usr/local/bin', '/usr/bin');
  }

  const seen = new Set<string>();
  const uniqueDirs = candidateDirs.filter((d) => {
    const key = isWin ? d.toLowerCase() : d;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  for (const dir of uniqueDirs) {
    const nodeFile = join(dir, isWin ? 'node.exe' : 'node');
    try {
      const realNode = await realpath(nodeFile);
      if (!(await stat(realNode)).isFile()) continue;
      await access(realNode, constants.X_OK);
      const bin = dirname(realNode);
      for (const npmPath of [
        join(bin, 'node_modules/npm/bin/npm-cli.js'),
        resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
        resolve(bin, '../share/nodejs/npm/bin/npm-cli.js'),
      ]) {
        try {
          const realNpm = await realpath(npmPath);
          if ((await stat(realNpm)).isFile()) {
            return { node: realNode, npmCli: realNpm, binDirs: [bin, ...uniqueDirs] };
          }
        } catch {
          // try next
        }
      }
    } catch {
      // try next
    }
  }

  throw new Error('未在本机找到可用的 Node.js 与 npm，请先安装 Node.js 20+ 后重试。');
}

async function runCommandStream(options: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  label: string;
  signal: AbortSignal;
  timeoutMs?: number;
  onLog: (source: string, line: string) => void;
}) {
  const { command, args, cwd, env, label, signal, timeoutMs = 420_000, onLog } = options;
  signal.throwIfAborted();
  const child = spawn(command, args, {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: !isWin,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const pipe = (stream: NodeJS.ReadableStream | null, source: string) => {
    if (!stream) return;
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const lines = (buf + chunk).split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) onLog(source, line);
      }
    });
    stream.on('end', () => {
      if (buf.trim()) onLog(source, buf);
    });
  };
  pipe(child.stdout, label);
  pipe(child.stderr, label + ' · stderr');

  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      void killProcessTree(child.pid, { force: true, log: silentLog });
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => {
    onLog('打包', label + ' 执行超时，正在中止。');
    stop();
  }, timeoutMs).unref();

  try {
    const code = await new Promise<number | null>((resolveExit, rejectExit) => {
      child.once('error', rejectExit);
      child.once('close', resolveExit);
    });
    signal.throwIfAborted();
    if (code !== 0) {
      throw new Error(label + '失败（退出码 ' + String(code ?? 'unknown') + '）。');
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

async function exists(path: string) {
  return Boolean(await lstat(path).catch(() => undefined));
}

async function isProxyReachable(proxyUrl: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    return true;
  }
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  return new Promise<boolean>((resolveReachable) => {
    const socket = netConnect({ host: host === 'localhost' ? '127.0.0.1' : host.replace(/^\[|\]$/g, ''), port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolveReachable(ok);
    };
    socket.setTimeout(700, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function readMacSystemProxy(): Promise<string | undefined> {
  if (!isMac) return undefined;
  try {
    const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2000 });
    const readVal = (key: string) => new RegExp(`^\\s*${key}\\s*:\\s*([^\\r\\n]+)$`, 'm').exec(stdout)?.[1]?.trim();
    if (readVal('HTTPSEnable') === '1') {
      const host = readVal('HTTPSProxy');
      const port = readVal('HTTPSPort');
      if (host && port) return `http://${host}:${port}`;
    }
    if (readVal('HTTPEnable') === '1') {
      const host = readVal('HTTPProxy');
      const port = readVal('HTTPPort');
      if (host && port) return `http://${host}:${port}`;
    }
  } catch {
    // scutil unavailable
  }
  return undefined;
}

export async function resolveNpmNetworkEnv(options: {
  env?: NodeJS.ProcessEnv;
  npmrcText?: string;
  systemProxy?: string;
  probeProxy?: (url: string) => Promise<boolean>;
} = {}): Promise<Record<string, string>> {
  const env = options.env ?? process.env;
  const probe = options.probeProxy ?? isProxyReachable;
  const npmrc =
    options.npmrcText !== undefined
      ? options.npmrcText
      : await readFile(join(homedir(), '.npmrc'), 'utf8').catch(() => '');

  const candidates = [
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    options.systemProxy !== undefined ? options.systemProxy : await readMacSystemProxy(),
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v));

  let activeProxy: string | undefined;
  for (const cand of [...new Set(candidates)]) {
    if (await probe(cand)) {
      activeProxy = cand;
      break;
    }
  }

  const overrides: Record<string, string> = {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.https://github.com/.insteadOf',
    GIT_CONFIG_VALUE_0: 'git@github.com:',
  };

  if (activeProxy) {
    overrides.HTTP_PROXY = activeProxy;
    overrides.HTTPS_PROXY = activeProxy;
    overrides.http_proxy = activeProxy;
    overrides.https_proxy = activeProxy;
    overrides.npm_config_proxy = activeProxy;
    overrides.npm_config_https_proxy = activeProxy;
    return overrides;
  }

  // If user's ~/.npmrc points to an unreachable local loopback proxy, clear it so npm falls back to direct connection.
  const npmrcProxies = [...npmrc.matchAll(/^\s*(?:https?-)?proxy\s*=\s*["']?([^"'\r\n#]+)["']?/gim)]
    .map((m) => m[1]?.trim())
    .filter((v): v is string => Boolean(v));
  for (const configured of npmrcProxies) {
    if (!(await probe(configured))) {
      overrides.npm_config_proxy = '';
      overrides.npm_config_https_proxy = '';
      overrides.HTTP_PROXY = '';
      overrides.HTTPS_PROXY = '';
      overrides.http_proxy = '';
      overrides.https_proxy = '';
      break;
    }
  }

  return overrides;
}

async function findExistingPackagerTools(): Promise<{ packagerDir: string; electronVersion: string } | undefined> {
  const candidates: string[] = [];
  if (process.env.ORCHESTRATOR_PACKAGER_TOOLS_DIR?.trim()) {
    candidates.push(resolve(process.env.ORCHESTRATOR_PACKAGER_TOOLS_DIR.trim()));
  }
  const here = dirname(fileURLToPath(import.meta.url));
  // Monorepo root, desktop workspace, and parent roots (covers both src/ and dist/ execution).
  for (const rel of ['../../..', '../..', '../../../apps/desktop', '../../apps/desktop']) {
    candidates.push(resolve(here, rel));
  }
  candidates.push(process.cwd());
  const dataRoot = process.env.AGENT_DATA_DIR?.trim()
    ? resolve(process.env.AGENT_DATA_DIR.trim())
    : join(homedir(), '.workflow-orchestrator');
  candidates.push(join(dataRoot, 'desktop-packager-tools'));

  for (const dir of [...new Set(candidates)]) {
    const pkgPath = join(dir, 'package.json');
    if (!(await exists(pkgPath))) continue;
    try {
      const req = createRequire(pkgPath);
      // Resolve main entries instead of ./package.json because @electron/packager v20+ restricts exports.
      req.resolve('@electron/packager');
      const electronEntry = req.resolve('electron');
      const electronPkg = join(dirname(electronEntry), 'package.json');
      const info = await readJsonFile(electronPkg);
      const version = typeof info?.version === 'string' ? info.version : '';
      if (version) return { packagerDir: dir, electronVersion: version };
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

async function ensurePackagerTools(
  node: string,
  npmCli: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onLog: (source: string, line: string) => void,
): Promise<{ packagerDir: string; electronVersion: string }> {
  const existing = await findExistingPackagerTools();
  if (existing) {
    onLog('打包', '复用本机 Electron 打包工具（Electron v' + existing.electronVersion + '）。');
    return existing;
  }

  const dataRoot = process.env.AGENT_DATA_DIR?.trim()
    ? resolve(process.env.AGENT_DATA_DIR.trim())
    : join(homedir(), '.workflow-orchestrator');
  const cacheDir = join(dataRoot, 'desktop-packager-tools');
  await mkdir(cacheDir, { recursive: true });
  const cachePkg = join(cacheDir, 'package.json');
  if (!(await exists(cachePkg))) {
    await writeFile(
      cachePkg,
      JSON.stringify(
        {
          name: 'workflow-desktop-packager-tools',
          private: true,
          version: '1.0.0',
          dependencies: {
            '@electron/packager': '^20.3.0',
            electron: '^38.0.0',
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }
  onLog('打包', '首次使用桌面打包，正在通过 npm 安装 Electron 打包工具到本机缓存目录（后续将直接复用）…');
  await runCommandStream({
    command: node,
    args: [npmCli, 'install', '--no-audit', '--no-fund'],
    cwd: cacheDir,
    env: { ...env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' },
    label: 'npm install',
    signal,
    timeoutMs: 480_000,
    onLog,
  });
  const installed = await findExistingPackagerTools();
  if (!installed) {
    throw new Error('未能就绪 Electron 打包工具（@electron/packager 与 electron），请检查网络与 npm 配置。');
  }
  return installed;
}

async function copyTreeClean(source: string, destination: string, ignoreNames: Set<string>) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (ignoreNames.has(entry.name)) continue;
    if (/^workflow-launch(?:-\d+)?$/i.test(entry.name)) continue;
    if (/^START-(?:MAC|WINDOWS)(?:-\d+)?\.(?:command|cmd)$/i.test(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await copyTreeClean(from, to, ignoreNames);
    } else if (entry.isFile()) {
      await cp(from, to);
    }
  }
}

function buildWrapperMainJs(): string {
  return [
    "const { app, BrowserWindow, shell, dialog } = require('electron');",
    "const { createServer, request } = require('node:http');",
    "const { spawn, spawnSync } = require('node:child_process');",
    "const { existsSync, readFileSync, realpathSync, statSync } = require('node:fs');",
    "const { extname, join, resolve, sep } = require('node:path');",
    '',
    'const MIME = {',
    "  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',",
    "  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',",
    "  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',",
    "  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',",
    "  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',",
    "  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',",
    '};',
    '',
    "const payloadDir = existsSync(join(process.resourcesPath, 'app-payload'))",
    "  ? join(process.resourcesPath, 'app-payload')",
    "  : join(__dirname, 'app-payload');",
    "const meta = JSON.parse(readFileSync(join(payloadDir, 'meta.json'), 'utf8'));",
    "let childProc = null;",
    "let httpServer = null;",
    '',
    'const win32 = process.platform === "win32";',
    'const runtimeEnv = { ...process.env };',
    'delete runtimeEnv.ELECTRON_RUN_AS_NODE;',
    'if (!win32) runtimeEnv.PATH = [runtimeEnv.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");',
    'function availablePort() {',
    '  return new Promise((ok, fail) => {',
    '    const probe = createServer();',
    '    probe.once("error", fail);',
    '    probe.listen(0, "127.0.0.1", () => { const port = probe.address().port; probe.close(() => ok(port)); });',
    '  });',
    '}',
    'async function waitForServer(port, stopped = () => false) {',
    '  const deadline = Date.now() + 20000;',
    '  while (!stopped() && Date.now() < deadline && childProc.exitCode === null && !childProc.signalCode) {',
    '    const ready = await new Promise(ok => {',
    '      const socket = require("node:net").connect(port, "127.0.0.1");',
    '      socket.setTimeout(500);',
    '      socket.once("connect", () => { socket.destroy(); ok(true); });',
    '      socket.once("error", () => ok(false));',
    '      socket.once("timeout", () => { socket.destroy(); ok(false); });',
    '    });',
    '    if (ready) return port;',
    '    await new Promise(resolve => setTimeout(resolve, 150));',
    '  }',
    '  throw new Error("后端未能启动，请检查运行依赖与启动命令。");',
    '}',
    'function findPython(backendDir) {',
    "  const win = process.platform === 'win32';",
    '  const local = join(backendDir, win ? ".venv/Scripts/python.exe" : ".venv/bin/python");',
    '  if (existsSync(local)) return local;',
    "  return win ? 'python' : 'python3';",
    '}',
    '',
    'function startFastApi(backendDir, appModule) {',
    '  return new Promise((resolvePort, rejectPort) => {',
    '    const py = findPython(backendDir);',
    '    const code = [',
    "      'import socket, sys, uvicorn',",
    "      's = socket.socket(); s.bind((\"127.0.0.1\", 0))',",
    "      'print(\"PORT:\" + str(s.getsockname()[1]), flush=True)',",
    "      'sys.path.insert(0, \".\")',",
    "      'uvicorn.Server(uvicorn.Config(sys.argv[1], host=\"127.0.0.1\")).run(sockets=[s])',",
    "    ].join('\\n');",
    "    const env = runtimeEnv;",
    "    const child = spawn(py, ['-u', '-c', code, appModule], { cwd: backendDir, env, detached: !win32, windowsHide: true });",
    '    childProc = child;',
    '    child.stderr.resume();',
    "    let settled = false;",
    '    const timer = setTimeout(() => { if (!settled) { settled = true; rejectPort(new Error("后端启动超时")); } }, 20000);',
    "    child.stdout.on('data', (buf) => {",
    '      const m = /PORT:(\\d{2,5})/.exec(buf.toString("utf8"));',
    '      if (m && !settled) { settled = true; clearTimeout(timer); resolvePort(Number(m[1])); }',
    '    });',
    "    child.once('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); rejectPort(err); } });",
    "    child.once('exit', (code) => { if (!settled) { settled = true; clearTimeout(timer); rejectPort(new Error('后端退出: ' + code)); } });",
    '  });',
    '}',
    '',
    'async function startNodeApp(nodeDir, scriptName) {',
    '  if (scriptName && !/^[a-zA-Z0-9_:.-]+$/.test(scriptName)) throw new Error("启动脚本名无效");',
    '  const port = await availablePort();',
    '  return new Promise((resolveUrl, rejectUrl) => {',
    "    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';",
    "    const env = { ...runtimeEnv, PORT: String(port), HOST: '127.0.0.1' };",
    "    const child = spawn(npmCmd, ['run', scriptName || 'start'], { cwd: nodeDir, env, detached: !win32, windowsHide: true, shell: process.platform === 'win32' });",
    '    childProc = child;',
    '    let settled = false;',
    '    const timer = setTimeout(() => { if (!settled) { settled = true; rejectUrl(new Error("服务启动超时")); } }, 25000);',
    '    waitForServer(port, () => settled).then(() => {',
    '      if (!settled) { settled = true; clearTimeout(timer); resolveUrl("http://127.0.0.1:" + port + "/"); }',
    '    }).catch(err => { if (!settled) { settled = true; clearTimeout(timer); rejectUrl(err); } });',
    '    const inspect = (chunk) => {',
    '      const hit = /https?:\\/\\/(?:127\\.0\\.0\\.1|localhost):(\\d{2,5})\\/?/.exec(chunk.toString("utf8"));',
    '      if (hit && !settled && Number(hit[1]) !== port) {',
    '        waitForServer(Number(hit[1]), () => settled).then(actual => {',
    '          if (!settled) { settled = true; clearTimeout(timer); resolveUrl("http://127.0.0.1:" + actual + "/"); }',
    '        }).catch(() => {});',
    '      }',
    '    };',
    "    child.stdout.on('data', inspect);",
    "    child.stderr.on('data', inspect);",
    "    child.once('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); rejectUrl(err); } });",
    "    child.once('exit', (code) => { if (!settled) { settled = true; clearTimeout(timer); rejectUrl(new Error('服务退出: ' + code)); } });",
    '  });',
    '}',
    '',
    'function startGateway(webDir, apiPort) {',
    '  return new Promise((resolveUrl, rejectUrl) => {',
    '    const server = createServer((req, res) => {',
    '      try { const reqUrl = new URL(req.url || "/", "http://127.0.0.1/");',
    '      if (apiPort && (!webDir || reqUrl.pathname.startsWith("/api/") || reqUrl.pathname === "/api")) {',
    '        const targetPath = !webDir && reqUrl.pathname === "/" ? "/docs" : reqUrl.pathname + reqUrl.search;',
    '        const up = request({ host: "127.0.0.1", port: apiPort, method: req.method, path: targetPath, headers: req.headers }, (upRes) => {',
    '          res.writeHead(upRes.statusCode || 502, upRes.headers);',
    '          upRes.pipe(res);',
    '        });',
    '        up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("Backend unavailable"); });',
    '        req.pipe(up);',
    '        return;',
    '      }',
    '      if (!webDir) { res.writeHead(404).end(); return; }',
    '      const cleanPath = decodeURIComponent(reqUrl.pathname).replace(/^\\/+/, "");',
    '      let file = resolve(webDir, cleanPath || "index.html");',
    '      const base = realpathSync(webDir);',
    '    if (file !== resolve(webDir) && !file.startsWith(resolve(webDir) + sep)) { res.writeHead(403).end(); return; }',
    '    if (!existsSync(file) || statSync(file).isDirectory()) file = resolve(webDir, "index.html");',
    '    if (!existsSync(file)) { res.writeHead(404).end(); return; }',
    '    file = realpathSync(file);',
    '    if (!file.startsWith(base + sep) || !statSync(file).isFile()) { res.writeHead(403).end(); return; }',
    '    const ext = extname(file).toLowerCase();',
    '      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });',
    '      res.end(readFileSync(file)); } catch { if (!res.headersSent) res.writeHead(400); res.end(); }',
    '    });',
    '    server.once("error", rejectUrl);',
    '    server.listen(0, "127.0.0.1", () => {',
    '      httpServer = server;',
    '      resolveUrl("http://127.0.0.1:" + server.address().port + "/");',
    '    });',
    '  });',
    '}',
    '',
    'app.whenReady().then(async () => {',
    '  let url = "";',
    '  const webDir = existsSync(join(payloadDir, "web")) ? join(payloadDir, "web") : null;',
    '  const backendDir = existsSync(join(payloadDir, "backend")) ? join(payloadDir, "backend") : null;',
    '  const nodeDir = existsSync(join(payloadDir, "node-app")) ? join(payloadDir, "node-app") : null;',
    '  if (nodeDir) {',
    '    url = await startNodeApp(nodeDir, meta.script);',
    '  } else {',
    '    let apiPort = null;',
    '    if (backendDir && meta.app) {',
    '      apiPort = await waitForServer(await startFastApi(backendDir, meta.app));',
    '    }',
    '    url = await startGateway(webDir, apiPort);',
    '  }',
    '  const win = new BrowserWindow({',
    '    width: 1280, height: 860, title: meta.title || "Workflow App",',
    '    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },',
    '  });',
    '  win.webContents.setWindowOpenHandler(({ url: target }) => {',
    '    if (/^https?:\\/\\//.test(target)) shell.openExternal(target).catch(() => {});',
    '    return { action: "deny" };',
    '  });',
    '  await win.loadURL(url);',
    '}).catch(error => {',
    '  dialog.showErrorBox("应用启动失败", String(error.message || error) + " · 请检查 Python / uvicorn 或 Node / npm 依赖。");',
    '  app.quit();',
    '});',
    '',
    'app.on("window-all-closed", () => { app.quit(); });',
    'app.on("before-quit", () => {',
    '  if (httpServer) { try { httpServer.close(); } catch {} }',
    '  if (childProc?.pid && childProc.exitCode === null && !childProc.signalCode) {',
    '    try {',
    '      if (win32) spawnSync("taskkill.exe", ["/PID", String(childProc.pid), "/T", "/F"], {windowsHide:true,timeout:5000});',
    '      else process.kill(-childProc.pid, "SIGTERM");',
    '    } catch { childProc.kill(); }',
    '  }',
    '});',
    '',
  ].join('\n');
}

function buildPackMjs(options: {
  packagerDir: string;
  electronVersion: string;
  appName: string;
  executableName: string;
}): string {
  return [
    "import { createRequire } from 'node:module';",
    "import { execFileSync } from 'node:child_process';",
    "import { join } from 'node:path';",
    '',
    'const require = createRequire(' + JSON.stringify(join(options.packagerDir, 'package.json')) + ');',
    "const mod = require('@electron/packager');",
    'const packager = mod.packager || mod.default || mod;',
    'let checksums;',
    "try { checksums = require('electron/checksums.json'); } catch {}",
    '',
    'const appPaths = await packager({',
    "  dir: process.cwd(),",
    "  out: join(process.cwd(), 'out'),",
    '  name: ' + JSON.stringify(options.appName) + ',',
    '  executableName: ' + JSON.stringify(options.executableName) + ',',
    '  electronVersion: ' + JSON.stringify(options.electronVersion) + ',',
    '  platform: process.platform,',
    '  arch: process.arch,',
    '  asar: true,',
    '  overwrite: true,',
    "  extraResource: [join(process.cwd(), 'app-payload')],",
    '  ...(checksums ? { download: { checksums } } : {}),',
    "  ...(process.platform === 'darwin' ? {",
    '    osxSign: {',
    "      identity: '-',",
    '      identityValidation: false,',
    '      preAutoEntitlements: false,',
    '      optionsForFile: () => ({ hardenedRuntime: false }),',
    '      continueOnError: false,',
    '    },',
    '  } : {}),',
    "  ignore: [/^\\/app-payload($|\\/)/, /^\\/out($|\\/)/, /^\\/pack\\.mjs$/],",
    '});',
    '',
    'for (const appPath of appPaths) {',
    "  console.log('PACKAGED_PATH:' + appPath);",
    "  if (process.platform === 'darwin') {",
    '    const bundle = join(appPath, ' + JSON.stringify(options.appName + '.app') + ');',
    '    const zip = join(appPath, ' + JSON.stringify(options.appName + '-mac-') + ' + process.arch + ".zip");',
    "    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, zip], { stdio: 'inherit' });",
    "    console.log('PACKAGED_ZIP:' + zip);",
    '  }',
    '}',
    '',
  ].join('\n');
}

async function copyAppPreservingLinks(source: string, dest: string) {
  await mkdir(dirname(dest), { recursive: true });
  if (isMac) {
    await execFileAsync('/usr/bin/ditto', [source, dest], { timeout: 180_000 });
    return;
  }
  await cp(source, dest, { recursive: true, verbatimSymlinks: true });
}

async function locateBuiltArtifact(root: string): Promise<{ path: string; kind: PackageResult['artifactKind'] } | undefined> {
  const dirsToCheck = ['out', 'dist', 'release', 'build'];
  for (const sub of dirsToCheck) {
    const base = join(root, sub);
    if (!(await exists(base))) continue;
    const queue = [base];
    let scanned = 0;
    while (queue.length && scanned < 200) {
      const current = queue.shift()!;
      const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        scanned++;
        const full = join(current, entry.name);
        if (isMac && entry.isDirectory() && entry.name.endsWith('.app')) {
          return { path: full, kind: 'app' };
        }
        if (isWin && entry.isFile() && entry.name.toLowerCase().endsWith('.exe') && !entry.name.toLowerCase().includes('uninstall')) {
          return { path: full, kind: 'exe' };
        }
        if (entry.isFile() && /\.(?:dmg|zip|msi)$/i.test(entry.name)) {
          return { path: full, kind: 'zip' };
        }
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          queue.push(full);
        }
      }
    }
    return { path: base, kind: 'dir' };
  }
  return undefined;
}

export async function packageDeliveryDesktopApp(options: PackageDeliveryOptions): Promise<PackageResult> {
  if (options.verified) return packageVerifiedDesktop(options,options.verified);
  const { deliveryDir, outputBaseDir, title, revision, signal, onLog } = options;
  const plan = await inspectPackageStrategy(deliveryDir);
  if (!plan.supported || plan.strategy === 'unsupported') {
    throw new Error(plan.reason ?? '当前交付不支持一键打包桌面端程序。');
  }

  const { node, npmCli, binDirs } = await resolveNodeAndNpm();
  const networkEnv = await resolveNpmNetworkEnv();
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...networkEnv,
    PATH: [...binDirs, process.env.PATH ?? ''].filter(Boolean).join(delimiter),
    CI: 'true',
    NO_COLOR: '1',
  };

  delete baseEnv.ELECTRON_RUN_AS_NODE;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const shortRev = revision.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'local';
  const outputDir = join(outputBaseDir, 'desktop-' + shortRev + '-' + stamp);
  const scratch = await mkdtemp(join(tmpdir(), 'workflow-desktop-pack-'));
  const ignoreCopy = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.DS_Store']);

  try {
    if (plan.strategy === 'project-script' && plan.detectedScript) {
      const work = join(scratch, 'project');
      onLog('打包', '使用项目自带 npm 桌面打包脚本：npm run ' + plan.detectedScript);
      await copyTreeClean(deliveryDir, work, ignoreCopy);
      const hasLock = await exists(join(work, 'package-lock.json'));
      onLog('打包', '正在安装项目依赖…');
      try {
        await runCommandStream({
          command: node,
          args: [npmCli, hasLock ? 'ci' : 'install', '--no-audit', '--no-fund'],
          cwd: work,
          env: baseEnv,
          label: hasLock ? 'npm ci' : 'npm install',
          signal,
          onLog,
        });
      } catch (err) {
        if (!hasLock) throw err;
        onLog('打包', 'npm ci 未通过，改用 npm install 重试…');
        await runCommandStream({
          command: node,
          args: [npmCli, 'install', '--no-audit', '--no-fund'],
          cwd: work,
          env: baseEnv,
          label: 'npm install',
          signal,
          onLog,
        });
      }
      onLog('打包', '正在执行 npm run ' + plan.detectedScript + ' …');
      await runCommandStream({
        command: node,
        args: [npmCli, 'run', plan.detectedScript],
        cwd: work,
        env: baseEnv,
        label: 'npm run ' + plan.detectedScript,
        signal,
        onLog,
      });
      const artifact = await locateBuiltArtifact(work);
      if (!artifact) {
        throw new Error('项目打包脚本执行完成，但未在 out/dist/release/build 目录发现桌面端产物。');
      }
      await mkdir(outputDir, { recursive: true });
      const destArtifact = join(outputDir, basename(artifact.path));
      await copyAppPreservingLinks(artifact.path, destArtifact);
      onLog('打包', '桌面端程序已输出至交付安装包目录。');
      return {
        strategy: 'project-script',
        outputDir,
        artifactPath: destArtifact,
        artifactKind: artifact.kind,
      };
    }

    // Strategy: electron-wrapper (npm + lightweight Electron desktop shell)
    const layout = await inspectLaunchLayout(deliveryDir);
    const source = await readDeliveryIdentity(deliveryDir);
    const appName = source.name || asciiSlug(title, 'workflow-app');
    const executableName = appName;
    const shellDir = join(scratch, 'shell');
    const payloadDir = join(shellDir, 'app-payload');
    await mkdir(payloadDir, { recursive: true });

    onLog('打包', '采用 npm + Electron 桌面壳打包（项目类型：' + layout.mode + '）。');

    if (layout.mode === 'vite' || layout.mode === 'fullstack') {
      const frontSource = layout.frontendDir && layout.frontendDir !== '.'
        ? join(deliveryDir, layout.frontendDir)
        : deliveryDir;
      const frontBuild = join(scratch, 'front-build');
      await copyTreeClean(frontSource, frontBuild, ignoreCopy);
      const hasLock = await exists(join(frontBuild, 'package-lock.json'));
      onLog('打包', '正在通过 npm 安装前端依赖并构建生产页面…');
      try {
        await runCommandStream({
          command: node,
          args: [npmCli, hasLock ? 'ci' : 'install', '--no-audit', '--no-fund'],
          cwd: frontBuild,
          env: baseEnv,
          label: '前端 npm',
          signal,
          onLog,
        });
      } catch (err) {
        if (!hasLock) throw err;
        onLog('打包', 'npm ci 未通过，改用 npm install 安装前端依赖…');
        await runCommandStream({
          command: node,
          args: [npmCli, 'install', '--no-audit', '--no-fund'],
          cwd: frontBuild,
          env: baseEnv,
          label: '前端 npm install',
          signal,
          onLog,
        });
      }
      const webOut = join(payloadDir, 'web');
      const viteBin = join(frontBuild, 'node_modules', 'vite', 'bin', 'vite.js');
      const buildEnv: NodeJS.ProcessEnv =
        layout.mode === 'fullstack'
          ? { ...baseEnv, VITE_API_BASE_URL: '/api', VITE_API_URL: '/api' }
          : baseEnv;
      await runCommandStream({
        command: node,
        args: [viteBin, 'build', '--outDir', webOut],
        cwd: frontBuild,
        env: buildEnv,
        label: 'vite build',
        signal,
        onLog,
      });
      if (layout.mode === 'fullstack') {
        const backSource = join(deliveryDir, layout.backendDir ?? 'backend');
        await copyTreeClean(backSource, join(payloadDir, 'backend'), ignoreCopy);
      }
    } else if (layout.mode === 'static') {
      const staticSource = layout.frontendDir && layout.frontendDir !== '.'
        ? join(deliveryDir, layout.frontendDir)
        : deliveryDir;
      await copyTreeClean(staticSource, join(payloadDir, 'web'), ignoreCopy);
    } else if (layout.mode === 'fastapi') {
      const backSource = layout.backendDir && layout.backendDir !== '.'
        ? join(deliveryDir, layout.backendDir)
        : deliveryDir;
      await copyTreeClean(backSource, join(payloadDir, 'backend'), ignoreCopy);
    } else if (layout.mode === 'node') {
      const nodeSource = layout.frontendDir && layout.frontendDir !== '.'
        ? join(deliveryDir, layout.frontendDir)
        : deliveryDir;
      const nodePayload = join(payloadDir, 'node-app');
      await copyTreeClean(nodeSource, nodePayload, ignoreCopy);
      const hasLock = await exists(join(nodePayload, 'package-lock.json'));
      onLog('打包', '正在通过 npm 安装 Node 应用运行依赖…');
      await runCommandStream({
        command: node,
        args: [npmCli, hasLock ? 'ci' : 'install', '--no-audit', '--no-fund'],
        cwd: nodePayload,
        env: baseEnv,
        label: 'npm install',
        signal,
        onLog,
      });
    }

    await writeFile(
      join(payloadDir, 'meta.json'),
      JSON.stringify(
        {
          title: safeAppName(title),
          mode: layout.mode,
          app: layout.app || undefined,
          script: layout.script || undefined,
          revision,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    const tools = await ensurePackagerTools(node, npmCli, baseEnv, signal, onLog);
    await writeFile(
      join(shellDir, 'package.json'),
      JSON.stringify(
        {
          name: executableName,
          productName: appName,
          version: source.version || '0.0.0', // Electron requires a version; this is not published as a source release.
          private: true,
          main: 'main.js',
          scripts: {
            package: 'node pack.mjs',
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    await writeFile(join(shellDir, 'main.js'), buildWrapperMainJs(), 'utf8');
    await writeFile(
      join(shellDir, 'pack.mjs'),
      buildPackMjs({
        packagerDir: tools.packagerDir,
        electronVersion: tools.electronVersion,
        appName,
        executableName,
      }),
      'utf8',
    );

    onLog('打包', '正在执行 npm run package 生成当前平台桌面端程序…');
    await runCommandStream({
      command: node,
      args: [npmCli, 'run', 'package'],
      cwd: shellDir,
      env: baseEnv,
      label: 'npm run package',
      signal,
      onLog,
    });

    const packedDirName = `${appName}-${process.platform}-${process.arch}`;
    const packedRoot = join(shellDir, 'out', packedDirName);
    if (!(await exists(packedRoot))) {
      throw new Error('Electron 打包完成，但未找到预期输出目录：' + packedDirName);
    }

    await mkdir(outputDir, { recursive: true });
    if (isMac) {
      const srcBundle = join(packedRoot, appName + '.app');
      const destBundle = join(outputDir, appName + '.app');
      await copyAppPreservingLinks(srcBundle, destBundle);
      const execPath = join(destBundle, 'Contents', 'MacOS', executableName);
      if (!(await exists(execPath))) {
        throw new Error('macOS 应用包缺少可执行入口。');
      }
      let zipPath: string | undefined;
      const srcZip = join(packedRoot, `${appName}-mac-${process.arch}.zip`);
      if (await exists(srcZip)) {
        zipPath = join(outputDir, basename(srcZip));
        await cp(srcZip, zipPath);
      }
      onLog('打包', 'macOS 桌面程序打包完成，可直接双击运行或分享 ZIP。');
      return {
        strategy: 'electron-wrapper',
        outputDir,
        artifactPath: destBundle,
        artifactKind: 'app',
        zipPath,
      };
    }

    const destDir = join(outputDir, packedDirName);
    await copyAppPreservingLinks(packedRoot, destDir);
    const exePath = join(destDir, executableName + (isWin ? '.exe' : ''));
    const artifactPath = (await exists(exePath)) ? exePath : destDir;
    onLog('打包', '桌面端程序打包完成，可直接打开目录运行。');
    return {
      strategy: 'electron-wrapper',
      outputDir,
      artifactPath,
      artifactKind: isWin && artifactPath.endsWith('.exe') ? 'exe' : 'dir',
    };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
