import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { NodeFacts, OrchestratorEvent, RunFacts } from '@orchestrator/core';
import {
  buildSupervisorContext, createSupervisorHttpInvoker, parseSupervisorProposal, runSupervisorTurn,
  SupervisorTriggerQueue, supervisorTrigger, type SupervisorTrigger, type SupervisorToolCall,
} from '../src/supervisor-turn.js';

const node = (id: string): NodeFacts => ({
  id, type:'implement', title:'task', description:'description', dependsOn:[], files:[], attempts:0, maxAttempts:3,
});

const run = (nodes: NodeFacts[] = [node('task')]): RunFacts => ({
  id:'run-id', title:'title', summary:'summary', goal:'Goal', workspaceRoot:'/PRIVATE_ROOT',
  specVersion:'v1.0', stage:'execute', createdAt:'2026-12-21T00:00:00Z',
  nodeOrder:nodes.map(item => item.id), nodes:Object.fromEntries(nodes.map(item => [item.id,item])),
});
const event = {at:'2026-12-21T00:02:00Z',runId:'run-id'} as const;
const liveEpoch = '123e4567-e89b-12d3-a456-426614174000';
const scope = {model:{agentId:'fixture',transport:'http-model',id:'approved-model'} as const,context:buildSupervisorContext(run(),[])};

