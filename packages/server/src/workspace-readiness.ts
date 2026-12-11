import { constants } from 'node:fs';
import { access, lstat, readFile, stat } from 'node:fs/promises';
import { delimiter, dirname, extname, isAbsolute, join, normalize, relative } from 'node:path';

type Check = { label: string; status: 'observed' | 'notice' | 'blocked'; detail: string };
const check = (label: string, status: Check['status'], detail: string): Check => ({ label, status, detail });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const inspect = (path: string) => lstat(path).catch(() => undefined);

async function onServicePath(root: string, names: string[]) {
  // Never resolve via CWD or execute a binary from a user's project. A PATH hit is only a clue.
  const entries = (process.env.PATH ?? '').split(delimiter).map(dir => dir.trim().replace(/^"(.*)"$/, '$1'));
  const dirs = [...new Set(entries)].filter(dir => {
    if (!isAbsolute(dir) || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(dir))) return false;
    const rel = relative(root, dir);
    return rel !== '' && (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')));
  }).slice(0, 64);
  const mode = process.platform === 'win32' ? constants.R_OK : constants.X_OK;
  for (const dir of dirs) {
    for (const name of names) {
      const path = join(dir, process.platform === 'win32' && !extname(name) ? name + '.exe' : name);
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile() && await access(path, mode).then(() => true, () => false)) return true;
    }
  }
  return false;
}

const lockNames = {
  'pnpm-lock.yaml': 'pnpm',
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
} as const;

async function nodeClues(root: string, prefix: string, manifest: string) {
  const locks = (await Promise.all(Object.keys(lockNames).map(async name => (
    await inspect(join(root, name)))?.isFile() ? name as keyof typeof lockNames : undefined))).filter(name => name !== undefined);
  let manager: string | undefined, test = false;
  let manifestReadable = false;
  const info = await inspect(manifest);
  if (info?.isFile() && info.size <= 256 * 1024) {
    try {
      const config = JSON.parse((await readFile(manifest, 'utf8')).replace(/^\uFEFF/, ''));
      if (config && typeof config === 'object' && !Array.isArray(config)) {
        manifestReadable = true;
        if (typeof config.packageManager === 'string') manager = /^(npm|pnpm|yarn|bun)@/.exec(config.packageManager)?.[1];
        test = typeof config.scripts?.test === 'string' && config.scripts.test.trim() !== '';
      }
    } catch { /* Invalid metadata is reported as unknown, never evaluated as code. */ }
  }
  const found = new Set(locks.map(name => lockNames[name]));
  const incompatible = found.size > 1 || Boolean(manager && found.size > 0 && !found.has(manager as typeof lockNames[keyof typeof lockNames]));
  const lock = check(prefix + '依赖锁文件', locks.length && !incompatible ? 'observed' : 'notice', incompatible
    ? '包管理器声明与锁文件不一致，或存在多种锁文件：' + locks.join('、') + '。请确认应该使用哪一种。'
    : locks.length ? '发现 ' + locks.join('、') + '。未安装依赖，也未校验锁文件与清单的内容一致。'
      : '此目录未找到常见锁文件；如果是 monorepo，可能由父工作区管理。');
  return { lock, test, manifestReadable };
}

