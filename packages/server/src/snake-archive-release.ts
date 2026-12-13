import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { projectRunPath, readOptional, writeAtomic } from './project-files.js';
import { runFixedBrowserBehavior } from './snake-live-behavior.js';
import { browserChecks, browserSnapshotSha256, snakeBehaviorEvidence } from './snake-behavior-comparison.js';

export const SNAKE_ARCHIVE_RUN = 'run-mxgb631f-1a923e1b';
const profile = 'snake-browser-wall-v1';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const revision = z.string().uuid();
const binding = z.object({ commit, revision, zipSha256: hash });
const stored = z.object({
  profile: z.literal(profile), enabledAt: z.string(),
  receipt: z.object({
    binding, checkedAt: z.string(), status: z.enum(['passed', 'failed']),
  }).optional(),
});
type Stored = z.infer<typeof stored>;
type Binding = z.infer<typeof binding>;
type Candidate = { root: string; runId: string; revision?: string; integrationCommit?: string };
type LiveReceipt = Awaited<ReturnType<typeof runFixedBrowserBehavior>> & {
  schema: 'workflow-browser-evidence/v1'; source: 'fresh-windows-edge'; profile: typeof profile;
  finishedAt: string; humanApproval: 'unchanged';
};
export type ReleaseGateStatus = {
  status: 'disabled' | 'pending' | 'blocked' | 'failed' | 'stale' | 'passed';
  profile: typeof profile; message: string; eligible: boolean;
  binding?: Binding; checkedAt?: string; browserSnapshotSha256?: string; checks?: string[];
};

const trustedFixture = {
  commit: '6a6865221853146b309984b801b17c43e732072d',
  revision: 'a3462b37-f9ee-4ece-a994-a2117bb227ad',
  zipSha256: '384ff4152cd34158f9b67df608db6398e89c480b0154f0b1b2d72edcafb90c80',
};
const checks = [...browserChecks];
const status = (state: ReleaseGateStatus['status'], message: string, extra?: Partial<ReleaseGateStatus>): ReleaseGateStatus =>
  ({ status: state, profile, message, eligible: true, ...extra });
const LIMIT = 1024 * 1024;

function sameBinding(a: Binding, b: Binding) {
  return a.commit === b.commit && a.revision === b.revision && a.zipSha256 === b.zipSha256;
}

