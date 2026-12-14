import type { NodeStatus, NodeType, RunStatus } from '../types/workflow';

export const relations = {
  parent: '直接上轮', child: '直接下轮', sibling: '同一上轮', meeting: '同一会议', workspace: '同一工作目录',
};
export const differences = {
  status: '状态', attempts: '尝试次数', dependencies: '依赖关系', assignment: '任务分配',
  verification: '交付核验', definition: '任务定义',
};
export const checks = { passed: '规则通过', failed: '规则未通过', stale: '凭证已过期', unverified: '未核验' };
export const matches = { changed: '记录有变', replaced: '定义有变', added: '仅目标', removed: '仅基准', same: '所列项相同' };

type Relation = keyof typeof relations;
type Run = { id: string; title: string; status: RunStatus; updatedAt: string; nodeCount: number };
type Side = Run & { completed: number; failed: number; attempts: number; edges: number; verified: number };
export type CandidateList = { candidates: (Run & { relation: Relation })[]; truncated: boolean };
export type TaskSummary = {
  title: string; type: NodeType; status: NodeStatus; attempts: number;
  dependencies: number; verification: keyof typeof checks;
};
export type ComparisonRow = {
  nodeId: string; before?: TaskSummary; after?: TaskSummary;
  match: keyof typeof matches; changes: (keyof typeof differences)[];
};
export type RunComparison = {
  relation: Relation; rulesChanged: boolean; baseline: Side; current: Side; rows: ComparisonRow[];
};

type Failure = 'invalid' | 'unavailable' | 'too_large' | 'offline' | 'inconsistent';
export type ComparisonRead<T> = { status: 'ready'; value: T } | { status: Failure };

export const validRunId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);

// Preserve explicit errors instead of silently substituting the latest related run.
export function readBaseline(id: string, params: URLSearchParams) {
  const values = params.getAll('baseline');
  if (values.length === 0) return undefined;
  return values.length === 1 && validRunId(values[0]) && values[0] !== id ? values[0] : null;
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const validRun = (r: Run) => validRunId(r?.id) && typeof r.title === 'string' && count(r.nodeCount) &&
  ['draft', 'running', 'waiting_for_boss', 'completed', 'paused', 'failed'].includes(r.status) &&
  typeof r.updatedAt === 'string' && (r.updatedAt === '' || Number.isFinite(Date.parse(r.updatedAt)));

function validList(data: CandidateList, id: string) {
  return Array.isArray(data?.candidates) && data.candidates.length <= 100 && typeof data.truncated === 'boolean' &&
    data.candidates.every(r => validRun(r) && Object.hasOwn(relations, r.relation) && r.id !== id) &&
    new Set(data.candidates.map(r => r.id)).size === data.candidates.length;
}

const validSide = (r: Side, id: string) => validRun(r) && r.id === id && r.nodeCount <= 500 &&
  [r.completed, r.failed, r.attempts, r.edges, r.verified].every(count) &&
  r.completed + r.failed <= r.nodeCount && r.verified <= r.nodeCount;

const validTask = (n: TaskSummary | undefined) => typeof n?.title === 'string' &&
  ['implement', 'review', 'approval', 'route'].includes(n.type) &&
  ['pending','ready','running','completed','failed','waiting_approval','retry','interrupted'].includes(n.status) &&
  count(n.attempts) && count(n.dependencies) && Object.hasOwn(checks, n.verification);

function validRow(row: ComparisonRow) {
  if (!validRunId(row?.nodeId) || !Object.hasOwn(matches, row.match) ||
      !Array.isArray(row.changes) || !row.changes.every(key => Object.hasOwn(differences, key))) return false;
  return (row.match === 'added' ? row.before === undefined : validTask(row.before)) &&
    (row.match === 'removed' ? row.after === undefined : validTask(row.after));
}

function consistent(rows: ComparisonRow[], key: 'before' | 'after', side: Side) {
  let nodes = 0, attempts = 0, edges = 0, completed = 0, failed = 0, verified = 0;
  for (const row of rows) {
    const task = row[key];
    if (!task) continue;
    nodes++;
    attempts += task.attempts;
    edges += task.dependencies;
    if (task.status === 'completed') completed++;
    if (task.status === 'failed') failed++;
    if (task.verification === 'passed') verified++;
  }
  return nodes === side.nodeCount && completed === side.completed && failed === side.failed &&
    attempts === side.attempts && edges === side.edges && verified === side.verified;
}

function validPair(data: RunComparison, id: string, baseline: string) {
  return validSide(data?.baseline, baseline) && validSide(data.current, id) &&
    Object.hasOwn(relations, data.relation) && typeof data.rulesChanged === 'boolean' &&
    Array.isArray(data.rows) && data.rows.length <= 1000 && data.rows.every(validRow) &&
    new Set(data.rows.map(row => row.nodeId)).size === data.rows.length &&
    consistent(data.rows, 'before', data.baseline) && consistent(data.rows, 'after', data.current);
}

async function read<T>(id: string, baseline: string | undefined, valid: (data: T) => boolean,
  signal: AbortSignal): Promise<ComparisonRead<T>> {
  if (!validRunId(id) || (baseline !== undefined && (!validRunId(baseline) || id === baseline))) return { status: 'invalid' };
  const query = baseline ? '?' + new URLSearchParams({ baseline }) : '';
  try {
    const response = await fetch('/api/runs/' + encodeURIComponent(id) + '/compare' + query, {
      cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (response.status === 400) return { status: 'invalid' };
    if ([403, 404, 409].includes(response.status)) return { status: 'unavailable' };
    if (response.status === 413) return { status: 'too_large' };
    if (!response.ok) return { status: 'offline' };
    const data: T = await response.json().catch(() => null);
    return valid(data) ? { status: 'ready', value: data } : { status: 'inconsistent' };
  } catch {
    return { status: 'offline' };
  }
}

export const readCandidates = (id: string, signal: AbortSignal) =>
  read<CandidateList>(id, undefined, data => validList(data, id), signal);
export const readComparison = (id: string, baseline: string, signal: AbortSignal) =>
  read<RunComparison>(id, baseline, data => validPair(data, id, baseline), signal);

export type Filter = keyof typeof matches | 'all' | 'attention';
export function matchesFilter(row: ComparisonRow, filter: Filter) {
  if (filter === 'attention') {
    const task = row.after;
    return !!task && (['failed', 'waiting_approval', 'interrupted', 'retry'].includes(task.status) ||
      task.verification === 'failed' || task.verification === 'stale');
  }
  return filter === 'all' || row.match === filter;
}
