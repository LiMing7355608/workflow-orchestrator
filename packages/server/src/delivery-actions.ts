import { inspectVerifiedDesktop, type VerifiedDesktopInputs } from './verified-desktop-packager.js';
import { publishDesktop, updateLauncher } from './delivery-launcher.js';
import { execFile, spawn } from 'node:child_process';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect as netConnect } from 'node:net';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { deliveryDirectory } from './deliveries.js';
import { inspectLaunchLayout, type LauncherMode } from './project-launch.js';
import { localWorkbench } from './published-files.js';
import { safeLog } from './app-runtime-session.js';
import { killProcessTree } from './process-tree.js';
import { silentLog } from './log.js';
import {
  inspectPackageStrategy,
  packageDeliveryDesktopApp,
  type PackagePlan,
  type PackageResult,
} from './delivery-packager.js';
import type { RunStore } from './store.js';

const execFileAsync = promisify(execFile);
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

export interface DeliveryScriptInfo {
  mac?: string;
  windows?: string;
  currentPlatform: NodeJS.Platform;
  currentScript?: string;
  launcherMode: LauncherMode;
  hasScripts: boolean;
  canPreview: boolean;
  reason?: string;
}

export interface DeliveryTerminalStatus {
  state: 'idle' | 'starting' | 'running' | 'failed' | 'stopped';
  sessionId?: string;
  script?: string;
  url?: string;
  targetUrl?: string;
  error?: string;
  logs: { at: string; source: string; text: string }[];
}

export interface DeliveryPackagerStatus extends PackagePlan {
  state: 'idle' | 'packaging' | 'completed' | 'failed';
  jobId?: string;
  startedAt?: string;
  finishedAt?: string;
  outputDir?: string;
  artifactPath?: string;
  launcherPath?: string;
  artifactKind?: PackageResult['artifactKind'];
  zipPath?: string;
  error?: string;
  logs: { at: string; source: string; text: string }[];
}

export interface DeliveryActionsSnapshot {
  runId: string;
  generation: number;
  parentRunId?: string;
  revision: string;
  commit: string;
  title: string;
  directory: string;
  scripts: DeliveryScriptInfo;
  terminal: DeliveryTerminalStatus;
  packager: DeliveryPackagerStatus;
}

export interface DeliveryActionsDeps {
  openTerminal?: (input: {
    wrapperPath: string;
    deliveryDir: string;
    title: string;
  }) => Promise<void>;
  openFolder?: (path: string) => Promise<void>;
  launchPackaged?: (artifactPath: string) => Promise<void>;
  runPackager?: typeof packageDeliveryDesktopApp;
}

const revisionBody = z.object({ revision: z.string().uuid() }).strict();
const packageBody = revisionBody.extend({packageFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const sessionBody = z.object({ sessionId: z.string().uuid() }).strict();
const folderBody = z.object({
  revision: z.string().uuid(),
  target: z.enum(['delivery', 'package']),
}).strict();
const launchBody = z.object({
  revision: z.string().uuid(),
  jobId: z.string().uuid(),
}).strict();

type Route = { Params: { id: string } };
const BASE_PATH = '/api/runs/:id/delivery-actions';

function requireLocal(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
  if (localWorkbench(request)) return true;
  reply.code(403).send({ message: '只能从本机工作台操作交付运行与打包。' });
  return false;
}

function currentDelivery(store: RunStore, id: string) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ||
    !Object.hasOwn(store.snapshot.runs, id) ||
    store.wasDeleted(id) ||
    store.isUnavailable(id) ||
    store.recoveryIssue(id)
  ) {
    return undefined;
  }
  const run = store.snapshot.runs[id];
  const root = store.projectWorkspace(id);
  if (!run || !root || run.id !== id) return undefined;
  const node = Object.values(run.nodes)
    .filter((n) => n.action === 'merge' && n.finishedAt && n.mergedBranch && !n.failureReason && n.delivery)
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0];
  if (!node?.delivery?.revision) return undefined;
  const commit = node.mergeReceipt?.commit ?? node.delivery.archive?.commit ?? '';
  return {
    run,
    root,
    node,
    delivery: node.delivery,
    revision: node.delivery.revision,
    commit,
    key: JSON.stringify([id, node.id, root, node.delivery.revision, commit, node.delivery.archive?.digest]),
  };
}

