import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { DEFAULT_AGENT_PROFILES, type AgentProfile, type AgentRunner, type AgentRunRequest, type AgentRunResult } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { Meetings } from '../src/meetings.js';
import { ModelPool } from '../src/model-pool.js';
import { registerMeetingRoutes } from '../src/meeting-routes.js';
import { MeetingCallReceipts, meetingUsageView, newMeetingUsage } from '../src/meeting-token-usage.js';
import { CodeBuddyPublicStream } from '../src/runners/codebuddy.js';
import { OpenCodePublicStream } from '../src/runners/spawn-public.js';
import { PROJECT_DATA } from '../src/project-files.js';

const profile: AgentProfile = { ...DEFAULT_AGENT_PROFILES.find(agent => agent.id === 'opencode')!, enabled: true, availability: 'ready' };
const actor = { agentId: profile.id, model: 'fixture/meeting-model' };
const reply = (output = '{"text":"有效的离线会议回复。"}'): AgentRunResult => ({ ok: true, output, exitCode: 0 });

async function harness(root: string, runner: AgentRunner, slots = 1) {
  const pool = new ModelPool(runner, { total: slots, perModel: slots }, () => actor.model, () => {});
  const meetings = new Meetings(join(root, 'state'), pool, () => [profile], () => {});
  await meetings.load();
  const app = fastify();
  registerMeetingRoutes(app, meetings, () => 'test-user', () => undefined, () => ({}), () => pool.snapshot().waiting);
  function make(title: string) {
    return app.inject({ method: 'POST', url: '/api/meetings', payload: {
      mode: 'manual', title, agenda: '核对离线会议调用。', workspaceRoot: root, host: actor,
      roles: [{ ...actor, name:'评审成员', responsibility:'核对方案', prompt:'' }],
    } }).then(res => {
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    });
  }
  const url = (id: string, suffix = '') => '/api/meetings/' + id + suffix;
  const get = async (id: string) => (await app.inject(url(id))).json();
  const usage = async (id: string) => {
    const res = await app.inject(url(id, '/token-usage'));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return res.json();
  };
  const post = (id: string, action: string, payload?: object) => app.inject({ method: 'POST', url: url(id, '/'+action), payload });
  const invite = (id: string) => post(id, 'invite', {role:'评审成员', text:'请复核本次方案。'});
  const close = async () => { await meetings.close(); await app.close(); };
  return { app, meetings, pool, get, make, usage, post, invite, close };
}
const wait = (assert: () => Promise<void> | void) => vi.waitFor(assert, {timeout: 8000, interval: 30});
const meetingPath = (root: string, id: string) => join(root, PROJECT_DATA, 'meetings', id, 'meeting.json');
function step(request: AgentRunRequest, id: string, total: number) {
  const stream = new OpenCodePublicStream(() => {}, request.onUsage);
  const line = JSON.stringify({type:'step_finish',part:{id,reason:'stop',tokens:{input:total-1,output:1,total,reasoning:0,cache:{read:0,write:0}}}})+'\n';
  stream.push(line.slice(0, 7));
  stream.push(line.slice(7) + line); // Same step is often replayed in a terminal frame.
  stream.finish();
}
const noCalls: AgentRunner = { run: async () => { throw new Error('read-only reload must not run any provider'); } };

