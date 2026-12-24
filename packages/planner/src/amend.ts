import { PlanFeedback, schemaFeedback } from './feedback.js';
import type { AgentProfile } from '@orchestrator/core';
import {
  DagGenerationError,
  runPlannerAttempt,
  replyPlan,
  PLAN_FILENAME,
  pickPlannerAgent,
  usablePlannerAgents,
  implementationIds,
  preparePlannerWorkspace,
  releasePlannerWorkspace,
  type PlannerExecution,
  type PlannerOptions,
} from './generate.js';
import { teamPrompt } from './meeting-assignment.js';
import { modelGrantPrompt } from '@orchestrator/core';
import { safeParseDag, type Dag, type DagNode } from './schema.js';
import { validateDag, type DagIssue } from './validate.js';

/**
 * 把「用户的一句话」落成对现有任务图的实际修改。
 *
 * 与 `generateDag` 的分工：那条负责从零拆图，这条负责在已经冻结的图上动刀。
 * 两条链路共用同一套交付机制（Agent 把结果写进工作区里的约定文件、后端读文件）
 * 和同一道闸门（schema + validateDag），区别只在 prompt 里给 Agent 的输入：
 * 这里必须给出「当前这张图长什么样」以及「哪些节点已经动不得了」。
 *
 * 参考实现里对应的做法是让 reviewer 用一条命令把结构化结果交回后端
 * （`printf ... | ao review submit --reviews -`）。我们沿用「约定通道交付、
 * 不解析自由输出」这个思路，只是通道从命令换成了工作区里的文件——因为
 * 我们的 Agent 是各家的 CLI，没有统一的可注入子命令。
 */

/** prompt 里带这个标记，回放执行器据此返回确定性的修改后任务图。 */
export const PLANNER_AMEND_MARKER = 'PLANNER_AMEND_JSON';

/**
 * 当前图 JSON 在 prompt 里的锚点。
 *
 * 紧凑摘要给人读，这段 JSON 给「原样修改」一个精确基准——模型和人一样，
 * 照着完整对象改比照着一行摘要重建可靠得多；回放执行器也直接读这一段。
 */
export const CURRENT_DAG_MARKER = 'CURRENT_DAG_JSON';

/**
 * 允许通过对话修改的节点字段。
 *
 * 这份白名单有两处消费者：prompt（告诉 Agent 能改什么）与服务端的改动比对
 * （决定哪些差异算「生效的改动」）。放在一处，是为了它们不会各自漂移——
 * 一旦 prompt 允许改 dependsOn 而服务端不认，用户就会看到「Agent 说改了，
 * 界面没变」这种最难排查的状态。
 *
 * 为什么不含 type：改类型等于换节点职责，要求整张图重新校验甚至重新规划。
 * dependsOn 允许在尚未开始的节点上调整——运行中新增实现必须把新分支接入
 * 未开始的审查/审批/合并链；已开始或已完成的节点仍由锁定规则禁止改动。
 */
export const AMENDABLE_FIELDS = [
  'agentId',
  'title',
  'description',
  'files',
  'deliverables',
  'acceptance',
  'maxAttempts',
  'dependsOn',
] as const;

export type AmendableField = (typeof AMENDABLE_FIELDS)[number];

export interface AmendedPlan {
  dag: Dag;
  /** 实际调用 Agent 的次数 */
  attempts: number;
  /** 过程中累计的校验问题（成功时也可能非空，记录前几轮踩过的坑） */
  issues: DagIssue[];
  agentId: string;
  agentLabel: string;
}

/** 改图选项：比规划多一个「哪些节点已经动不得」。 */
export interface AmendOptions extends PlannerOptions {
  /**
   * 已经开始或已经完成的节点 id。
   *
   * 这些节点的事实已经发生，图里再动它们等于篡改历史。必须由调用方从
   * 运行事实里算出来传进来——Planner 只看得到图，看不到执行到哪一步了。
   */
  lockedNodeIds?: string[];
}

