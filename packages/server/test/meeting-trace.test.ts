import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NodeFacts, RunFacts } from '@orchestrator/core';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { decisionRunFor, registerMeetingTrace } from '../src/meeting-trace.js';
import { Meetings } from '../src/meetings.js';
import { projectRunPath } from '../src/project-files.js';
import { RunStore } from '../src/store.js';

const at = '2026-12-17T09:00:00.000Z';
const path = 'src/booking.json';
const commit = 'a'.repeat(40), revision = 'v1';
const meetingId = 'meeting-a1';
const task = {
  id: 'T1', title: '核验并发预约', owner: '验收', state: 'ready', artifacts: [path],
  issueIds: ['I-1'], acceptance: [{ procedure: '同时预约同一设备', expected: '只成功一次' }],
};
function handoff(tasks = [task]) {
  return { mode: 'confirmed', meetings: [{ meetingId, title: '设备预约', checkedAt: at, review: {
    number: 2, revision: 1, phase: 'delivered', outcome: 'converged',
    issues: [{ id: 'I-1', title: '预约冲突', impact: 'blocking', sources: ['private-source'] }],
    openIssueIds: [], plan: { tasks, summary: 'private-summary' }, evidence: ['private-evidence'],
  } }] };
}
function node(id = 'booking'): NodeFacts {
  return {
    id, type: 'implement', title: '编写接口', description: 'private-description', files: [path],
    dependsOn: [], attempts: 1, maxAttempts: 2, finishedAt: at, deliverables: [{ path }],
    publishedCommit: commit, delivery: { revision, files: [{ path, bytes: 7 }], fileCount: 1, removed: [] },
    verification: { rule: 'nonempty-files-v1', status: 'passed', at, commit, revision,
      checks: [{ status: 'passed', path, bytes: 7, reason: 'private-message' }] },
  };
}

let root: string, app: ReturnType<typeof Fastify>, store: RunStore, meetings: Meetings;
const runner = { run: vi.fn() };
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orch-trace-')));
  app = Fastify();
  store = await RunStore.open(join(root, 'data', 'events.jsonl'));
  meetings = new Meetings(join(root, 'data'), runner, () => [], () => {});
  registerMeetingTrace(app, store, meetings, z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/i));
});
afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
  expect(runner.run).not.toHaveBeenCalled();
});

async function add(id: string, nodes = [node()], data = handoff(), patch: Partial<RunFacts> = {}) {
  const raw = JSON.stringify(data);
  const run: RunFacts = {
    id, title: id, summary: 'private-summary', goal: 'private-goal', specVersion: 'v1',
    workspaceRoot: root, createdAt: at, stage: 'execute', frozenAt: at, sourceMeetingId: meetingId,
    meetingHandoff: { hash: createHash('sha256').update(raw).digest('hex'), mode: 'formal' },
    nodeOrder: nodes.map(n => n.id), nodes: Object.fromEntries(nodes.map(n => [n.id, n])), ...patch,
  };
  await store.registerProjectRun(id, root);
  await store.emit({ type: 'run.created', at, runId: id, run });
  const file = await projectRunPath(root, id, 'meeting-handoff.json');
  await writeFile(file, raw);
  return file;
}

const read = async (id: string) => (await app.inject('/api/runs/' + id + '/meeting-trace')).json();
const links = async (id: string) => (await read(id)).meetings[0].tasks[0].links;
it('从冻结约定连到唯一实施节点与同版检查，不暴露原始证据、不写入事件', async () => {
  const file = await add('run');
  const res = await app.inject('/api/runs/run/meeting-trace');
  expect(res.statusCode).toBe(200);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.body).not.toContain('private-');
  expect(res.json()).toMatchObject({ runId: 'run', mode: 'formal', unavailable: false, meetings: [
    { meetingId, current: 'unknown', tasks: [{ ...task, links: [
      { nodeId: 'booking', path, evidence: { commit, revision, status: 'passed' } },
    ] }] },
  ] });
  expect(await readFile(file, 'utf8')).toEqual(JSON.stringify(handoff()));
  expect(store.eventsForRun('run')).toHaveLength(1);
});

