import { describe, expect, it } from 'vitest';
import { deriveBoard } from '../src/lib/board';
import type { BoardCard } from '../src/lib/board';
import type {
  NodeStatus,
  NodeType,
  WorkflowNode,
  WorkflowRunDetail,
} from '../src/types/workflow';

/**
 * 四泳道派生：看板是「以实现节点为卡、把下游审查/审批折进来」。
 *
 * 这里守的是折叠规则本身，因为它是界面上「这张卡出现在哪一列」的唯一依据——
 * 规则错了，人会在错误的泳道里找活干。
 */

function node(
  id: string,
  type: NodeType,
  status: NodeStatus,
  extra: Partial<WorkflowNode> = {},
): WorkflowNode {
  return {
    id,
    title: id,
    description: '',
    type,
    status,
    agent: '',
    dependsOn: [],
    files: [],
    attempts: 0,
    ...extra,
  };
}

function run(
  nodes: WorkflowNode[],
  edges: Array<[string, string]>,
): WorkflowRunDetail {
  return {
    id: 'run-board',
    title: '泳道',
    summary: '',
    goal: '',
    status: 'running',
    stage: 'execute',
    progress: 0,
    nodeCount: nodes.length,
    specVersion: 'v1.0',
    updatedAt: '2026-12-06T00:00:00.000Z',
    nodes,
    edges: edges.map(([source, target], index) => ({ id: `e${index}`, source, target })),
    events: [],
    conversation: [],
    nodeConversations: {},
  };
}

function cardOf(
  board: ReturnType<typeof deriveBoard>,
  implementId: string,
): BoardCard {
  const card = board
    .flatMap((column) => column.cards)
    .find((item) => item.id === implementId);
  if (!card) {
    throw new Error(`没有找到实现节点 ${implementId} 的卡片`);
  }
  return card;
}

describe('看板四泳道派生', () => {
  it('实现节点还在待定/运行时落在「进行中」', () => {
    const board = deriveBoard(
      run([node('impl', 'implement', 'running')], []),
    );
    const card = cardOf(board, 'impl');
    expect(card.lane).toBe('working');
    expect(card.focusNode.id).toBe('impl');
  });

  it('实现已完成、审查仍在跑时落在「审查中」，焦点是该审查节点', () => {
    const board = deriveBoard(
      run(
        [
          node('impl', 'implement', 'completed'),
          node('review', 'review', 'running'),
        ],
        [['impl', 'review']],
      ),
    );
    const card = cardOf(board, 'impl');
    expect(card.lane).toBe('in_review');
    expect(card.focusNode.id).toBe('review');
    expect(card.review?.id).toBe('review');
  });

  it('下游审批在等待时落在「待你处理」，焦点是审批而不是实现', () => {
    const board = deriveBoard(
      run(
        [
          node('impl', 'implement', 'completed'),
          node('gate', 'approval', 'waiting_approval'),
        ],
        [['impl', 'gate']],
      ),
    );
    const card = cardOf(board, 'impl');
    expect(card.lane).toBe('needs_you');
    expect(card.focusNode.id).toBe('gate');
  });

  it('审批挂在审查下游时也能被找到，不只认直接下游', () => {
    const board = deriveBoard(
      run(
        [
          node('impl', 'implement', 'completed'),
          node('review', 'review', 'completed'),
          node('gate', 'approval', 'waiting_approval'),
        ],
        [
          ['impl', 'review'],
          ['review', 'gate'],
        ],
      ),
    );
    const card = cardOf(board, 'impl');
    // 直接下游里没有审批，必须顺着审查再走一层
    expect(card.approval?.id).toBe('gate');
    expect(card.lane).toBe('needs_you');
    expect(card.focusNode.id).toBe('gate');
  });

  it('实现与审查都完成且没有审批时落在「待合并」', () => {
    const board = deriveBoard(
      run(
        [
          node('impl', 'implement', 'completed'),
          node('review', 'review', 'completed'),
        ],
        [['impl', 'review']],
      ),
    );
    const card = cardOf(board, 'impl');
    expect(card.lane).toBe('ready');
    expect(card.focusNode.id).toBe('impl');
  });

  it('审批尚未通过时即便审查已完成也不算「待合并」', () => {
    const board = deriveBoard(
      run(
        [
          node('impl', 'implement', 'completed'),
          node('review', 'review', 'completed'),
          node('gate', 'approval', 'pending'),
        ],
        [
          ['impl', 'review'],
          ['review', 'gate'],
        ],
      ),
    );
    const card = cardOf(board, 'impl');
    expect(card.lane).not.toBe('ready');
  });

  it('四条泳道固定存在且按固定顺序给出，非实现节点不单独成卡', () => {
    const board = deriveBoard(
      run(
        [
          node('impl-a', 'implement', 'running'),
          node('impl-b', 'implement', 'completed'),
          node('review', 'review', 'completed'),
          node('gate', 'approval', 'waiting_approval'),
        ],
        [
          ['impl-b', 'review'],
          ['review', 'gate'],
        ],
      ),
    );

    expect(board.map((column) => column.key)).toEqual([
      'working',
      'needs_you',
      'in_review',
      'ready',
    ]);
    // 审查与审批被折进实现卡里，不该自己再占一张卡
    expect(board.flatMap((column) => column.cards)).toHaveLength(2);
  });
});

describe('并行审查与人工闸门', () => {
  it('直接审批已结束时仍能定位另一路审查下的待审批任务，共用闸门只出现一次', () => {
    const data = run([
      node('i', 'implement', 'completed'), node('g0', 'approval', 'completed'),
      node('r1', 'review', 'completed'), node('r2', 'review', 'completed'),
      node('g1', 'approval', 'waiting_approval'), node('g2', 'approval', 'waiting_approval'),
    ], [['i','g0'], ['i','r1'], ['i','r2'], ['r1','g1'], ['r2','g1'], ['r2','g2']]);
    const card = cardOf(deriveBoard(data), 'i');
    expect([card.lane, card.focusNode.id]).toEqual(['needs_you', 'g1']);
    expect(card.checks.map(n => n.id)).toEqual(['r1', 'r2', 'g0', 'g1', 'g2']);
    data.nodes[4]!.status = 'completed';
    expect(cardOf(deriveBoard(data), 'i').focusNode.id).toBe('g2');
    data.nodes[5]!.status = 'completed';
    expect(cardOf(deriveBoard(data), 'i').lane).toBe('ready');
  });

  it('升级人工的审查本身也是待处理项，不被已完成的同级审查遮蔽', () => {
    const data = run([
      node('i', 'implement', 'completed'), node('ok', 'review', 'completed'),
      node('blocked', 'review', 'waiting_approval'),
    ], [['i','ok'], ['i','blocked']]);
    const card = cardOf(deriveBoard(data), 'i');
    expect(card.lane).toBe('needs_you');
    expect(card.focusNode.id).toBe('blocked');
    expect(card.checks).toHaveLength(2);
    data.nodes[2]!.status = 'failed';
    expect(cardOf(deriveBoard(data), 'i').lane).toBe('in_review');
  });
});