// ZIPs in this fixed pilot are small. Hash exactly the immutable bytes sent to the client,
// rather than validating a pathname and later streaming a potentially changed file.
async function boundedZip(path: string) {
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > LIMIT) throw new Error('无有效的小型静态归档 ZIP。');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset !== stat.size) throw new Error('核对期间 ZIP 发生变化。');
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export class SnakeArchiveReleaseGate {
  private changing = new Set<string>();
  private liveBusy = false;
  private liveReceipt?: { binding: Binding } & LiveReceipt;
  constructor(private readonly trusted: Binding = trustedFixture) {}

  private async file(input: Candidate) {
    return projectRunPath(input.root, input.runId, 'snake-archive-release.json');
  }

  private async load(input: Candidate): Promise<Stored | undefined> {
    const data = await readOptional(await this.file(input));
    return data === undefined ? undefined : stored.parse(JSON.parse(data));
  }

  private async snapshot(input: Candidate) {
    const id = revision.parse(input.revision);
    // The legacy trusted run didn't journal a merge commit. Its original delivery
    // manifest provides that association; it must agree with the pinned revision.
    const manifest = z.object({ revision, commit }).parse(JSON.parse(
      await readOptional(await projectRunPath(input.root, input.runId, 'output', 'current.json')) ?? 'null'));
    if (manifest.revision !== id || (input.integrationCommit && input.integrationCommit !== manifest.commit)) {
      throw new Error('集成提交和交付清单不一致。');
    }
    const bytes = await boundedZip(await projectRunPath(input.root, input.runId, 'output', id + '.zip'));
    return { bytes, binding: { commit: manifest.commit, revision: id, zipSha256: createHash('sha256').update(bytes).digest('hex') } };
  }

  async inspect(input: Candidate): Promise<{ status: ReleaseGateStatus; bytes?: Buffer }> {
    if (input.runId !== SNAKE_ARCHIVE_RUN) return { status: status('disabled', '', { eligible: false }) };
    if (this.changing.has(input.root)) return { status: status('pending', '正在写入归档发布状态。') };
    try {
      const enabled = await this.load(input);
      if (!enabled) return { status: status('disabled', '可选择用固定归档证据约束 ZIP 下载。') };
      if (!enabled.receipt) return { status: status('pending', '缺少归档行为凭据，ZIP 下载已暂缓。') };
      const { bytes, binding } = await this.snapshot(input);
      const checkedAt = enabled.receipt.checkedAt;
      if (!sameBinding(enabled.receipt.binding, binding)) return { status: status('stale', '当前 ZIP 或交付版本已改变，旧凭据不可复用。', { binding, checkedAt }) };
      if (enabled.receipt.status !== 'passed' || !sameBinding(this.trusted, binding)) {
        return { status: status('failed', '与已通过的 tcs2 固定归档不一致，ZIP 下载已拦截。', { binding, checkedAt }) };
      }
      return { status: status('passed', '与固定归档一致，复用该归档的 Edge 行为凭据。', { binding, checkedAt, browserSnapshotSha256, checks }), bytes };
    } catch {
      return { status: status('blocked', '无法核对归档、清单或凭据，ZIP 下载已拦截。') };
    }
  }

  async compareFixedBehavior(input: Candidate) {
    if (input.runId !== SNAKE_ARCHIVE_RUN) return undefined;
    const { binding } = await this.snapshot(input);
    if (!sameBinding(trustedFixture, binding)) return undefined;
    const live = this.liveReceipt;
    return { binding, ...snakeBehaviorEvidence(), archiveMatchedAt: new Date().toISOString(),
      live: live && sameBinding(live.binding, binding) ? live : undefined };
  }

  async runFixedBehavior(input: Candidate) {
    if (input.runId !== SNAKE_ARCHIVE_RUN || this.liveBusy) return undefined;
    this.liveBusy = true;
    try {
      const { bytes, binding } = await this.snapshot(input);
      if (!sameBinding(trustedFixture, binding)) return undefined;
      // Never launch a browser for a non-pinned ZIP or read from its pathname again.
      const live = await runFixedBrowserBehavior(bytes);
      const current = await this.snapshot(input);
      if (!sameBinding(current.binding, binding)) return undefined;
      const receipt: LiveReceipt & { binding: Binding } = { schema: 'workflow-browser-evidence/v1' as const, source: 'fresh-windows-edge' as const,
        binding, profile, finishedAt: new Date().toISOString(), ...live, humanApproval: 'unchanged' as const };
      this.liveReceipt = receipt;
      return receipt;
    } finally {
      this.liveBusy = false;
    }
  }

  async apply(input: Candidate, action: 'enable' | 'verify') {
    if (input.runId !== SNAKE_ARCHIVE_RUN || !input.revision || this.changing.has(input.root)) {
      throw new Error('仅已集成的 tcs2 固定归档支持此核验，或另一操作正在进行。');
    }
    this.changing.add(input.root);
    try {
      const current = await this.load(input);
      if (action === 'enable' && !current) {
        const enabled: Stored = { profile, enabledAt: new Date().toISOString() };
        await writeAtomic(await this.file(input), JSON.stringify(enabled) + '\n');
      } else if (action === 'verify') {
        if (!current) throw new Error('请先启用固定归档核验。');
        const { binding } = await this.snapshot(input);
        const receipt: Stored['receipt'] = { binding, checkedAt: new Date().toISOString(),
          status: sameBinding(this.trusted, binding) ? 'passed' : 'failed' };
        await writeAtomic(await this.file(input), JSON.stringify({ ...current, receipt }) + '\n');
      }
    } finally {
      this.changing.delete(input.root);
    }
    return (await this.inspect(input)).status;
  }
}