it('交付核对不借用别的版本、文件、摘要或无效清单；同一文件任一失败优先', async () => {
  const variants = [node(), node(), node(), node(), node(), node()];
  variants[0]!.verification!.revision = 'v2';
  variants[1]!.verification!.commit = 'b'.repeat(40);
  variants[2]!.verification!.checks[0]!.path = 'other.json';
  variants[3]!.verification!.checks = [];
  variants[4]!.delivery!.files[0]!.path = 'elsewhere.json';
  variants[5]!.delivery!.files[0]!.bytes = 2;
  for (const [index, value] of variants.entries()) {
    const id = 'r' + index;
    await add(id, [value]);
    expect(await links(id)).toEqual([{ path, nodeId: value.id }]);
  }
  const mixed = node();
  mixed.verification!.checks.push({ path, status: 'failed', blocking: false, reason: '字段不符' });
  await add('mixed', [mixed]);
  expect(await links('mixed')).toMatchObject([{ evidence: { status: 'failed', commit, revision } }]);
});

it('同名、同编号、大小写别名、删除、重复归属或未冻结均不能生成任务链接', async () => {
  const alias = node('T1');
  alias.title = task.title;
  alias.deliverables = [{ path: path.toUpperCase() }];
  const deletion = node();
  deletion.deliverables = [{ path, kind: 'remove' }];
  await add('alias', [alias]);
  await add('ambiguous', [node(), alias]);
  await add('deletion', [deletion]);
  await add('shared', [node()], handoff([task, { ...task, id: 'T2' }]));
  await add('draft', [node()], handoff(), { frozenAt: undefined });
  for (const id of ['alias', 'ambiguous', 'deletion', 'shared', 'draft']) expect(await links(id)).toEqual([]);
});

it('拒绝串会、被改写、缺失的交接；普通运行不误取目录中的文件', async () => {
  const file = await add('changed');
  await writeFile(file, JSON.stringify(handoff([{ ...task, owner: '被改写' }])));
  await add('wrong', [node()], handoff(), { sourceMeetingId: 'meeting-b' });
  const missing = await add('missing');
  await rm(missing);
  for (const id of ['changed', 'wrong', 'missing']) expect(await read(id)).toMatchObject({ meetings: [], unavailable: true });
  await add('ordinary', [], handoff(), { sourceMeetingId: undefined, meetingHandoff: undefined });
  expect(await read('ordinary')).toMatchObject({ meetings: [], unavailable: false });
  expect((await app.inject('/api/runs/constructor/meeting-trace')).statusCode).toBe(404);
  expect((await app.inject('/api/runs/ordinary/meeting-trace?source=x')).statusCode).toBe(400);
});

it('旧运行必须逐项匹配在库原件；同轮变更不能冒充原决议', async () => {
  const legacy = { meetingHandoff: undefined };
  await add('old', [node()], handoff(), legacy);
  const room = handoff().meetings[0]!;
  await add('pinned');
  expect((await read('old')).unavailable).toBe(true);
  const index = join(root, 'data', 'meetings'), directory = join(root, '.workflow-orchestrator', 'meetings', meetingId);
  await mkdir(index, { recursive: true });
  await mkdir(directory, { recursive: true });
  await writeFile(join(index, meetingId + '.json'), JSON.stringify({ root }));
  async function update(focused: typeof room.review) {
    await writeFile(join(directory, 'meeting.json'), JSON.stringify({
      workspaceRoot: root, id: meetingId, title: room.title, revision: 1, status: 'complete', round: 2,
      messages: [], turns: [], updatedAt: at, report: '方案', focused,
    }));
    await meetings.load();
  }
  await update(room.review);
  expect((await read('old')).meetings[0].current).toBe('same');
  await update(handoff([{ ...task, owner: '另一位' }]).meetings[0]!.review);
  expect(await read('old')).toMatchObject({ meetings: [], unavailable: true });
  expect((await read('pinned')).meetings[0]).toMatchObject({ current: 'changed', tasks: [{ owner: '验收' }] });
});

it('正式直接运行优先，不被提前拆解、更新的访谈或试运行遮住', async () => {
  await add('direct');
  const newer = { createdAt: '2026-12-18T01:00:00.000Z' };
  await add('run-early-test', [], handoff(), { ...newer, meetingHandoff: undefined });
  await add('interview', [], handoff(), { ...newer, sourceMeetingId: undefined, sourceMeetingIds: [meetingId],
    meetingHandoff: { hash: '', mode: 'interview' } });
  await add('trial', [], handoff(), { ...newer, meetingHandoff: { hash: '', mode: 'trial' } });
  expect(decisionRunFor(store, meetingId)).toBe('direct');
});
