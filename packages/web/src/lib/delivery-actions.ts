import { getActor } from './identity';

export type LauncherMode =
  | 'fullstack'
  | 'vite'
  | 'static'
  | 'fastapi'
  | 'node'
  | 'python'
  | 'unsupported';

export const launcherModeLabels: Record<LauncherMode, string> = {
  fullstack: '前后端应用',
  vite: 'Vite 应用',
  static: '静态网页',
  fastapi: 'FastAPI 服务',
  node: 'Node 应用',
  python: 'Python 程序',
  unsupported: '未识别应用入口',
};

export interface DeliveryScriptInfo {
  mac?: string;
  windows?: string;
  currentPlatform: string;
  currentScript?: string;
  launcherMode: LauncherMode;
  hasScripts: boolean;
  canPreview: boolean;
  reason?: string;
}

export interface DeliveryLogLine {
  at: string;
  source: string;
  text: string;
}

export interface DeliveryTerminalStatus {
  state: 'idle' | 'starting' | 'running' | 'failed' | 'stopped';
  sessionId?: string;
  script?: string;
  url?: string;
  targetUrl?: string;
  error?: string;
  logs: DeliveryLogLine[];
}

export interface DeliveryPackagerStatus {
  supported: boolean;
  strategy: 'project-script' | 'electron-wrapper' | 'verified-windows' | 'unsupported';
  packageFingerprint?: string;
  strategyLabel: string;
  mode: LauncherMode;
  detectedScript?: string;
  reason?: string;
  state: 'idle' | 'packaging' | 'completed' | 'failed';
  jobId?: string;
  startedAt?: string;
  finishedAt?: string;
  outputDir?: string;
  artifactPath?: string;
  launcherPath?: string;
  artifactKind?: 'app' | 'exe' | 'dir' | 'zip';
  zipPath?: string;
  error?: string;
  logs: DeliveryLogLine[];
}

export interface DeliveryActionsSnapshot {
  runId: string;
  generation?: number;
  parentRunId?: string;
  revision: string;
  commit: string;
  title: string;
  directory: string;
  scripts: DeliveryScriptInfo;
  terminal: DeliveryTerminalStatus;
  packager: DeliveryPackagerStatus;
}

const validId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(s);

function endpoint(runId: string) {
  if (!validId(runId)) throw new Error('运行编号不可用。');
  return '/api/runs/' + encodeURIComponent(runId) + '/delivery-actions';
}

function isLogs(value: unknown): value is DeliveryLogLine[] {
  return (
    Array.isArray(value) &&
    value.every(
      (line) =>
        line &&
        typeof line.at === 'string' &&
        typeof line.source === 'string' &&
        typeof line.text === 'string',
    )
  );
}

export function isDeliveryActions(value: unknown, runId: string, generation?: number): value is DeliveryActionsSnapshot {
  const data = value as DeliveryActionsSnapshot;
  return (
    Boolean(data) &&
    data.runId === runId &&
    (generation === undefined || data.generation === generation) &&
    typeof data.revision === 'string' &&
    typeof data.directory === 'string' &&
    Boolean(data.scripts) &&
    typeof data.scripts.launcherMode === 'string' &&
    Boolean(data.terminal) &&
    ['idle', 'starting', 'running', 'failed', 'stopped'].includes(data.terminal.state) &&
    isLogs(data.terminal.logs) &&
    Boolean(data.packager) &&
    ['idle', 'packaging', 'completed', 'failed'].includes(data.packager.state) &&
    isLogs(data.packager.logs)
  );
}

export function terminalPreviewUrl(terminal: DeliveryTerminalStatus, parentPort: string): string | undefined {
  if (terminal.state !== 'running' || !terminal.sessionId || typeof terminal.url !== 'string') return undefined;
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/$/.exec(terminal.url)?.[1];
  if (!port || Number(port) < 1024 || Number(port) > 65535 || port === parentPort) return undefined;
  return terminal.url;
}

async function parseSnapshot(response: Response, runId: string, generation?: number): Promise<DeliveryActionsSnapshot> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof body?.message === 'string' && body.message ? body.message : '请求失败，请刷新后重试。');
  }
  if (!isDeliveryActions(body, runId, generation)) {
    throw new Error('返回的交付运行信息格式无效。');
  }
  return body;
}

function actorHeaders() {
  return {
    'Content-Type': 'application/json',
    'X-Actor': encodeURIComponent(getActor()),
  };
}

export async function readDeliveryActions(runId: string, signal?: AbortSignal, generation?: number): Promise<DeliveryActionsSnapshot | null> {
  const response = await fetch(endpoint(runId), {
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(12_000),
  });
  if (response.status === 404) return null;
  return parseSnapshot(response, runId, generation);
}

export async function startTerminalPreview(runId: string, revision: string): Promise<DeliveryActionsSnapshot> {
  const response = await fetch(endpoint(runId) + '/terminal/start', {
    method: 'POST',
    headers: actorHeaders(),
    body: JSON.stringify({ revision }),
    signal: AbortSignal.timeout(25_000),
  });
  return parseSnapshot(response, runId);
}

export async function stopTerminalPreview(runId: string, sessionId: string): Promise<DeliveryActionsSnapshot> {
  const response = await fetch(endpoint(runId) + '/terminal/stop', {
    method: 'POST',
    headers: actorHeaders(),
    body: JSON.stringify({ sessionId }),
    signal: AbortSignal.timeout(20_000),
  });
  return parseSnapshot(response, runId);
}

export async function startDesktopPackage(runId: string, revision: string, packageFingerprint?: string): Promise<DeliveryActionsSnapshot> {
  const response = await fetch(endpoint(runId) + '/package', {
    method: 'POST',
    headers: actorHeaders(),
    body: JSON.stringify({ revision, ...(packageFingerprint ? {packageFingerprint} : {}) }),
    signal: AbortSignal.timeout(25_000),
  });
  return parseSnapshot(response, runId);
}

export async function openDeliveryFolder(
  runId: string,
  revision: string,
  target: 'delivery' | 'package',
): Promise<void> {
  const response = await fetch(endpoint(runId) + '/open-folder', {
    method: 'POST',
    headers: actorHeaders(),
    body: JSON.stringify({ revision, target }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.message === 'string' && body.message ? body.message : '无法打开本地目录。');
  }
}

export async function launchPackagedApp(runId: string, revision: string, jobId: string): Promise<void> {
  const response = await fetch(endpoint(runId) + '/launch-packaged', {
    method: 'POST',
    headers: actorHeaders(),
    body: JSON.stringify({ revision, jobId }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.message === 'string' && body.message ? body.message : '无法启动已打包的桌面程序。');
  }
}
