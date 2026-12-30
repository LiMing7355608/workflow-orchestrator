import { cliChildEnv } from './runners/child-env.js';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentAvailability, AgentProfile } from '@orchestrator/core';
import { silentLog, type LogSink } from './log.js';

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 5_000;
const MACOS_CHATGPT_CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

export interface ProbeResult {
  installed: boolean;
  version?: string;
  /** 解析到的实际文件路径，便于界面排查 */
  path?: string;
}

/**
 * 用系统的路径解析器定位可执行文件。
 *
 * 不能直接 `execFile(bin)`：Windows 上 npm 装出来的是 `.ps1` / `.cmd` shim，
 * 不经过 shell 根本解析不了，会把装好的 CLI 误判为未安装。
 * `where` / `which` 走的是与用户终端一致的解析规则，是「装没装」的权威判据。
 */
/**
 * Windows 上 npm 会同时装出两个入口：无扩展名的 unix shell 脚本（给 Git Bash）
 * 和 `.cmd` 包装。`spawn` 只认后者——直接执行无扩展名的那个是 ENOENT。
 * 所以按可执行性排序，而不是取 `where` 的第一行。
 */
const EXECUTABLE_PRIORITY = ['.exe', '.cmd', '.bat', '.ps1'];

function executableRank(path: string): number {
  const index = EXECUTABLE_PRIORITY.indexOf(extensionOf(path));
  // 无扩展名的排最后：它存在，但 spawn 起不来
  return index === -1 ? EXECUTABLE_PRIORITY.length : index;
}

function pickBestCandidate(paths: string[]): string | undefined {
  const ranked = [...paths].sort(
    (left, right) => executableRank(left) - executableRank(right),
  );
  return ranked[0];
}

interface WindowsAgentLocations {
  roaming?: string;
  local?: string;
  userHome: string;
  arch: string;
}

