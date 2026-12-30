import { replayMeetingTeam, teamPrompt } from './meeting-assignment.js';
import { PlanFeedback, schemaFeedback } from './feedback.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildAgentArgv,
  createParser, longTurnLimitMs,
  modelGrantPrompt, modelSlotKey, type ModelGrants, type MeetingRole,
  type AgentEvent,
  type AgentProfile,
  type AgentRunner,
  type WorkspacePort,
} from '@orchestrator/core';
import { safeParseDag, type Dag } from './schema.js';
import { validateDag, type DagIssue } from './validate.js';

/**
 * 自然语言目标 → DAG。
 *
 * Planner 不是另开一条 API 通道，而是和实现、审查节点一样走 `AgentRunner`：
 * 用目录里已经装好的 CLI Agent 干活。这样凭据由 Agent 自己管，用户装了哪个
 * 就能用哪个，不需要在编排器里再维护一份模型凭据。
 *
 * 这里只负责「让 Agent 产出一张能冻结的图」，不落事件、不派发。契约上与
 * 客户端手写 DAG 走同一条闸门（schema + validateDag），区别是不通过时我们有
 * 资格把问题回灌给 Agent 让它重写，而不是直接拒单。
 */

/** prompt 里带这个标记，回放执行器据此返回确定性 DAG。 */
export const PLANNER_PROMPT_MARKER = 'PLANNER_OUTPUT_JSON';

/**
 * 约定交付文件名。
 *
 * 不让调用方去解析 Agent 的自由输出：CLI Agent 的 stdout 是它自己的事件流
 * （session / status / thinking），从中捞 JSON 必须猜格式，模型一换版本就崩。
 * 改成让 Agent 把结果写进工作区里的约定文件，后端只读文件——读了就是读了，
 * 没读就是没交，没有中间态。
 */
export const PLAN_FILENAME = '.orchestrator-plan.json';

/** 规划器在独立工作区中写入任务图。 */
const PLANNER_POLICY = 'accept-edits' as const;

const DEFAULT_MAX_ATTEMPTS = 3;

export interface PlannerExecution {
  runner: AgentRunner;
  workspace: WorkspacePort;
  restrictedTextReply?: boolean;
  /** 回传 Agent 的增量输出，便于上层记事件或打到日志 */
  onOutput?: (chunk: string) => void;
  /** 回传平台解析后的输出，与任务图交付共用同一个解析器。 */
  onEvents?: (events: AgentEvent[]) => void;
  onRetry?: (attempt: number, reason: string) => void | Promise<void>;
  onRecoverOutput?: (reason: string) => void | Promise<void>;
  workspaceFiles?: () => Promise<string[]>;
}

export interface PlannerOptions {
  modelGrants?: ModelGrants;
  meetingTeam?: MeetingRole[];
  /** Only the built-in replay runner lacks a PM to choose an entry. */
  replayAssignments?: boolean;
  /** A production/local CLI lane persisted by its owner. Missing prior proof never creates a replacement. */
  continuation?: { id?: string; required?: boolean };
  runId?: string;
  signal?: AbortSignal;
  /** 指定用哪个 Agent 规划；留空则按能力与可用性自动挑 */
  agentId?: string;
  model?: string;
  /** Agent 产出不合格时最多重来几次 */
  maxAttempts?: number;
  requireDeliverables?: boolean;
}

export interface GeneratedPlan {
  dag: Dag;
  /** 实际调用 Agent 的次数 */
  attempts: number;
  /**
   * 过程中累计出现过的校验问题（已去重）。
   * 成功时也可能非空：它记录的是 Agent 前几轮踩过的坑，是排障线索而非错误。
   */
  issues: DagIssue[];
  agentId: string;
  agentLabel: string;
}

/**
 * 生成失败。单独成型是为了让上层区分「Agent 给的图不合格」（带 issues，
 * 能展示给人看）和「Agent 压根跑不起来」（没有 issues，讲了也没用）。
 */