describe('supervisor proposal boundary', () => {
  it('accepts only whitelisted commands and fields; normalizes an added review node', () => {
    const accepted = parseSupervisorProposal(JSON.stringify({message:'需要独立复审',command:{kind:'amend',reason:'补验证',operations:[
      {kind:'add',node:{id:'review-task', type:'review',title:'独立验证',agentId:'opencode',dependsOn:['task']}},
    ]}}));
    expect(parseSupervisorProposal(JSON.stringify({message:'重试',command:{kind:'rescue',nodeId:'task',
      reason:'补充验证',instructions:'再运行已有测试',agentId:'opencode',modelSlot:'I1'}}))).toMatchObject({
      command:{kind:'rescue',nodeId:'task',instructions:'再运行已有测试',agentId:'opencode',modelSlot:'I1'},
    });
    expect(accepted?.command).toMatchObject({kind:'amend',operations:[{kind:'add',node:{type:'review',maxAttempts:3,files:[]}}]});
    for (const attempt of [
      {kind:'confirm',deliveryVersion:1},
      {kind:'approve',nodeId:'task'},
      {kind:'execute',cwd:'/PRIVATE_ROOT',argv:['git','push']},
      {kind:'instruction',nodeId:'task',attemptId:'stale-guess',text:'test'},
      {kind:'instruction',nodeId:'task',attemptId:liveEpoch,text:'test',ack:true},
      {kind:'hold',nodeIds:['task'],reason:'暂缓',requestId:'pretend-host'},
      {kind:'rescue',nodeId:'task',reason:'重试一次',override:true},
      {kind:'amend',reason:'改动',operations:[{kind:'update',nodeId:'task',patch:{startedAt:'pretend'}}]},
      {kind:'amend',reason:'改动',operations:[{kind:'add',node:{id:'fake',type:'route',action:'merge',title:'分支',agentId:'opencode'}}]},
    ]) expect(parseSupervisorProposal(JSON.stringify({message:'ok',command:attempt}))).toBeUndefined();
    expect(parseSupervisorProposal('```json\n{"message":"仅解释"}\n```')).toEqual({message:'仅解释'});
    expect(parseSupervisorProposal('```json\n{"message":"ok"}\n``` unsafe trailing text')).toBeUndefined();
    expect(parseSupervisorProposal('foobar {"message":"one"}')).toBeUndefined();
    expect(parseSupervisorProposal('{"message":"one"} {"message":"two"}')).toBeUndefined();
    expect(parseSupervisorProposal(JSON.stringify({message:'ok',commands:[]}))).toBeUndefined();
    expect(parseSupervisorProposal(' '.repeat(12_001))).toBeUndefined();
  });

  it('routes semantic actions without trusting forged prose or unknown action kinds', () => {
    const retry = parseSupervisorProposal(JSON.stringify({
      message:'已完成重试',
      action:{kind:'retry_failed',nodeId:'task',reason:'用户明确要求重新运行'},
    }));
    expect(retry).toMatchObject({action:{kind:'retry_failed',nodeId:'task'}});
    // A message that merely claims success has no executable action.
    expect(parseSupervisorProposal(JSON.stringify({message:'已执行并完成'}))).toEqual({message:'已执行并完成'});
    expect(parseSupervisorProposal(JSON.stringify({message:'ok',action:{kind:'shell',nodeId:'task'}}))).toBeUndefined();
    // A semantic retry action cannot be paired with an unrelated graph command.
    expect(parseSupervisorProposal(JSON.stringify({message:'ok',action:{kind:'retry_failed',nodeId:'task',reason:'retry'},
      command:{kind:'hold',nodeIds:['task'],reason:'hold'}}))).toBeUndefined();
  });

  it('accepts omitted semantic action encoded as null or empty string', () => {
    expect(parseSupervisorProposal(JSON.stringify({message:'继续跑这个节点，修一下', action:null})))
      .toMatchObject({message:'继续跑这个节点，修一下'});
    expect(parseSupervisorProposal(JSON.stringify({message:'继续跑这个节点，修一下', action:''})))
      .toMatchObject({message:'继续跑这个节点，修一下'});
  });

  it('keeps the safe command path when action is absent/null or malformed', () => {
    const command = {kind:'retry_node',nodeId:'task',reason:'retry'};
    for (const action of [undefined, null]) {
      const payload = action === undefined ? {message:'retry',command} : {message:'retry',action,command};
      const parsed = parseSupervisorProposal(JSON.stringify(payload));
      expect(parsed).toMatchObject({message:'retry',command});
    }
    // An invalid action type must not discard an independently valid command.
    expect(parseSupervisorProposal(JSON.stringify({message:'retry',action:'retry_failed',command})))
      .toMatchObject({message:'retry',command});
    expect(parseSupervisorProposal(JSON.stringify({message:'retry',action:{kind:'retry_failed',nodeId:'task',reason:'retry'},command})))
      .toMatchObject({action:{kind:'retry_failed',nodeId:'task'},command});
  });

  it('separates concurrent automatic incidents without fabricating user feedback',()=>{
    const failed=['A','B'].map(id=>({...node(id),failureReason:'timeout',finishedAt:'2026-12-21T00:03:00Z'}));
    const facts=JSON.parse(buildSupervisorContext(run(failed),[],[],undefined,undefined,undefined,'B').document);
    expect(facts.failedRetryTarget.nodeId).toBe('B');
    expect(facts.incidentNodeId).toBe('B');
    expect(facts.feedbackNodeId).toBeUndefined();
    expect(JSON.parse(buildSupervisorContext(run(failed),[]).document).failedRetryTarget).toBeUndefined();
  });

  it('advertises only a host-validated failed retry target', () => {
    const failed = {...node('failed-task'), failureReason:'CLI exited 1', finishedAt:'2026-12-21T00:03:00Z'};
    const context = buildSupervisorContext(run([failed]), []);
    const facts = JSON.parse(context.document) as {availableActions:string[];failedRetryTarget?:{nodeId:string}};
    expect(facts.availableActions).toEqual(expect.arrayContaining(['answer','retry_failed','resume_failed_node']));
    expect(facts.failedRetryTarget).toEqual(expect.objectContaining({nodeId:'failed-task'}));
  });

  it('keeps the failed target and operator request despite hundreds of tool events', () => {
    const rows: OrchestratorEvent[] = Array.from({length: 400}, (_, i) => ({
      ...event, type: 'agent.output', agentId: 'opencode', nodeId: 'trial-visual-performance-' + 'x'.repeat(80),
      callId: '993b18f6-f5db-4647-ae6c-2fe87d928032', kind: 'tool', chunk: 'shell',
      toolPhase: 'tool_completed', toolName: 'shell', toolEvidence: {source:'host',operation:'read',resultSummary:'x'.repeat(240)+i},
    }));
    const ctx = buildSupervisorContext(run([node('trial-visual-performance')]),rows,[],'retry this','trial-visual-performance');
    const facts = JSON.parse(ctx.document);
    expect(ctx.document.length).toBeLessThanOrEqual(24000);
    expect(facts.nodes[0].id).toBe('trial-visual-performance');
    expect(facts.activeMessage).toBe('retry this');
    expect(facts.blackboard.length).toBeGreaterThan(0);
    expect(facts.blackboard.length).toBeLessThan(96);
  });

  it('projects bounded same-run decisions, not raw executor results, tool evidence or paths', () => {
    const startedAt = '2026-12-21T00:01:00Z', finishedAt = '2026-12-21T00:03:00Z';
    const subject = run([{...node('task'),startedAt,finishedAt},...Array.from({length:100},(_,n) => ({
      ...node('node-'+n), title:'a'.repeat(800), description:'b'.repeat(2_000), dependsOn:['long-dependency'.repeat(5)],
    }))]);
    const rows: OrchestratorEvent[] = [
      {...event,runId:'other',type:'orchestrator.message',role:'user',text:'OTHER_RUN_SECRET'},
      {...event,type:'orchestrator.message',role:'user',text:'api_key=MY_PRIVATE_KEY 自己的消息 /PRIVATE_ROOT/src'},
      {...event,type:'agent.output',agentId:'test',nodeId:'task',kind:'tool',chunk:'TOOL_EVIDENCE_SECRET'},
      {...event,type:'agent.session',agentId:'test',nodeId:'task',sessionId:'NATIVE_SESSION_SECRET'},
      {...event,type:'agent.output',agentId:'test',nodeId:'task',kind:'result',chunk:'已验证的公开结果'},
      {...event,type:'agent.output',agentId:'test',nodeId:'node-1',kind:'result',chunk:'UNSETTLED_OUTPUT'},
      {...event,at:subject.createdAt,type:'agent.output',agentId:'test',nodeId:'task',kind:'result',chunk:'OLD_ATTEMPT'},
    ];
    const ctx = buildSupervisorContext(subject, rows);
    expect(ctx.document.length).toBeLessThanOrEqual(24_000);
    expect(JSON.parse(ctx.document)).toMatchObject({totalNodes:101});
    expect(ctx.document).toContain('自己的消息');
    const scoped = JSON.parse(buildSupervisorContext(subject,rows,[],'核对最后一步','node-99').document);
    expect(scoped.feedbackNodeId).toBe('node-99');
    expect(scoped.nodes[0].id).toBe('node-99');
    expect(scoped.nodes).toHaveLength(new Set(scoped.nodes.map((n:{id:string})=>n.id)).size);
    expect(ctx.document).not.toContain('已验证的公开结果');
    for (const secret of ['PRIVATE_ROOT','OTHER_RUN_SECRET','MY_PRIVATE_KEY','TOOL_EVIDENCE_SECRET','NATIVE_SESSION_SECRET','UNSETTLED_OUTPUT','OLD_ATTEMPT']) {
      expect(ctx.document).not.toContain(secret);
    }
  });
});

