import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

export interface RuntimePlan {
  kind: 'static' | 'vite' | 'fastapi' | 'fullstack' | 'unsupported';
  commands: string[];
  requirements: string[];
  blockers: string[];
}

type Frontend = { dir: string; node: string; npm: string };
type Backend = { dir: string; python: string; module: string; dependencies: string[] };
export type Recipe = {
  plan: RuntimePlan;
  vite?: Frontend;
  python?: Backend;
  staticDir?: string;
};

const windows = process.platform === 'win32';
async function executable(names: string[]) {
  // Do not launch shell wrappers or resolve a command relative to a project.
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir) || /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
    for (const name of names) {
      try {
        const candidate = await realpath(join(dir, name + (windows ? '.exe' : '')));
        if (!(await stat(candidate)).isFile()) continue;
        await access(candidate, constants.X_OK);
        return candidate;
      } catch { /* Try another installed runtime. */ }
    }
  }
  return '';
}

async function npmCli(node: string) {
  if (!node) return '';
  const bin = dirname(node);
  for (const dir of [bin, resolve(bin, '../lib'), resolve(bin, '../share')]) {
    try {
      const cli = await realpath(join(dir, dir.endsWith('share') ? 'nodejs' : 'node_modules', 'npm/bin/npm-cli.js'));
      if ((await stat(cli)).isFile()) return cli;
    } catch { /* No npm next to this Node installation. */ }
  }
  return '';
}

const deps = z.record(z.string().max(200).regex(/^(?:latest|[0-9a-zA-Z*~^<>=.|+ -]+)$/));
const packageJson = z.object({
  dependencies: deps.optional(), devDependencies: deps.optional(),
  optionalDependencies: deps.optional(), peerDependencies: deps.optional(),
  workspaces: z.never().optional(), overrides: z.never().optional(),
});
const registryLock = z.object({
  lockfileVersion: z.union([z.literal(2), z.literal(3)]),
  packages: z.record(z.object({ resolved: z.string().optional(), integrity: z.string().optional(), link: z.boolean().optional() })),
});
function registryOnly(lock: Buffer) {
  try {
    const data = registryLock.parse(JSON.parse(lock.toString()));
    return Object.entries(data.packages).every(([name, p]) => name === '' ||
      (name.startsWith('node_modules/') && !name.split('/').includes('..') && !p.link &&
       /^https:\/\/registry\.npmjs\.org\/[a-zA-Z0-9@._%/+-]+\.tgz$/.test(p.resolved ?? '') &&
       /^sha(?:1|256|384|512)-[A-Za-z0-9+/]+=*$/.test(p.integrity ?? '')));
  } catch { return false; }
}

