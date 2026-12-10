import { constants } from 'node:fs';
import { access, lstat, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';

type Check = { label: string; status: 'observed' | 'notice' | 'blocked'; detail: string };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function has(root: string, name: string) {
  return lstat(join(root, name)).then(() => true, () => false);
}

export async function inspectWorkspaceReadiness(input: string): Promise<{ checks: Check[] }> {
  const value = input.trim();
  const directory = (status: Check['status'], detail: string): Check => ({ label: '目标目录', status, detail });
  if (!value || !isAbsolute(value) || value.includes('\0')) return { checks: [directory('blocked', '请选择本机绝对路径。')] };
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(value)) {
    return { checks: [directory('blocked', '预检只支持本机盘符路径，不访问网络共享或设备路径。')] };
  }
  const root = normalize(value);
  let current = root;
  // Read-only. Find the nearest existing parent for a new project,
  // and never create an empty directory merely to check it.
  while (true) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) return { checks: [directory('blocked', current === root ? '目标是文件，不是目录。' : '目标路径的上级是文件。')] };
      await access(current, constants.R_OK | constants.W_OK);
      break;
    } catch (error) {
      const parent = dirname(current);
      if (!missing(error) || parent === current) return { checks: [directory('blocked', '无法访问此目录或其上级，请检查路径与权限。')] };
      current = parent;
    }
  }
  if (current !== root) return { checks: [directory('notice', '目标尚未创建；正式开始时才会尝试创建并准备 Git 基线。')] };
  const checks: Check[] = [directory('observed', '目录存在，基础访问检查通过。')];
  const [git, node, modules, pythonProject, requirements, venv, dotVenv] = await Promise.all(
    ['.git', 'package.json', 'node_modules', 'pyproject.toml', 'requirements.txt', 'venv', '.venv'].map(name => has(root, name)),
  );
  checks.push(git
    ? { label: 'Git', status: 'observed', detail: '发现 Git 标记；还未验证提交基线和工作区能否创建。' }
    : { label: 'Git', status: 'notice', detail: '未发现当前目录的 Git 标记；正式开始时将由服务检查并在需要时初始化。' });
  if (node) checks.push({ label: 'Node.js 依赖', status: 'notice', detail: modules
    ? '发现 package.json 和 node_modules；没有验证依赖版本，也不保证隔离工作区有这些依赖。'
    : '发现 package.json，未看到 node_modules；请确认项目的依赖准备方式（也可能使用 PnP 或父工作区）。' });
  if (pythonProject || requirements) checks.push({ label: 'Python 依赖', status: 'notice', detail: venv || dotVenv
    ? '发现虚拟环境目录；没有验证解释器和依赖版本。'
    : '未看到常见虚拟环境目录；请确认 Python 解释器和项目依赖。' });
  return { checks };
}
