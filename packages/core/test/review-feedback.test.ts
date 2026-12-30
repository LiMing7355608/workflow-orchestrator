import { describe, expect, it } from 'vitest';
import { reduce } from '../src/journal.js';
import type { OrchestratorEvent, ProjectState, RunFacts, NodeFacts } from '../src/types.js';
import type { AgentProfile } from '../src/agents.js';
import { runSingleNode } from '../src/orchestrator.js';
import type { AgentRunRequest, AgentRunner, WorkspacePort } from '../src/execution.js';

/**
 * 审查驳回之后，实现节点重跑时必须知道「上一轮哪里不对」。
 *
 * 这一条以前是没有的：驳回只做一件事——把实现节点重置（attempts+1、保留
 * 会话），提示词与上一轮一字不差。审查跑的是另一个会话，原生续跑救不了这条
 * 跨会话的信息，于是「审查驳回」实质上是「再跑一遍碰运气」。
 */

const AT = '2026-11-16T00:00:00.000Z';
const RUN = 'run-feedback';

function node(partial: Partial<NodeFacts> & Pick<NodeFacts, 'id' | 'type'>): NodeFacts {
  return {
    title: partial.id,
    description: '',
    dependsOn: [],
    files: [],
    attempts: 0,
    maxAttempts: 3,
    agentId: 'dsh-acp',
    ...partial,
  };
}

const impl = node({ id: 'impl-a', type: 'implement', title: '甲实现' });
const reviewer = node({
  id: 'review-a',
  type: 'review',
  title: '甲审查',
  dependsOn: ['impl-a'],
});

function buildRun(): RunFacts {
  return {
    id: RUN,
    title: '审查反馈',
    summary: '',
    goal: '做点东西',
    workspaceRoot: '',
    specVersion: 'v1.0',
    stage: 'execute',
    createdAt: AT,
    frozenAt: AT,
    nodeOrder: ['impl-a', 'review-a'],
    nodes: { 'impl-a': impl, 'review-a': reviewer },
  };
}

const agent: AgentProfile = {
  id: 'dsh-acp',
  launch: { bin: 'dsh-acp', args: [], parser: 'dsh-json', stdin: true },
  capabilities: { streaming: true, structured: true, resume: false, tools: true },
  availability: 'ready',
  enabled: true,
  // 四档都空：这个用例关心的是提示词，不是权限参数
  permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
  session: { derive: 'none', resumeArgs: [] },
} as unknown as AgentProfile;

/** 抓到真正发出的提示词就够了，执行结果是次要的。 */
function capturingRunner(): AgentRunner & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    run(request: AgentRunRequest) {
      prompts.push(request.stdin ?? request.argv.join(' '));
      return Promise.resolve({ ok: true, exitCode: 0, output: 'VERDICT: APPROVED' });
    },
  };
}

const workspace: WorkspacePort = {
  prepare: () => Promise.resolve('/tmp/fake-worktree'),
  release: () => Promise.resolve(),
  capture: () => Promise.resolve({ diff: '', files: [], bytes: 0, runId: RUN, nodeId: 'impl-a' } as never),
};

function verdictEvent(verdict: 'approved' | 'changes_requested'): OrchestratorEvent {
  return { type: 'review.verdict', at: AT, runId: RUN, nodeId: 'review-a', verdict, callId: 'last' };
}

function reviewOutput(text: string, fields: Partial<Extract<OrchestratorEvent, { type: 'agent.output' }>> = {}): OrchestratorEvent {
  return {
    type: 'agent.output',
    at: AT,
    runId: RUN,
    nodeId: 'review-a',
    agentId: 'dsh-acp',
    chunk: text,
    kind: 'text',
    callId: 'last',
    ...fields,
  };
}

// The execution boundary now rechecks the committed node start before a call.
function projected(run: RunFacts) {
  let state: ProjectState = { runs: { [run.id]: run }, approvals: [] };
  return {
    getRun: (id: string) => state.runs[id],
    emit: async (event: OrchestratorEvent) => { state = reduce(state, event); },
  };
}

async function promptFor(events: OrchestratorEvent[]): Promise<string> {
  const runner = capturingRunner();
  await runSingleNode(RUN, impl, {
    ...projected(buildRun()),
    runner,
    workspaceFor: () => workspace,
    resolveAgent: () => agent,
    now: () => AT,
    concurrency: 1,
    eventsForRun: () => events,
  });
  return runner.prompts[0] ?? '';
}

