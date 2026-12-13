import type { WorkspaceReadiness } from './api';

type Probe = {
  request: number;
  phase: 'unchecked' | 'checking' | 'unavailable' | 'blocked' | 'observed' | 'notice';
  blocked: boolean;
  result?: WorkspaceReadiness;
};
type RecordMap = ReadonlyMap<string, Probe>;
type Action = { key: string; request: number } & (
  | { type: 'begin' }
  | { type: 'finish'; result: WorkspaceReadiness | null }
);

const unchecked: Probe = { request: 0, phase: 'unchecked', blocked: false };

// 仅统一盘符、分隔符和尾斜杠，不猜测符号链接或区分大小写目录的真实身份。
export function workspaceKey(root: string) {
  const path = root.trim();
  if (/^[a-z]:[\\/]/i.test(path)) {
    return path.slice(0, 2).toUpperCase() + '/' + path.slice(2).replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '');
  }
  return path === '/' ? path : path.replace(/\/+$/, '');
}

export function currentProbe(records: RecordMap, root: string): Probe {
  return records.get(workspaceKey(root)) ?? unchecked;
}

export function updateProbes(records: RecordMap, action: Action): RecordMap {
  const previous = records.get(action.key) ?? unchecked;
  const { request } = action;
  if (action.type === 'begin') {
    if (request <= previous.request) return records;
    return new Map(records).set(action.key, { request, phase: 'checking', blocked: previous.blocked });
  }
  if (previous.phase !== 'checking' || previous.request !== request) return records;
  const result = action.result;
  // 不可用的复查不能抹掉先前已知的阻塞。
  if (!result || !Array.isArray(result.checks) || !result.checks.length) {
    return new Map(records).set(action.key, { request, phase: 'unavailable', blocked: previous.blocked });
  }
  const blocked = result.checks.some(check => check.status === 'blocked');
  const observed = result.checks.some(check => check.status === 'observed');
  return new Map(records).set(action.key, { request, result, blocked,
    phase: blocked ? 'blocked' : observed ? 'observed' : 'notice' });
}

export const probeHints: Record<Probe['phase'], string> = {
  unchecked: '目录尚未预检，可先检查环境或直接继续。',
  checking: '正在检查目标目录。',
  unavailable: '暂时无法预检，目录状态未知。',
  blocked: '目录预检未通过。请更换目录或修复后重新检查。',
  observed: '目录基本访问检查通过，未运行项目命令。',
  notice: '已检查上级目录，目标目录尚待创建。',
};
export type WorkspaceProbe = Probe;
