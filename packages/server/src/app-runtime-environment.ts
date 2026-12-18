import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readdir, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

const { validRange, satisfies } = createRequire(import.meta.url)('semver') as {
  validRange(range: string): string | null;
  satisfies(version: string, range: string): boolean;
};

export type EnvironmentTool = {
  id: 'node' | 'npm' | 'python' | 'static';
  status: 'ready' | 'missing' | 'incompatible';
  version?: string;
  detail: string;
};

type Candidate = { path: string; source: 'PATH' | '系统常用安装目录' };
type Probe = (file: string, args: string[]) => Promise<string | undefined>;
const windows = process.platform === 'win32';
// Do not probe Windows UNC or device paths while inspecting a local project.
const localAbsolute = (path: string) => isAbsolute(path) && (!windows || /^[a-z]:[\\/]/i.test(path));
const placeholders = /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i;
const versionPattern = /^v?(\d+\.\d+\.\d+)$/;
const pythonCapabilities = [
  'import importlib.util, sys',
  'print(".".join(map(str, sys.version_info[:3])))',
  'print("ready" if sys.version_info.releaselevel == "final" and all(importlib.util.find_spec(m) for m in ("venv", "ensurepip")) else "missing")',
].join('\n');

const probe: Probe = (file, args) => new Promise(resolveResult => {
  // Do not load generated project files or inherit NODE_OPTIONS/PYTHONPATH
  // during an inspection. Probes invoke only discovered local runtimes.
  const system = process.env.SystemRoot;
  execFile(file, args, {
    cwd: dirname(process.execPath),
    env: {
      ...(windows && system && localAbsolute(system) ? { SystemRoot: system, WINDIR: system } : {}),
      PATH: windows && system && localAbsolute(system)
        ? [dirname(file), join(system, 'System32'), system].join(delimiter)
        : [dirname(file), '/usr/bin', '/bin'].join(delimiter),
      NO_COLOR: '1', PYTHONUTF8: '1',
    },
    encoding: 'utf8', windowsHide: true, timeout: 1800, maxBuffer: 4096,
  }, (error, stdout) => resolveResult(error ? undefined : stdout.trim()));
});