export async function inspectWorkspaceReadiness(input: string): Promise<{ checks: Check[] }> {
  const value = input.trim();
  const directory = (status: Check['status'], detail: string) => check('目标目录', status, detail);
  if (!value || !isAbsolute(value) || value.includes('\0')) return { checks: [directory('blocked', '请选择本机绝对路径。')] };
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(value)) {
    return { checks: [directory('blocked', '预检只支持本机盘符路径，不访问网络共享或设备路径。')] };
  }
  const root = normalize(value);
  let current = root;
  // Find the nearest existing parent without creating a directory or a write probe.
  while (true) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) return { checks: [directory('blocked', current === root ? '目标是文件，不是目录。' : '目标路径的上级是文件。')] };
      await access(current, constants.R_OK | constants.W_OK | (process.platform === 'win32' ? 0 : constants.X_OK));
      break;
    } catch (error) {
      const parent = dirname(current);
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOTDIR') return { checks: [directory('blocked', '目标路径的上级是文件。')] };
      if (!missing(error) || parent === current) return { checks: [directory('blocked', '无法访问此目录或其上级，请检查路径与权限。')] };
      current = parent;
    }
  }
  if (current !== root) return { checks: [directory('notice', '目标尚未创建；已检查现有上级目录。正式开始才会尝试创建并准备 Git 基线。')] };
  const checks = [directory('observed', '目录存在，基础访问检查通过；未试写，不保证 Windows ACL、受保护目录或工作树创建。')];
  const [git, frontend, backend] = await Promise.all(['.git', 'frontend', 'backend'].map(name => inspect(join(root, name))));
  checks.push(git && !git.isSymbolicLink()
    ? check('Git', 'observed', '发现 Git 标记；未验证提交基线或工作树创建。')
    : check('Git', 'notice', '未发现可确认的 Git 标记；正式开始时将检查父工作树并按需初始化。'));

  const areas = [{ dir: root, label: '' }];
  if (frontend?.isDirectory()) areas.push({ dir: join(root, 'frontend'), label: '前端 · ' });
  if (backend?.isDirectory()) areas.push({ dir: join(root, 'backend'), label: '后端 · ' });
  const entries: string[] = [];
  for (const { dir, label } of areas) {
    const markers = await Promise.all(['package.json', 'node_modules', 'pyproject.toml', 'requirements.txt', 'test.html', 'tests', 'pytest.ini', 'playwright.config.ts', 'playwright.config.js', 'uv.lock', 'poetry.lock', 'Pipfile.lock', 'requirements.lock'].map(name => inspect(join(dir, name))));
    const [node, modules, pythonProject, requirements, html, tests, pytest, playwrightTs, playwrightJs] = markers;
    if (node?.isFile()) {
      const [{ lock, test, manifestReadable }, signal] = await Promise.all([nodeClues(dir, label, join(dir, 'package.json')), onServicePath(root, ['node'])]);
      checks.push(
        check(label + 'Node.js 运行时', signal ? 'observed' : 'notice', (signal ? '服务 PATH 找到 Node.js 文件。' : '服务 PATH 未确认 Node.js。') + '没有运行命令或验证版本。'),
        lock,
        check(label + 'Node.js 依赖', 'notice', (modules?.isDirectory()
          ? '本目录发现 node_modules；未核实版本，也不保证隔离工作区拥有同样依赖。'
          : '本目录未见 node_modules；请确认依赖准备方式（可能使用 PnP 或父工作区）。') +
          (manifestReadable ? '' : ' package.json 无法读取、过大或格式无效。')),
      );
      if (test) entries.push(label + 'package.json 的 test 脚本');
    }
    if (pythonProject?.isFile() || requirements?.isFile()) {
      const local = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
      const virtualEnvs = await Promise.all(['.venv', 'venv'].map(async name =>
        (await inspect(join(dir, name)))?.isDirectory() && (await stat(join(dir, name, ...local)).catch(() => undefined))?.isFile()));
      const signal = await onServicePath(root, ['python3', 'python', ...(process.platform === 'win32' ? ['py'] : [])]);
      const pythonLocks = ['uv.lock', 'poetry.lock', 'Pipfile.lock', 'requirements.lock'].filter((_, index) => markers[9 + index]?.isFile());
      checks.push(
        check(label + 'Python 运行时', signal || virtualEnvs.some(Boolean) ? 'observed' : 'notice', (virtualEnvs.some(Boolean) ? '发现项目虚拟环境的解释器文件。'
          : signal ? '服务 PATH 找到 Python 候选文件。' : '未确认服务 PATH 或常见虚拟环境中的 Python。') + '未启动解释器或验证版本。'),
        check(label + 'Python 依赖', 'notice', pythonLocks.length ? '发现 ' + pythonLocks.join('、') + '；未核实解释器中的依赖或版本。'
          : '未发现常见 Python 锁文件；requirements.txt 也可能已锁定版本，本次未解析内容。'),
      );
    }
    if (html?.isFile()) entries.push(label + 'test.html');
    if (tests?.isDirectory()) entries.push(label + 'tests/ 目录');
    if (pytest?.isFile()) entries.push(label + 'pytest.ini');
    if (playwrightTs?.isFile() || playwrightJs?.isFile()) entries.push(label + 'Playwright 配置');
  }
  checks.push(check('验收入口', entries.length ? 'observed' : 'notice', entries.length
    ? '检测到线索：' + entries.join('、') + '。未执行用例，不代表通过验收。'
    : '常见位置未发现测试入口；如果项目尚未开发，可在任务草案阶段声明验收方式。'));
  return { checks };
}
