import { getActor } from './identity';

export const runtimeKinds = {
  static: '静态网页',
  vite: 'Vite 应用',
  fastapi: 'FastAPI 服务',
  fullstack: '前后端应用',
  unsupported: '未识别运行环境',
} as const;

export type RuntimeAction = 'start' | 'restart' | 'stop';
export type RuntimeState = 'idle' | 'starting' | 'running' | 'failed' | 'stopping' | 'stopped';
export interface RuntimeEnvironment {
  platform: string;
  tools: Array<{
    id: 'node' | 'npm' | 'python' | 'static';
    status: 'ready' | 'missing' | 'incompatible';
    version?: string;
    detail: string;
  }>;
}
export interface AppRuntime {
  runId: string;
  generation?: number;
  parentRunId?: string;
  revision: string;
  commit: string;
  kind: keyof typeof runtimeKinds;
  commands: string[];
  preparedFingerprint?: string;
  requirements: string[];
  environment?: RuntimeEnvironment;
  blockers: string[];
  state: RuntimeState;
  sessionId?: string;
  url?: string;
  logs: { at: string; source: string; text: string }[];
  error?: string;
}

export interface RepairDraft {
  runId: string;
  sessionId: string;
  commit: string;
  goal: string;
}

const validId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(s);
const validCommit = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s);
const strings = (list: unknown) => Array.isArray(list) && list.every(s => typeof s === 'string');

function isEnvironment(value: RuntimeEnvironment) {
  return !!value && typeof value.platform === 'string' && value.platform.length > 0 && value.platform.length <= 64
    && Array.isArray(value.tools) && value.tools.length <= 4
    && value.tools.every(tool => !!tool && ['node', 'npm', 'python', 'static'].includes(tool.id)
      && ['ready', 'missing', 'incompatible'].includes(tool.status)
      && (tool.version === undefined || typeof tool.version === 'string' && tool.version.length <= 128)
      && typeof tool.detail === 'string' && tool.detail.length <= 2048)
    && new Set(value.tools.map(tool => tool.id)).size === value.tools.length;
}

export function isRuntime(value: unknown, runId: string, generation?: number): value is AppRuntime {
  const data = value as AppRuntime;
  return !!data && data.runId === runId && (generation === undefined || data.generation === generation) && validId(runId) && validId(data.revision) && validCommit(data.commit)
    && typeof data.kind === 'string' && Object.hasOwn(runtimeKinds, data.kind)
    && (data.environment === undefined || isEnvironment(data.environment))
    && (data.preparedFingerprint === undefined || data.kind === 'fullstack' && typeof data.preparedFingerprint === 'string' && /^[a-f0-9]{64}$/.test(data.preparedFingerprint))
    && strings(data.commands) && strings(data.requirements) && strings(data.blockers)
    && ['idle', 'starting', 'running', 'failed', 'stopping', 'stopped'].includes(data.state)
    && (data.sessionId === undefined || validId(data.sessionId))
    && (!['running', 'starting', 'stopping'].includes(data.state) || !!data.sessionId)
    && (data.error === undefined || typeof data.error === 'string')
    && Array.isArray(data.logs) && data.logs.every(line => line && typeof line.at === 'string'
      && typeof line.source === 'string' && typeof line.text === 'string');
}

// Strict string check before URL parsing: reject alternate hosts (integer or octal IPv4),
// credentials, paths, query strings and fragments. Never embed the workbench itself.
export function previewUrl(data: AppRuntime, parentPort: string): string | undefined {
  if (data.state !== 'running' || !data.sessionId || typeof data.url !== 'string') return;
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/$/.exec(data.url)?.[1];
  if (!port || Number(port) < 1024 || Number(port) > 65535 || port === parentPort) return;
  return data.url;
}

export function mayLaunch(plan: AppRuntime) {
  return !plan.environment?.tools.some(tool => tool.status !== 'ready') && !plan.blockers.length && plan.kind !== 'unsupported' &&
    ['idle', 'stopped', 'failed', 'running'].includes(plan.state);
}

function endpoint(id: string) {
  if (!validId(id)) throw new Error('运行编号不可用，请重新选择记录。');
  return '/api/runs/' + encodeURIComponent(id) + '/app-runtime';
}

export type RuntimeSnapshot = { data: AppRuntime } | { message: string };

async function parseResponse(response: Response, runId: string, generation?: number): Promise<RuntimeSnapshot> {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const unavailable = response.status === 404 ? '还没有可运行的集成版本。完成应用集成后请刷新。' : '未能核对应用状态，请刷新后重试。';
    return { message: typeof result?.message === 'string' && result.message || unavailable };
  }
  if (!isRuntime(result, runId, generation)) return { message: '本机返回的版本或会话信息不完整，已暂停操作。' };
  return { data: result };
}

export async function readRuntime(runId: string, generation?: number) {
  const response = await fetch(endpoint(runId), { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
  // Only transient reads use the bounded snapshot retry path. A 403, 404,
  // version conflict or malformed response must immediately invalidate the old plan.
  if (response.status === 408 || response.status === 429 || response.status >= 500) return null;
  return parseResponse(response, runId, generation);
}

export async function controlRuntime(plan: AppRuntime, action: RuntimeAction) {
  if (action === 'stop' ? !plan.sessionId || !['starting', 'running'].includes(plan.state) :
    !mayLaunch(plan) || (action === 'restart') !== (plan.state === 'running')) {
    throw new Error('当前会话状态不允许此操作。');
  }
  const response = await fetch(endpoint(plan.runId) + '/' + action, {
    method: 'POST',
    body: JSON.stringify(action === 'stop' ? { sessionId: plan.sessionId } :
      { revision: plan.revision, commit: plan.commit, approved: true,
        ...(action === 'restart' ? { sessionId: plan.sessionId } : {}) }),
    headers: { 'Content-Type': 'application/json', 'X-Actor': encodeURIComponent(getActor()) },
    signal: AbortSignal.timeout(30_000),
  });
  const result = await parseResponse(response, plan.runId, plan.generation);
  if ('message' in result) throw new Error(result.message);
  if (result.data.commit !== plan.commit || result.data.revision !== plan.revision) {
    throw new Error('集成版本已变化，请重新核对启动计划。');
  }
}

export function isRepairDraft(value: unknown): value is RepairDraft {
  const d = value as RepairDraft;
  return !!d && validId(d.runId) && validId(d.sessionId) && validCommit(d.commit)
    && typeof d.goal === 'string' && d.goal.trim().length > 0 && d.goal.length < 16000;
}

export async function repairDraft(plan: AppRuntime): Promise<RepairDraft> {
  if (plan.state !== 'failed' || !plan.sessionId) throw new Error('当前没有可提交的失败记录。');
  const query = new URLSearchParams({ sessionId: plan.sessionId });
  const response = await fetch(endpoint(plan.runId) + '/repair-draft?' + query, {
    cache: 'no-store', signal: AbortSignal.timeout(12_000),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRepairDraft(data) || data.sessionId !== plan.sessionId ||
      data.runId !== plan.runId || data.commit !== plan.commit) {
    throw new Error('未能核对本次失败的修复草稿，请刷新后重试。');
  }
  return { goal: data.goal, sessionId: data.sessionId, commit: data.commit, runId: data.runId };
}