it('keeps a separate admitted-call ledger across format repair, human retry, missing usage, explicit zero and restart', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-usage-')));
  let calls = 0;
  let late: AgentRunRequest['onUsage'];
  const runner: AgentRunner = { async run(request, chunk) {
    calls++;
    // Real OpenCode announces a provider-minted ID on the first frame; every retry requires it.
    chunk(JSON.stringify({type:'step_start',sessionID:request.sessionId ?? 'ses_'+request.nodeId})+'\n');
    if (calls === 1) {
      step(request, 'part-one-private', 17);
      step(request, 'part-two-private', 5);
      request.onUsage?.({source:'opencode', key:'unknown-step', tokens:{}});
      return reply('{"invalid":true}');
    }
    if (calls === 2) { step(request, 'part-one-private', 9); return reply(); }
    if (calls === 3) {
      step(request, 'part-one-private', 4);
      late = request.onUsage;
      return {ok:false, output:'', exitCode:1, error:'fixture failure'};
    }
    if (calls === 4) return reply();
    const stream = new CodeBuddyPublicStream(() => {}, 'CodeBuddy', request.onUsage);
    for (const total_tokens of [5, 0, 0]) stream.push(JSON.stringify({type:'result',result:'ok',usage:{total_tokens}})+'\n');
    return reply();
  } };
  let h = await harness(root, runner);
  try {
    const id = await h.make('会议 A');
    const another = await h.make('会议 B');
    const path = meetingPath(root, id);
    const bytes = await readFile(path, 'utf8');
    expect(await h.usage(id)).toMatchObject({tracked:0, reported:0, totalsReported:0, historyIncomplete:false, measurementIncomplete:false});
    expect((await h.usage(id)).total).toBeUndefined();
    expect(await readFile(path, 'utf8')).toBe(bytes);
    expect(calls).toBe(0);
    expect((await h.app.inject('/api/meetings/does-not-exist/token-usage')).statusCode).toBe(404);
    await h.invite(id);
    await wait(async () => {
      expect((await h.get(id)).status).toBe('paused');
      expect(await h.usage(id)).toMatchObject({tracked:2, reported:2, totalsReported:2, total:31, measurementIncomplete:true,
        rows:[{attempt:2, status:'completed', tokens:{total:9}}, {attempt:1,status:'completed',tokens:{total:22}}]});
    });
    const first = await h.get(id);
    expect(first.turns).toHaveLength(1);
    expect(first.turns[0].attempts).toBe(2);
    expect(first.tokenUsage).toBeUndefined();
    expect((await h.usage(another)).tracked).toBe(0);

    await h.invite(id);
    let failed: string = '';
    await wait(async () => {
      const turn = (await h.get(id)).turns.at(-1);
      expect(turn).toMatchObject({ status:'failed', canRetry:true });
      failed = turn.id;
    });
    let check = await h.usage(id);
    expect(check).toMatchObject({tracked:3, total:35, rows:[{attempt:1,status:'failed',tokens:{total:4}},{attempt:2},{attempt:1}]});
    late?.({source:'opencode',key:'late-private',tokens:{total:9000}});
    expect(await h.usage(id)).toEqual(check);
    expect((await h.post(id, 'turns/'+failed+'/decision', {decision:'retry'})).statusCode).toBe(200);
    await wait(async () => {
      expect((await h.get(id)).status).toBe('paused');
      const view = await h.usage(id);
      expect(view).toMatchObject({tracked:4,reported:3,totalsReported:3,total:35});
      expect(view.rows[0]).toMatchObject({attempt:2,status:'completed'});
    });
    expect((await h.usage(id)).rows[0].tokens).toBeUndefined();
    await h.invite(another);
    await wait(async () => expect(await h.usage(another)).toMatchObject({tracked:1,reported:1,totalsReported:1,total:0,measurementIncomplete:false}));
    expect((await h.usage(id)).tracked).toBe(4);
    check = await h.usage(id);
    expect(new Set(check.rows.map((row: {id:string}) => row.id)).size).toBe(4);
    const stored = await readFile(path, 'utf8');
    for (const secret of ['part-one-private','part-two-private','late-private']) {
      expect(stored).not.toContain(secret);
      expect(JSON.stringify(check)).not.toContain(secret);
    }
    expect(check.rows.every((row: object) => !('key' in row) && !('sessionId' in row) && !('prompt' in row))).toBe(true);
    await h.close();
    h = await harness(root, noCalls);
    expect(await h.usage(id)).toEqual(check);
    expect((await h.usage(another)).total).toBe(0);
    expect(calls).toBe(5);
    expect(await readFile(path, 'utf8')).toBe(stored);
  } finally { await h.close(); await rm(root, {recursive:true,force:true,maxRetries:4}); }
}, 25_000);

