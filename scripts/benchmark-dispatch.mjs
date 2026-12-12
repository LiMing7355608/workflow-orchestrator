// Build the core first. This probe uses a fixed fake runner, no network or Git.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { advanceRun, DEFAULT_AGENT_PROFILES, reduce } from '../packages/core/dist/index.js';

const delays = { slow: 300, short: 60, next: 180, finish: 30 };
const dependencies = { slow: [], short: [], next: ['short'], finish: ['slow', 'next'] };

async function sample() {
  const nodeOrder = Object.keys(delays);
  const nodes = Object.fromEntries(nodeOrder.map(id => [id, {
    id, title: id, type: 'implement', agentId: 'claude', files: [id + '.txt'],
    dependsOn: dependencies[id], description: '', attempts: 0, maxAttempts: 1,
  }]));
  const now = () => new Date().toISOString();
  const run = { id: 'dispatch', nodeOrder, nodes, frozenAt: now(), createdAt: now(),
    title: 'dispatch', goal: 'timing fixture', summary: '', specVersion: 'v1', stage: 'execute', workspaceRoot: '' };
  let state = { runs: { dispatch: run }, approvals: [] };
  const events = [];
  const start = performance.now();
  let active = 0, peak = 0;
  const result = await advanceRun(run.id, {
    getRun: id => state.runs[id], now, concurrency: 2,
    emit: async event => {
      state = reduce(state, event);
      if (event.type === 'node.started' || event.type === 'node.completed')
        events.push(event.type.slice(5) + '/' + event.nodeId);
    },
    resolveAgent: id => DEFAULT_AGENT_PROFILES.find(agent => agent.id === id),
    workspaceFor: () => ({ prepare: async (_, id) => id, release: async () => {} }),
    runner: { run: async ({ nodeId }) => {
      peak = Math.max(peak, ++active);
      await sleep(delays[nodeId]);
      active--;
      return { ok: true, exitCode: 0, output: 'ok' };
    } },
  });
  const elapsed = Math.round(performance.now() - start);
  assert.equal(result.stopped, 'idle');
  assert.ok(state.runs.dispatch.completedAt);
  assert.equal(peak, 2);
  assert.deepEqual([...result.executed].sort(), nodeOrder.sort());
  for (const [id, deps] of Object.entries(dependencies))
    for (const dep of deps) assert.ok(events.indexOf('completed/' + dep) < events.indexOf('started/' + id));
  return { elapsed, peak, refilled: events.indexOf('started/next') < events.indexOf('completed/slow'), events };
}

const samples = [];
for (let i = 0; i < 5; i++) samples.push(await sample());
const times = samples.map(s => s.elapsed).sort((a,b) => a - b);
console.log(JSON.stringify({ fixture: 'mock-runner', timesMs: times, medianMs: times[2],
  refills: samples.filter(s => s.refilled).length, first: samples[0] }, null, 2));
