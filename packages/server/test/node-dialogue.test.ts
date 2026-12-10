import Fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_AGENT_PROFILES, deriveRunDetail, type AgentRunner } from '@orchestrator/core';
import { describe, expect, it } from 'vitest';
import { registerNodeDialogueRoutes } from '../src/node-dialogue.js';
import { buildSeedEvents } from '../src/seed.js';
import { RunStore } from '../src/store.js';

const id = 'run-collab-core';
const base = '/api/runs/' + id + '/nodes/';

async function withApp(runner: AgentRunner, use: (app: ReturnType<typeof Fastify>, store: RunStore) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'workflow-node-dialogue-'));
  const app = Fastify({ logger: false });
  try {
    const store = await RunStore.open(join(root, 'events.jsonl'), buildSeedEvents);
    registerNodeDialogueRoutes(app, {
      store, runner, scratchRoot: join(root, 'scratch'), isDeleting: () => false,
      getCatalog: () => DEFAULT_AGENT_PROFILES.map((profile) => ({ ...profile, availability: 'ready', enabled: true })),
      getDetails: (runId) => deriveRunDetail(store.snapshot.runs[runId]!, [...store.eventsForRun(runId)], () => undefined),
    });
    await use(app, store);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
describe('节点对话', () => {
  it('成员绑定不匹配则拒绝，不调用模型或录入留言', async () => {
    await withApp({async run(){throw new Error('must not be called');}}, async(app,store)=>{
      const before=store.eventsForRun(id).length;
      for(const key of ['impl-account','approval-contacts']){
        const result=await app.inject({method:'POST',url:base+key+'/messages',payload:{text:'交接状态？',expectedAgentId:'wrong-agent'}});
        expect(result.statusCode).toBe(409);
      }
      expect(store.eventsForRun(id)).toHaveLength(before);
    });
  });
  it('只将明确选择的留言提供给下一轮，不更改节点状态', async () => {
    await withApp({
      async run() { return { ok: true, exitCode: 0, output: '这是节点的公开回复。' }; },
    }, async (app, store) => {
      const original = store.snapshot.runs[id]!.nodes['impl-account'];
      const url = base + 'impl-account/messages';
      const plain = await app.inject({ method: 'POST', url, payload: { text: '这一步验收了什么？' } });
      expect(plain.statusCode).toBe(200);
      expect(plain.json().run.nodeConversations['impl-account'].at(-1)).toMatchObject({ role: 'agent', text: '这是节点的公开回复。' });
      const instructed = await app.inject({ method: 'POST', url, payload: { text: '下一轮补测反向按键。', applyOnNextRun: true } });
      expect(instructed.statusCode).toBe(200);
      const messages = store.eventsForRun(id).filter((entry) => entry.type === 'node.message' && entry.role === 'user');
      expect(messages[0]).toMatchObject({ dialogueOnly: true });
      expect(messages[1]).not.toHaveProperty('dialogueOnly');
      expect(store.snapshot.runs[id]!.nodes['impl-account']).toEqual(original);
    });
  });
  it('仅停止当前节点的对话；审批节点只解释，不唤起模型', async () => {
    let start!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    let calls = 0;
    await withApp({
      async run(request) {
        calls += 1;
        start();
        await new Promise<void>((resolve) => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false, exitCode: 1, output: '' };
      },
    }, async (app, store) => {
      const url = base + 'impl-account/messages';
      const pending = Promise.resolve(app.inject({ method: 'POST', url, payload: { text: '继续解释。' } }));
      await started;
      const status = (await app.inject(url + '/status')).json();
      expect(status).toMatchObject({ pending: true, capabilities: { canStop: true, stopTurnId: expect.any(String) } });
      expect((await app.inject({ method: 'POST', url: url + '/stop', payload: { turnId: 'expired-turn' } })).json()).toEqual({ ok: true, requested: false });
      expect((await app.inject({ method: 'POST', url: url + '/stop', payload: { turnId: status.capabilities.stopTurnId } })).json()).toEqual({ ok: true, requested: true });
      expect((await pending).json().run.nodeConversations['impl-account'].at(-1).text).toContain('已停止');
      expect((await app.inject(url + '/status')).json()).toMatchObject({ pending: false, capabilities: { canStop: false } });
      const approvals = store.snapshot.approvals;
      const system = await app.inject({ method: 'POST', url: base + 'approval-contacts/messages', payload: { text: '为什么要审批？' } });
      expect(system.statusCode).toBe(200);
      expect(system.json().run.nodeConversations['approval-contacts'].at(-1).text).toContain('不会替你执行审批');
      expect(store.snapshot.approvals).toEqual(approvals);
      expect(calls).toBe(1);
    });
  });
});
