import { describe, expect, it } from 'vitest';
import { deriveEdges, DEFAULT_AGENT_PROFILES, freezeNodeHandoff, replay, type NodeFacts, type RunFacts } from '@orchestrator/core';
import { parseDag, validateDag, type Dag } from '@orchestrator/planner';
import { buildAmendmentReply, dagFromFacts, diffDag } from '../src/amend';

/**
 * 白名单闸门的判定。
 *
 * 这些用例直接打 `diffDag`：它是「哪条改动允许生效」的唯一判据，而接口层
 * 只负责把它的结论转成 HTTP。把判定单独验一遍，比只验证「接口返回 200」
 * 有用得多——后者在规则被悄悄放宽时依然是绿的。
 */

const AT = '2026-11-16T00:00:00.000Z';

function node(partial: Partial<NodeFacts> & Pick<NodeFacts, 'id' | 'type'>): NodeFacts {
  return {
    title: partial.id,
    description: '',
    dependsOn: [],
    files: [],
    attempts: 0,
    maxAttempts: 3,
    ...partial,
  };
}

const run: RunFacts = {
  id: 'run-diff',
  title: '消息模块',
  summary: '',
  goal: '实现消息模块',
  workspaceRoot: '/tmp/target-repo',
  specVersion: 'v1.0',
  stage: 'execute',
  createdAt: AT,
  frozenAt: AT,
  nodeOrder: ['impl-chat', 'review-chat'],
  nodes: {
    'impl-chat': node({
      id: 'impl-chat',
      type: 'implement',
      title: '实现消息模块',
      agentId: 'claude',
      files: ['src/chat/**'],
      startedAt: AT,
      finishedAt: AT,
    }),
    'review-chat': node({
      id: 'review-chat',
      type: 'review',
      title: '审查消息模块',
      agentId: 'claude',
      dependsOn: ['impl-chat'],
      files: ['src/chat/**'],
    }),
  },
};

/** 由事实重建的图，作为「当前图」。 */
const current = (): Dag => dagFromFacts(run);

/** 在当前图上做一次改动后重新解析，模拟 Planner 交回来的新图。 */
function edit(mutate: (dag: Dag) => void): Dag {
  const dag = JSON.parse(JSON.stringify(current())) as Dag;
  mutate(dag);
  // 走一遍 schema：白名单判定必须建立在合法图上，与真实链路的输入一致
  return parseDag(dag);
}

/**
 * 不经过 schema 的改动，只给「删到一张空图」这类用例。
 *
 * 真实链路里 `nodes` 至少有一个节点（schema 就是这么定的），所以要构造
 * 「删掉唯一那个已开始节点」的局面，只能在 schema 之外动手。
 */
function editRaw(mutate: (dag: Dag) => void): Dag {
  const dag = JSON.parse(JSON.stringify(current())) as Dag;
  mutate(dag);
  return dag;
}

describe('dagFromFacts', () => {
  it('只带图结构，不带执行过程', () => {
    const dag = dagFromFacts(run);
    expect(dag.nodes.map((item) => item.id)).toEqual(['impl-chat', 'review-chat']);
    expect(dag.nodes[0]?.agentId).toBe('claude');
    // 事实里的 attempts / startedAt 不该出现在 Planner 契约里
    expect(dag.nodes[0]).not.toHaveProperty('attempts');
    expect(dag.nodes[0]).not.toHaveProperty('startedAt');
  });
});