describe('审查驳回后，实现节点的提示词带上审查意见', () => {
  it('驳回 + 审查正文：提示词里有那段意见', async () => {
    const prompt = await promptFor([
      reviewOutput('缺边界条件：输入为空时没处理，除零没拦住。'),
      verdictEvent('changes_requested'),
    ]);

    expect(prompt).toContain('上一轮审查意见');
    expect(prompt).toContain('缺边界条件');
    expect(prompt).toContain('甲审查');
  });

  it('审查通过时不出现这一段（通过的那次不该继续挂在提示词里）', async () => {
    const prompt = await promptFor([
      reviewOutput('看起来没问题。'),
      verdictEvent('approved'),
    ]);

    expect(prompt).not.toContain('上一轮审查意见');
    expect(prompt).not.toContain('看起来没问题');
  });

  it('之后又通过时，之前的驳回意见不再出现（只看最近一次判决）', async () => {
    const later = '2026-11-16T01:00:00.000Z';
    const prompt = await promptFor([
      { type: 'review.verdict', at: AT, runId: RUN, nodeId: 'review-a', verdict: 'changes_requested' },
      reviewOutput('第一轮的意见'),
      { type: 'review.verdict', at: later, runId: RUN, nodeId: 'review-a', verdict: 'approved' },
    ]);

    expect(prompt).not.toContain('第一轮的意见');
  });

  it('审查没留正文时不编造「它说」，只如实说没有文字意见', async () => {
    const prompt = await promptFor([verdictEvent('changes_requested')]);
    expect(prompt).toContain('上一轮审查意见');
    expect(prompt).toContain('没有留下文字意见');
  });

  it('审查意见排在人类补充要求之前（人说的话更靠近末尾）', async () => {
    const prompt = await promptFor([
      reviewOutput('把重试次数调小一点。'),
      verdictEvent('changes_requested'),
      {
        type: 'node.message',
        at: AT,
        runId: RUN,
        nodeId: 'impl-a',
        role: 'user',
        text: '别用 vue，改成 react',
      },
    ]);

    const reviewAt = prompt.indexOf('上一轮审查意见');
    const humanAt = prompt.indexOf('别用 vue，改成 react');
    expect(reviewAt).toBeGreaterThan(-1);
    expect(humanAt).toBeGreaterThan(reviewAt);
  });

  it('多轮审查和调用升级后，只采用最后裁决绑定的公开正文，完整结果不重复', async () => {
    const prompt = await promptFor([
      reviewOutput('旧意见'.repeat(1800), { callId: 'first' }),
      { type: 'review.verdict', at: AT, runId: RUN, nodeId: 'review-a', verdict: 'changes_requested', callId: 'first' },
      reviewOutput('另一调用', { callId: 'upgraded' }),
      reviewOutput('仅内部', { kind: 'thinking' }),
      reviewOutput('工具入参', { kind: 'tool' }),
      reviewOutput('另一代理', { agentId: 'other' }),
      reviewOutput('另一节点', { nodeId: 'other' }),
      reviewOutput('另一运行', { runId: 'other' }),
      reviewOutput('只修最新问题'),
      reviewOutput('只修最新问题\nVERDICT: CHANGES_REQUESTED', { kind: 'result' }),
      verdictEvent('changes_requested'),
      reviewOutput('裁决后到达'),
    ]);
    expect(prompt.match(/只修最新问题/g)).toHaveLength(1);
    expect(prompt).not.toMatch(/旧意见|另一|仅内部|工具入参|裁决后到达/);
  });

  it('不拼接私有输出，只有裁决的结果保留同一次调用的分片原文', async () => {
    const prompt = await promptFor([
      reviewOutput('不能复用', { kind: 'summary' }),
      reviewOutput('缺少'),
      reviewOutput('边界检查'),
      reviewOutput('VERDICT: CHANGES_REQUESTED', { kind: 'result' }),
      verdictEvent('changes_requested'),
    ]);
    expect(prompt).toContain('缺少边界检查');
    expect(prompt).not.toContain('不能复用');
  });

  it('无调用标识的旧裁决保留事实，但不猜测意见归属', async () => {
    const prompt = await promptFor([
      reviewOutput('无法归因', { callId: undefined }),
      { type: 'review.verdict', at: AT, runId: RUN, nodeId: 'review-a', verdict: 'changes_requested' },
    ]);
    expect(prompt).toContain('上一轮审查意见');
    expect(prompt).toContain('缺少调用标识');
    expect(prompt).not.toContain('无法归因');
  });

  it('共用审查节点时，不转发明确退回其他实现的意见', async () => {
    const prompt = await promptFor([
      reviewOutput('其他实现的问题'),
      { type: 'review.verdict', at: AT, runId: RUN, nodeId: 'review-a', verdict: 'changes_requested',
        callId: 'last', rework: { nodeId: 'impl-b' } },
    ]);
    expect(prompt).not.toContain('上一轮审查意见');
  });

  it('真实执行路径写入升级后的调用标识', async () => {
    const events: OrchestratorEvent[] = [];
    const run = buildRun();
    run.nodes[impl.id] = { ...impl, finishedAt: AT };
    await runSingleNode(RUN, reviewer, {
      getRun: () => run,
      emit: async event => {
        events.push(event);
        if (event.type === 'node.started') run.nodes[reviewer.id] = { ...reviewer, startedAt: event.at };
      },
      runner: {
        async run(request, onChunk) {
          request.onCallStart?.('first');
          onChunk('旧反馈\nVERDICT: APPROVED\n');
          request.onCallStart?.('last');
          return { ok: true, exitCode: 0, output: 'VERDICT: CHANGES_REQUESTED' };
        },
      },
      workspaceFor: () => workspace,
      resolveAgent: () => agent,
      now: () => AT,
      concurrency: 1,
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'review.verdict', verdict: 'changes_requested', callId: 'last',
    }));
  });

  it('没有下游审查节点时，整段消失而不是留空标题', async () => {
    const runner = capturingRunner();
    const lonely = node({ id: 'impl-solo', type: 'implement' });
    const run = buildRun();
    run.nodeOrder = ['impl-solo'];
    run.nodes = { 'impl-solo': lonely };

    await runSingleNode(RUN, lonely, {
      ...projected(run),
      runner,
      workspaceFor: () => workspace,
      resolveAgent: () => agent,
      now: () => AT,
      concurrency: 1,
      eventsForRun: () => [verdictEvent('changes_requested')],
    });

    expect(runner.prompts[0]).not.toContain('上一轮审查意见');
  });
});