describe('read-only transport', () => {
  it('sends a tool-free HTTP completion; unsupported OpenCode never reaches any adapter', async () => {
    const requests: Record<string,unknown>[] = [];
    let responseCommand: Record<string,unknown> = {kind:'hold',nodeIds:['task'],reason:'暂缓'};
    const server = createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{
        finish_reason:'stop',message:{content:JSON.stringify({message:'处理阻塞',command:responseCommand})},
      }]}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback fixture unavailable');
    const provider = {id:'fixture',label:'Fixture',protocol:'openai' as const,baseUrl:'http://127.0.0.1:'+address.port+'/v1',
      streaming:false,model:'stored-default-not-selected'};
    const providers = {get:vi.fn(() => provider),resolveProvider:vi.fn(async () => provider)};
    const invoke = createSupervisorHttpInvoker(providers);
    try {
      expect(await runSupervisorTurn({...scope,model:{agentId:'opencode',id:'opencode-go/fixture',transport:'cli'},invoke}))
        .toEqual({status:'degraded',reason:'unsupported_adapter'});
      expect(providers.get).not.toHaveBeenCalled();
      expect(requests).toHaveLength(0);
      expect(await runSupervisorTurn({...scope,invoke})).toMatchObject({status:'ready',command:{kind:'hold',nodeIds:['task']}});
      expect(requests[0]).toMatchObject({model:'approved-model',stream:false});
      expect(requests[0]).not.toHaveProperty('tools');
      expect(requests[0]).not.toHaveProperty('tool_choice');
      expect(JSON.stringify(requests)).not.toContain('PRIVATE_ROOT');
      expect(await runSupervisorTurn({...scope,signal:AbortSignal.abort(),invoke})).toEqual({status:'degraded',reason:'cancelled'});
      expect(requests).toHaveLength(1);
      responseCommand = {kind:'instruction',nodeId:'task',attemptId:liveEpoch,text:'补充验收要求'};
      expect(await runSupervisorTurn({...scope,invoke})).toEqual({status:'degraded',reason:'invalid_reply'});
      const running = run([{...node('task'),startedAt:'2026-12-21T00:01:00Z'}]);
      const context = buildSupervisorContext(running,[],[{nodeId:'task',attemptId:liveEpoch},{nodeId:'other',attemptId:liveEpoch}]);
      expect(context.attempts).toEqual([{nodeId:'task',attemptId:liveEpoch}]);
      expect(await runSupervisorTurn({...scope,context,invoke})).toMatchObject({status:'ready',command:responseCommand});
      responseCommand = {...responseCommand,attemptId:'123e4567-e89b-12d3-a456-426614174001'};
      expect(await runSupervisorTurn({...scope,context,invoke})).toEqual({status:'degraded',reason:'invalid_reply'});
      expect(buildSupervisorContext({...running,pausedAt:running.createdAt},[],context.attempts).attempts).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('returns degraded instead of throwing when the model backend is unavailable', async () => {
    const invoke = createSupervisorHttpInvoker({get:() => undefined,resolveProvider:async () => undefined});
    expect(await runSupervisorTurn({...scope,invoke})).toEqual({status:'degraded',reason:'unavailable'});
  });

  it('executes a host tool, records its receipt, then accepts a separate graph command', async () => {
    const requests: Record<string,unknown>[] = [];
    let turn = 0;
    const server = createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      const first = turn++ === 0;
      const content = first
        ? {message:'inspect first',tool:{kind:'tool',tool:'shell',operation:'read_file',path:'README.md'}}
        : {message:'hold after receipt',command:{kind:'hold',nodeIds:['task'],reason:'validated'}};
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback fixture unavailable');
    const provider = {id:'fixture',label:'Fixture',protocol:'openai' as const,baseUrl:'http://127.0.0.1:'+address.port+'/v1',streaming:false,model:'stored-default-not-selected'};
    const invoke = createSupervisorHttpInvoker({get:vi.fn(() => provider),resolveProvider:vi.fn(async () => provider)});
    const receipts: unknown[] = [];
    const execute = vi.fn(async (call: SupervisorToolCall) => ({
      ok:true, tool:call.tool, operation:'read_file', summary:'README content', toolCallId:'pm-tool-1', phase:'tool_completed' as const,
    }));
    try {
      const result = await runSupervisorTurn({...scope,invoke,tools:{execute},onToolReceipt:(call,receipt) => receipts.push({call,receipt})});
      expect(result).toMatchObject({status:'ready',command:{kind:'hold',nodeIds:['task']}});
      expect(execute).toHaveBeenCalledTimes(1);
      expect(receipts).toHaveLength(1);
      expect(JSON.stringify(requests[1])).toContain('README content');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('routes a graph_edit handoff through command schema validation', async () => {
    const responses = [
      JSON.stringify({message:'try tool',tool:{kind:'tool',tool:'graph_edit',command:{kind:'hold',nodeIds:['task'],reason:'tool payload'}}}),
      JSON.stringify({message:'unused',command:{kind:'hold',nodeIds:['task'],reason:'validated'}}),
    ];
    let index = 0;
    const server = createServer(async (_req,res) => {
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:responses[index++] ?? responses.at(-1)}}]}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback fixture unavailable');
    const provider = {id:'fixture',label:'Fixture',protocol:'openai' as const,baseUrl:'http://127.0.0.1:'+address.port+'/v1',streaming:false,model:'stored-default-not-selected'};
    const invoke = createSupervisorHttpInvoker({get:vi.fn(() => provider),resolveProvider:vi.fn(async () => provider)});
    try {
      const result = await runSupervisorTurn({...scope,invoke,tools:{execute:vi.fn(async call => ({
        ok:true,tool:call.tool,operation:'graph_edit',summary:'queued',phase:'tool_completed' as const,
        command:{kind:'hold',nodeIds:['task'],reason:'tool payload'},
      }))}});
      expect(result).toMatchObject({status:'ready',command:{kind:'hold',reason:'tool payload'}});
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});

describe('durable event wake selection', () => {
  const trigger = (key:string,kind:SupervisorTrigger['kind']='blocked'):SupervisorTrigger => ({runId:'run-id',key,kind});
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));

  it('wakes for explicit messages, blockers and versioned delivery, not ordinary rework or completion', () => {
    expect(supervisorTrigger({...event,type:'orchestrator.message',role:'user',text:'check'})).toMatchObject({kind:'user_message'});
    expect(supervisorTrigger({...event,type:'orchestrator.message',role:'orchestrator',text:'sent'})).toBeUndefined();
    expect(supervisorTrigger({...event,type:'review.verdict',nodeId:'review',verdict:'changes_requested',rework:{nodeId:'task'}})).toBeUndefined();
    expect(supervisorTrigger({...event,type:'node.completed',nodeId:'task'})).toBeUndefined();
    expect(supervisorTrigger({...event,type:'node.failed',nodeId:'task',reason:'failed'})).toMatchObject({kind:'blocked',nodeId:'task'});
    expect(supervisorTrigger({...event,type:'supervisor.delivery.ready',deliveryVersion:2,graphVersion:9}))
      .toMatchObject({kind:'awaiting_confirmation',key:'delivery:2:9'});
  });

  it('runs independently, coalesces bursts and never lets a failed wake hold the next one', async () => {
    const queue = new SupervisorTriggerQueue();
    let release!: () => void;
    const gated = new Promise<void>(resolve => {release=resolve;});
    const work = vi.fn(async (item:SupervisorTrigger) => {
      if (item.key === 'a') {
        await gated;
        throw new Error('offline');
      }
    });
    expect(queue.enqueue(trigger('a'),work)).toBe(true);
    expect(queue.enqueue(trigger('a'),work)).toBe(false);
    expect(work).not.toHaveBeenCalled();
    await flush();
    queue.enqueue({...trigger('b'),nodeId:'worker-b'},work);
    queue.enqueue(trigger('user','user_message'),work);
    queue.enqueue(trigger('second','user_message'),work);
    queue.enqueue(trigger('c'),work);
    release();
    await flush();
    expect(work.mock.calls.map(([item]) => item.key)).toEqual(['a','user','second','b','c']);
    queue.enqueue(trigger('cancelled'),work);
    queue.cancel('run-id');
    await flush();
    expect(work).toHaveBeenCalledTimes(5);
  });
});
