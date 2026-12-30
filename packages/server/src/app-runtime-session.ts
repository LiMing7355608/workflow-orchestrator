import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { findPreparedProcess, guardPreparedProcess } from './app-runtime-prepared.js';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { silentLog } from './log.js';
import { killProcessTree } from './process-tree.js';
import { builtAssets, openPreview, preflightPage, staticAssets } from './app-runtime-http.js';
import type { Recipe, RuntimePlan } from './app-runtime-plan.js';
import { runtimeRepairGoal } from './app-runtime-repair.js';

type Phase = Parameters<typeof runtimeRepairGoal>[0]['phase'];
type PublicPlan = RuntimePlan & { runId: string; revision: string; commit: string; generation?:number; parentRunId?:string };
export type RuntimeStatus = PublicPlan & {
  state: 'idle' | 'starting' | 'running' | 'failed' | 'stopping' | 'stopped';
  sessionId?: string;
  logs: { at: string; source: string; text: string }[];
  error?: string;
  url?: string;
};

const windows = process.platform === 'win32';
const stageNames: Record<Phase, string> = {
  prepare: '准备临时目录', install: '安装依赖', backend: '启动后端', frontend: '构建前端', preview: '检查页面',
};

export function safeLog(line: string) {
  const text = stripVTControlCharacters(line).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  if (/authorization|bearer\s|password|secret|token|api[_-]?key|cookie|private key|gh[pousr]_|sk-[a-z\d-]{12}|:\/\/[^\s/]+@|[?&]\w+=/i.test(text))
    return '[含敏感字段，已隐藏]';
  return text.replace(/(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]|(?<![:/\w])\/(?:Users|home|tmp|var|private|opt)\/)[^\r\n"'<>]*/g, '<本地路径>').slice(0, 400);
}

// This is a fresh build directory, NOT an OS sandbox. Only run code from the
// explicitly trusted delivery. No shell, custom npm lifecycle or dotenv import.
function environment(root: string, executable: string): NodeJS.ProcessEnv {
  const system = process.env.SystemRoot;
  const bin = dirname(executable);
  return {
    ...(windows && system ? { SystemRoot: system, WINDIR: system, ComSpec: join(system, 'System32/cmd.exe') } : {}),
    PATH: windows ? [bin, join(bin, 'Library/bin'), ...(system ? [join(system, 'System32'), system] : [])].join(delimiter)
      : [bin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
    HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TMP: root, TEMP: root, TMPDIR: root,
    CI: 'true', NO_COLOR: '1', LANG: 'C.UTF-8', PIP_CONFIG_FILE: windows ? 'NUL' : '/dev/null',
    npm_config_cache: join(root, 'npm-cache'), npm_config_userconfig: join(root, 'empty.npmrc'),
    npm_config_globalconfig: join(root, 'global.npmrc'),
  };
}

// Bind once inside the trusted bootstrap. Uvicorn receives the SAME socket;
// no inspect/free/rebind race and no port or navigation URL parsed from app logs.
const startApi = [
  'import socket, sys, uvicorn',
  'sock = socket.socket()',
  'sock.bind(("127.0.0.1", 0))',
  'print("WORKFLOW_BOUND:" + str(sock.getsockname()[1]), flush=True)',
  'sys.path.insert(0, ".")',
  'config = uvicorn.Config(sys.argv[1], host="127.0.0.1", access_log=False)',
  'uvicorn.Server(config).run(sockets=[sock])',
].join('\n');

async function healthCheck(url: string, signal: AbortSignal, checkApi = false) {
  for (let i = 0; i < 90; i++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]), redirect: 'error',
      });
      const ready = response.status === 200 && (!checkApi || response.headers.get('content-type')?.includes('application/json'));
      await response.body?.cancel();
      if (ready) return;
    } catch { /* Service is still starting. */ }
    await delay(150, undefined, { signal });
  }
  throw new Error();
}

class StartupError extends Error {}

