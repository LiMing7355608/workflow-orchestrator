// Isolated test host. Only the runner is replaced: HTTP, journal, recovery and Git are real.
import { writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { buildApp } from '../src/app.js';

const [base, generation] = process.argv.slice(2);
if (!base || !generation || !process.send) throw new Error('run from recovery-network.test.ts');
process.env.AGENT_RUNNER = 'mock';
process.env.AGENT_WORKSPACE = 'git';
delete process.env.AGENT_WORKTREE_DIR;
const runner: AgentRunner = { async run(req, onChunk) {
  const { nodeId } = req;
  await appendFile(join(base, 'calls'), nodeId + '\n');
  if (generation === 'before' && nodeId === 'second') await new Promise<void>(() => {});
  const output = nodeId.endsWith('-review') ? 'verified\nVERDICT: APPROVED' : 'saved';
  if (!nodeId.endsWith('-review')) await writeFile(join(req.cwd, nodeId + '.txt'), nodeId);
  const chunk = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: output } });
  onChunk(chunk + '\n');
  return { ok: true, exitCode: 0, output: chunk };
}};
const { app, store } = await buildApp({ logPath: join(base, 'store', 'events.jsonl'), logger: false, runner });
// Stop at the precise boundary between externally published Git data and the application journal.
if (['published', 'pre-receipt', 'pre-ref'].includes(generation)) {
  const emit = store.emit.bind(store);
  store.emit = async event => {
    if (generation !== 'pre-receipt' || event.type !== 'node.published') await emit(event);
    if (generation === 'pre-ref' && event.type === 'node.publication.prepared') {
      await writeFile(join(base, 'checkpoint'), JSON.stringify({nodeId:event.nodeId,...event.intent}));
      await new Promise<void>(() => {});
    }
    if (event.type === 'node.published') {
      await writeFile(join(base, 'checkpoint'), JSON.stringify(event));
      await new Promise<void>(() => {});
    }
  };
}
if (generation === 'after') {
  const emit = store.emit.bind(store);
  store.emit = async event => {
    if (event.type === 'node.merged') {
      await writeFile(join(base, 'pre-journal-commit'), event.commit!);
      await new Promise<void>(() => {});
    }
    return emit(event);
  };
}
app.get<{ Params: { id: string } }>('/fixture/facts/:id', (req) => ({
  events: store.eventsForRun(req.params.id).map(e => ({ type: e.type, ...('nodeId' in e ? { nodeId: e.nodeId } : e.type === 'approval.requested' ? { nodeId: e.record.nodeId } : {}) })),
  run: store.snapshot.runs[req.params.id],
}));
// This address is used only by the parent temporary fixture on the loopback interface.
process.send!({ url: await app.listen({ host: '127.0.0.1', port: 0 }) });
process.on('disconnect', () => process.exit(0));