export class DagGenerationError extends Error {
  readonly attempts: number;
  readonly issues: DagIssue[];

  constructor(
    message: string,
    attempts: number,
    issues: DagIssue[],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'DagGenerationError';
    this.attempts = attempts;
    this.issues = issues;
  }
}

/** 打分只为了让「能给出结构化输出、而且本机真的跑得通」的 Agent 排前面。 */
function scoreAgent(agent: AgentProfile): number {
  let score = 0;
  if (agent.availability === 'ready') {
    score += 4;
  } else if (agent.availability === 'installed') {
    score += 2;
  }
  if (agent.capabilities.structured) {
    score += 2;
  }
  if (agent.capabilities.tools) {
    score += 1;
  }
  return score;
}

/** 可参与规划的 Agent：已启用且本机不是 missing。 */
export function usablePlannerAgents(catalog: AgentProfile[]): AgentProfile[] {
  return catalog
    .filter((agent) => agent.enabled && agent.availability !== 'missing')
    .sort((left, right) => scoreAgent(right) - scoreAgent(left));
}

export function pickPlannerAgent(
  catalog: AgentProfile[],
  agentId?: string,
): AgentProfile | undefined {
  if (agentId) {
    // 显式指定就不做二次筛选，让上层拿到明确原因而不是被悄悄换掉
    return catalog.find((agent) => agent.id === agentId);
  }
  return usablePlannerAgents(catalog)[0];
}

/** Generated examples must not nominate a disabled, missing or text-only implementer. */
export function implementationIds(usable: AgentProfile[]): string[] {
  return usable.filter(agent => agent.transport !== 'http-model' && agent.capabilities?.tools === true)
    .map(agent => agent.id);
}

function capabilityTags(agent: AgentProfile): string {
  const tags: string[] = [];
  if (agent.capabilities.structured) tags.push('结构化输出');
  if (agent.capabilities.streaming) tags.push('流式');
  if (agent.capabilities.tools) tags.push('工具');
  return tags.length > 0 ? tags.join('、') : '基础';
}