describe('diffDag：修改', () => {
  it('未开始节点的白名单字段改动生效，并带出新旧值', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        const review = dag.nodes.find((item) => item.id === 'review-chat');
        if (review) review.agentId = 'codex';
      }),
      run,
    );

    expect(plan.rejected).toEqual([]);
    expect(plan.applied).toHaveLength(1);
    const amendment = plan.applied[0]!;
    expect(amendment.kind).toBe('update-node');
    expect(amendment.nodeId).toBe('review-chat');
    expect(amendment.fields).toEqual([
      { field: 'agentId', from: 'claude', to: 'codex' },
    ]);
    // 事件里带的新节点事实必须只含白名单字段的新值
    expect(amendment.node?.agentId).toBe('codex');
    expect(amendment.node?.dependsOn).toEqual(['impl-chat']);
  });

  it('已开始节点的改动被拒，理由写清已经开始执行了', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        const impl = dag.nodes.find((item) => item.id === 'impl-chat');
        if (impl) impl.agentId = 'codex';
      }),
      run,
    );

    expect(plan.applied).toEqual([]);
    expect(plan.rejected).toHaveLength(1);
    expect(plan.rejected[0]?.nodeId).toBe('impl-chat');
    expect(plan.rejected[0]?.reason).toContain('已经开始执行');
  });

  it('未开始节点的 dependsOn 更新与白名单改动一起生效', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        const review = dag.nodes.find((item) => item.id === 'review-chat');
        if (review) {
          review.dependsOn = [];
          review.title = '审查消息模块（含边界）';
        }
      }),
      run,
    );

    // 节点尚未开始：依赖调整与标题改动都在白名单内
    expect(plan.rejected).toEqual([]);
    expect(plan.applied).toHaveLength(1);
    expect(plan.applied[0]?.fields?.map((field) => field.field)).toEqual(['title', 'dependsOn']);
    expect(plan.applied[0]?.node?.dependsOn).toEqual([]);
  });

  it('已开始或已完成节点的 dependsOn 修改被拒并说明原因', () => {
    const finishedPlan = diffDag(
      current(),
      edit((dag) => {
        const impl = dag.nodes.find((item) => item.id === 'impl-chat');
        if (impl) impl.dependsOn = ['review-chat'];
      }),
      run,
    );
    expect(finishedPlan.applied).toEqual([]);
    expect(finishedPlan.rejected).toHaveLength(1);
    expect(finishedPlan.rejected[0]?.nodeId).toBe('impl-chat');
    expect(finishedPlan.rejected[0]?.reason).toContain('dependsOn');
    expect(finishedPlan.rejected[0]?.reason).toContain('已完成执行');

    const startedRun: RunFacts = {
      ...run,
      nodes: {
        ...run.nodes,
        'review-chat': { ...run.nodes['review-chat']!, startedAt: AT },
      },
    };
    const startedDag = dagFromFacts(startedRun);
    const next = JSON.parse(JSON.stringify(startedDag)) as Dag;
    const review = next.nodes.find((item) => item.id === 'review-chat');
    if (review) review.dependsOn = [];
    const startedPlan = diffDag(startedDag, parseDag(next), startedRun);
    expect(startedPlan.applied).toEqual([]);
    expect(startedPlan.rejected).toHaveLength(1);
    expect(startedPlan.rejected[0]?.nodeId).toBe('review-chat');
    expect(startedPlan.rejected[0]?.reason).toContain('dependsOn');
    expect(startedPlan.rejected[0]?.reason).toContain('已开始执行');
  });

  it('没有改动时不产生任何记录', () => {
    const plan = diffDag(current(), current(), run);
    expect(plan).toEqual({ applied: [], rejected: [] });
    expect(buildAmendmentReply(plan)).toContain('没有需要修改的地方');
  });
});

