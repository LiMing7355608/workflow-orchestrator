import { describe, expect, it } from 'vitest';
import { freezeNodeHandoff } from '../src/handoff';
import { deriveNodes, replay, type OrchestratorEvent, type RunFacts } from '../src/index';

const at = '2026-01-01T00:00:00Z';
const id = 'run';
const run: RunFacts = { id, title: '', summary: '', goal: '', workspaceRoot: '.', specVersion: '1', stage: 'execute', createdAt: at,
  nodeOrder: ['dev'], nodes: {dev:{id:'dev',type:'implement',title:'dev',description:'',dependsOn:[],files:['a'],
    deliverables:[{path:'a'}],acceptance:['npm test'],attempts:0,maxAttempts:2}} };
const created: OrchestratorEvent = {type:'run.created', at, runId:id, run};
const e = {at,runId:id,nodeId:'dev'};
function view(...events: OrchestratorEvent[]) {
  return deriveNodes(replay(JSON.parse(JSON.stringify([created,...events]))).runs[id]!, () => undefined)[0]!;
}

describe('attempt-scoped node handoff', () => {
  it('clones declarations, exact consumed revisions and independently observed delivery; does not attest acceptance', () => {
    const node = structuredClone(run.nodes.dev!);
    const inputs = [{nodeId:'base',commit:'previous'}];
    const delivery = {revision:'saved',files:[{path:'a',bytes:42}],fileCount:1,removed:['b']};
    const start = freezeNodeHandoff(node,inputs,{});
    const done = freezeNodeHandoff(node,inputs,{publishedCommit:'new',delivery});
    inputs[0]!.commit = 'changed'; delivery.files[0]!.bytes=0; delivery.removed.pop(); node.acceptance!.pop(); node.deliverables![0]!.path = 'changed';
    const started: OrchestratorEvent = {...e,type:'node.started',handoff:start};
    expect(view(started).handoff?.observed).toEqual({});
    const published = view(started,{...e,type:'node.completed',handoff:done});
    expect(published.handoff).toEqual({version:1,declared:{writeFiles:['a'],deliverables:[{path:'a'}],acceptance:['npm test']},
      consumedInputs:[{nodeId:'base',commit:'previous'}],observed:{publishedCommit:'new',
        delivery:{revision:'saved',files:[{path:'a',bytes:42}],fileCount:1,removed:['b']}}});
    expect(view(started,{...e,type:'node.failed',reason:'failed'}).handoff).toEqual(start);
    expect(view(started,{...e,type:'node.interrupted',reason:'operator'}).handoff).toBeUndefined();
    expect(view(started,{...e,type:'node.completed',handoff:done},{...e,type:'node.reset',reason:'retry'}).handoff).toBeUndefined();
  });
  it('never fabricates evidence when replaying a legacy journal', () => {
    expect(view({...e,type:'node.started'},{...e,type:'node.completed',publishedCommit:'legacy'}).handoff).toBeUndefined();
  });
});