function buildPlannerPrompt(
  goal: string,
  catalog: AgentProfile[],
  previousIssues: DagIssue[],
  textOnly = false,
  workspaceFiles: string[] = [],
  boundedCodeBuddy = false,
): string {
  const usable = usablePlannerAgents(catalog);
  const implementers = implementationIds(usable);
  const roster = usable
    .map((agent) => `- ${agent.id}（${agent.label} · ${capabilityTags(agent)}）`)
    .join('\n');
  const example = implementers.length ? [
    { id: 'impl-core', type: 'implement', title: '实现核心流程', dependsOn: [],
      files: ['src/core/**'], deliverables: [{ path: 'src/core/index.ts', description: '核心流程入口' }],
      acceptance: ['给定参考输入，运行主流程，输出符合示例'], agentId: implementers[0], maxAttempts: 3 },
    { id: 'approve', type: 'approval', title: '人工验收', executor: '项目负责人', dependsOn: ['impl-core'] },
    { id: 'ship', type: 'route', title: '合并交付', action: 'merge', dependsOn: ['approve'] },
  ] : [
    { id: 'review-spec', type: 'review', title: '核对规格', agentId: usable[0]?.id,
      acceptance: ['列出规格中尚未说明的验收条件'] },
  ];

  const lines = [
    '# 任务：把目标拆成可执行的任务图',
    '',
    // 单行目标，方便执行器与回放器精确识别，不必在整段 prompt 里猜
    `GOAL: ${goal.trim().replace(/\s+/g, ' ').slice(0, 240)}`,
    '',
    '## 目标原文',
    goal.trim(),
    '',
    '## 可用的执行 Agent',
    roster || '（没有可用的 Agent）',
    '',
    `可用 agentId 白名单：${usable.map((agent) => agent.id).join(', ') || '无'}`,
    '',
    ...(workspaceFiles.length ? ['## 仓库已跟踪文件（节录）', JSON.stringify(workspaceFiles), ''] : []),
    '## 交付方式',
    ...(textOnly ? [
      '只在最终回复提交完整任务图 JSON。编排器负责解析、校验和写入项目。',
      '使用上面给出的目标、文件索引和可用 Agent。直接生成结果，严禁调用 Shell、文件工具、技能或子 Agent。',
    ] : [
      `把最终的任务图 JSON 写入当前工作目录下的 ${PLAN_FILENAME} 文件，用你的写文件工具完成。`,
      ...(boundedCodeBuddy ? [
        '只做规划，不实作、不测试、不启动进程，不改任何项目文件。已有工程只读必要的入口；新项目不必遍历目录。',
        '使用 Write 一次写完任务图，并立即结束。不要反复读取或编辑已提交的文件；应用会独立校验。',
      ] : ['写好文件后可附一句说明。']),
    ]),
    '',
    '## 输出要求',
    '验收每节点最多 12 条，每条建议不超过 300 字（硬上限 1600 字）；每节点最多 40 个交付文件，每个说明最多 640 字。优先给出具体路径和短小可测的条件，过长的工作包按依赖合理拆开。',
    '任务图是一个 JSON 对象，不要包含解释文字，也不要用 Markdown 代码块包裹。',
    '- 实现节点只可选择具备工程工具的 Agent。HTTP 文本模型可以承担规划或文本审查。',
    '可承担实现的 agentId：' + (implementers.join(', ') || '无，请明确指出缺少工程执行者，不要虚构分工。'),
    '结构示例：',
    JSON.stringify({ title: '短标题', summary: '一句话说明这张图做什么', specVersion: 'v1.0', nodes: example }, null, 2),
    '',
    '## 分解方法',
    textOnly ? '- 根据规格和已提供的路径规划。缺少工程信息时，在对应任务的验收或说明中标出需要核实的入口。'
      : '- 先通读目标、界面流程、限制和验收条件，有既有工程时核实入口与已有模块。',
    '- 按业务主链拆分阶段。先确定共享接口或基础约定，再展开可并行的实施任务，最后串起集成、端到端验证和交付。',
    '- 实现任务的 files 是允许改动的边界，deliverables 是实际要落盘的文件清单。每个交付项给具体相对路径与用途，不使用通配符。若要求删除文件，声明 kind: remove。',
    '- 界面、游戏或设计任务若需要视觉判断，优先为当前可运行作品规划实际截图；有不同方向时尽量提供两张可比较的图。把确切 PNG/JPEG/WebP 相对路径放进该实现节点的 files 和 deliverables。visuals/captures/ 是实机采集，visuals/concepts/ 是效果图，visuals/demos/ 是演示图；不能把概念图当作实机验收，没有采集或生成能力就说明，不伪造。纯后端或文字任务无需图片。每图建议小于 4 MiB。',
    '- 根目录共享锁文件（如 pnpm-lock.yaml）只能分配给一个节点。若多条并行分支修改依赖声明，由依赖这些分支的节点统一生成锁文件，并将其列入 files 和 deliverables。',
    '- deliverables 仅可添加到 implement 节点。review、approval、route 节点省略 deliverables。',
    '- 实现和审查节点各填 acceptance，写明可以重现的输入、操作与预期结果。审查任务覆盖主路径和与范围相关的失败场景。',
    '- 从最终交付倒推：为每项用户可见的行为写一个具体的输入 → 操作 → 预期输出与证据路径，再分配文件与负责人。不要把“文件存在”当作“功能通过”。',
    '- 只用依赖表达真正的等待条件；独立产物并行，在消费接口、文件或验收结果的位置汇合。简单任务不要人为分层。',
    '- 并行举例（不是固定模板）：基础 A 就绪后，B 和 C 分别依赖 A，B/C 各交付自己的结果，不互相依赖；D 只有在确实要消费两方结果时才把 B 与 C 都列入 dependsOn。不要为了卡片排列或编号添加依赖。',
    '- 写跨层前置时，保留确实要直接读取的上游产物或验收证据；不要重复添加已被前序链路覆盖的纯等待关系。',
    '- 若包含审查，先接入全部相关分支的最终实现，再由审查进入人工审批，最后合并；各条交付链不得借用其他分支的审批。',
    '- 分解粒度按用户设置。同一责任且验收不可分的工作可以合并，审批和关键验证应能在图上定位。',
    '- 写图前逐项核对规格，关注漏项、交叉覆盖、无效并行、缺少验收和未验证的假设。不要为凑数量拆碎简单任务。',
    '',
    '## 硬性约束',
    '- 节点 id 只能用小写字母、数字与连字符，且全图唯一',
    '- type 只能是 implement / review / approval / route',
    '- implement 与 review 必须填 agentId，且只能取上面白名单里的值',
    '- approval 填 executor（人类角色名），不要填 agentId',
    '- route 两者都不填。交付代码的任务图最后加入人工审批节点以及依赖它的 route 节点，并给 route 设置 action: merge',
    '- 无依赖关系的并行 implement 节点，files 不得相交',
    '- 图不允许有环。同一节点的 dependsOn 中不得重复列出同一依赖。',
    '- 有其他可用 Agent 时，优先让不同于实现者的 Agent 进行审查。',
    `- 输出前自查一遍上述约束。标记：${PLANNER_PROMPT_MARKER}`,
  ];

  if (previousIssues.length > 0) {
    lines.push(
      '',
      '## 上一版被拒绝的原因，这次必须改掉',
      ...previousIssues.map((issue) => `- ${issue.message}`),
    );
  }

  return lines.join('\n');
}