const pyEntry = /(?:^|\n)app\s*(?::[^=\n]+)?=\s*(?:fastapi\.)?FastAPI\s*\(/;
const pySpec = /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\[[a-zA-Z0-9._,-]+\])?(?:\s*(?:==|!=|~=|>=?|<=?)\s*[a-zA-Z0-9.*+-]+(?:\s*,\s*(?:==|!=|~=|>=?|<=?)\s*[a-zA-Z0-9.*+-]+)*)?$/;
export async function detectRuntime(files: Map<string, Buffer>): Promise<Recipe> {
  const plan: RuntimePlan = { kind: 'unsupported', requirements: [], blockers: [], commands: [] };
  const recipe: Recipe = { plan };
  const text = (name: string) => files.get(name)?.toString('utf8').replace(/^\uFEFF/, '').trim() ?? '';
  // An explicitly declared side must be runnable. Do not silently substitute a
  // root demo page or helper script for a broken frontend/ or backend/ project.
  const frontDir = files.has('frontend/index.html') || files.has('frontend/package.json') ? 'frontend/' : '';
  const front = text(frontDir + 'index.html') ? frontDir : undefined;
  const pythonEntries = ['main', 'app/main', 'app'];
  const backendDir = files.has('backend/requirements.txt') || files.has('backend/package.json') ||
    pythonEntries.some(entry => files.has('backend/' + entry + '.py')) ? 'backend/' : '';
  const backend = pythonEntries.map(entry => ({ dir: backendDir, entry }))
    .find(({ dir, entry }) => pyEntry.test(text(dir + entry + '.py')));

  if (front !== undefined && files.has(front + 'package.json')) {
    let pkg;
    try { pkg = packageJson.parse(JSON.parse(text(front + 'package.json'))); } catch { /* Report below. */ }
    if (!(pkg?.dependencies?.vite || pkg?.devDependencies?.vite) || files.has(front + 'npm-shrinkwrap.json') ||
        ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].some(name => files.has(front + name))) {
      plan.blockers.push('需要 npm 单项目 Vite 入口；不执行自定义脚本、外部依赖地址或其他包管理器的锁文件。');
    } else {
      const lock = files.get(front + 'package-lock.json');
      if (!lock || !registryOnly(lock)) plan.blockers.push('请提供来自 npm 官方源、包含完整性校验的 v2/v3 锁文件。');
      const node = await executable(['node']), npm = await npmCli(node);
      if (!node || !npm) plan.blockers.push('未在系统 PATH 找到 Node.js 和配套的 npm，请安装后重启工作台。');
      recipe.vite = { dir: front, node, npm };
      plan.requirements.push('Node.js + npm · 仅按官方源 package-lock.json 安装');
      plan.commands.push(front + ' npm ci --ignore-scripts',
        front + ' node node_modules/vite/bin/vite.js build');
    }
  } else if (front !== undefined) {
    recipe.staticDir = front;
    plan.requirements.push('内置静态服务 · 无需安装依赖');
    plan.commands.push('在独立本地端口提供 ' + front + 'index.html');
  } else if (files.has(frontDir + 'index.html') || files.has(frontDir + 'package.json')) {
    plan.blockers.push('前端入口 ' + frontDir + 'index.html 缺失或为空，请补齐后重新交付。');
  }

  if (backend) {
    const python = await executable(windows ? ['python', 'python3'] : ['python3', 'python']);
    if (!python) plan.blockers.push('未找到 Python 3，请安装带 venv 的 Python 后重启工作台。');
    const { dir, entry } = backend;
    const lines = text(dir + 'requirements.txt').split(/\r?\n/).map(row => row.split('#')[0]!.trim()).filter(Boolean);
    const valid = lines.length <= 100 && lines.every(row => row.length <= 150 && pySpec.test(row));
    if (!valid) plan.blockers.push('仅支持 PyPI 包名与版本约束；不执行本地路径、链接、嵌套清单或 pip 参数。');
    const dependencies = valid ? [...lines] : [];
    for (const pkg of ['fastapi', 'uvicorn']) {
      if (!dependencies.some(spec => spec.toLowerCase().split(/[\s[<>=!~]/)[0] === pkg)) dependencies.push(pkg);
    }
    const module = entry.replace('/', '.') + ':app';
    recipe.python = { dir, python, module, dependencies };
    plan.requirements.push('Python 3 + venv · PyPI 预编译包（未锁定的版本可能变化）· ' + dir + entry + '.py');
    plan.commands.push('python -I -m venv <临时环境>',
      'python -I -m pip install --only-binary=:all: ' + (lines.length && valid ? dir + 'requirements.txt 中的依赖及 ' : '') + 'FastAPI、Uvicorn',
      'python -I · 内置 Uvicorn 启动器 · ' + module + ' · 127.0.0.1:<动态端口>');
  } else if (backendDir || (pythonEntries.some(entry => files.has(entry + '.py')) &&
      /^[ \t]*(?:fastapi|flask|django|quart|starlette)\b/im.test(text('requirements.txt')))) {
    plan.blockers.push('后台入口不完整或不受支持。仅支持 main.py、app/main.py 或 app.py 中名为 app 的 FastAPI 应用。');
  }
  plan.kind = recipe.vite || recipe.staticDir !== undefined
    ? recipe.python ? 'fullstack' : recipe.vite ? 'vite' : 'static'
    : recipe.python ? 'fastapi' : 'unsupported';
  if (plan.kind === 'unsupported' && !plan.blockers.length) plan.blockers.push('未识别可运行的网页入口。支持静态网页、Vite、FastAPI 及其前后端组合。');
  if (plan.kind === 'fullstack') plan.requirements.push('同源 /api/* 转发至后端 · 不读取本机 .env');
  return recipe;
}