function shSingleQuote(value: string) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function appleScriptString(value: string) {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

async function defaultOpenTerminal(input: { wrapperPath: string; deliveryDir: string; title: string }) {
  if (isMac) {
    const command = `/bin/sh ${shSingleQuote(input.wrapperPath)}`;
    await execFileAsync(
      'osascript',
      [
        '-e',
        'tell application "Terminal"',
        '-e',
        'activate',
        '-e',
        `do script ${appleScriptString(command)}`,
        '-e',
        'end tell',
      ],
      { timeout: 10_000 },
    );
    return;
  }
  if (isWin) {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d','/c','run-preview.cmd'], {
      cwd: dirname(input.wrapperPath), detached:true, stdio:'ignore', windowsHide:false, env:applicationEnv(),
    });
    await new Promise<void>((ok,fail)=>{child.once('spawn',ok);child.once('error',fail);});
    child.unref();
    return;
  }
  // Linux fallback
  for (const [bin, args] of [
    ['x-terminal-emulator', ['-e', '/bin/sh', input.wrapperPath]],
    ['gnome-terminal', ['--', '/bin/sh', input.wrapperPath]],
    ['konsole', ['-e', '/bin/sh', input.wrapperPath]],
    ['xterm', ['-e', '/bin/sh', input.wrapperPath]],
  ] as const) {
    try {
      const child = spawn(bin, [...args], { cwd: input.deliveryDir, detached: true, stdio: 'ignore' });
      await new Promise<void>((resolveSpawn, rejectSpawn) => {
        child.once('spawn', () => resolveSpawn());
        child.once('error', rejectSpawn);
      });
      child.unref();
      return;
    } catch {
      // try next terminal
    }
  }
  const child = spawn('/bin/sh', [input.wrapperPath], { cwd: input.deliveryDir, detached: true, stdio: 'ignore' });
  child.unref();
}