describe('diffDag：新增与删除', () => {
  it('新增 implement 节点生效，并记下 type / agentId / 依赖', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        dag.nodes.push(
          parseDag({
            title: 'x',
            nodes: [
              {
                id: 'impl-chat-ui',
                type: 'implement',
                title: '消息界面',
                agentId: 'codex',
                dependsOn: ['impl-chat'],
                files: ['src/chat/ui/**'],
              },
            ],
          }).nodes[0]!,
        );
      }),
      run,
    );

    expect(plan.rejected).toEqual([]);
    expect(plan.applied).toHaveLength(1);
    const amendment = plan.applied[0]!;
    expect(amendment.kind).toBe('add-node');
    expect(amendment.nodeId).toBe('impl-chat-ui');
    expect(amendment.node?.attempts).toBe(0);
    expect(amendment.fields).toEqual([
      { field: 'type', to: 'implement' },
      { field: 'agentId', to: 'codex' },
      { field: 'dependsOn', to: 'impl-chat' },
    ]);
  });

  it('新增审批节点被拒：审批要人，不外挂', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        dag.nodes.push(
          parseDag({
            title: 'x',
            nodes: [
              {
                id: 'approval-extra',
                type: 'approval',
                title: '人工确认',
                executor: 'YG',
                dependsOn: ['impl-chat'],
              },
            ],
          }).nodes[0]!,
        );
      }),
      run,
    );

    expect(plan.applied).toEqual([]);
    expect(plan.rejected[0]?.reason).toContain('只允许 implement 或 review');
  });

  it('删除未被依赖的未开始节点生效', () => {
    const plan = diffDag(
      current(),
      edit((dag) => {
        dag.nodes = dag.nodes.filter((item) => item.id !== 'review-chat');
      }),
      run,
    );

    expect(plan.rejected).toEqual([]);
    expect(plan.applied).toEqual([{ kind: 'remove-node', nodeId: 'review-chat' }]);
  });

  it('删除未开始节点时，连带删掉依赖它的已开始下游也算被拒', () => {
    // 只删 impl-chat、留下已开始的 review-chat：那条依赖会指向空气，
    // 所以真正能生效的只有「已开始的 impl-chat 不许删」这一条判定
    const plan = diffDag(
      current(),
      editRaw((dag) => {
        dag.nodes = dag.nodes.filter((item) => item.id !== 'impl-chat');
      }),
      run,
    );

    // impl-chat 已开始 → 拒
    expect(plan.rejected.map((item) => item.nodeId)).toEqual(['impl-chat']);
    expect(plan.rejected[0]?.reason).toContain('已经开始执行');
    // review-chat 没被请求删除，因此没有 remove-node 改动
    expect(plan.applied).toEqual([]);
  });

  it('删除被已开始节点依赖的节点被拒，理由指出那条依赖', () => {
    // 造一个「审查已开始、且依赖 impl-chat」的局面，删 impl-chat 就断了历史
    const startedReview: RunFacts = {
      ...run,
      nodes: {
        ...run.nodes,
        'review-chat': { ...run.nodes['review-chat']!, startedAt: AT },
        // impl-chat 改成「没开始过」，让判定落到依赖规则上而不是锁定规则上
        'impl-chat': node({
          id: 'impl-chat',
          type: 'implement',
          title: '实现消息模块',
          agentId: 'claude',
          files: ['src/chat/**'],
        }),
      },
    };

    const plan = diffDag(
      dagFromFacts(startedReview),
      editRaw((dag) => {
        dag.nodes = dag.nodes.filter((item) => item.id !== 'impl-chat');
      }),
      startedReview,
    );

    expect(plan.applied).toEqual([]);
    expect(plan.rejected).toHaveLength(1);
    expect(plan.rejected[0]?.nodeId).toBe('impl-chat');
    expect(plan.rejected[0]?.reason).toContain('review-chat');
    expect(plan.rejected[0]?.reason).toContain('依赖');
  });
});