export class RuntimeSession {
  readonly status: RuntimeStatus;
  private phase: Phase = 'prepare';
  private code?: number;
  private readonly controller = new AbortController();
  private readonly signal = this.controller.signal;
  private task?: Promise<void>;
  private child?: ChildProcess;
  private closing?: Promise<void>;
  private terminated = false;

  constructor(plan: PublicPlan, readonly key: string) {
    this.status = { ...plan, state: 'starting', sessionId: randomUUID(), logs: [] };
  }

  get active() { return !this.terminated; }

  repairGoal() {
    const { runId, commit, kind } = this.status;
    return runtimeRepairGoal({ runId, commit, kind, phase: this.phase, code: this.code });
  }

  private log(source: string, line: string) {
    const text = safeLog(line);
    if (!text) return;
    this.status.logs.push({ at: new Date().toISOString(), source, text });
    if (this.status.logs.length > 160) this.status.logs.shift();
  }

  private fail(error: unknown) {
    if (this.signal.aborted) return;
    this.status.error = error instanceof StartupError ? error.message : stageNames[this.phase] + '失败，请检查运行日志和本机环境。';
    this.log('工作台', this.status.error);
    this.controller.abort();
  }

  private stream(stream: NodeJS.ReadableStream, label: string, onBound?: (port: number) => void) {
    let buffered = '', overflow = false;
    stream.setEncoding('utf8');
    stream.on('data', (data: string) => {
      const lines = (buffered + data).split(/[\r\n]/);
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (onBound) {
          const match = /^WORKFLOW_BOUND:(\d{4,5})$/.exec(line);
          const port = Number(match?.[1]);
          if (port >= 1024 && port <= 65535) { onBound(port); onBound = undefined; continue; }
        }
        this.log(label, overflow || line.length > 4096 ? '[超长输出已省略]' : line);
        overflow = false;
      }
      if (buffered.length > 4096) { overflow = true; buffered = ''; }
    });
    stream.on('end', () => { if (buffered && !overflow) this.log(label, buffered); });
  }

  private async terminateChild() {
    const child = this.child;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    // Do not persist or later reap a numeric PID. Only the current ChildProcess
    // handle can cause a group termination, and only while the leader is live.
    await killProcessTree(child.pid, { force: true, log: silentLog });
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }

  private async execute(phase: Phase, root: string, cwd: string, command: string, args: string[], label: string, onBound?: (port: number) => void, localPython=false) {
    this.signal.throwIfAborted();
    this.phase = phase;
    this.log('工作台', label);
    const env = environment(root, command);
    if(localPython) {
      // The package explicitly uses this machine's existing Python and pinned
      // dependencies. Standard Windows user site has no project files or inherited
      // PYTHONPATH. Keep the build root/other application state isolated.
      const appData=process.env.APPDATA;
      if(appData && /^[a-z]:[\\/]/i.test(appData))env.PYTHONUSERBASE=join(appData,'Python');
      env.PYTHONUTF8='1';env.PYTHONIOENCODING='utf-8';env.PYTHONDONTWRITEBYTECODE='1';
    }
    if (phase === 'frontend' && this.status.kind === 'fullstack') {
      env.VITE_API_BASE_URL = '/api';
      env.VITE_API_URL = '/api';
    }
    const child = spawn(command, args, {
      cwd, env, shell: false, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    this.stream(child.stdout, stageNames[phase], onBound);
    this.stream(child.stderr, stageNames[phase] + ' · stderr');
    const timeout = phase === 'backend' ? undefined :
      setTimeout(() => this.fail(new StartupError(stageNames[phase] + '超时，已中止。')), 240_000).unref();
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (this.signal.aborted) return;
      if (code !== 0 || phase === 'backend') {
        this.phase = phase;
        this.code = code ?? undefined;
        throw new StartupError(stageNames[phase] + '进程意外退出' + (code === null ? '。' : '（退出码 ' + code + '）。'));
      }
    } finally {
      clearTimeout(timeout);
      if (this.child === child) this.child = undefined;
    }
  }

  start(recipe: Recipe, files: Map<string, Buffer>, parentOrigin: string, isCurrent: () => boolean) {
    this.task = this.run(recipe, files, parentOrigin, isCurrent);
  }

  private async run(recipe: Recipe, files: Map<string, Buffer>, parentOrigin: string, isCurrent: () => boolean) {
    let scratch: string | undefined, backend: Promise<void> | undefined;
    let preview: Awaited<ReturnType<typeof openPreview>> | undefined;
    let checkBackend: (()=>Promise<boolean>)|undefined, watch: NodeJS.Timeout|undefined;
    const stale = setInterval(() => {
      if (!isCurrent()) void this.stop('交付版本已变更，停止旧预览。');
    }, 2_000).unref();
    const expiry = setTimeout(() => void this.stop('已到两小时，停止本次预览。'), 7_200_000).unref();
    this.signal.addEventListener('abort', () => {
      delete this.status.url;
      this.status.state = 'stopping';
      this.closing = this.terminateChild();
    }, { once: true });
    try {
      const { vite, python, staticDir, native } = recipe;
      let assets = staticDir === undefined ? undefined : staticAssets(files, staticDir);
      let port: number | undefined;
      this.log('工作台', '已核对交付版本与 ZIP 摘要，未读取工作区中的未提交文件。');
      if (native) {
        assets = native.assets;
        const entry=native.launcher??'deployment/trial/launch.py';
        const running = native.isolateOnly?undefined:await findPreparedProcess(native.dir,entry);
        if(native.attachOnly && (!running || running.pid!==native.attachOnly.pid || running.created!==native.attachOnly.created || running.port!==native.attachOnly.port))
          throw new StartupError('原试运行服务已退出或改变，未自动启动任何新进程。');
        if (running) {
          checkBackend = guardPreparedProcess(native.dir,running);
          if (!await checkBackend()) throw new StartupError('本机运行包进程已变化，请刷新核对。');
          port=running.port;
          this.log('工作台','已核对原项目启动进程与监听端口，接入现有本机服务；停止或重启预览不会关闭外部服务。');
        } else {
          if (process.platform !== 'win32' && !(process.platform === 'darwin' && native.showcase))
            throw new StartupError('此带 Windows 启动清单的试运行包当前仅支持 Windows 启动。');
          // Only approved, verified package bytes enter an isolated execution
          // directory. Never launch scripts from the mutable output tree.
          const root=scratch=await realpath(await mkdtemp(join(tmpdir(),'workflow-native-preview-')));
          const project=join(root,'project');
          for(const [name,content] of native.files){
            this.signal.throwIfAborted();
            const dest=join(project,name);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,content,{flag:'wx'});
          }
          // The trusted launcher's script protocol uses a port argument. Reserve
          // one and verify it really belongs to the exact child before proxying.
          const reserve=createServer();
          await new Promise<void>((ok,no)=>{reserve.once('error',no);reserve.listen(0,'127.0.0.1',()=>ok());});
          const address=reserve.address();if(!address||typeof address==='string'){reserve.close();throw Error();}
          port=address.port;await new Promise<void>(ok=>reserve.close(()=>ok()));
          const args=['-B','-P',join(project,entry),'--app-root',project,'--db',join(project,'data/library.db'),
            ...(entry==='showcase_start.py'?[]:['--host','127.0.0.1']),'--port',String(port),'--no-browser'];
          backend=this.execute('backend',root,project,native.python,args,'使用交付的一键启动实现 · 独立本机试运行数据 · 不覆盖用户数据。',undefined,true).catch(error=>this.fail(error));
          for(let i=0;i<(native.showcase?600:100);i++){
            this.signal.throwIfAborted();
            const active=await findPreparedProcess(project,entry);
            if(active?.pid===this.child?.pid&&active?.port===port){checkBackend=guardPreparedProcess(project,active!,undefined,entry);break;}
            await delay(200,undefined,{signal:this.signal});
          }
          if(!checkBackend || !await checkBackend())throw new StartupError('未验证项目启动进程的本机监听地址。');
        }
        await healthCheck('http://127.0.0.1:'+port+'/api/v1/health',this.signal,true);
        if(!await checkBackend())throw new StartupError('本机项目运行身份已变化。');
        watch=setInterval(()=>{void checkBackend!().then(ok=>{if(!ok)this.fail(new StartupError('已连接的本机项目服务停止或身份变化，请重新启动预览。'));});},2500).unref();
      } else if (vite || python) {
        const root = scratch = await mkdtemp(join(tmpdir(), 'workflow-preview-'));
        const project = join(root, 'project');
        for (const [name, content] of files) {
          this.signal.throwIfAborted();
          const dest = join(project, name);
          await mkdir(dirname(dest), { recursive: true });
          await writeFile(dest, content, { flag: 'wx' });
        }
        if (vite) {
          const dir = join(project, vite.dir);
          const install = 'ci';
          await this.execute('install', root, dir, vite.node, [
            vite.npm, install, '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev',
            '--registry=https://registry.npmjs.org/', '--fetch-retries=1',
          ], 'npm ' + install + ' · 已禁用生命周期脚本');
          const dist = join(root, 'site');
          await this.execute('frontend', root, dir, vite.node, [
            join(dir, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist,
          ], '正在生成 Vite 生产构建…');
          this.signal.throwIfAborted();
          assets = await builtAssets(dist);
        }
        if (python) {
          const dir = join(project, python.dir), venv = join(root, 'venv');
          const interpreter = join(venv, windows ? 'Scripts/python.exe' : 'bin/python');
          await this.execute('install', root, root, python.python, ['-I', '-m', 'venv', venv], '正在准备独立 Python 环境…');
          await this.execute('install', root, root, interpreter, [
            '-I', '-m', 'pip', '--isolated', 'install', '--no-input', '--disable-pip-version-check', '--no-cache-dir',
            '--index-url', 'https://pypi.org/simple', '--only-binary=:all:', ...python.dependencies,
          ], '正在安装 FastAPI 和项目声明的预编译包…');
          // Abort during pip closes the child first. A listener registered after
          // cancellation would never fire and would hold stop() for 30 seconds.
          this.signal.throwIfAborted();
          port = await new Promise<number>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new StartupError('等待后端端口超时。')), 30_000).unref();
            this.signal.addEventListener('abort', () => { clearTimeout(timeout); reject(new Error()); }, { once: true });
            backend = this.execute('backend', root, dir, interpreter, [
              '-I', '-u', '-c', startApi, python.module,
            ], '正在启动本地 API…', value => { clearTimeout(timeout); resolve(value); }).catch(error => this.fail(error));
          });
          await healthCheck('http://127.0.0.1:' + port + '/openapi.json', this.signal, true);
          this.log('工作台', '后端 OpenAPI 已就绪。');
        }
      }
      this.signal.throwIfAborted();
      this.phase = 'preview';
      const issue = assets && preflightPage(assets);
      if (issue) throw new StartupError(issue);
      preview = await openPreview(assets, port, parentOrigin, line => this.log('预览', line),checkBackend,Boolean(native?.isolateOnly));
      await healthCheck(preview.url, this.signal);
      this.signal.throwIfAborted();
      if (!isCurrent()) throw new StartupError('交付版本已变化，请重新选择。');
      this.status.url = preview.url;
      this.status.state = 'running';
      this.log('工作台', '预览服务已就绪。请在页面中实际操作，启动成功不代表业务验收通过。');
      await new Promise<void>(resolve => this.signal.addEventListener('abort', () => resolve(), { once: true }));
    } catch (error) { this.fail(error); }
    finally {
      clearInterval(stale);
      clearInterval(watch);
      clearTimeout(expiry);
      await Promise.allSettled([this.closing, backend, preview?.close()]);
      if (scratch) {
        await rm(scratch, { force: true, recursive: true, maxRetries: 4, retryDelay: 100 }).catch(() =>
          this.log('工作台', '临时运行目录仍被占用，未能完全清理。'));
      }
      this.status.state = this.status.error ? 'failed' : 'stopped';
      this.terminated = true;
    }
  }

  async stop(reason = '已请求停止预览。') {
    if (!this.signal.aborted) {
      this.log('工作台', reason);
      this.controller.abort();
    }
    await this.task;
  }
}