async function defaultOpenFolder(targetPath: string) {
  if (isMac) {
    await execFileAsync('open', [targetPath], { timeout: 8_000 });
    return;
  }
  if (isWin) {
    const child = spawn('explorer.exe', [targetPath], { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }
  await execFileAsync('xdg-open', [targetPath], { timeout: 8_000 });
}

function applicationEnv() {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function defaultLaunchPackaged(artifactPath: string) {
  if (isMac) {
    await execFileAsync('open', ['-a', artifactPath], { timeout: 8_000, env:applicationEnv() });
    return;
  }
  if (isWin) {
    const child = spawn(artifactPath, [], {
      cwd: dirname(artifactPath), env:applicationEnv(),
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return;
  }
  const child = spawn(artifactPath, [], {
    cwd: dirname(artifactPath), env:applicationEnv(),
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

export async function inspectDeliveryScripts(directory: string): Promise<DeliveryScriptInfo> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  let mac: string | undefined;
  let windows: string | undefined;
  let manifestMode: LauncherMode | undefined;

  // Prefer manifest-declared script names when available.
  const launchDirs = entries
    .filter((entry) => entry.isDirectory() && /^workflow-launch(?:-\d+)?$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  for (const dir of launchDirs) {
    try {
      const parsed = JSON.parse(await readFile(join(directory, dir, 'manifest.json'), 'utf8')) as {
        mode?: unknown;
        launch?: unknown;
        macLaunch?: unknown;
      };
      if (typeof parsed.macLaunch === 'string' && entries.some((e) => e.isFile() && e.name === parsed.macLaunch)) {
        mac = parsed.macLaunch;
      }
      if (typeof parsed.launch === 'string' && entries.some((e) => e.isFile() && e.name === parsed.launch)) {
        windows = parsed.launch;
      }
      if (
        typeof parsed.mode === 'string' &&
        ['fullstack', 'vite', 'static', 'fastapi', 'node', 'python', 'unsupported'].includes(parsed.mode)
      ) {
        manifestMode = parsed.mode as LauncherMode;
      }
      break;
    } catch {
      // inspect next
    }
  }

  if (!mac) {
    mac = entries
      .filter((e) => e.isFile() && /^START-MAC(?:-\d+)?\.command$/i.test(e.name))
      .map((e) => e.name)
      .sort()[0];
  }
  if (!windows) {
    windows = entries
      .filter((e) => e.isFile() && /^START-WINDOWS(?:-\d+)?\.cmd$/i.test(e.name))
      .map((e) => e.name)
      .sort()[0];
  }

  const detected = await inspectLaunchLayout(directory);
  const launcherMode = manifestMode && manifestMode !== 'unsupported' ? manifestMode : detected.mode;
  const currentScript = isWin ? windows : mac;
  const hasScripts = Boolean(mac || windows);

  let reason: string | undefined;
  if (!currentScript) {
    reason = isWin
      ? '交付目录中未找到 START-WINDOWS.cmd 启动脚本。'
      : '交付目录中未找到 START-MAC.command 启动脚本。';
  } else if (launcherMode === 'unsupported') {
    reason = '当前交付目录仅包含文档或未识别的入口，暂无法启动网页预览；你仍可打开交付目录查看全部文件。';
  } else if (launcherMode === 'python') {
    reason = '当前交付为命令行 Python 程序，可在终端直接运行脚本，但不提供网页内嵌预览。';
  }

  return {
    ...(mac ? { mac } : {}),
    ...(windows ? { windows } : {}),
    currentPlatform: process.platform,
    ...(currentScript ? { currentScript } : {}),
    launcherMode,
    hasScripts,
    canPreview: Boolean(currentScript) && launcherMode !== 'unsupported',
    ...(reason ? { reason } : {}),
  };
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function openTerminalProxy(
  targetPort: number,
  backendPort: number | undefined,
  parentOrigin: string,
  onLog: (source: string, line: string) => void,
) {
  const local = '127.0.0.1';
  let proxyUrl = '';
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = req.url ?? '/';
    const useApi = Boolean(backendPort && /^\/api(?:\/|$|\?)/.test(reqUrl));
    const port = useApi ? backendPort! : targetPort;
    const headers: Record<string, string | string[] | undefined> = { ...req.headers };
    headers.host = `${local}:${port}`;
    delete headers['accept-encoding'];
    const upstream = httpRequest(
      { host: local, port, method: req.method, path: reqUrl, headers, agent: false },
      (upRes) => {
        const outHeaders: Record<string, string | string[] | undefined> = { ...upRes.headers };
        delete outHeaders['x-frame-options'];
        delete outHeaders['content-security-policy'];
        delete outHeaders['content-security-policy-report-only'];
        outHeaders['content-security-policy'] = `frame-ancestors ${parentOrigin}`;
        outHeaders['cache-control'] = 'no-store';
        res.writeHead(upRes.statusCode ?? 502, outHeaders);
        upRes.on('error', () => res.destroy()).pipe(res);
      },
    );
    req.on('error', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    upstream.setTimeout(30_000, () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('终端预览服务尚未就绪或已断开。');
    });
    req.pipe(upstream);
  });

  // Forward WebSocket upgrades (e.g. Vite HMR) so dev preview works interactively.
  server.on('upgrade', (req, socket, head) => {
    const upstream = netConnect(targetPort, local, () => {
      const rawHeaders = Object.entries(req.headers)
        .map(([k, v]) => `${k}: ${k.toLowerCase() === 'host' ? `${local}:${targetPort}` : Array.isArray(v) ? v.join(', ') : (v ?? '')}`)
        .join('\r\n');
      upstream.write(`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}\r\n${rawHeaders}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, local, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  server.on('error', () => onLog('终端代理', '本地预览代理发生连接异常。'));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('无法分配本地预览代理端口。');
  }
  proxyUrl = `http://${local}:${addr.port}/`;
  return {
    url: proxyUrl,
    async close() {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

async function probeHttpReady(port: number, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
    });
    await res.body?.cancel();
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  }
}

interface LauncherStatusPayload {
  state?: 'starting' | 'running' | 'failed' | 'stopped';
  pid?: number;
  childPids?: number[];
  url?: string;
  port?: number;
  backendPort?: number;
  mode?: string;
  error?: string;
}

class TerminalPreviewSession {
  readonly status: DeliveryTerminalStatus;
  private readonly controller = new AbortController();
  private proxy?: Awaited<ReturnType<typeof openTerminalProxy>>;
  private controlDir?: string;
  private pidFile?: string;
  private statusFile?: string;
  private logFile?: string;
  private readOffset = 0;
  private knownPids = new Set<number>();
  private loop?: Promise<void>;
  private stopped = false;

  constructor(readonly key: string, script: string) {
    this.status = {
      state: 'starting',
      sessionId: randomUUID(),
      script,
      logs: [],
    };
  }

  get active() {
    return !this.stopped && (this.status.state === 'starting' || this.status.state === 'running');
  }

  private pushLog(source: string, line: string) {
    const cleaned = safeLog(line);
    if (!cleaned) return;
    this.status.logs.push({ at: new Date().toISOString(), source, text: cleaned });
    if (this.status.logs.length > 200) this.status.logs.shift();
  }

  private async readNewLogs(): Promise<string[]> {
    if (!this.logFile) return [];
    try {
      const content = await readFile(this.logFile, 'utf8');
      if (content.length <= this.readOffset) return [];
      const delta = content.slice(this.readOffset);
      this.readOffset = content.length;
      const lines = delta.split(/\r?\n/).filter((l) => l.trim().length > 0);
      for (const line of lines) {
        this.pushLog('终端', line);
      }
      return lines;
    } catch {
      return [];
    }
  }

  private async readStatusJson(): Promise<LauncherStatusPayload | undefined> {
    if (!this.statusFile) return undefined;
    try {
      const raw = await readFile(this.statusFile, 'utf8');
      return JSON.parse(raw) as LauncherStatusPayload;
    } catch {
      return undefined;
    }
  }

  private async collectPids() {
    if (this.pidFile) {
      try {
        const num = Number((await readFile(this.pidFile, 'utf8')).trim());
        if (Number.isInteger(num) && num > 0) this.knownPids.add(num);
      } catch {
        // not yet written
      }
    }
    const st = await this.readStatusJson();
    if (st?.pid && Number.isInteger(st.pid)) this.knownPids.add(st.pid);
    for (const childPid of st?.childPids ?? []) {
      if (Number.isInteger(childPid) && childPid > 0) this.knownPids.add(childPid);
    }
  }

  async start(options: {
    deliveryDir: string;
    scriptName: string;
    title: string;
    parentOrigin: string;
    openTerminal: NonNullable<DeliveryActionsDeps['openTerminal']>;
  }) {
    const { deliveryDir, scriptName, title, parentOrigin, openTerminal } = options;
    const controlDir = (this.controlDir = await mkdtemp(join(tmpdir(), 'workflow-term-preview-')));
    this.statusFile = join(controlDir, 'status.json');
    this.pidFile = join(controlDir, 'pid.txt');
    this.logFile = join(controlDir, 'output.log');
    await writeFile(this.logFile, '', 'utf8');

    const wrapperPath = join(controlDir, isWin ? 'run-preview.cmd' : 'run-preview.command');
    const exitCodeFile = join(controlDir, 'exit-code.txt');
    if (isWin) {
      const psEsc = (s: string) => s.replace(/'/g, "''");
      const program = [
        "$ErrorActionPreference='Stop'",
        "Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue",
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
        "$OutputEncoding=[Console]::OutputEncoding",
        "Set-Location -LiteralPath '" + psEsc(deliveryDir) + "'",
        "$env:WORKFLOW_LAUNCH_STATUS_FILE='" + psEsc(this.statusFile) + "'",
        "$env:WORKFLOW_LAUNCH_NO_BROWSER='1'; $env:WORKFLOW_LAUNCH_AUTO_INSTALL='1'",
        "$env:WORKFLOW_LAUNCH_DYNAMIC_PORT='1'; $env:WORKFLOW_LAUNCH_NO_PAUSE='1'",
        "[IO.File]::WriteAllText('" + psEsc(this.pidFile) + "',[string]$PID)",
        "$ErrorActionPreference='Continue'",
        "& '.\\" + psEsc(scriptName) + "' 2>&1 | ForEach-Object { [IO.File]::AppendAllText('" +
          psEsc(this.logFile) + "',[string]$_ + [Environment]::NewLine); Write-Host $_ }",
        "[IO.File]::WriteAllText('" + psEsc(exitCodeFile) + "',[string]$LASTEXITCODE)",
        "exit $LASTEXITCODE",
      ].join('\r\n');
      // Detached Windows shells may have no usable stderr. Give PowerShell a real handle
      // and signal early startup exits even when the wrapper never reached its status writer.
      const cmdContent = '@echo off\r\nchcp 65001 >nul\r\npowershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
        Buffer.from(program,'utf16le').toString('base64') + ' 2>startup-error.log\r\nif not exist exit-code.txt >exit-code.txt echo %ERRORLEVEL%\r\nexit /b %ERRORLEVEL%\r\n';
      await writeFile(wrapperPath, cmdContent, 'utf8');
    } else {
      const shContent = [
        '#!/bin/sh',
        `cd -P ${shSingleQuote(deliveryDir)} || exit 1`,
        `export WORKFLOW_LAUNCH_STATUS_FILE=${shSingleQuote(this.statusFile)}`,
        'export WORKFLOW_LAUNCH_NO_BROWSER=1',
        'export WORKFLOW_LAUNCH_AUTO_INSTALL=1',
        'export WORKFLOW_LAUNCH_DYNAMIC_PORT=1',
        'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"',
        'if [ -d "$HOME/.nvm/versions/node" ]; then',
        '  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep -E "^v[0-9]+\\.[0-9]+\\.[0-9]+$" | sort -V | tail -n 1)"',
        '  if [ -n "$NVM_LATEST" ] && [ -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]; then',
        '    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"',
        '  fi',
        'fi',
        `echo "[Workflow Orchestrator] 正在终端执行启动脚本: ./${scriptName}"`,
        'unset ELECTRON_RUN_AS_NODE',
        'pwd',
        'echo "按 Ctrl+C 或在工作台点击停止预览可关闭服务。"',
        'echo "------------------------------------------------------------"',
        `DONE_FILE=${shSingleQuote(join(controlDir, 'exit-code.txt'))}`,
        '(',
        `  echo "$$" > ${shSingleQuote(this.pidFile)}`,
        `  /bin/sh ${shSingleQuote('./' + scriptName)}`,
        '  echo "$?" > "$DONE_FILE"',
        `) 2>&1 | tee -a ${shSingleQuote(this.logFile)}`,
        'RC="$(cat "$DONE_FILE" 2>/dev/null || echo 0)"',
        'echo ""',
        'echo "[Workflow Orchestrator] 启动脚本已结束（退出码 $RC）。"',
        '',
      ].join('\n');
      await writeFile(wrapperPath, shContent, { encoding: 'utf8', mode: 0o755 });
    }

    this.pushLog('工作台', `正在启动本机终端执行 ${scriptName} …`);
    try {
      await openTerminal({ wrapperPath, deliveryDir, title });
      this.pushLog('工作台', '已唤起本机系统终端，正在等待应用服务就绪并接入 Web 预览…');
    } catch (error) {
      this.status.state = 'failed';
      this.status.error = error instanceof Error ? '无法启动本机终端：' + error.message : '无法启动本机终端。';
      this.pushLog('工作台', this.status.error);
      this.stopped = true;
      await rm(controlDir, { recursive: true, force: true }).catch(() => {});
      return;
    }

    this.loop = this.monitor(parentOrigin, join(controlDir, 'exit-code.txt'));
  }

  private async monitor(parentOrigin: string, exitCodeFile: string) {
    const signal = this.controller.signal;
    const urlPattern = /https?:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})\/?/;
    let discoveredPort: number | undefined;
    let discoveredBackendPort: number | undefined;
    const startDeadline = Date.now() + 180_000;
    const expireAt = Date.now() + 7_200_000;

    try {
      while (!signal.aborted && Date.now() < expireAt) {
        const newLines = await this.readNewLogs();
        await this.collectPids();
        const st = await this.readStatusJson();

        for (const line of newLines) {
          const hit = urlPattern.exec(line);
          if (hit) {
            const p = Number(hit[1]);
            if (p >= 1024 && p <= 65535 && !discoveredPort) {
              discoveredPort = p;
            }
          }
        }

        if (st?.port && st.port >= 1024 && st.port <= 65535) {
          discoveredPort = st.port;
        }
        if (st?.backendPort && st.backendPort >= 1024 && st.backendPort <= 65535) {
          discoveredBackendPort = st.backendPort;
        }

        if (st?.state === 'failed') {
          this.status.state = 'failed';
          this.status.error = st.error || '终端启动脚本执行失败，请查看终端输出。';
          this.pushLog('工作台', this.status.error);
          break;
        }
        if (st?.state === 'stopped') {
          if (this.status.state === 'starting' && !this.proxy) {
            this.status.state = 'stopped';
            this.pushLog('工作台', '终端脚本已结束运行。');
          } else {
            this.status.state = 'stopped';
            this.pushLog('工作台', '终端服务已停止。');
          }
          break;
        }

        const exitRaw = await readFile(exitCodeFile, 'utf8').catch(() => '');
        if (exitRaw.trim() !== '') {
          const rc = Number(exitRaw.trim());
          if (rc !== 0) {
            this.status.state = 'failed';
            this.status.error = (rc >>> 0) === 0xc000013a
              ? '预览进程收到中断信号，请保持终端打开并重新启动预览。'
              : `启动脚本退出（退出码 ${rc}），请查看终端输出。`;
            this.pushLog('工作台', this.status.error);
          } else {
            this.status.state = 'stopped';
            this.pushLog('工作台', '启动脚本已正常退出。');
          }
          break;
        }

        if (!this.proxy && discoveredPort) {
          const ready = await probeHttpReady(discoveredPort, signal);
          if (ready && !signal.aborted) {
            this.proxy = await openTerminalProxy(
              discoveredPort,
              discoveredBackendPort,
              parentOrigin,
              (src, msg) => this.pushLog(src, msg),
            );
            this.status.targetUrl = `http://127.0.0.1:${discoveredPort}/`;
            this.status.url = this.proxy.url;
            this.status.state = 'running';
            this.pushLog('工作台', `终端服务已在端口 ${discoveredPort} 就绪，已接入 Web 实时预览。`);
          }
        } else if (this.proxy && discoveredPort) {
          // Verify process or HTTP still alive
          const anyAlive = [...this.knownPids].some(isProcessAlive);
          if (this.knownPids.size > 0 && !anyAlive) {
            const stillListening = await probeHttpReady(discoveredPort, signal);
            if (!stillListening) {
              this.status.state = 'stopped';
              this.pushLog('工作台', '检测到终端服务进程已退出，已关闭预览代理。');
              break;
            }
          }
        } else if (this.status.state === 'starting' && Date.now() > startDeadline) {
          this.status.state = 'failed';
          this.status.error = '等待终端启动脚本暴露本地网页地址超时（180s），请检查终端窗口中的输出。';
          this.pushLog('工作台', this.status.error);
          break;
        }

        await new Promise((r) => setTimeout(r, 500));
      }
    } finally {
      await this.readNewLogs().catch(() => {});
      delete this.status.url;
      if (this.proxy) {
        await this.proxy.close().catch(() => {});
        this.proxy = undefined;
      }
      if (this.status.state === 'starting' || this.status.state === 'running') {
        this.status.state = 'stopped';
      }
      this.stopped = true;
      if (this.controlDir) {
        await rm(this.controlDir, { recursive: true, force: true }).catch(() => {});
        this.controlDir = undefined;
      }
    }
  }

  async stop(reason = '已停止终端运行预览。') {
    if (!this.controller.signal.aborted) {
      this.pushLog('工作台', reason);
      this.controller.abort();
    }
    await this.collectPids().catch(() => {});
    for (const pid of this.knownPids) {
      if (isProcessAlive(pid)) {
        await killProcessTree(pid, { force: true, log: silentLog }).catch(() => {});
      }
    }
    if (this.proxy) {
      await this.proxy.close().catch(() => {});
      this.proxy = undefined;
    }
    await this.loop?.catch(() => {});
    this.status.state = 'stopped';
    delete this.status.url;
    this.stopped = true;
  }
}

class PackageJob {
  readonly status: DeliveryPackagerStatus;
  private readonly controller = new AbortController();
  private task?: Promise<void>;

  constructor(readonly key: string, plan: PackagePlan) {
    this.status = {
      ...plan,
      state: 'packaging',
      jobId: randomUUID(),
      startedAt: new Date().toISOString(),
      logs: [],
    };
  }

  get active() {
    return this.status.state === 'packaging';
  }

  private pushLog(source: string, line: string) {
    const cleaned = safeLog(line);
    if (!cleaned) return;
    this.status.logs.push({ at: new Date().toISOString(), source, text: cleaned });
    if (this.status.logs.length > 240) this.status.logs.shift();
  }

  start(options: {
    deliveryDir: string;
    outputBaseDir: string;
    title: string;
    revision: string;
    runner: typeof packageDeliveryDesktopApp;
    verified?: VerifiedDesktopInputs;
    stillCurrent?: ()=>Promise<boolean>;
  }) {
    this.task = this.run(options);
  }

  private async run(options: {
    deliveryDir: string;
    outputBaseDir: string;
    title: string;
    revision: string;
    runner: typeof packageDeliveryDesktopApp;
    verified?: VerifiedDesktopInputs;
    stillCurrent?: ()=>Promise<boolean>;
  }) {
    try {
      const built = await options.runner({
        deliveryDir: options.deliveryDir,
        verified: options.verified,
        outputBaseDir: options.outputBaseDir,
        title: options.title,
        revision: options.revision,
        signal: this.controller.signal,
        onLog: (source, line) => this.pushLog(source, line),
      });
      this.controller.signal.throwIfAborted();
      if (options.stillCurrent && !await options.stillCurrent()) throw new Error('打包期间交付版本或本机包已变化，未切换固定入口。');
      const result = options.runner === packageDeliveryDesktopApp
        ? await publishDesktop(options.outputBaseDir,built) : built;
      if (isWin && result.artifactKind === 'exe' && !this.controller.signal.aborted) {
        try {
          this.status.launcherPath = await updateLauncher(options.outputBaseDir,result.artifactPath);
          this.pushLog('更新', '固定入口已切换，下次启动使用新版本。');
        } catch (error) {
          this.pushLog('更新', error instanceof Error ? error.message : '无法切换固定入口，仍可直接打开成品。');
        }
      }
      this.status.state = 'completed';
      this.status.outputDir = result.outputDir;
      this.status.artifactPath = result.artifactPath;
      this.status.artifactKind = result.artifactKind;
      this.status.zipPath = result.zipPath;
      this.status.finishedAt = new Date().toISOString();
    } catch (error) {
      this.status.state = 'failed';
      this.status.error = error instanceof Error ? error.message : '桌面端打包失败，请查看日志。';
      this.status.finishedAt = new Date().toISOString();
      this.pushLog('打包', this.status.error);
    }
  }

  async abort() {
    this.controller.abort();
    await this.task?.catch(() => {});
  }
}

export function registerDeliveryActions(
  app: FastifyInstance,
  store: RunStore,
  deps: DeliveryActionsDeps = {},
) {
  const terminals = new Map<string, TerminalPreviewSession>();
  const packJobs = new Map<string, PackageJob>();
  const openTerminal = deps.openTerminal ?? defaultOpenTerminal;
  const openFolder = deps.openFolder ?? defaultOpenFolder;
  const launchPackaged = deps.launchPackaged ?? defaultLaunchPackaged;
  const runPackager = deps.runPackager ?? packageDeliveryDesktopApp;

  const isDeliveryActionActive = (runId: string) =>
    Boolean(terminals.get(runId)?.active || packJobs.get(runId)?.active);

  app.addHook('onClose', async () => {
    await Promise.all([
      ...[...terminals.values()].map((s) => s.stop('工作台已关闭，停止终端预览。')),
      ...[...packJobs.values()].map((j) => j.abort()),
    ]);
    terminals.clear();
    packJobs.clear();
  });

  async function resolveContext(id: string) {
    const sel = currentDelivery(store, id);
    if (!sel) return undefined;
    const directory = await deliveryDirectory(sel.root, id, sel.node.id, sel.delivery, 'integrated');
    const info = await lstat(directory).catch(() => undefined);
    if (!info?.isDirectory() || info.isSymbolicLink()) return undefined;
    return { ...sel, directory };
  }

  type Ctx=NonNullable<Awaited<ReturnType<typeof resolveContext>>>;
  async function resolvePlan(ctx:Ctx):Promise<{plan:PackagePlan;native?:VerifiedDesktopInputs}> {
    const original=await inspectPackageStrategy(ctx.directory);
    // Preserve the legacy contract for directly runnable source (including large archives).
    if(original.supported)return {plan:original};
    const stamp=ctx.delivery.archive;
    if (stamp && ctx.commit===stamp.commit) {
      try {
        const exact=await inspectVerifiedDesktop({root:ctx.root,id:ctx.run.id,revision:ctx.revision,commit:ctx.commit,stamp});
        if(exact)return exact;
      } catch {
        return {plan:{supported:false,strategy:'unsupported',strategyLabel:'交付校验未通过',mode:'unsupported',reason:'归档、复算证据或交付版本未通过校验；不会打包未核验的文件。'}};
      }
    }
    return {plan:original};
  }
  async function buildSnapshot(id: string): Promise<DeliveryActionsSnapshot | undefined> {
    const ctx = await resolveContext(id);
    if (!ctx) return undefined;
    const previous=packJobs.get(id);
    const [scripts, {plan:packagePlan}] = await Promise.all([
      inspectDeliveryScripts(ctx.directory),
      previous?.key===ctx.key && previous.active ? {plan:previous.status} : resolvePlan(ctx),
    ]);

    const existingTerminal = terminals.get(id);
    const terminal: DeliveryTerminalStatus =
      existingTerminal && existingTerminal.key === ctx.key
        ? { ...existingTerminal.status, logs: [...existingTerminal.status.logs] }
        : { state: 'idle', logs: [] };

    const existingJob = packJobs.get(id);
    const packager: DeliveryPackagerStatus =
      existingJob && existingJob.key === ctx.key && existingJob.status.packageFingerprint === packagePlan.packageFingerprint
        ? { ...existingJob.status, logs: [...existingJob.status.logs] }
        : { ...packagePlan, state: 'idle', logs: [] };

    return {
      runId: id,
      generation:ctx.run.iteration?.generation??1,
      ...(ctx.run.iteration?{parentRunId:ctx.run.iteration.parentRunId}:{}),
      revision: ctx.revision,
      commit: ctx.commit,
      title: ctx.run.title || id,
      directory: ctx.directory,
      scripts,
      terminal,
      packager,
    };
  }

  app.get<Route>(BASE_PATH, async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const snapshot = await buildSnapshot(request.params.id);
    if (!snapshot) {
      return reply.code(404).send({ message: '当前运行尚无本地集成交付目录，请先完成集成交付。' });
    }
    return snapshot;
  });

  app.post<Route>(BASE_PATH + '/terminal/start', async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const body = revisionBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '缺少有效的交付版本参数。' });
    const ctx = await resolveContext(request.params.id);
    if (!ctx) return reply.code(404).send({ message: '未找到本地集成交付目录。' });
    if (ctx.revision !== body.data.revision) {
      return reply.code(409).send({ message: '集成交付版本已变化，请刷新后重试。' });
    }
    const scripts = await inspectDeliveryScripts(ctx.directory);
    if (!scripts.currentScript) {
      return reply.code(422).send({ message: scripts.reason ?? '交付目录缺少当前平台的启动脚本。' });
    }
    if (!scripts.canPreview) {
      return reply.code(422).send({ message: scripts.reason ?? '当前交付不包含可运行入口。' });
    }

    const existing = terminals.get(request.params.id);
    if (existing?.active) {
      await existing.stop('重新启动终端预览。');
    }

    const origin = request.headers.origin || 'http://' + request.headers.host;
    const session = new TerminalPreviewSession(ctx.key, scripts.currentScript);
    terminals.set(request.params.id, session);
    await session.start({
      deliveryDir: ctx.directory,
      scriptName: scripts.currentScript,
      title: ctx.run.title || request.params.id,
      parentOrigin: origin,
      openTerminal,
    });
    const snapshot = await buildSnapshot(request.params.id);
    return reply.code(202).send(snapshot);
  });

  app.post<Route>(BASE_PATH + '/terminal/stop', async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const body = sessionBody.safeParse(request.body);
    const session = terminals.get(request.params.id);
    if (!body.success || !session || session.status.sessionId !== body.data.sessionId) {
      return reply.code(409).send({ message: '终端预览会话已结束或已变更，请刷新状态。' });
    }
    await session.stop();
    const snapshot = await buildSnapshot(request.params.id);
    return snapshot ?? { ok: true };
  });

  app.post<Route>(BASE_PATH + '/package', async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const body = packageBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '缺少有效的交付版本参数。' });
    const ctx = await resolveContext(request.params.id);
    if (!ctx) return reply.code(404).send({ message: '未找到本地集成交付目录。' });
    if (ctx.revision !== body.data.revision) {
      return reply.code(409).send({ message: '集成交付版本已变化，请刷新后重试。' });
    }
    const existing = packJobs.get(request.params.id);
    if (existing?.active) {
      return reply.code(409).send({ message: '当前运行正在打包桌面端程序，请等待本次完成。' });
    }
    const {plan,native} = await resolvePlan(ctx);
    if (body.data.packageFingerprint!==plan.packageFingerprint || currentDelivery(store,request.params.id)?.key!==ctx.key) {
      return reply.code(409).send({message:'本机试运行包或发布版本已变化，请刷新核对再打包。'});
    }
    if (!plan.supported) {
      return reply.code(422).send({ message: plan.reason ?? '当前交付不支持一键打包桌面端程序。' });
    }

    // Output desktop packages beside `集成成品/` inside the project's delivery folder so V1 stays untouched.
    const outputBaseDir = resolve(ctx.directory, '..', '..', ctx.delivery.artifact ? 'desktop-packages' : '桌面安装包');
    await mkdir(outputBaseDir, { recursive: true });

    // Validation involves disk I/O; re-check the per-run slot after the last await.
    if(packJobs.get(request.params.id)?.active)return reply.code(409).send({message:'已在打包，请等待本次完成。'});
    const job = new PackageJob(ctx.key, plan);
    packJobs.set(request.params.id, job);
    job.start({
      deliveryDir: ctx.directory,
      outputBaseDir,
      title: ctx.run.title || request.params.id,
      revision: ctx.revision,
      runner: runPackager, verified:native,
      ...(native?{stillCurrent:async()=>{
        const latest=await resolveContext(request.params.id);if(!latest||latest.key!==ctx.key)return false;
        return (await resolvePlan(latest)).plan.packageFingerprint===native.fingerprint;
      }}:{}),
    });
    const snapshot = await buildSnapshot(request.params.id);
    return reply.code(202).send(snapshot);
  });

  app.post<Route>(BASE_PATH + '/open-folder', async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const body = folderBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '参数无效。' });
    const ctx = await resolveContext(request.params.id);
    if (!ctx || ctx.revision !== body.data.revision) {
      return reply.code(409).send({ message: '集成交付版本已变化，请刷新后重试。' });
    }
    let targetDir = ctx.directory;
    if (body.data.target === 'package') {
      const job = packJobs.get(request.params.id);
      if (!job || job.key !== ctx.key || !job.status.outputDir) {
        return reply.code(404).send({ message: '尚未生成桌面端安装包目录。' });
      }
      targetDir = job.status.outputDir;
    }
    const info = await lstat(targetDir).catch(() => undefined);
    if (!info?.isDirectory() || info.isSymbolicLink()) {
      return reply.code(404).send({ message: '目标目录不存在。' });
    }
    await openFolder(targetDir);
    return { ok: true, path: targetDir };
  });

  app.post<Route>(BASE_PATH + '/launch-packaged', async (request, reply) => {
    if (!requireLocal(request, reply)) return;
    const body = launchBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '参数无效。' });
    const ctx = await resolveContext(request.params.id);
    if (!ctx || ctx.revision !== body.data.revision) {
      return reply.code(409).send({ message: '集成交付版本已变化，请刷新后重试。' });
    }
    const job = packJobs.get(request.params.id);
    if (
      !job ||
      job.key !== ctx.key ||
      job.status.jobId !== body.data.jobId ||
      job.status.state !== 'completed' ||
      !job.status.artifactPath
    ) {
      return reply.code(409).send({ message: '未找到已完成的桌面端安装包，请先执行打包。' });
    }
    if(job.status.packageFingerprint && (await resolvePlan(ctx)).plan.packageFingerprint!==job.status.packageFingerprint) {
      return reply.code(409).send({message:'源交付已变化，请刷新核验后重新打包。'});
    }
    const info = await lstat(job.status.artifactPath).catch(() => undefined);
    if (!info || info.isSymbolicLink()) {
      return reply.code(404).send({ message: '桌面端程序文件不存在，可能已被移动。' });
    }
    await launchPackaged(job.status.artifactPath);
    return { ok: true, path: job.status.artifactPath };
  });

  return { isDeliveryActionActive };
}