it('新增 implement 通过修改未开始审批节点 dependsOn 接入交付链后候选图通过 validateDag', () => {
  const deliveryRun: RunFacts = {
    ...run,
    id: 'run-delivery',
    title: '离线保存',
    goal: '实现离线保存',
    nodeOrder: ['impl-old', 'review-old', 'approve', 'ship'],
    nodes: {
      'impl-old': node({
        id: 'impl-old',
        type: 'implement',
        title: '旧实现',
        agentId: 'claude',
        files: ['src/old/**'],
        deliverables: [{ path: 'src/old/a.ts' }],
        acceptance: ['旧功能可验证'],
        startedAt: AT,
        finishedAt: AT,
      }),
      'review-old': node({
        id: 'review-old',
        type: 'review',
        title: '旧审查',
        agentId: 'opencode',
        dependsOn: ['impl-old'],
        files: ['src/old/**'],
        acceptance: ['审查旧实现'],
        startedAt: AT,
        finishedAt: AT,
      }),
      approve: node({
        id: 'approve',
        type: 'approval',
        title: '人工验收',
        executor: 'YG',
        dependsOn: ['review-old'],
      }),
      ship: node({
        id: 'ship',
        type: 'route',
        title: '合并交付',
        action: 'merge',
        dependsOn: ['approve'],
      }),
    },
  };
  const before = dagFromFacts(deliveryRun);
  const candidate = parseDag({
    title: before.title,
    summary: before.summary,
    specVersion: before.specVersion,
    nodes: [
      ...before.nodes.map((item) => item.id === 'approve'
        ? { ...item, dependsOn: ['review-old', 'review-new'] }
        : item),
      {
        id: 'impl-new',
        type: 'implement',
        title: '新实现',
        agentId: 'claude',
        dependsOn: [],
        files: ['src/new/**'],
        deliverables: [{ path: 'src/new/b.ts' }],
        acceptance: ['新功能可验证'],
      },
      {
        id: 'review-new',
        type: 'review',
        title: '新审查',
        agentId: 'opencode',
        dependsOn: ['impl-new'],
        files: ['src/new/**'],
        acceptance: ['审查新实现'],
      },
    ],
  });

  const plan = diffDag(before, candidate, deliveryRun);
  expect(plan.rejected).toEqual([]);
  expect(plan.applied.map((item) => item.kind)).toEqual(['update-node', 'add-node', 'add-node']);
  const approvalUpdate = plan.applied.find((item) => item.nodeId === 'approve');
  expect(approvalUpdate?.fields).toEqual([
    { field: 'dependsOn', from: 'review-old', to: 'review-old, review-new' },
  ]);
  expect(approvalUpdate?.node?.dependsOn).toEqual(['review-old', 'review-new']);

  const restored = replay(JSON.parse(JSON.stringify([
    { type: 'run.created', at: AT, runId: deliveryRun.id, run: deliveryRun },
    {
      type: 'dag.amended', at: AT, runId: deliveryRun.id, actor: 'YG',
      reason: '新增导出并接入交付', changes: plan.applied,
    },
  ]))).runs[deliveryRun.id]!;
  const projected = dagFromFacts(restored);
  expect(validateDag(projected, DEFAULT_AGENT_PROFILES, { requireDeliverables: true }).ok).toBe(true);
  expect(deriveEdges(restored)).toContainEqual(expect.objectContaining({
    source: 'review-new',
    target: 'approve',
  }));
  // 旧节点事实保持原样
  expect(restored.nodes['impl-old']?.startedAt).toBe(AT);
  expect(restored.nodes['review-old']?.dependsOn).toEqual(['impl-old']);
});

describe('buildAmendmentReply', () => {
  it('逐条铺开生效与未生效的改动', () => {
    const text = buildAmendmentReply({
      applied: [
        {
          kind: 'update-node',
          nodeId: 'review-chat',
          fields: [{ field: 'agentId', from: 'claude', to: 'codex' }],
        },
      ],
      rejected: [{ nodeId: 'impl-chat', reason: '节点已经开始执行' }],
    });

    expect(text).toContain('已按指令修改任务图');
    expect(text).toContain('review-chat 的 agentId：claude → codex');
    expect(text).toContain('这些改动没有生效');
    expect(text).toContain('impl-chat：节点已经开始执行');
  });
});

it('改图回显、重启后任务图和下一次派发的验收契约一致', () => {
  const task = node({id:'impl-chat', type:'implement', agentId:'claude', files:['src/chat/**'],
    deliverables:[{path:'src/chat/old.ts'}], acceptance:['旧的测试']});
  const draft = {...run, nodes: {...run.nodes, [task.id]:task}};
  const next = dagFromFacts(draft);
  const acceptance = ['发送两条离线消息，联网后按原始顺序同步'];
  const deliverables = [{path:'src/chat/inbox.ts'}, {path:'src/chat/old.ts',kind:'remove' as const}];
  Object.assign(next.nodes[0]!, {deliverables, acceptance});
  const {applied, rejected} = diffDag(dagFromFacts(draft), parseDag(next), draft);
  expect(rejected).toEqual([]);
  expect(applied[0]?.contractVersion).toBe(1);
  const restored = replay(JSON.parse(JSON.stringify([
    {type:'run.created', at:AT, runId:draft.id, run:draft},
    {type:'dag.amended', at:AT, runId:draft.id, actor:'YG', reason:'增加离线测试', changes:applied},
  ]))).runs[run.id]!;
  expect(dagFromFacts(restored).nodes[0]).toMatchObject({deliverables,acceptance});
  expect(freezeNodeHandoff(restored.nodes[task.id]!, []).declared).toMatchObject({deliverables,acceptance});
  expect(diffDag(dagFromFacts(restored),parseDag(next),restored).applied).toEqual([]);
});