it('publishes progress, excludes dropped queue tickets, preserves cancelled receipts, and never mistakes old history for zero', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-queue-usage-')));
  const admitted: string[] = [];
  let h = await harness(root, { async run(request) {
    admitted.push(request.runId);
    step(request, 'same-step', 13);
    await new Promise<void>(resolve => {
      if (request.signal?.aborted) resolve();
      else request.signal?.addEventListener('abort', () => resolve(), {once:true});
    });
    return {ok:false,output:'',exitCode:null,cancelled:true};
  } });
  try {
    const running = await h.make('活动会议');
    const queued = await h.make('排队会议');
    await h.invite(running);
    await wait(async () => expect(await h.usage(running)).toMatchObject({tracked:1,reported:1,total:13,calls:{pending:1},measurementIncomplete:true}));
    // Streaming receipts are durably written before transport completion.
    expect(JSON.parse(await readFile(meetingPath(root,running),'utf8')).tokenUsage.rows[0]).toMatchObject({status:'pending',tokens:{total:13}});
    await h.invite(queued);
    await wait(() => expect(h.pool.snapshot(queued).waiting).toHaveLength(1));
    expect(await h.usage(queued)).toMatchObject({tracked:0,reported:0,historyIncomplete:false});
    await h.post(queued,'pause');
    expect((await h.usage(queued)).total).toBeUndefined();
    expect(admitted).toEqual([running]);
    await h.post(running,'pause');
    expect(await h.usage(running)).toMatchObject({tracked:1,total:13,calls:{interrupted:1},measurementIncomplete:true});
    expect((await h.usage(running)).rows[0].status).toBe('interrupted');
    await h.close();

    // A copied synthetic legacy archive lacks the usage ledger. No GET performs migration.
    const legacy = JSON.parse(await readFile(meetingPath(root, queued),'utf8'));
    delete legacy.tokenUsage;
    legacy.turns[0].sessionId = 'fixture-private-session';
    await writeFile(meetingPath(root,queued),JSON.stringify(legacy));
    const oldBytes = await readFile(meetingPath(root,queued),'utf8');
    // Recreate a crash snapshot (a persisted partial provider receipt with no settlement).
    const crashed = JSON.parse(await readFile(meetingPath(root,running),'utf8'));
    crashed.tokenUsage.rows[0].status = 'pending';
    delete crashed.tokenUsage.rows[0].finishedAt;
    crashed.status = 'running';
    crashed.turns[0].status = 'running';
    await writeFile(meetingPath(root,running),JSON.stringify(crashed));
    h = await harness(root,noCalls);
    expect(await h.usage(running)).toMatchObject({tracked:1,total:13,calls:{interrupted:1},measurementIncomplete:true});
    expect((await h.get(running)).status).toBe('paused');
    const old = await h.usage(queued);
    expect(old).toMatchObject({tracked:0,reported:0,totalsReported:0,historyIncomplete:true});
    expect(old.total).toBeUndefined();
    expect(JSON.stringify(old)).not.toContain('fixture-private-session');
    expect(await readFile(meetingPath(root,queued),'utf8')).toBe(oldBytes);
  } finally { await h.close(); await rm(root,{recursive:true,force:true,maxRetries:4}); }
}, 25_000);

it('uses per-step keys only for step protocols, cumulative snapshots otherwise, keeps partial reported totals, and limits displayed rows only', () => {
  const snapshots = new MeetingCallReceipts();
  snapshots.add({source:'http', key:'frame1', tokens:{input:10,total:10}, model:'fixture/actual'});
  snapshots.add({source:'http', key:'frame2', tokens:{input:10,output:13,total:23}, model:'fixture/actual'});
  expect(snapshots.view()).toMatchObject({tokens:{input:10,output:13,total:23},reportedModel:'fixture/actual'});
  const steps = new MeetingCallReceipts();
  const report = {source:'dsh-sdk' as const,key:'dsh:1:0',tokens:{total:10}};
  expect(steps.add(report)).toBe(true);
  expect(steps.add(report)).toBe(false);
  steps.add({...report,key:'dsh:1:1',tokens:{total:7}});
  steps.add({...report,key:'dsh:1:2',tokens:{input:5}});
  steps.add({...report,key:'dsh:1:3',tokens:{total:-100}});
  expect(steps.view()).toMatchObject({tokens:{total:17},incomplete:true});
  const ledger = newMeetingUsage();
  for (let i=0;i<250;i++) ledger.rows.push({id:'call-'+i,agentId:'opencode',title:'test',startedAt:'2026-12-27T00:00:00Z',status:'completed',tokens:{total:1}});
  expect(meetingUsageView(ledger)).toMatchObject({tracked:250,total:250,totalsReported:250,historyIncomplete:false,measurementIncomplete:false});
  expect(meetingUsageView(ledger).rows).toHaveLength(200);
});