/**
 * 从整段输出里找出第一个「看起来像 DAG」的 JSON 对象。
 *
 * 不能只取第一个 `{`：CLI Agent 的输出本身是事件流（session / status /
 * thinking），第一个配平对象是事件而不是答案。所以逐个扫描配平对象，
 * 只认带 `nodes` 数组的那个——这才是任务图。
 */
export function extractJsonObject(text: string): unknown {
  const candidates = [/(?:```(?:json)?\s*)([\s\S]*?)```/i.exec(text)?.[1], text]
    .filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    let index = 0;
    while (index < candidate.length) {
      const start = candidate.indexOf('{', index);
      if (start === -1) {
        break;
      }
      const slice = sliceBalancedObject(candidate.slice(start));
      if (!slice) {
        break;
      }
      try {
        const value: unknown = JSON.parse(slice);
        if (looksLikeDag(value)) {
          return value;
        }
      } catch {
        // 这个对象不完整或是别的东西，继续往后找
      }
      index = start + slice.length;
    }
  }
  return undefined;
}

/**
 * 读 Agent 写下来的交付文件。没有就是没交，不猜。
 *
 * 导出是为了让 `amend.ts` 用同一份读取逻辑：两条链路交付的是同一个文件，
 * 谁先谁后改一下读取细节，就会一边读得到、一边读不到。
 */
export async function readSubmittedPlan(cwd: string): Promise<unknown | undefined> {
  try {
    const raw = await readFile(join(cwd, PLAN_FILENAME), 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    return undefined;
  }
}

export function replyPlan(agent: AgentProfile): boolean {
  return agent.transport === 'acp' || agent.transport === 'http-model';
}

export function draftFromReplies(...replies: string[]): unknown {
  for (const reply of replies) {
    const parsed = extractJsonObject(reply);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

interface PlanFileSnapshot {
  present: boolean;
  digest?: string;
}

/** 记录本轮开始前的交付文件基线；未变化的旧文件不得被当成新一轮提交。 */
async function snapshotPlanFile(cwd: string): Promise<PlanFileSnapshot> {
  try {
    const raw = await readFile(join(cwd, PLAN_FILENAME), 'utf8');
    return {
      present: true,
      digest: createHash('sha256').update(raw).digest('hex'),
    };
  } catch {
    return { present: false };
  }
}

/** 只有本轮确实写入或改动了交付文件，才把它读作本轮提交。 */
async function readChangedPlanFile(
  cwd: string,
  baseline: PlanFileSnapshot,
): Promise<unknown | undefined> {
  const after = await snapshotPlanFile(cwd);
  if (!after.present) {
    return undefined;
  }
  if (baseline.present && baseline.digest === after.digest) {
    return undefined;
  }
  try {
    const raw = await readFile(join(cwd, PLAN_FILENAME), 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    return undefined;
  }
}

function looksLikeDag(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { nodes?: unknown }).nodes)
  );
}

/** 按括号配平截取，字符串里的括号不算。 */
function sliceBalancedObject(text: string): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(0, index + 1);
      }
    }
  }
  return undefined;
}


