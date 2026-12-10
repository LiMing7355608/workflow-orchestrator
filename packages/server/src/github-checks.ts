import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const slug = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const sha = /^[0-9a-f]{40}$/i;
const name = z.string().min(1).max(300);
const repo = z.string().refine(value => value.split('/').length === 2 && value.split('/').every(safeSlug));
const prSchema = z.object({
  state: z.enum(['open', 'closed']), merged: z.boolean(),
  head: z.object({ sha: z.string().regex(sha), ref: z.string().optional(), repo: z.object({ full_name: repo }).nullable() }),
  mergeable: z.boolean().nullable().optional(), mergeable_state: z.string().optional(),
});
const runsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(z.object({
    id: z.number().int(), name, status: z.string(), conclusion: z.string().nullable(),
  })).max(100),
});
const statusesSchema = z.object({
  total_count: z.number().int().nonnegative(),
  statuses: z.array(z.object({ id: z.number().int(), context: name, state: z.string() })).max(100),
});
const failed = new Set(['failure', 'timed_out', 'startup_failure', 'action_required', 'stale']);
const skipped = new Set(['neutral', 'skipped', 'cancelled']);
function safeSlug(value: string) { return slug.test(value) && value !== '.' && value !== '..'; }
export type CheckState = 'failed' | 'pending' | 'passed' | 'skipped' | 'unknown';

export function parsePullUrl(value: string) {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]{0,11})(?:\/(?:checks|files|commits)?)?\/?(?:[?#][^\s]*)?$/.exec(value.trim());
  if (!match || !safeSlug(match[1]!) || !safeSlug(match[2]!)) return;
  const repository = match[1] + '/' + match[2];
  const number = Number(match[3]);
  return { repository, number, url: 'https://github.com/' + repository + '/pull/' + number };
}

class GithubReadError extends Error {
  constructor(readonly status: number) { super('GitHub HTTP ' + status); }
}

async function read(path: string, request: typeof fetch) {
  const result = await request('https://api.github.com' + path, {
    method: 'GET',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Workflow-Orchestrator-ReadOnly' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) throw new GithubReadError(result.status);
  // Bound data before JSON parsing even if the remote server omits Content-Length.
  const reader = result.body?.getReader();
  if (!reader) throw new Error('Missing GitHub response body');
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > 4 * 1024 * 1024) throw new Error('GitHub response too large');
      pieces.push(item.value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(pieces).toString('utf8')) as unknown;
}

// GitHub returns submitted reviews chronologically. Comments and drafts do not cancel
// an earlier request; dismissal or approval supersedes a previous request by that reviewer.
// Unknown identity/state or an unbounded result must not be displayed as zero blockers.
function reviewChangeCount(raw: unknown, headSha:string): number | null {
  const parsed = z.array(z.object({
    user: z.object({ id: z.number().int().positive() }), commit_id:z.string().regex(sha).nullable(),
    state: z.enum(['APPROVED','CHANGES_REQUESTED','COMMENTED','DISMISSED','PENDING']),
  })).max(100).safeParse(raw);
  if (!parsed.success || parsed.data.length === 100) return null;
  const decisions = new Map<number, boolean>();
  for (const review of parsed.data) {
    if (review.state !== 'COMMENTED' && review.state !== 'PENDING')
      decisions.set(review.user.id, review.state === 'CHANGES_REQUESTED' && review.commit_id?.toLowerCase()===headSha.toLowerCase());
  }
  return [...decisions.values()].filter(Boolean).length;
}

function checkState(status: string, conclusion: string | null): CheckState {
  if (status !== 'completed') return 'pending';
  if (conclusion === 'success') return 'passed';
  if (conclusion && failed.has(conclusion)) return 'failed';
  if (conclusion && skipped.has(conclusion)) return 'skipped';
  return 'unknown';
}

export async function inspectPullChecks(pr: NonNullable<ReturnType<typeof parsePullUrl>>, request: typeof fetch = fetch) {
  const pullPath = '/repos/' + pr.repository + '/pulls/' + pr.number;
  const pull = prSchema.parse(await read(pullPath, request));
  const commit = '/repos/' + (pull.head.repo?.full_name ?? pr.repository) + '/commits/' + pull.head.sha;
  const settled = await Promise.allSettled([
    read(commit + '/check-runs?filter=latest&per_page=100', request).then(data => runsSchema.parse(data)),
    read(commit + '/status?per_page=100', request).then(data => statusesSchema.parse(data)),
    read(pullPath + '/reviews?per_page=100', request).then(raw=>reviewChangeCount(raw,pull.head.sha)),
  ] as const);
  const [runs, statuses, reviews] = settled;
  if (runs.status === 'rejected' && statuses.status === 'rejected' && reviews.status === 'rejected') throw runs.reason;
  const a = runs.status === 'fulfilled' ? runs.value : undefined;
  const b = statuses.status === 'fulfilled' ? statuses.value : undefined;
  const checks = [
    ...(a?.check_runs.map(c => ({
      id: 'check:' + c.id, name: c.name, state: checkState(c.status, c.conclusion), detail: c.conclusion ?? c.status,
    })) ?? []),
    ...(b?.statuses.map(c => ({
      id: 'status:' + c.id, name: c.context,
      state: (c.state === 'failure' || c.state === 'error' ? 'failed' : c.state === 'success' ? 'passed' :
        c.state === 'pending' ? 'pending' : 'unknown') as CheckState,
      detail: c.state,
    })) ?? []),
  ];
  return {
    ...pr, headSha: pull.head.sha, state: pull.merged ? 'merged' as const : pull.state,
    headRef: pull.head.ref && /^[A-Za-z0-9._/-]{1,200}$/.test(pull.head.ref) ? pull.head.ref : null,
    mergeability: (pull.mergeable === false || pull.mergeable_state === 'dirty' ? 'conflict' :
      pull.mergeable === true ? 'mergeable' : 'unknown') as 'conflict'|'mergeable'|'unknown',
    reviewChanges: reviews.status === 'fulfilled' ? reviews.value : null,
    checkedAt: new Date().toISOString(),
    partial: !a || !b || a.total_count > a.check_runs.length || b.total_count > b.statuses.length,
    checks,
  };
}

export function registerGithubChecks(app: FastifyInstance, request?: typeof fetch) {
  app.get<{ Querystring: { url?: string } }>('/api/github/pr-checks', async (req, reply) => {
    const url = req.query.url;
    const pr = typeof url === 'string' && url.length <= 700 ? parsePullUrl(url) : undefined;
    if (!pr) return reply.code(400).send({ error: 'invalid_pull_url', message: '请输入完整的 https://github.com/组织/仓库/pull/编号 链接。' });
    reply.header('Cache-Control', 'no-store');
    try {
      return await inspectPullChecks(pr, request);
    } catch (error) {
      const code = error instanceof GithubReadError ? error.status : 0;
      const message = code === 404 ? '找不到此 PR，或者它不是公开可读的。' :
        code === 403 || code === 429 ? 'GitHub 暂时限制读取次数，请稍后再试。' :
          '暂时读不到 GitHub 检查结果，请检查网络后重试。';
      return reply.code(code === 404 ? 404 : 502).send({ error: 'github_checks_unavailable', message });
    }
  });
}
