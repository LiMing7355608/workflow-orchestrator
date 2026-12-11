import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { buildApp } from '../src/app.js';

const [base, phase] = process.argv.slice(2);
if (!base || !phase || !process.send) throw new Error('start from role-restart.test.ts');
process.env.AGENT_RUNNER = 'mock';
process.env.AGENT_WORKSPACE = 'temp';
process.env.AGENT_WORKTREE_DIR = join(base, 'worktrees');
const runner: AgentRunner = {
  async run(job, write) {
    await appendFile(join(base, 'calls'), job.nodeId + '\n');
    if (phase === 'first') {
      const send = (value: object) => write(JSON.stringify(value) + '\n');
      send({ type: 'agent_reasoning', message: 'PRIVATE_THINKING_FIXTURE' });
      send({ type: 'item.updated', item: { type: 'agent_message', text: '第一段' } });
      await new Promise(r => setTimeout(r, 350));
      send({ type: 'item.updated', item: { type: 'agent_message', text: '，第二段。' } });
      await new Promise(() => {}); // the parent hard-kills while the reply is unfinished
    }
    return { ok: true, exitCode: 0, output: '下一条问题的完整答复。' };
  },
};
const { app, store } = await buildApp({ logPath: join(base, 'events.jsonl'), runner, logger: false });
const runId = 'role-crash';
if (phase === 'first') {
  const at = new Date().toISOString();
  await store.emit({ type: 'run.created', runId, at, run: {
    id: runId, title: '角色回复异常恢复', goal: '本地隔离测试', summary: '', specVersion: 'v1',
    stage: 'execute', workspaceRoot: base, createdAt: at, nodeOrder: [], nodes: {}, plannerAgentId: 'codex',
  } });
  await store.emit({ type: 'run.frozen', runId, at });
}
process.send({ url: await app.listen({ host: '127.0.0.1', port: 0 }) });
process.on('disconnect', () => process.exit(0));