function conventional(kind: 'node' | 'python', env: NodeJS.ProcessEnv): Promise<string[]> {
  if (!windows) return Promise.resolve([...(process.platform === 'darwin' ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', '/usr/bin', '/bin']);
  const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    .filter((dir): dir is string => !!dir && localAbsolute(dir));
  if (kind === 'node') return Promise.resolve(roots.map(dir => join(dir, 'nodejs')));
  return Promise.all([...new Set([
    ...roots,
    ...(env.LOCALAPPDATA && localAbsolute(env.LOCALAPPDATA) ? [join(env.LOCALAPPDATA, 'Programs/Python')] : []),
  ])].map(async dir => {
    try {
      return (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory() && /^Python3\d{1,2}$/i.test(entry.name))
        .map(entry => join(dir, entry.name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 8);
    } catch { return []; }
  })).then(found => found.flat());
}

async function executable(kind: 'node' | 'python', env: NodeJS.ProcessEnv) {
  const dirs = (env.PATH ?? '').split(delimiter)
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(dir => localAbsolute(dir) && !placeholders.test(dir));
  const standard = await conventional(kind, env);
  const names = kind === 'node' ? ['node'] : windows ? ['python', 'python3'] : ['python3', 'python'];
  const collected = [...new Set([...dirs.slice(0, 128), ...standard])];
  const candidates = await Promise.all(collected.flatMap(dir => names.map(async name => {
    try {
      const path = await realpath(join(dir, name + (windows ? '.exe' : '')));
      if (!localAbsolute(path) || placeholders.test(dirname(path)) || !(await stat(path)).isFile()) return;
      await access(path, constants.X_OK);
      return { path, source: dirs.includes(dir) ? 'PATH' : '系统常用安装目录' } as Candidate;
    } catch { return; }
  })));
  const seen = new Set<string>();
  return candidates.flatMap(candidate => {
    if (!candidate) return [];
    const key = windows ? candidate.path.toLowerCase() : candidate.path;
    if (seen.has(key)) return [];
    seen.add(key);
    return [candidate];
  }).slice(0, 8);
}

async function npmCli(node: string) {
  const bin = dirname(node);
  for (const file of [
    // Homebrew links Cellar/bin/npm to the prefix outside the Node keg.
    ...(process.platform === 'darwin' ? [join(bin, 'npm')] : []),
    join(bin, 'node_modules/npm/bin/npm-cli.js'),
    resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
    resolve(bin, '../share/nodejs/npm/bin/npm-cli.js'),
  ]) {
    try {
      const cli = await realpath(file);
      if (file === join(bin, 'npm') && !cli.endsWith('/npm/bin/npm-cli.js')) continue;
      if (localAbsolute(cli) && (await stat(cli)).isFile()) return cli;
    } catch { /* No npm next to this Node installation. */ }
  }
  return '';
}

function version(output: string | undefined) { return versionPattern.exec(output ?? '')?.[1]; }

export async function inspectNode(requirements: { node: string[]; npm: string[]; lockVersion?: number },
  env = process.env, run = probe) {
  const candidates = await executable('node', env);
  const node: EnvironmentTool = { id: 'node', status: 'missing', detail: '未找到可检查的 Node.js 安装。' };
  const npm: EnvironmentTool = { id: 'npm', status: 'missing', detail: '未找到与 Node.js 配套的 npm。' };
  const nodeRanges = ['>=18.0.0', ...requirements.node];
  const npmRanges = [requirements.lockVersion === 3 ? '>=9.0.0' : '>=7.0.0', ...requirements.npm];
  const invalidRange = [...nodeRanges, ...npmRanges].some(range => !validRange(range));
  const pass = (v: string, ranges: string[]) => ranges.every(range => satisfies(v, range));
  // Evaluate alternatives concurrently; prefer the original search order,
  // never combine an unrelated npm with an incompatible first Node.
  const results = await Promise.all(candidates.map(async candidate => {
    const nodeVersion = version(await run(candidate.path, ['--version']));
    if (!nodeVersion || invalidRange || !pass(nodeVersion, nodeRanges)) return { candidate, nodeVersion };
    const cli = await npmCli(candidate.path);
    const npmVersion = cli ? version(await run(candidate.path, [cli, '--version'])) : undefined;
    return { candidate, nodeVersion, cli, npmVersion };
  }));
  const winner = results.find(item => item.npmVersion && pass(item.npmVersion, npmRanges));
  const selected = winner ?? results.find(item => item.cli) ?? results.find(item => item.nodeVersion && !invalidRange && pass(item.nodeVersion, nodeRanges)) ??
    results.find(item => item.nodeVersion) ?? results[0];
  if (selected) {
    node.status = selected.nodeVersion && !invalidRange && pass(selected.nodeVersion, nodeRanges) ? 'ready' : 'incompatible';
    node.version = selected.nodeVersion;
    node.detail = node.status === 'ready' ? '已验证版本，来源：' + selected.candidate.source + '。' :
      selected.nodeVersion ? '检测到的 Node.js 不满足项目及 Vite 的版本约束。' : '找到 Node.js，但版本检查未成功。';
    const checkedNpm = selected.cli ? selected : undefined;
    if (winner || checkedNpm) {
      npm.status = winner ? 'ready' : 'incompatible';
      npm.version = (winner ?? checkedNpm)?.npmVersion;
      npm.detail = winner ? '已验证与所选 Node.js 配套，可读取此类 npm 锁文件。' :
        npm.version ? '配套 npm 不满足项目版本约束或锁文件要求。' : '找到配套 npm，但版本检查未成功。';
    }
  }
  return { tools: [node, npm], node: winner?.candidate.path ?? '', npm: winner?.cli ?? '', invalidRange };
}

export async function inspectPython(env = process.env, run = probe) {
  const candidates = await executable('python', env);
  const results = await Promise.all(candidates.map(async candidate => {
    const output = await run(candidate.path, ['-I', '-S', '-c', pythonCapabilities]);
    const [reported, capability] = output?.split(/\r?\n/) ?? [];
    const v = version(reported);
    return { candidate, v, capable: !!v && satisfies(v, '>=3.9.0 <4.0.0') && capability === 'ready' };
  }));
  const winner = results.find(item => item.capable);
  const selected = winner ?? results.find(item => item.v) ?? results[0];
  const tool: EnvironmentTool = selected ? {
    id: 'python', status: winner ? 'ready' : 'incompatible', version: selected.v,
    detail: winner ? '已验证 Python 3 及 venv / ensurepip，来源：' + winner.candidate.source + '。' :
      selected.v ? '需要 Python 3.9 或以上的正式版本，并提供 venv 和 ensurepip。' : '找到 Python，但版本检查未成功。',
  } : { id: 'python', status: 'missing', detail: '未找到可检查的 Python 3 安装。' };
  return { tool, python: winner?.candidate.path ?? '' };
}