function truncate(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

/** 续跑提示只回灌本轮校验问题，保留标记与安全约束，不重发整份目标规格。 */
export function buildPlannerRetryPrompt(
  issues: DagIssue[],
  textOnly: boolean,
  boundedCodeBuddy = false,
): string {
  return [
    '# 续跑修复（同一规划任务与工作区，只修校验问题）',
    '',
    '上一轮提交未通过校验，原因：',
    ...(issues.length > 0
      ? issues.map((issue) => `- ${issue.message}`)
      : ['- 上一轮提交不完整']),
    '',
    '请只修复这些问题并重写同一份完整任务图：',
    textOnly
      ? '直接回复修正后的完整任务图 JSON，保留无关节点。'
      : `把修正后的完整任务图重写到当前工作目录下的同一文件 ${PLAN_FILENAME}，保留无关节点与原有正确内容，不要整图重写。`,
    '- 不要做与这些问题无关的改动；未涉及的节点原样保留。',
    '- 遵守原任务的硬性约束（节点 id、type、agentId 白名单、无环、依赖唯一、交付链）。',
    '- 输出 JSON 对象，不要包含解释文字或 Markdown 代码块。',
    ...(textOnly ? ['- 严禁调用 Shell、文件工具、技能或子 Agent。'] : []),
    ...(boundedCodeBuddy ? ['- 只做规划，不实作、不测试、不启动进程，不改任何项目文件。'] : []),
    `- 输出前自查上述约束。标记：${PLANNER_PROMPT_MARKER}`,
  ].join('\n');
}

const PLANNER_WORKSPACE_NODE = 'attempt-1';

/** 一次规划/改图只准备一个临时工作区，跨校验重试复用并在结束时释放。 */
export async function preparePlannerWorkspace(
  operation: 'generate' | 'amend',
  execution: PlannerExecution,
  options: PlannerOptions,
  workspaceRunId: string,
): Promise<string> {
  options.signal?.throwIfAborted();
  try {
    return await execution.workspace.prepare(workspaceRunId, PLANNER_WORKSPACE_NODE);
  } catch (error) {
    const phase = operation === 'generate' ? '规划' : '改图';
    throw new DagGenerationError(
      phase + '工作区准备失败：' + (error as Error).message,
      1,
      [],
      { cause: error },
    );
  }
}

/** 释放失败不得掩盖原始错误，也不得让已成功的规划失败。 */
export async function releasePlannerWorkspace(
  execution: PlannerExecution,
  workspaceRunId: string,
): Promise<void> {
  await execution.workspace.release(workspaceRunId, PLANNER_WORKSPACE_NODE).catch(() => {});
}

/**
 * 在已准备的工作区里跑一轮 Agent。
 *
 * 工作区由调用方跨 attempt 复用；这里只负责本轮执行、记录交付文件基线并
 * 捕获会话 id。绝不把失败/取消的回调结果继续交给模型，错误原样抛给调用方。
 */
export async function runPlannerAttempt(
  operation: 'generate' | 'amend',
  agent: AgentProfile,
  execution: PlannerExecution,
  options: PlannerOptions,
  attempt: number,
  prompt: string,
  issues: DagIssue[],
  boundedCodeBuddy = false,
  context: { cwd: string; workspaceRunId: string; sessionId?: string },
) {
  const { cwd, workspaceRunId, sessionId: resumeSessionId } = context;
  const textOnly = execution.restrictedTextReply || replyPlan(agent);
  const policy = textOnly ? 'default' : PLANNER_POLICY;
  const nodeId = 'attempt-' + attempt;
  options.signal?.throwIfAborted();
  const baseline = await snapshotPlanFile(cwd);
  const argv = buildAgentArgv(agent, {
    prompt,
    workdir: cwd,
    policy,
    model: options.model,
    ...(resumeSessionId ? { session: resumeSessionId, resume: true } : {}),
  });

  // 必须按平台解析，不能从裸 stdout 里捞 JSON：CLI Agent 的输出本身
  // 就是一串 JSON 事件（session / status / thinking），第一个 `{` 抓到的是
  // 事件而不是答案。只把 text 与 result 类事件拼成正文，再从正文里找 DAG。
  const parser = createParser(agent.launch.parser);
  let answer = '';
  let final = '';
  let sessionId: string | undefined;
  let mismatch = false;
  const capture = (id:string) => {
    if (!id || id.length > 256) return;
    if ((resumeSessionId && id !== resumeSessionId) || (sessionId && id !== sessionId)) { mismatch=true; return; }
    if (!sessionId) { sessionId=id; execution.onEvents?.([{kind:'session',sessionId:id}]); }
  };
  const collect = (events: AgentEvent[]): void => {
    for(const event of events) if (event.kind==='session' && event.sessionId) capture(event.sessionId);
    if(mismatch || (options.continuation && resumeSessionId && !sessionId)) return;
    execution.onEvents?.(events.filter(event => event.kind !== 'session'));
    for (const event of events) {
      if (event.kind === 'text') answer += event.text ?? '';
      if (event.kind === 'result' && event.text) final = event.text;
    }
  };

  const limit = operation === 'generate' ? longTurnLimitMs(agent) : agent.timeoutMs;
  // The structured CodeBuddy adapter can grant grace for real activity only, inside the absolute cap.
  const grace = boundedCodeBuddy ? Math.min(60_000, Math.floor(limit / 10)) : 0;
  const result = await execution.runner.run(
    {
      runId: options.runId ?? workspaceRunId,
      nodeId,
      agentId: agent.id,
      model: options.model,
      bin: agent.launch.bin,
      argv,
      // Agent 从 stdin 读提示词时才有这一项，否则走 argv 里的位置参数
      stdin: agent.launch.stdin ? prompt : undefined,
      prompt,
      ...(operation === 'generate' && options.requireDeliverables && { requireDeliverables: true }),
      cwd,
      timeoutMs: limit - grace,
      ...(operation === 'generate' && { observeTurnActivity: true }),
      ...(grace ? { progressGraceMs: grace } : {}),
      ...(options.continuation && {onNativeSession:capture}),
      ...(resumeSessionId ? { sessionId: resumeSessionId, requireSameSession: true } : {}),
      signal: options.signal,
      policy,
    },
    (chunk) => {
      collect(parser.push(chunk));
      execution.onOutput?.(chunk);
    },
  );
  collect(parser.finish());
  if (mismatch || (options.continuation && resumeSessionId && sessionId !== resumeSessionId)) {
    throw new DagGenerationError('无法确认续跑回到原 CLI 会话，已停止；未采纳本轮结果，也不会另开会话。' +
      (result.error ? ' '+result.error.slice(0,240) : ''), attempt, issues);
  }

  options.signal?.throwIfAborted();
  const submittedFile = execution.restrictedTextReply || agent.transport === 'http-model'
    ? undefined
    : await readChangedPlanFile(cwd, baseline);
  // An amendment must not infer a changed graph from CLI status output.
  if (operation === 'amend') {
    const reply = textOnly && result.ok ? draftFromReplies(final, answer, result.output) : undefined;
    const raw = reply ?? submittedFile;
    return { result, answer, final, raw, sessionId };
  }
  const reply = draftFromReplies(final, answer, result.output);
  const raw = textOnly && reply !== undefined ? reply : submittedFile ?? reply;
  return { result, answer, final, raw, sessionId };
}

/**
 * 用 Agent 生成并校验一张 DAG。
 *
 * 不合格就把校验问题原样回灌给同一个 Agent 重写——这是它区别于「一次性生成」
 * 的地方：闸门不是为了拒单，而是为了给出可执行的修改指令。
 */
export async function generateDag(
  goal: string,
  catalog: AgentProfile[],
  execution: PlannerExecution,
  options: PlannerOptions = {},
): Promise<GeneratedPlan> {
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

  if (options.requireDeliverables && !implementationIds(usablePlannerAgents(catalog)).length) {
    const message = '交付计划缺少可用的实施 Agent，请在客户端启用已安装且具备工程工具的 Agent。';
    throw new DagGenerationError(message, 0, [{ kind: 'agent-tools-required', nodeIds: [], message }]);
  }

  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const textOnly = execution.restrictedTextReply || replyPlan(agent);
  const boundedCodeBuddy = !textOnly && agent.id === 'workbuddy' && (agent.transport ?? 'cli') === 'cli';
  const files = textOnly ? await execution.workspaceFiles?.() ?? [] : [];
  const feedback = new PlanFeedback();
  const issues = feedback.history;

  // 每次规划用一套独立的工作目录。
  //
  // 之前固定用 planner/plan-N，目录会在多次运行之间复用：上一轮 Agent 写下的
  // 交付文件还留在那里，新一轮若因为模型没写文件（或还没来得及写），
  // readSubmittedPlan 就会把上一次的计划读回来——用户看到「写计算器」
  // 展开成「起草 README」。用一次性目录从根上避免这种事。
  const workspaceRunId = options.continuation ? 'native-generate' : `planner-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const cwd = await preparePlannerWorkspace('generate', execution, options, workspaceRunId);
  const limit = maxAttempts;
  let lastSessionId = options.continuation?.id;

  try {
    for (let attempt = 1; attempt <= limit; attempt += 1) {
      if (options.continuation && (attempt > 1 || options.continuation.required || lastSessionId) && (!lastSessionId || !agent.capabilities.resume))
        throw new DagGenerationError('未能核实原规划 CLI 会话；已保留运行记录，未新建会话。', attempt-1, issues);
      const resumeSessionId = agent.capabilities.resume && lastSessionId ? lastSessionId : undefined;
      const prompt = [
        resumeSessionId && attempt > 1
          ? buildPlannerRetryPrompt(feedback.current, Boolean(textOnly), boundedCodeBuddy)
          : buildPlannerPrompt(goal, catalog, feedback.current, Boolean(textOnly), files, boundedCodeBuddy),
        ...(options.meetingTeam?.length ? [teamPrompt(options.meetingTeam)] : []),
        ...(options.modelGrants ? [modelGrantPrompt(options.modelGrants)] : []),
        ...(!resumeSessionId && feedback.draft
          ? ['## 上一轮候选图（仅修复当前问题，保留无关节点）', feedback.draft]
          : []),
      ].join('\n');
      const { result, raw, final, answer, sessionId } = await runPlannerAttempt(
        'generate', agent, execution, options, attempt, prompt, issues, boundedCodeBuddy,
        { cwd, workspaceRunId, ...(resumeSessionId ? { sessionId: resumeSessionId } : {}) },
      );
      const candidate = final || answer.trim() || result.output;
      options.signal?.throwIfAborted();
      if (result.cancelled) {
        throw new DagGenerationError('规划执行已取消', attempt, issues);
      }

      const timeoutSource = result.diagnostic?.timeoutSource;
      const timedOut = Boolean(result.timedOut) || timeoutSource === 'provider';
      const timeoutSeconds = Math.ceil((result.diagnostic?.limitMs ?? longTurnLimitMs(agent)) / 1000);
      const timeoutReason = timeoutSource === 'provider'
        ? result.error ?? '模型服务或网关提前超时，请缩小拆解范围或检查上游设置'
        : timeoutSource === 'inactivity'
          ? `规划 Agent 连续 ${timeoutSeconds} 秒没有可确认的进度`
          : `规划 Agent 达到单次执行时限（${timeoutSeconds} 秒）`;

      if (sessionId) {
        lastSessionId = sessionId;
      }

      if (raw === undefined) {
        feedback.reject([{ kind: 'schema-invalid', nodeIds: [], message: '本轮未收到完整任务图；请重新提交完整 JSON。' }]);
        if (!result.ok) {
          const reason = timedOut
            ? timeoutReason
            : `规划 Agent 执行失败：${result.error ?? `退出码 ${result.exitCode ?? '未知'}`}`;
          if (timedOut) throw new DagGenerationError(reason + '；未发现完整任务图，没有自动重新调用。', attempt, issues);
          if (attempt >= limit) throw new DagGenerationError(reason, attempt, issues);
          await execution.onRetry?.(attempt, truncate(reason, 450));
          continue;
        }
        const reason = textOnly ? 'Agent 未返回完整的任务图 JSON' : 'Agent 未找到可读取的任务图 ' + PLAN_FILENAME;
        if (attempt >= limit) throw new DagGenerationError(reason + '：' + truncate(candidate, 400), attempt, issues);
        await execution.onRetry?.(attempt, reason);
        continue;
      }

      const parsed = safeParseDag(raw);
      if (!parsed.success) {
        if (timedOut) throw new DagGenerationError(timeoutReason + '；已收到的任务图结构不完整，没有自动重新调用。', attempt, issues);
        // 结构错误也必须回灌：只说「不合格」，Agent 下一轮还是会犯同样的错
        feedback.reject(schemaFeedback(parsed.error.issues), raw);
        if (attempt >= limit) {
          throw new DagGenerationError(
            `Agent 给出的图结构不合法：${truncate(JSON.stringify(raw), 300)}`,
            attempt,
            issues,
          );
        }
        const issue = parsed.error.issues[0];
        const detail = issue && (issue.path.join('.') || '根对象') + ' ' + issue.message;
        await execution.onRetry?.(attempt, '任务图格式有误' + (detail ? ' · ' + detail : ''));
        continue;
      }

      if (options.replayAssignments && options.modelGrants) {
        const next = { implement: 0, review: 0 };
        for (const node of parsed.data.nodes) {
          if (node.type !== 'implement' && node.type !== 'review') continue;
          const entries = options.modelGrants[node.type];
          const index = next[node.type]++ % entries.length;
          node.modelSlot = modelSlotKey(node.type, index);
          node.agentId = entries[index]!.agentId;
        }
      }
      if (options.replayAssignments && options.meetingTeam?.length) replayMeetingTeam(parsed.data, options.meetingTeam);
      const validation = validateDag(parsed.data, catalog, {
        meetingTeam: options.meetingTeam,
        modelGrants: options.modelGrants,
        requireDeliverables: options.requireDeliverables,
        requireInstalled: true,
      });
      if (!validation.ok) {
        feedback.reject(validation.issues, parsed.data);
        if (timedOut) throw new DagGenerationError(timeoutReason + '；已收到的任务图未通过校验，没有自动重新调用。', attempt, issues);
        if (attempt >= limit) break;
        await execution.onRetry?.(attempt, validation.issues.slice(0, 2).map((issue) => issue.message).join('。'));
        continue;
      }

      if (!result.ok) {
        const reason = timedOut
          ? `${timeoutReason}，已保留并校验其提交的任务图。`
          : '规划 Agent 未正常结束，已保留并校验其提交的任务图。';
        await execution.onRecoverOutput?.(reason);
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
      `Agent 连续 ${limit} 次给出的 DAG 都没通过校验`,
      limit,
      issues,
    );
  } finally {
    await releasePlannerWorkspace(execution, workspaceRunId);
  }
}