export async function findWindowsAgentCli(bin: string, locations: WindowsAgentLocations): Promise<string | undefined> {
  if (!['opencode', 'codebuddy', 'dsh', 'mcode', 'pi'].includes(bin)) return undefined;
  const { roaming, local, userHome, arch } = locations;
  const directories = [
    roaming && join(roaming, 'npm'),
    join(userHome, '.local', 'bin'),
    local && join(local, 'Microsoft', 'WinGet', 'Links'),
  ].filter((item): item is string => Boolean(item));
  for (const directory of directories) {
    for (const extension of EXECUTABLE_PRIORITY) {
      const candidate = join(directory, bin + extension);
      if ((await stat(candidate).catch(() => undefined))?.isFile()) return candidate;
    }
  }

  if (bin !== 'opencode' || !roaming) return undefined;
  const desktopCli = join(roaming, 'ai.opencode.desktop', 'cli');
  const versions = (await readdir(desktopCli, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && /^\d+\.\d+\.\d+/.test(entry.name) && entry.name.endsWith('-' + arch))
    .sort((left, right) => right.name.localeCompare(left.name, 'en', { numeric: true }));
  for (const version of versions) {
    const candidate = join(desktopCli, version.name, 'opencode-cli.exe');
    if ((await stat(candidate).catch(() => undefined))?.isFile()) return candidate;
  }
  return undefined;
}

// npm's Windows shim normally forwards %* through cmd. Resolve its Node
// entrypoint directly so prompts stay argv data, even in paths with spaces.
export async function npmEntry(path: string): Promise<string | undefined> {
  if (!/\.cmd$/i.test(path)) return;
  const shim = await readFile(path, 'utf8').catch(() => '');
  const match = /"%_prog%"\s+"%dp0%[\\\/](node_modules[\\\/][\w@.\\\/-]+)"\s+%\*/i.exec(shim);
  if (!match || !/SET "_prog=node"/i.test(shim) || match[1]!.split(/[\\\/]/).includes('..')) return;
  const entry = join(dirname(path), ...match[1]!.split(/[\\\/]/));
  if ((await stat(entry).catch(() => undefined))?.isFile()) return entry;
}

export class NativeNodeRequired extends Error {
  constructor() {
    super('已找到 npm 客户端，但桌面后端找不到可用的系统 Node.js。请确认终端 node --version 可用，把 node.exe 所在目录加入 PATH，完全退出并重启工作台后重试。');
  }
}

interface ShimHost {
  executable: string;
  electron: boolean;
  directories: readonly (string | undefined)[];
}

async function isNativeNode(executable: string): Promise<boolean> {
  if (!(await stat(executable).catch(() => undefined))?.isFile()) return false;
  try {
    const { stdout } = await execFileAsync(executable, ['-p', 'process.release.name === "node" && !process.versions.electron'], {
      timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4096,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return stdout.trim() === 'true';
  } catch { return false; }
}

// The desktop backend is Electron in Node mode. Passing its process.execPath to
// npm clients breaks native add-ons (DSH fails before the first ACP message).
// Preserve shell-free argv; never search the project cwd for a Node binary.
export async function nodeForNpmShim(shim: string, host: ShimHost = {
  executable: process.execPath,
  electron: Boolean(process.versions.electron),
  directories: [
    ...(process.env.PATH ?? '').split(';'), process.env.NVM_SYMLINK,
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'nodejs'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'nodejs'),
  ],
}, accepts: (exe: string) => Promise<boolean> = isNativeNode): Promise<string> {
  if (!host.electron) return host.executable;
  const seen = new Set([host.executable.toLowerCase()]);
  for (const item of [dirname(shim), ...host.directories]) {
    const directory = item?.trim().replace(/^"(.*)"$/, '$1');
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, 'node.exe');
    if (seen.has(candidate.toLowerCase())) continue;
    seen.add(candidate.toLowerCase());
    if (await accepts(candidate)) return candidate;
  }
  throw new NativeNodeRequired();
}

async function locateBinary(bin: string): Promise<string | undefined> {
  const tool = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(tool, [bin], {
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
    });
    const candidate = pickBestCandidate(stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    if (candidate) {
      return candidate;
    }
  } catch {
    // 桌面应用可能继承了安装 CLI 之前的 PATH。
  }

  if (process.platform === 'win32') {
    return findWindowsAgentCli(bin, {
      roaming: process.env.APPDATA,
      local: process.env.LOCALAPPDATA,
      userHome: homedir(),
      arch: process.arch,
    });
  }

  if (process.platform === 'darwin' && bin === 'codex') {
    try {
      await access(MACOS_CHATGPT_CODEX, constants.X_OK);
      return MACOS_CHATGPT_CODEX;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function extensionOf(path: string): string {
  const index = path.lastIndexOf('.');
  return index === -1 ? '' : path.slice(index).toLowerCase();
}

/**
 * 只为了拿版本号。参数永远是固定的 `--version`，不含任何用户输入，
 * 所以经过 shell 不会带来注入面；这也正是 shim 唯一能跑起来的方式。
 */
async function readVersion(
  path: string,
): Promise<string | undefined> {
  const ext = extensionOf(path);
  const options = { env: cliChildEnv(), timeout: PROBE_TIMEOUT_MS, windowsHide: true };

  try {
    let stdout = '';
    let stderr = '';
    const entry = await npmEntry(path);
    if (entry) {
      ({ stdout, stderr } = await execFileAsync(await nodeForNpmShim(path), [entry, '--version'], options));
    } else if (ext === '.ps1') {
      ({ stdout, stderr } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-File', path, '--version'],
        options,
      ));
    } else if (ext === '.cmd' || ext === '.bat') {
      if (/[&|<>^%!()\r\n"]/.test(path)) return undefined;
      ({ stdout, stderr } = await execFileAsync(
        process.env.ComSpec ?? 'cmd.exe',
        ['/d', '/c', path, '--version'],
        options,
      ));
    } else {
      ({ stdout, stderr } = await execFileAsync(path, ['--version'], options));
    }
    return extractVersion(`${stdout}\n${stderr}`);
  } catch (error) {
    // 文件在、但 --version 行为不同：仍算已安装，只是版本未知
    const err = error as { stdout?: string; stderr?: string };
    return extractVersion(`${err.stdout ?? ''}\n${err.stderr ?? ''}`);
  }
}

export interface ResolvedExecutable {
  /** 实际要 spawn 的命令 */
  command: string;
  /** 在用户参数之前追加的启动参数 */
  prefixArgs: string[];
  /** 解析到的文件路径 */
  path: string;
}

/**
 * 把 CLI 名字解析成真正可以 spawn 的命令。
 *
 * Windows 上 npm 装出来的 `.ps1` / `.cmd` 不能被 spawn 直接执行，
 * 必须借各自的宿主去跑。返回值统一了这种差异，调用方只管拼业务参数。
 */
export async function resolveExecutable(
  bin: string,
): Promise<ResolvedExecutable | undefined> {
  const located = await locateBinary(bin);
  if (!located) {
    return undefined;
  }

  const ext = extensionOf(located);
  if (ext === '.ps1') {
    return {
      command: 'powershell.exe',
      prefixArgs: ['-NoProfile', '-NonInteractive', '-File', located],
      path: located,
    };
  }
  if (ext === '.cmd' || ext === '.bat') {
    const entry = await npmEntry(located);
    if (entry) return {command: await nodeForNpmShim(located), prefixArgs: [entry], path: located};
    if (/[&|<>^%!()\r\n"]/.test(located)) return undefined;
    return {
      command: process.env.ComSpec ?? 'cmd.exe',
      prefixArgs: ['/d', '/c', located],
      path: located,
    };
  }
  return { command: located, prefixArgs: [], path: located };
}

export async function probeBinary(bin: string): Promise<ProbeResult> {
  const resolved = await locateBinary(bin);

  if (!resolved) {
    // 路径解析失败时再直接试一次，兼容解析器不在 PATH 的极端环境
    try {
      const { stdout, stderr } = await execFileAsync(bin, ['--version'], {
        timeout: PROBE_TIMEOUT_MS,
        env: cliChildEnv(), windowsHide: true,
      });
      return { installed: true, version: extractVersion(`${stdout}\n${stderr}`) };
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return { installed: false };
      }
      return { installed: true };
    }
  }

  return {
    installed: true,
    version: await readVersion(resolved),
    path: resolved,
  };
}

function extractVersion(text: string): string | undefined {
  return text.match(/\d+\.\d+\.\d+[\w.\-+]*/)?.[0];
}

/**
 * 把探测结果合并进目录。
 *
 * `ready` 是「本机真跑通过」的人工标注，探测不能凭空产生它，
 * 只能把不存在的事实降级成 `missing`。这样界面上的「可直接调用」
 * 始终代表有人真的验证过，而不是「文件存在」。
 */
export function mergeProbe(
  profile: AgentProfile,
  probe: ProbeResult,
): AgentProfile {
  // Windows ships a copilot.exe launcher stub on some systems. Discovery alone is
  // not evidence that the developer CLI behind it is installed.
  if (!probe.installed || (profile.id === 'copilot-acp' && !probe.version)) {
    return { ...profile, availability: 'missing', version: undefined };
  }
  const availability: AgentAvailability =
    profile.availability === 'ready' ? 'ready' : 'installed';
  return {
    ...profile,
    availability,
    version: probe.version,
  };
}

/**
 * 并行探测整份目录。单条超时不会拖住整体。
 *
 * 探测结果以前是完全静默的：界面显示「未安装」时看不出是真没装，还是
 * 路径解析被环境卡住了。现在把汇总打一条 debug 日志，`bin` 与版本缺失
 * 都能在日志里对上。
 */
export async function probeCatalog(
  catalog: AgentProfile[],
  log: LogSink = silentLog,
): Promise<AgentProfile[]> {
  const probed = await Promise.all(
    catalog.map(async (profile) => {
      const probe = await probeBinary(profile.launch.bin);
      return mergeProbe(profile, probe);
    }),
  );

  log.debug('Agent 目录探测完成', {
    total: probed.length,
    missing: probed
      .filter((profile) => profile.availability === 'missing')
      .map((profile) => profile.id),
    versionUnknown: probed
      .filter((profile) => profile.availability !== 'missing' && !profile.version)
      .map((profile) => profile.id),
  });

  return probed;
}