it('does not truncate the five-owner, 11k public ISSUES frame, even when the final result only repeats the verdict',async()=>{
 const ids=['ui-pilot','integrate-app','data-statistics','offline-candidate','ui-management'];
 const nodes=ids.map(id=>node({id,type:'implement',finishedAt:AT}));
 const review=node({...reviewer,id:'long-review',dependsOn:ids,startedAt:undefined});
 const run={...buildRun(),nodeOrder:[...ids,review.id],nodes:Object.fromEntries([...nodes,review].map(n=>[n.id,n]))};
 let state:ProjectState={runs:{[RUN]:run},approvals:[]};const seen:OrchestratorEvent[]=[];
 const issues=ids.map(id=>({nodeId:id,files:['app.ts'],reason:'Evidence '+id+' '+ 'x'.repeat(1050),requiredChanges:['fix exact case']}));
 const body='evidence '.repeat(670)+'\nISSUES: '+JSON.stringify({issues})+'\nVERDICT: CHANGES_REQUESTED';
 const profile={...agent,launch:{...agent.launch,parser:'opencode-json' as const}};
 await runSingleNode(RUN,review,{getRun:id=>state.runs[id],emit:async e=>{seen.push(e);state=reduce(state,e)},
  runner:{run:async(req,chunk)=>{req.onCallStart?.('call-long');for(const part of [body.slice(0,8192),body.slice(8192)])
   chunk(JSON.stringify({type:'text',part:{type:'text',text:part}})+'\n');
   return {ok:true,exitCode:0,output:'VERDICT: CHANGES_REQUESTED'};}},
  workspaceFor:()=>workspace,resolveAgent:()=>profile,now:()=>AT,eventsForRun:()=>seen});
 const decision=seen.find((e):e is Extract<OrchestratorEvent,{type:'review.verdict'}>=>e.type==='review.verdict');
 expect(decision?.issues?.map(i=>i.nodeId)).toEqual(ids);expect(decision?.minimalRework?.nodeIds).toEqual(ids);
});