function truncate(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** 单个节点的紧凑摘要：一行说清它是什么、谁做、依赖谁、占哪些文件。 */
function nodeSummary(node: DagNode, locked: boolean): string {
  return [
    `- ${node.id}`,
    node.type,
    oneLine(node.title),
    `agent=${node.agentId ?? '-'}`,
    `deps=${node.dependsOn.join(',') || '-'}`,
    `files=${node.files.join(',') || '-'}`,
    `maxAttempts=${node.maxAttempts}`,
    locked ? '已锁定' : '可改',
  ].join(' | ');
}

export function buildAmendmentPrompt(
  goal: string,
  currentDag: Dag,
  instruction: string,
  catalog: AgentProfile[],
  options: { lockedNodeIds?: string[]; previousIssues?: DagIssue[]; textOnly?: boolean } = {},
): string {
  const locked = new Set(options.lockedNodeIds ?? []);
  const usable = usablePlannerAgents(catalog);
  const roster = usable
    .map((agent) => `- ${agent.id}（${agent.label}）`)
    .join('\n');
  const whitelist = usable.map((agent) => agent.id).join(', ') || '无';
  const previousIssues = options.previousIssues ?? [];

  const lines = [
    '# 任务：按用户的对话指令修改一张已经冻结的任务图',
    '',
    // 与规划 prompt 同一约定：单行，方便执行器与回放器精确识别
    `INSTRUCTION: ${oneLine(instruction)}`,
    '',
    '## 运行目标',
    goal.trim(),
    '',
    '## 用户的指令原文',
    instruction.trim(),
    '',
    `## 当前任务图（原样修改的基准，标记：${CURRENT_DAG_MARKER}）`,
    '```json',
    JSON.stringify(currentDag, null, 2),
    '```',
    '',
    '## 当前任务图摘要',
    ...currentDag.nodes.map((node) => nodeSummary(node, locked.has(node.id))),
    '',
    '## 已锁定的节点（已经开始或已经完成，绝不能出现在你的改动里）',
    locked.size > 0
      ? [...locked].map((id) => `- ${id}`).join('\n')
      : '（没有已锁定的节点）',
    '',
    '## 可用的执行 Agent',
    roster || '（没有可用的 Agent）',
    '',
    `可用 agentId 白名单：${whitelist}`,
    '可承担实现的 agentId：' + (implementationIds(usable).join(', ') || '无，请勿虚构分工。'),
  ];

  if (instruction.length > 4000) {
    lines.push(
      '',
      '> 指令偏长。以「指令原文」为准，但不要因此重写整张图：',
      '> 只改与指令直接相关的节点。',
    );
  }

  lines.push(
    '',
    '## 允许的改动（白名单，超出范围的改动会被后端丢弃）',
    `- 修改尚未开始节点的这些字段：${AMENDABLE_FIELDS.join(' / ')}`,
    '- 新增节点：type 只能是 implement 或 review，必须填白名单里的 agentId',
    '- 删除尚未开始的节点：不得删掉任何已锁定节点所依赖的节点',
    '- 尚未开始（未锁定）的节点可以修改 dependsOn，用于把新增节点接入交付链；已锁定节点的 dependsOn 和其他字段一律不得修改',
    '- 不得修改任何已有节点的 type（新节点可以声明自己的 type 与 dependsOn）',
    '',
    '## 运行中新增实现如何接入交付链',
    '- 每个 implement 都必须位于某个 action: merge 的 route 节点上游，并经过“实现 → 审查 → 人工审批 → 合并”的完整链路。',
    '- 只新增 implement 节点不会自动进入交付链：还要为它新增依赖它的 review 节点，并把新增 review 加入尚未锁定的 approval 节点的 dependsOn（若需要），再让未锁定的 merge route 节点依赖该 approval。',
    '- 通过修改尚未开始节点的 dependsOn 完成接入；不要修改任何已锁定节点的 dependsOn，也不要为了接入而修改已有节点的 type。',
    '- 若需要改动的审查/审批/合并节点都已锁定，或图里缺少可接入的未锁定 delivery 节点，不要篡改锁定节点；保持图不改或只提交合法的部分并说明限制。',
    '- 修改依赖后不得成环或重复；最终整张图仍须通过交付链、Agent 授权与文件范围校验。',
    '- 共享锁文件只分配给一个节点；多条分支修改依赖声明时，由汇合节点统一生成并显式声明锁文件。',
    '',
    '## 交付方式（这是硬要求）',
    ...(options.textOnly ? [
      '直接回复修改后的完整任务图 JSON。编排器负责校验和写入项目，严禁使用 Shell、文件工具、技能或子 Agent。',
    ] : [
      `把修改后的**完整**任务图写入当前工作目录下的 ${PLAN_FILENAME} 文件。`,
    ]),
    '',
    '## 输出要求',
    '文件内容是一个 JSON 对象，不要包含解释文字，也不要用 Markdown 代码块包裹。',
    '结构：{ "title": ..., "summary": ..., "specVersion": ..., "nodes": [ ... ] }，',
    '每个节点形如 { "id", "type", "title", "description", "dependsOn", "files", "agentId", "maxAttempts" }。',
    '',
    '## 硬性约束',
    '- 节点 id 只能用小写字母、数字与连字符，且全图唯一',
    '- 未涉及且不需要接入新节点的节点必须原样保留；已锁定节点的 id、type、dependsOn 与其他字段一个字符都不能改',
    '- 图不允许有环，依赖不得重复；无依赖关系的并行 implement 节点 files 不得相交',
    '- implement 与 review 必须填白名单里的 agentId；approval 填 executor；route 两者都不填',
    '- 新增 implement 必须接入 review → approval → merge 交付链，且只能改未锁定节点的 dependsOn',
    '- 如果这条指令不需要改图，就原样交回当前这张图，不要为了显得有产出而乱改',
    `- 输出前自查一遍上述约束。标记：${PLANNER_AMEND_MARKER}`,
  );

  if (previousIssues.length > 0) {
    lines.push(
      '',
      '## 上一版被拒绝的原因，这次必须改掉',
      ...previousIssues.map((issue) => `- ${issue.message}`),
    );
  }

  return lines.join('\n');
}

/** 续跑修复提示：只回灌本轮校验问题，保留锁定约束与标记。 */
export function buildAmendmentRetryPrompt(
  issues: DagIssue[],
  options: { lockedNodeIds?: string[]; textOnly?: boolean } = {},
): string {
  const locked = options.lockedNodeIds ?? [];
  return [
    '# 续跑修复（同一改图任务与工作区，只修校验问题）',
    '',
    '上一轮提交的修改未通过校验，原因：',
    ...(issues.length > 0
      ? issues.map((issue) => `- ${issue.message}`)
      : ['- 上一轮提交不完整']),
    '',
    '请只修复这些问题并重新提交完整任务图：',
    options.textOnly
      ? '直接回复修正后的完整任务图 JSON，保留无关节点。'
      : `把修正后的完整任务图重写到当前工作目录下的同一文件 ${PLAN_FILENAME}，保留无关节点与原有正确内容，不要整图重写。`,
    '- 只修改指令涉及且尚未开始的节点；不得修改任何已有节点的 type。',
    ...(locked.length > 0 ? [`- 已锁定节点（不得修改任何字段，包括 dependsOn）：${locked.join(', ')}`] : []),
    '- 新增 implement 只能通过修改未锁定节点的 dependsOn 接入 review → approval → merge 交付链。',
    '- 未涉及且不需要接入新节点的节点必须原样保留；不要成环或重复依赖。',
    `- 输出前自查上述约束。标记：${PLANNER_AMEND_MARKER}`,
  ].join('\n');
}

/**
 * 从改图 prompt 里读回「当前任务图」。
 *
 * 只给回放执行器用：它不启动任何进程，却必须交出一张基于当前图的合法新图，
 * 而它能看到的全部信息就是这段 prompt。放在这里而不是服务端，是因为
 * 这段文本由本模块生成——格式变了却忘了改解析方，是最容易漏的一类回归。
 */
export function extractCurrentDagFromPrompt(prompt: string): Dag | undefined {
  const anchor = prompt.indexOf(CURRENT_DAG_MARKER);
  if (anchor === -1) {
    return undefined;
  }
  const fenceStart = prompt.indexOf('```json', anchor);
  if (fenceStart === -1) {
    return undefined;
  }
  const fenceEnd = prompt.indexOf('```', fenceStart + 7);
  if (fenceEnd === -1) {
    return undefined;
  }
  try {
    const parsed = safeParseDag(JSON.parse(prompt.slice(fenceStart + 7, fenceEnd)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function sameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** 已锁定节点的 dependsOn 不得通过改图改动；在 proposer 侧也明确拒绝并回灌。 */
function lockedDependencyIssues(
  currentDag: Dag,
  nextDag: Dag,
  lockedNodeIds: string[] | undefined,
): DagIssue[] {
  if (!lockedNodeIds?.length) {
    return [];
  }
  const locked = new Set(lockedNodeIds);
  const before = new Map(currentDag.nodes.map((node) => [node.id, node]));
  const issues: DagIssue[] = [];
  for (const node of nextDag.nodes) {
    if (!locked.has(node.id)) {
      continue;
    }
    const previous = before.get(node.id);
    if (previous && !sameList(previous.dependsOn, node.dependsOn)) {
      issues.push({
        kind: 'locked-dependency',
        nodeIds: [node.id],
        message: `节点 ${node.id} 已开始或已完成（已锁定），不能修改 dependsOn；请只改尚未开始的节点或新建节点。`,
      });
    }
  }
  return issues;
}


/**
 * 用 Agent 把一条自然语言指令落成对 DAG 的修改。
 *
 * 不合格就把校验问题回灌给同一个 Agent 重写，最多三轮——与 generateDag 同理：
 * 闸门的作用是给出可执行的修改指令，不是拒单。
 *
 * 交付只认文件，不从 stdout 捞 JSON：CLI Agent 的 stdout 是它自己的事件流，
 * 从中捞结构化结果必须猜格式，而「改图」比「从零拆图」更不能猜——猜错的图
 * 会让已经跑了一半的运行长出一张不对的图。
 */
export async function amendDag(
  goal: string,
  currentDag: Dag,
  instruction: string,
  catalog: AgentProfile[],
  execution: PlannerExecution,
  options: AmendOptions = {},
): Promise<AmendedPlan> {
  const agent = pickPlannerAgent(catalog, options.agentId);
  if (!agent) {
    throw new DagGenerationError(
      options.agentId
        ? `指定的 Agent 不在目录里：${options.agentId}`
        : '目录里没有可用的 Agent，先装一个 CLI Agent 或在 Agent 管理页启用',
      0,
      [],
    );
  }
  if (!agent.enabled) {
    throw new DagGenerationError(`Agent ${agent.label} 未启用`, 0, []);
  }
  if (agent.availability === 'missing') {
    throw new DagGenerationError(`Agent ${agent.label} 在本机未安装`, 0, []);
  }

  const maxAttempts = options.maxAttempts ?? 3;
  const textOnly = replyPlan(agent);
  const feedback = new PlanFeedback();
  const issues = feedback.history;

  // 同 generateDag：改图也用一次性目录。固定目录会让上一轮写下的交付文件
  // 在本轮 Agent 没写文件时被读回来，把上一次的图当成这一次的结果。
  const workspaceRunId = `amend-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const cwd = await preparePlannerWorkspace('amend', execution, options, workspaceRunId);
  let limit = maxAttempts;
  let extendedForSession = false;
  let lastSessionId: string | undefined;

  try {
    for (let attempt = 1; attempt <= limit; attempt += 1) {
      const resumeSessionId = agent.capabilities.resume && lastSessionId ? lastSessionId : undefined;
      const prompt = (resumeSessionId
        ? buildAmendmentRetryPrompt(feedback.current, {
            lockedNodeIds: options.lockedNodeIds,
            textOnly,
          })
        : buildAmendmentPrompt(goal, currentDag, instruction, catalog, {
            lockedNodeIds: options.lockedNodeIds,
            previousIssues: feedback.current,
            textOnly,
          }))
        + (options.meetingTeam?.length ? '\n' + teamPrompt(options.meetingTeam, true) : '')
        + (options.modelGrants ? '\n' + modelGrantPrompt(options.modelGrants) + '\n保留已有节点的模型席位和 agentId，新增节点从许可表选择。' : '');
      const { result, raw: submitted, answer, sessionId } = await runPlannerAttempt(
        'amend', agent, execution, options, attempt, prompt, issues, false,
        { cwd, workspaceRunId, ...(resumeSessionId ? { sessionId: resumeSessionId } : {}) },
      );
      options.signal?.throwIfAborted();
      if (result.cancelled) {
        throw new DagGenerationError('规划执行已取消', attempt, issues);
      }

      if (resumeSessionId && sessionId && sessionId !== resumeSessionId) {
        const mismatch = `续跑未回到原会话（期望 ${resumeSessionId}，实际 ${sessionId}）`;
        lastSessionId = undefined;
        feedback.reject([{
          kind: 'session-mismatch',
          nodeIds: [],
          message: mismatch + '；本轮结果作废，改用完整提示词重新改图。',
        }]);
        if (attempt >= limit) {
          if (extendedForSession) {
            throw new DagGenerationError(mismatch + '，且没有剩余重试次数。', attempt, issues);
          }
          limit += 1;
          extendedForSession = true;
        }
        continue;
      }
      if (sessionId) {
        lastSessionId = sessionId;
      }

      if (submitted === undefined) {
        feedback.reject([{ kind: 'schema-invalid', nodeIds: [], message: '本轮未收到完整任务图；请提交修改后的完整 JSON。' }]);
        if (!result.ok && attempt >= limit) {
          throw new DagGenerationError(
            result.timedOut
              ? `改图 Agent 超时（${Math.round(agent.timeoutMs / 1000)} 秒）`
              : `改图 Agent 执行失败：${result.error ?? `退出码 ${result.exitCode ?? '未知'}`}`,
            attempt,
            issues,
          );
        }
        if (attempt >= limit) {
          throw new DagGenerationError(
            textOnly
              ? `Agent 未返回可解析的完整任务图：${truncate(answer || result.output, 400)}`
              : `Agent 没有把修改后的任务图写入 ${PLAN_FILENAME}：${truncate(answer || result.output, 400)}`,
            attempt,
            issues,
          );
        }
        continue;
      }

      const parsed = safeParseDag(submitted);
      if (!parsed.success) {
        feedback.reject(schemaFeedback(parsed.error.issues), submitted);
        if (attempt >= limit) {
          throw new DagGenerationError(
            `Agent 给出的图结构不合法：${truncate(JSON.stringify(submitted), 300)}`,
            attempt,
            issues,
          );
        }
        continue;
      }

      const validation = validateDag(parsed.data, catalog, { requireDeliverables: options.requireDeliverables, modelGrants: options.modelGrants, meetingTeam: options.meetingTeam });
      const lockedIssues = lockedDependencyIssues(currentDag, parsed.data, options.lockedNodeIds);
      if (!validation.ok || lockedIssues.length > 0) {
        feedback.reject([...validation.issues, ...lockedIssues], parsed.data);
        if (attempt >= limit) {
          break;
        }
        continue;
      }

      return {
        dag: parsed.data,
        attempts: attempt,
        issues,
        agentId: agent.id,
        agentLabel: agent.label,
      };
    }

    throw new DagGenerationError(
      `Agent 连续 ${limit} 次给出的任务图都没通过校验`,
      limit,
      issues,
    );
  } finally {
    await releasePlannerWorkspace(execution, workspaceRunId);
  }
}
