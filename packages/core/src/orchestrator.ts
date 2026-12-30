import { executionReviewBudget } from './long-turn.js';
import { changedHandoffInputs } from './artifact-gate.js';
import { planMinimalRework,type ReviewIssue } from './node-control.js';
import { meetingWorkerPrompt, validMeetingAssignment } from './meeting-team.js';
import { grantedModel } from './model-grants.js';
import { publicToolFields } from './tool-evidence.js';
import { downstreamIds } from './journal.js';
import { cliProcessStatusText } from './execution.js';
import { buildAgentArgv, type AgentProfile } from './agents.js';
import type {
  AgentRunResult,
  AgentRunner,
  MergeResult,
  NodeArtifact,
  WorkspacePort,
} from './execution.js';
import {
  createParser,
  type AgentEvent,
  type AgentUsage,
} from './parsers.js';
import { archivedSupervisorNode, supervisorPhaseBlock } from './supervision.js';
import { DEFAULT_CONCURRENCY, runSettlementEvent, pendingHumanWork, pickBatch } from './scheduler.js';
import { resolveSession } from './session.js';
import { checkDelivery, upstreamGateBlock, type FieldReader } from './artifact-gate.js';
import { freezeNodeHandoff } from './handoff.js';
import { writeScopeConflict } from './write-scope.js';
import type {
  NodeFacts,
  OrchestratorEvent,
  PublishedInput,
  ReviewVerdict,
  ReviewDecisionReceipt,
  RunFacts,
  SavedTaskFiles,
} from './types.js';

export interface AdvanceDeps {
  /** Desktop policy: negative independent review needs a separate owner decision. */
  reviewOwnerConsent?:boolean;
  /** Owner-approved, scoped artifact application. Never create a native session, infer token usage,
   * or invoke an AgentRunner for this path; publication still uses the ordinary evidence gates. */
  externalWork?:{nodeId:string;prepare:(inputs:{nodeId:string;commit:string}[])=>Promise<string>;summary:import('./types.js').ExternalImplementation;apply:(cwd:string,active:()=>boolean)=>Promise<void>};
  /** Allow a pending human amendment to settle before issuing another batch. */
  waitBeforeDispatch?: (runId: string) => Promise<void> | undefined;
  getRun(runId: string): RunFacts | undefined;
  emit(event: OrchestratorEvent): Promise<void>;
  runner: AgentRunner;
  /**
   * 按运行取工作区：每个运行可能指向不同仓库，不能再是一个全局实例。
   *
   * 之前这里是 `workspace: WorkspacePort`，于是所有运行的成果都堆在启动
   * server 的那个仓库里——「先确定在哪儿干活，再开工」这个顺序被跳过了。
   *
   * 实现方应当按 `run.workspaceRoot` 缓存实例（同一个根目录复用一份），
   * 因为审批、普通路由节点这些零执行节点也会走到这条取值路径上。
   */
  workspaceFor: (run: RunFacts) => WorkspacePort;
  temporaryExecutor?(run:RunFacts,node:NodeFacts):{agent:AgentProfile;model:string}|undefined;
  assessReview?(run:RunFacts,review:NodeFacts,verdict:ReviewVerdict,callId:string|undefined,inputs:PublishedInput[],issues:ReviewIssue[],evidence:string,cwd:string):Promise<ReviewDecisionReceipt>;
  assessRework?(run:RunFacts,review:NodeFacts,targets:string[],evidence:string,cwd:string):Promise<string[]|undefined>;
  resolveAgent(agentId: string): AgentProfile | undefined;
  now(): string;
  concurrency?: number;
  /** 单次推进的最大轮次，防止调度循环失控 */
  maxRounds?: number;
  /**
   * 确定性会话 id 派生器，供 `session.derive: 'uuidv5'` 的平台续跑。
   *
   * 必须由宿主注入：派生要用 node:crypto，而内核要能被前端打包。
   * 不注入时 uuidv5 类平台一律降级为新跑——比让它们带着空 session 启动安全。
   */
  deriveSessionId?: (runId: string, nodeId: string) => string;
  /** Real local execution refuses a new conversation for a prior dispatch. Replay mode is stateless. */
  strictNativeSessions?: boolean;
  /**
   * 排障日志。续跑判定里的「为什么没续上」不写成事件（正常降级不该刷屏），
   * 但也不该消失，因此只走这条可选通道。
   */
  log?: (msg: string, detail?: unknown) => void;
  /**
   * 把节点产物落盘，返回文件路径。
   *
   * 编排内核不碰文件系统，存哪儿由宿主决定；返回 undefined 表示
   * 存盘失败，此时事件里不带 diffPath，下游读到的是「没有 diff」。
   */
  saveArtifact?: (
    runId: string,
    nodeId: string,
    artifact: NodeArtifact,
  ) => Promise<string | undefined>;
  /**
   * 读回某节点上次落盘的 diff 文本，供审查提示词使用
   */
  loadArtifact?: (runId: string, nodeId: string, commit?: string) => Promise<string | undefined>;
  readExpectedField?:FieldReader;
  saveTaskFiles?: (run: RunFacts, node: NodeFacts, cwd: string, commit?: string) => Promise<SavedTaskFiles | undefined>;
  missingWorktreeDeliverables?: (run: RunFacts, node: NodeFacts, cwd: string) => Promise<string[] | undefined>;
  saveRecoveryFiles?: (run: RunFacts, node: NodeFacts, cwd: string) => Promise<SavedTaskFiles | undefined>;
  exportDelivery?: (run: RunFacts, node: NodeFacts, result: Extract<MergeResult, { ok: true }>) => Promise<SavedTaskFiles | undefined>;
  memory?: {
    context(runId: string, nodeId: string, agentId: string): Promise<string | undefined>;
    remember(runId: string, nodeId: string, agentId: string, result: AgentRunResult, text: string): Promise<void>;
  };
  /**
   * 中止信号。
   *
   * 只控制「还要不要派发下一批」：`abort` 之后已经在跑的节点不会被强行
   * 打断，也不会被这里判成失败——它们的结局由 runner 的 `cancelled` 决定。
   * 编排器不越过执行层去替进程下结论，这是本层唯一的正确姿势。
   */
  signal?: AbortSignal;
  /**
   * 节点级「进行中」标记，键由 `nodeInFlightKey` 生成。
   *
   * 存在的唯一理由是：同一个节点不能有两个 Agent 进程。整轮推进与单节点运行
   * 是两条独立的调用路径，光靠节点事实挡不住——事实是在 `node.started` 落盘
   * 之后才变成 running 的，而两条路径可能在同一拍里各自读到了「还没开始」。
   *
   * 由宿主注入并持有，内核只负责在里面登记与撤销：表必须是全进程唯一的一份，
   * 内核自己 `new Set()` 出来的东西对下一次调用毫无约束力。
   */
  nodeInFlight?: Set<string>;
  /**
   * 读取某个运行的事件流。
   *
   * 内核不持有事件日志（`emit` 是单向的），但提示词需要一件只存在于事件里的
   * 东西：人在这个节点开发过程中说过的话（`node.message`）。它不能进
   * `NodeFacts`——那是可审计的历史，不是状态，理由见 journal 里那条分支。
   *
   * 刻意可选：不注入就等于「这个宿主不提供补充要求」，提示词退化成原样。
   * 让它在类型上必填，会把所有只关心调度的调用方（含大量测试）一起拖下水，
   * 而它们本来就没有历史可读。
   */
  eventsForRun?: (runId: string) => readonly OrchestratorEvent[];
}

/**
 * 节点级进行中标记的键。
 *
 * 用 `runId/nodeId` 而不是只有 nodeId：不同运行里的同名节点是完全不相干的两件事，
 * 撞键会把另一个运行里正常执行的节点判成「正在跑」。
 */
export function nodeInFlightKey(runId: string, nodeId: string): string {
  return `${runId}/${nodeId}`;
}

export type AdvanceStopReason =
  | 'idle'
  | 'awaiting_human'
  | 'paused'
  | 'cancelled'
  | 'max_rounds'
  | 'missing_run';

export interface AdvanceResult {
  executed: string[];
  stopped: AdvanceStopReason;
}

function structuredVerdict(output:string):{verdict:ReviewVerdict;issues?:unknown}|undefined{
  const body=output.trim(), text=body.match(/^```(?:json)?\s*([\s\S]+?)\s*```$/i)?.[1]??body;
  if(!text.startsWith('{')||text.length>32768)return;
  try{
    const obj=JSON.parse(text);
    if(obj && (obj.verdict==='approved'||obj.verdict==='changes_requested') &&
       !(obj.verdict==='approved'&&obj.issues!==undefined&&(!Array.isArray(obj.issues)||obj.issues.length)))return obj;
  }catch{/* Ordinary verdicts use the strict last-line parser below. */}
}

/** 审查节点要靠输出末尾的裁决标记决定分支，格式在这里收敛成一处。 */
export function parseVerdict(output: string): ReviewVerdict | undefined {
  const structured=structuredVerdict(output);
  if(structured)return structured.verdict;
  const lastLine = output.trim().split(/\r?\n/).at(-1)?.trim();
  const verdict = /^VERDICT:\s*(APPROVED|CHANGES_REQUESTED)$/i.exec(lastLine ?? '')?.[1];
  return verdict?.toLowerCase() as ReviewVerdict | undefined;
}

/**
 * 嵌进审查提示词的 diff 上限（字符数）。
 *
 * 8000 字符大约是一份中等规模改动的全量 diff。再往上贴，提示词会
 * 挤掉真正的审查要求，而 Agent 对超长输入的注意力分布本来就不均匀。
 */
const DIFF_PROMPT_LIMIT = 8000;

/** 上游节点没有可用 diff 时的降级说明，措辞要能让审查 Agent 明白原因。 */
const NO_DIFF_NOTE = '该上游节点没有产出 diff（工作区可能不是 git 仓库）。';

/**
 * 提示词里最多带几条人类补充要求。
 *
 * 5 条是「够用且不至于反客为主」的上限：这段话是插在任务书末尾的，条数一多
 * 就会盖掉任务本身。取的是**最近**的几条——人在第二轮插的话通常已经包含
 * 第一轮的意思（「别用 vue」之后又说「用 react 和 vite」），越早的要求
 * 越可能已经被覆盖。
 */
const HUMAN_NOTES_LIMIT = 5;

/**
 * 人类补充要求那一段的标题。
 *
 * 单独拎出来当常量，因为它是这段话唯一的识别标志：Agent 与调试的人都是先
 * 看到这个标题才知道「下面这些不是任务描述，是中途加的要求」。
 */
const HUMAN_NOTES_HEADING = '## 人类在开发过程中的补充要求';

/**
 * 从事件里捞出这个节点上人说过的要求，拼成提示词末尾那一段。
 *
 * 为什么必须走这条通道：消息落进 journal 之后，唯一能让它「生效」的地方就是
 * 这里。落了库而不进提示词，等于人对着空气说了一句话——界面上一应俱全，
 * Agent 一个字都没收到。这是整个功能的核心，不是可选装饰。
 *
 * 没有要求时返回空数组，调用方一个字都不加：留一个空标题比不留更糟，Agent
 * 会去猜「下面本来该有什么」。
 */
function humanNotesSection(
  events: readonly OrchestratorEvent[],
  nodeId: string,
): string[] {
  const notes: string[] = [];
  for (const event of events) {
    if (event.type !== 'node.message' || event.nodeId !== nodeId || event.dialogueOnly) {
      continue;
    }
    // 只要人说的话。`role: 'agent'` 是我们自己写的回执（「已按新要求重启」），
    // 把它塞回提示词等于让 Agent 读自己上一条通知当作新要求。
    if (event.role !== 'user') {
      continue;
    }
    const text = event.text.trim();
    if (text) {
      notes.push(text);
    }
  }
  if (notes.length === 0) {
    return [];
  }

  // 事件数组的顺序就是落盘顺序（= 时间顺序），所以「倒序取最近 5 条再正序
  // 拼回来」等价于直接取尾部 5 条而保持原序。
  const recent = notes.slice(-HUMAN_NOTES_LIMIT);

  return [
    '',
    HUMAN_NOTES_HEADING,
    // 先说清它和上文的关系，再说具体内容：不说这句，模型会把这段当成
    // 「补充背景」而不是「新指令」，于是继续按原来的方案干
    '以下是人在这个节点开发过程中追加的要求，按时间先后排列。它们与上面的任务',
    '描述同等重要；与上文冲突时，以这里为准。上文的交付范围与输出格式要求仍然有效。',
    ...recent.map((note, index) => `${index + 1}. ${note}`),
  ];
}

/**
 * 拼「被审变更」段落。
 *
 * 审查 Agent 之前只能看到标题和描述，等于在盲审；这里把上游实现节点
 * 落盘的 diff 读回来嵌进提示词，让它审的是真实改动。
 * 任何读取失败都降级成一句说明，绝不因此中断审查。
 */
async function reviewChangesSection(
  runId: string,
  upstream: NodeFacts[],
  deps: AdvanceDeps,
): Promise<string[]> {
  const implementNodes = upstream.filter((item) => item.type === 'implement');
  if (implementNodes.length === 0) {
    return [];
  }

  const lines = ['', '## 被审变更'];
  for (const item of implementNodes) {
    lines.push('', `### ${item.title}（${item.id}）`);

    let diff: string | undefined;
    try {
      diff = await deps.loadArtifact?.(runId, item.id, item.publishedCommit);
    } catch {
      diff = undefined;
    }

    if (!diff || !diff.trim()) {
      lines.push(NO_DIFF_NOTE);
      continue;
    }

    if (diff.length > DIFF_PROMPT_LIMIT) {
      lines.push(
        '```diff',
        diff.slice(0, DIFF_PROMPT_LIMIT),
        '```',
        `> 注意：diff 共 ${diff.length} 字符，已截断到前 ${DIFF_PROMPT_LIMIT} 字符；`,
        '> 未展示的部分请以代码库实际状态为准，不要当作不存在。',
      );
      continue;
    }

    lines.push('```diff', diff, '```');
  }

  return lines;
}

export function latestReviewRequest(events: readonly OrchestratorEvent[], runId: string, reviewer: NodeFacts) {
  for (let i = events.length - 1; i >= 0; i--) {
    const verdict = events[i]!;
    if (verdict.runId !== runId || verdict.type !== 'review.verdict' || verdict.nodeId !== reviewer.id) continue;
    if (verdict.verdict !== 'changes_requested') return;

    // 旧裁决未记录调用 ID：保留驳回事实，但不能把同节点任意一轮正文当成这次意见。
    const callId = verdict.callId;
    if (!callId) return { verdict, body: '' };
    const chunks: string[] = [];
    let result: string | undefined;
    for (let j = i - 1; j >= 0; j--) {
      const event = events[j]!;
      if (event.runId !== runId || !('nodeId' in event) || event.nodeId !== reviewer.id) continue;
      if (event.type === 'node.started' || event.type === 'review.verdict' || event.type === 'node.reset') break;
      if (event.type !== 'agent.output' || event.callId !== callId || event.agentId !== reviewer.agentId) continue;
      if (event.kind === 'result') result ??= event.chunk;
      else if (event.kind === 'text') chunks.push(event.chunk);
    }
    // 完整结果通常包含已流式显示的正文；仅有裁决行时，回退到同一次调用的公开文本。
    const withoutVerdict = (value: string) => value.trim().replace(/(?:^|\r?\n)[ \t]*VERDICT:\s*CHANGES_REQUESTED$/i, '').trim();
    return { verdict, body: withoutVerdict(result ?? '') || withoutVerdict(chunks.reverse().join('')) };
  }
}

/**
 * 上一轮审查意见。
 *
 * 实现节点被驳回后会重置重跑，但提示词与上一轮**一字不差**——审查说的
 * 「哪里不对」既不在提示词里，也不在实现节点的会话里。后者是因为审查跑的是
 * 另一个会话，原生续跑救不了这条跨会话的信息。
 *
 * 结果是一种很别扭的状态：它记得自己上一轮干了什么（续跑成立），却不知道该
 * 改哪儿。没有这一段，「审查驳回」实质上只是「再跑一遍碰运气」。
 *
 * 数据只能从事件流读：驳回会 `resetNode` 实现节点并连带作废下游，审查节点
 * 的 `verdict` 字段当场被清掉。历史判决与审查正文还在 append-only 的事件里。
 */
function reviewFeedbackSection(
  run: RunFacts,
  node: NodeFacts,
  events: readonly OrchestratorEvent[],
): string[] {
  // 只看直接下游的审查节点：更远的审查评的是别人，与这一轮无关
  const reviewers = Object.values(run.nodes).filter(
    (item) => item.type === 'review' && (item.dependsOn.includes(node.id) ||
      latestReviewRequest(events,run.id,item)?.verdict.minimalRework?.nodeIds.includes(node.id)),
  );
  if (reviewers.length === 0) {
    return [];
  }

  const blocks: string[] = [];
  for (const reviewer of reviewers) {
    // 先锁定裁决，再按调用回引。时间戳可能相同，同一节点也可能因升级而发起两次调用。
    const latest = latestReviewRequest(events, run.id, reviewer);
    if(!latest || (latest.verdict.minimalRework && !latest.verdict.minimalRework.nodeIds.includes(node.id)) || (latest.verdict.rework?.nodeId && latest.verdict.rework.nodeId !== node.id)) {
      continue;
    }

    const pm=latest.verdict.decisionReceipt;
    const assigned=latest.verdict.issues?.filter((i,index)=>i.nodeId===node.id&&
      (!pm?.items||pm.items.some(row=>row.index===index&&row.disposition==='fix')));
    const relevant=pm?.items?.filter(d=>d.disposition==='fix'&&latest.verdict.issues?.[d.index]?.nodeId===node.id);
    const body=assigned?.length?(relevant?.length ? relevant.map(d=>'证据位置：'+
      (latest.verdict.issues?.[d.index]?.files??[]).join('、')+'；核准安排：'+d.basis).join('\n')+
      '\n编排器研判：'+pm!.reason+'。只修复核准项，不改变冻结验收标准。':
      assigned.map(i=>[i.reason,...i.files,...i.requiredChanges].join('；')).join('\n')) : pm?.items ? '' : latest.body;
    if (!body) {
      // 审查没留下正文时不要凭空编一段「它说……」，只报事实
      blocks.push(`### ${reviewer.title}（${reviewer.id}）`, latest.verdict.callId
        ? '（审查没有留下文字意见）'
        : '（旧记录缺少调用标识，无法确认本轮文字意见）');
      continue;
    }

    blocks.push(
      `### ${reviewer.title}（${reviewer.id}）`,
      body.length > REVIEW_FEEDBACK_LIMIT
        ? `${body.slice(0, REVIEW_FEEDBACK_LIMIT)}\n…（意见过长已截断）`
        : body,
    );
  }

  if (blocks.length === 0) {
    return [];
  }

  return [
    '',
    '## 上一轮审查意见',
    '下面是你上一轮的交付被审查指出的问题。这一轮必须逐条处理，',
    '不要重复上一轮的做法；审查会按同样的标准再看一遍。',
    '',
    ...blocks,
  ];
}

/** 嵌进提示词的审查意见上限。与 diff 段同理：超长会把真正的任务要求挤掉。 */
const REVIEW_FEEDBACK_LIMIT = 4_000;

async function buildPrompt(
  run: RunFacts,
  node: NodeFacts,
  upstream: NodeFacts[],
  deps: AdvanceDeps,
): Promise<string> {
  const lines = [
    `# 任务：${node.title}`,
    '',
    node.description,
    '',
    ...meetingWorkerPrompt(run, node),
    `## 上下文`,
    `- 运行目标：${run.goal || run.title}`,
    `- 节点类型：${node.type}`,
    `- 独占文件范围：${node.files.join(', ') || '无'}`,
  ];

  if (upstream.length > 0) {
    lines.push('', '## 上游产出');
    for (const item of upstream) {
      lines.push(`- ${item.title}（${item.id}）` + (item.publishedCommit ? ` · 已发布提交 ${item.publishedCommit}` : ''));
    }
  }

  if (node.agentId && deps.memory) {
    const context = await deps.memory.context(run.id, node.id, node.agentId).catch((error: unknown) => {
      deps.log?.('读取协作记忆失败', error);
      return undefined;
    });
    if (context) lines.push('', '## 协作记忆', context);
  }

  if (node.type === 'review') {
    // 变更段落紧贴在审查要求之前：读到这里时正好把手上的东西对照着判
    for(const preserved of upstream)for(const old of changedHandoffInputs(run,preserved)){
      lines.push('复审必查：保留了「'+preserved.id+'」的产物，但其原输入「'+old.nodeId+'」为 '+old.commit+
        '，当前为 '+(run.nodes[old.nodeId]?.publishedCommit??'未取得提交')+'。请核验组合兼容性；不能确认时要求针对性返工。');
    }
    const previous=latestReviewRequest(deps.eventsForRun?.(run.id)??[],run.id,node);
    if(previous?.verdict.decisionReceipt?.phase==='decided'){
      const pm=previous.verdict.decisionReceipt;
      lines.push('## 编排器上轮研判（供独立核对，不是通过授权）',pm.reason,
        ...(pm.items??[]).map(x=>'#'+(x.index+1)+' '+x.disposition+'：'+x.basis));
    }
    lines.push(...(await reviewChangesSection(run.id, upstream, deps)));
    lines.push(
      '',
      '## 审查要求',
      '只读审查，不得编辑项目文件、创建测试脚本或提交改动。可运行不改变工作区的检查。发现问题时在回复中给出证据，交由实现节点修改。',
      '若有 BLACKBOARD 请放在 ISSUES 之前。若需返工，在最终裁决的上一行写 ISSUES: {"issues":[{"nodeId":"实际实现节点 ID","reason":"具体证据","files":["相关路径"],"requiredChanges":["必须修订的内容"]}]}。只列需重做的实现节点；无法确认时不要猜。',
      '最后一行必须给出裁决标记，二选一：',
      'VERDICT: APPROVED',
      'VERDICT: CHANGES_REQUESTED',
    );
  } else {
    lines.push(
      '',
      '## 交付要求',
      '单文件授权不含同目录其他文件。新增的性能报告、原始样本和辅助脚本也必须保存在授权范围内，引用路径须同步。',
      `只在下列范围内改动：${node.files.join(', ') || '整个仓库'}`,
      '完成后简要说明你做了什么。',
    );
  }

  // Shared, before provider transport: the same rule reaches every CLI that executes a node.
  if (node.type === 'implement' || node.type === 'review') {
    lines.push('', '## 如需在本机验证浏览器',
      '优先复用已授权的测试入口；此说明不授权安装浏览器、创建脚本、改项目或放宽只读审查及验收范围。',
      '不要手拼 Windows 用户路径。Node 用 fs.mkdtempSync(path.join(os.tmpdir(), "workflow-browser-"))；PowerShell 用 [IO.Path]::GetTempPath()、Join-Path 和随机子目录。先在新建的独占目录写入、读回并删除自己的小探针；失败就报告，不启动、不提权、不改权限。',
      '将 "--user-data-dir=" + profile 作为独立参数：Node 用 spawn(exe, browserArgs, {shell:false, windowsHide:true})，PowerShell 用 & $exe @browserArgs。不拼 shell 字符串，不借用个人浏览器配置。',
      '如需 CDP，仅监听回环和动态端口，从本次 profile 的 DevToolsActivePort 核验就绪。不要复用其他会话的端口或按进程名关闭浏览器；只清理本次进程和目录。启动失败不算验收通过。',
    );
  }

  if (node.deliverables?.length) {
    lines.push('', '## 必须落盘的交付文件');
    for (const item of node.deliverables) {
      lines.push(`- ${item.kind === 'remove' ? '删除' : '交付'} ${item.path}${item.description ? ' · ' + item.description : ''}`);
    }
    lines.push('离开前逐项核对实际工程文件。请把交付文件保存在指定路径。必须用工具逐个验证上表完整相对路径，不能用其他目录的同名文件替代。');
    if (node.type === 'implement') lines.push('测量、构建或截图依赖后台子进程时，本轮必须等待其结束并检查退出状态；不要把“后台运行中，稍后继续”当作最终交付。在当前工作目录核对必交文件，失败时说明具体阻碍并保留部分文件，不得伪造证据。');
    if(node.attempts>0 || node.nativeSessionId)lines.push('这是重跑。先检查已有文件，只修复遗漏或错误。若实验脚本把报告写入 out 等子目录，请同步修正脚本输出路径并重新生成，保留已正确的产物。');
  }
  if (node.acceptance?.length) {
    lines.push('', '## 验收条件', ...node.acceptance.map((criterion) => '- ' + criterion));
  }

  /**
   * 审查意见排在人类补充要求之前。
   *
   * 顺序是有意的：审查意见是机器按既定标准给的，人类补充是最后拍板的话。
   * 两者冲突时该以人说的为准，所以人说的必须更靠近末尾。
   */
  if(node.evidenceStale?.nodeIds.includes(node.id))lines.push('## 本次定点返工要求',node.evidenceStale.reason.slice(0,4000));
  const lastReset = deps.eventsForRun?.(run.id).filter((event) =>
    event.type === 'node.reset' && event.nodeId === node.id).at(-1);
  if (lastReset?.type === 'node.reset' && lastReset.integrationRecovery) {
    lines.push('## 上次集成失败：本次定点返工', lastReset.reason.slice(0, 4000));
  }
  lines.push(...reviewFeedbackSection(run, node, deps.eventsForRun?.(run.id) ?? []));

  /**
   * 人类补充要求放在最末尾。
   *
   * 位置是刻意的：提示词末尾是模型实际开始干活前读到的最后一段，也是唯一
   * 「覆盖前面所有内容」的位置。把「别用 vue，改成 react」塞在上下文那一节
   * 里，它就会和任务描述平起平坐，然后被任务描述压过去。
   *
   * 没有补充要求时这一段整段消失（humanNotesSection 返回空数组），不是留个
   * 空标题。
   */
  lines.push(...humanNotesSection(deps.eventsForRun?.(run.id) ?? [], node.id));

  return lines.join('\n');
}

function upstreamOf(run: RunFacts, node: NodeFacts): NodeFacts[] {
  const seen = new Set<string>();
  const ordered: NodeFacts[] = [];
  function visit(id: string): void {
    const upstream = run.nodes[id];
    if (!upstream || seen.has(id)) {
      return;
    }
    seen.add(id);
    upstream.dependsOn.forEach(visit);
    ordered.push(upstream);
  }
  node.dependsOn.forEach(visit);
  return ordered;
}

export function reworkTarget(run: RunFacts, node: NodeFacts): NodeFacts | undefined {
  const targets = upstreamOf(run, node).filter((item) => item.type === 'implement' && !archivedSupervisorNode(run,item.id));
  return targets.length===1 ? targets[0] : undefined;
}

// Only a dedicated JSON object immediately before the final verdict can select
// work, never an example, quoted transcript or arbitrary filename in prose.
export function parseReviewIssues(output:string):ReviewIssue[]|undefined {
  // The shared memory prompt also asks for a BLACKBOARD line before VERDICT.
  // Accept only this exact trailer, never prose after an example or duplicate directives.
  const lines=output.trim().split(/\r?\n/);
  const last=lines.pop()?.trim();
  let body=lines.join('\n').trim();
  if (/^VERDICT:\s*CHANGES_REQUESTED$/i.test(last??'') &&
      /^BLACKBOARD:[^\n]*$/i.test(body.split('\n').at(-1)??'')) {
    body=body.slice(0,body.lastIndexOf('\n')).trimEnd();
    if(!/(?:^|\n)ISSUES:[^\n]+$/i.test(body))return;
  }
  if ((body.match(/^ISSUES:/gim)?.length??0)>1) return;
  const structured=structuredVerdict(output);
  const json=structured?JSON.stringify(structured):body.match(/(?:^|\n)ISSUES:[ \t]*(.+)$/i)?.[1]
    ??body.match(/(?:^|\n)```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
    ??(body.startsWith('{')?body:undefined);
  if(!json||json.length>32768)return;
  try{
    const raw:unknown=JSON.parse(json),list=Array.isArray(raw)?raw:(raw as {issues:unknown}).issues;
    if(!Array.isArray(list)||!list.length||list.length>32)return;
    const issues:ReviewIssue[]=[];
    for(const row of list){
      if(!row||typeof row.nodeId!=='string'||!row.nodeId||row.nodeId.length>128||typeof row.reason!=='string'||!row.reason.trim()||row.reason.length>2000)return;
      const files=row.files??[],requiredChanges=typeof row.requiredChanges==='string'?[row.requiredChanges]:row.requiredChanges??[];
      if([files,requiredChanges].some(a=>!Array.isArray(a)||a.length>32||a.some(v=>typeof v!=='string'||!v.trim()||v.length>1500)))return;
      issues.push({nodeId:row.nodeId,reason:row.reason.trim(),files,requiredChanges});
    }
    return issues;
  }catch{return;}
}

/**
 * 单条 agent.output 事件的字符上限。
 *
 * 解析后的文本事件可能是一整份文件内容或一整段总结；不截断的话，事件日志
 * 会被单条输出撑爆，重放和 SSE 都要为它付内存。2000 字符足够看清「说了什么」，
 * 完整输出仍在 AgentRunResult.output 里，裁决与失败原因读的是那一份。
 */
const OUTPUT_CHUNK_LIMIT = 2000;
const STREAM_CHUNK_LIMIT = 8192;
const STREAM_FLUSH_MS = 45;

/** usage 事件没有正文，拼一句人能读的摘要当作 chunk。 */
function formatUsage(usage: AgentUsage | undefined): string | undefined {
  if (!usage) {
    return undefined;
  }
  const parts: string[] = [];
  if (usage.promptTokens !== undefined) {
    parts.push(`输入 ${usage.promptTokens}`);
  }
  if (usage.completionTokens !== undefined) {
    parts.push(`输出 ${usage.completionTokens}`);
  }
  if (usage.totalTokens !== undefined) {
    parts.push(`合计 ${usage.totalTokens}`);
  }
  return parts.length > 0 ? `token 用量：${parts.join(' / ')}` : undefined;
}

/**
 * 把解析器产出的事件接到编排器的事件流上。
 *
 * 为什么不能简单 `await emit`：`onChunk` 是同步回调，它由子进程 stdout 的
 * 'data' 事件直接触发。一旦在这里 await，慢的事件日志就会反压回 Agent 进程本身，
 * 等于用日志速度限制 Agent 产出速度。所以这里只把 emit 排进一条串行队列：
 * onChunk 立刻返回，队列保证事件落盘顺序与产生顺序一致，错误则攒起来由
 * `flush` 在 Agent 结束后统一抛出——既不阻塞流，也不 fire-and-forget 到无人接管。
 */
export function createAgentEventRelay(
  deps: Pick<AdvanceDeps, 'emit' | 'now'>,
  target: { runId: string; agentId: string; nodeId?: string; plannerLane?: 'generate'|'amend'|'check'; sessionModel?:string }, 
) {
  const { runId, nodeId, agentId } = target;

  // 串行队列：保证落盘顺序 == 产生顺序
  let queue: Promise<void> = Promise.resolve();
  const failures: unknown[] = [];
  // 会话 id 会在 init 与 result 里重复出现，重复入流只是噪声
  let lastSessionId: string | undefined;
  let buffered: { kind: 'text' | 'thinking' | 'summary'; at: string; chunk: string } | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  let callId: string | undefined;
  const dispatch = (event: OrchestratorEvent): void => {
    // Snapshot before queueing. A reasoning upgrade may be admitted while the old write waits.
    if (callId && event.type === 'agent.output') event = { ...event, callId };
    queue = queue
      .then(() => deps.emit(event))
      .catch((error: unknown) => {
        failures.push(error);
      });
  };

  const drain = () => {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    if (!buffered) return;
    const { kind, at, chunk } = buffered;
    buffered = undefined;
    for (let start = 0; start < chunk.length; start += STREAM_CHUNK_LIMIT) {
      dispatch({ type: 'agent.output', at, runId, nodeId, agentId, kind,
        chunk: chunk.slice(start, start + STREAM_CHUNK_LIMIT) });
    }
  };

  const forward = (events: AgentEvent[]): void => {
    for (const item of events) {
      const at = deps.now();

      if (item.kind === 'session') {
        if (!item.sessionId || item.sessionId === lastSessionId) {
          continue;
        }
        drain();
        lastSessionId = item.sessionId;
        dispatch({ type: 'agent.session', at, runId, nodeId, agentId, sessionId: item.sessionId,
          ...(target.plannerLane && {plannerLane:target.plannerLane,sessionModel:target.sessionModel}) });
        continue;
      }

      if (item.kind === 'status') {
        // 进度信号不落 agent.output：它是「进行到第几步」，不是 Agent 说的内容。
        // 只有结算那一拍带上用量时才值得记一条事实——用量是成本，不是进度。
        const usage = formatUsage(item.usage);
        if (!usage) {
          continue;
        }
        drain();
        dispatch({
          type: 'agent.output',
          at,
          runId,
          nodeId,
          agentId,
          chunk: usage,
          kind: 'usage',
        });
        continue;
      }

      if (item.kind === 'text' || item.kind === 'thinking' || item.kind === 'summary') {
        if (!item.text) continue;
        if (buffered?.kind !== item.kind) {
          drain();
          buffered = { kind: item.kind, at, chunk: '' };
        }
        buffered!.chunk += item.text;
        buffered!.at = at;
        if (buffered!.chunk.length >= STREAM_CHUNK_LIMIT) drain();
        else flushTimer ??= setTimeout(drain, STREAM_FLUSH_MS);
        continue;
      }

      if (item.kind === 'tool') {
        // Legacy parsers may put a whole shell command in toolName or arbitrary output in text.
        // Drop both before persistence; bind the closed, validated field set to this admission only.
        const fields = publicToolFields(item, agentId, callId);
        drain();
        dispatch({ type: 'agent.output', at, runId, nodeId, agentId, kind: 'tool',
          ...(item.requestId ? { requestId: item.requestId } : {}),
          chunk: fields.toolName ?? '工具调用', ...fields });
        continue;
      }

      // 空正文不发：`{"type":"thinking","text":""}` 这类空思考块一个字都没说，
      // 落进事实就是凭空占掉时间线的一条
      const chunk = (item.text ?? formatUsage(item.usage) ?? '').trim();
      if (!chunk) {
        continue;
      }
      drain();
      dispatch({
        type: 'agent.output',
        at,
        runId,
        nodeId,
        agentId,
        chunk: chunk.slice(0, item.kind === 'result' ? 280_000 : OUTPUT_CHUNK_LIMIT),
        kind: item.kind,
      });
    }
  };

  const flush = async (): Promise<void> => {
    drain();
    await queue;
    const first = failures.shift();
    failures.length = 0;
    if (first !== undefined) {
      // 事件落盘失败等于事实丢失。宁可让这一轮推进失败（宿主会把它记成
      // run.paused 并打日志），也不能当成什么都没发生。
      throw first;
    }
  };

  // This channel is out-of-band: provider JSON cannot impersonate process observations.
  const processStatus = (phase: keyof typeof cliProcessStatusText) => {
    drain();
    dispatch({ type: 'agent.output', at: deps.now(), runId, nodeId, agentId, kind: 'status', chunk: cliProcessStatusText[phase], processPhase: phase });
  };
  const beginCall = (id: string) => {
    drain();
    callId = id;
  };
  return { forward, flush, processStatus, beginCall };
}

/**
 * 合并节点的目标分支。
 *
 * 按 run 隔离：两次不同的运行绝不能往同一个分支上堆，
 * 否则前一次运行的历史会混进后一次的集成结果里，无从区分。
 */
function integrationBranchOf(runId: string): string {
  return `run/${runId}`;
}

/**
 * 本次运行里可以参与合并的实现节点。
 *
 * 判据是「已完成且没有失败原因」而不是「跑过」：失败节点的分支上可能是
 * 半成品，合进去会把别人的正确改动连带污染。顺序取 nodeOrder，
 * 保证同一张图重放多次得到相同的合并顺序。
 */
function publishedInputs(nodes: readonly NodeFacts[]): PublishedInput[] {
  return nodes.flatMap((item) => item.type === 'implement' && item.finishedAt && !item.failureReason && item.publishedCommit
    ? [{ nodeId: item.id, commit: item.publishedCommit }]
    : []);
}

/** Read the same ordered published prerequisites that the execution path uses. */
export function nodePublishedInputs(run: RunFacts, node: NodeFacts): PublishedInput[] {
  return publishedInputs(upstreamOf(run, node));
}

export function nodeRequestedModel(run: RunFacts, node: NodeFacts, agent: AgentProfile) {
  const grant = grantedModel(run.modelGrants, node);
  if (grant && agent.id === grant.agentId) return { model: grant.model, modelSource: 'role' } as const;
  const roleModel = node.type === 'review'
    ? (agent.id === run.reviewAgentId ? run.roleModels?.review : undefined)
    : (agent.id === run.implementAgentId ? run.roleModels?.implement : undefined);
  const model = roleModel ?? agent.defaultModel;
  return { model, modelSource: roleModel ? 'role' : model ? 'profile' : 'unspecified' } as const;
}

function commitMap(inputs: readonly PublishedInput[]): Record<string, string> {
  return Object.fromEntries(inputs.map(({ nodeId, commit }) => [nodeId, commit]));
}

function missingVerification(run: RunFacts, upstream: NodeFacts[], inputs: PublishedInput[]): NodeFacts | undefined {
  if (!run.requireDeliverables) return undefined;
  const gates = upstream.filter((gate) => gate.type === 'approval');
  const hasReview = upstream.some((gate) => gate.type === 'review');
  const covers = (gate: NodeFacts, input: PublishedInput) =>
    gate.verifiedInputs?.some(({ nodeId, commit }) => nodeId === input.nodeId && commit === input.commit) ?? false;
  for (const input of inputs) {
    const current = gates.some((approval) => covers(approval, input) && (!hasReview ||
      upstreamOf(run, approval).some((review) => review.type === 'review' &&
        review.verdict === 'approved' && covers(review, input))));
    if (!current) return run.nodes[input.nodeId];
  }
  return undefined;
}

/** Append the repair decision to the same journal as the failure. Without durable
 * history we cannot enforce the loop budget across restarts, so do not auto-retry. */
async function reopenIntegrationPath(run: RunFacts, gate: NodeFacts, target: NodeFacts | undefined,
  inputs: PublishedInput[], kind: 'verify' | 'conflict', detail: string, deps: AdvanceDeps): Promise<void> {
  if (!target || !inputs.length || !deps.eventsForRun || deps.signal?.aborted) return;
  const fresh = deps.getRun(run.id);
  if (!fresh || fresh.pausedAt || !fresh.nodes[gate.id]?.failureReason) return;
  const affected = [target.id, ...downstreamIds(fresh, target.id)];
  if (!affected.includes(gate.id) || affected.some((id) => id !== gate.id &&
    (deps.nodeInFlight?.has(nodeInFlightKey(run.id, id)) ||
      (fresh.nodes[id]?.startedAt && !fresh.nodes[id]?.finishedAt && fresh.nodes[id]?.type !== 'approval')))) return;
  const previous = deps.eventsForRun(run.id).filter((event): event is Extract<OrchestratorEvent, { type: 'node.reset' }> =>
    event.type === 'node.reset' && event.integrationRecovery?.gateId === gate.id);
  const fingerprint = JSON.stringify([kind, target.id, inputs.map(({ nodeId, commit }) => [nodeId, commit])]);
  const repeated = previous.some((entry) => entry.integrationRecovery?.fingerprint === fingerprint);
  if (repeated || previous.length >= Math.min(2, gate.maxAttempts)) {
    await deps.emit({ type: 'orchestrator.message', at: deps.now(), runId: run.id, role: 'orchestrator',
      text: '「' + gate.title + '」已停止自动返工：' + (repeated ? '相同版本组合再次失败。' : '已达到自动返工上限。') +
        '请查看失败记录并修正「' + target.title + '」或其验证路径，再重新集成。' });
    return;
  }
  const versions = inputs.map((input) => input.nodeId + '@' + input.commit).join('，');
  await deps.emit({ type: 'node.reset', scope:'self', at: deps.now(), runId: run.id, nodeId: target.id,
    reason: [detail, '本次集成输入：' + versions, '仅重开该节点及必要验证；保留其他任务，重新审查和审批后才能交付。'].join('\n'),
    integrationRecovery: { gateId: gate.id, fingerprint } });
}
function mergeCandidates(run: RunFacts, node: NodeFacts): string[] {
  return upstreamOf(run, node)
    .filter((item) => item.type === 'implement' && item.finishedAt && !item.failureReason && (!item.completion||item.completion.mode==='agent'))
    .map((item) => item.id);
}

async function exportMergedDelivery(
  run: RunFacts,
  node: NodeFacts,
  deps: AdvanceDeps,
  result: Extract<MergeResult, { ok: true }>,
): Promise<void> {
  const runId = run.id;
  let delivery: SavedTaskFiles | undefined;
  try {
    delivery = await deps.exportDelivery?.(run, node, result);
    if (run.applicationGate) {
      const proof = delivery?.application;
      if (!proof || proof.rule !== run.applicationGate || proof.revision !== delivery?.revision ||
          !proof.entry || !/^[a-f0-9]{64}$/.test(proof.entrySha256) ||
          !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(proof.commit) ||
          (result.commit && proof.commit !== result.commit) ||
          (delivery?.archive && proof.commit !== delivery.archive.commit)) {
        throw new Error('缺少当前集成版本的应用入口核对记录，不能标记交付完成');
      }
    }
  } catch (error) {
    await deps.emit({
      type: 'node.failed', at: deps.now(), runId, nodeId: node.id,
      reason: `合并已完成，交付文件落盘失败：${(error as Error).message}。重试失败节点只会重新导出。`,
    });
    return;
  }
  await deps.emit({ type: 'node.completed', at: deps.now(), runId, nodeId: node.id, ...(delivery ? { delivery } : {}) });
}

/**
 * 执行一次合并动作。
 *
 * 所有出口都是显式事件，没有「静默成功」这条路：
 * 没有 merge 能力、没有可合并节点、合并冲突、git 报错，四种情况
 * 各自落到 node.failed 上并写清原因。工作区缺 merge 方法时尤其不能
 * 假装成功——那会让运行看起来合完了，而集成分支其实根本不存在。
 */
async function executeMerge(
  runId: string,
  node: NodeFacts,
  run: RunFacts,
  deps: AdvanceDeps,
  workspace: WorkspacePort,
): Promise<void> {
  if (node.mergedBranch && node.mergeReceipt) {
    await exportMergedDelivery(run, node, deps, { ok: true, branch: node.mergedBranch, ...node.mergeReceipt });
    return;
  }
  const targetBranch = integrationBranchOf(runId);

  const merge = workspace.merge?.bind(workspace);
  if (!merge) {
    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      reason: '当前工作区不支持合并：临时目录工作区没有版本历史，节点改动无法汇入集成分支',
    });
    return;
  }

  const upstream = upstreamOf(run, node);
  const blocked = upstream.find((upstream) => !upstream.finishedAt || upstream.failureReason);
  if (blocked) {
    await deps.emit({
      type: 'node.failed', at: deps.now(), runId, nodeId: node.id,
      reason: `合并前需完成上游节点：${blocked.title}`,
    });
    return;
  }
  const nodeIds = mergeCandidates(run, node);
  if (nodeIds.length === 0) {
    // 没有上游改动可合并不等于「合成功了」。这种情况多半是图写错了
    // （合并节点没声明 dependsOn），必须报出来而不是悄悄放行。
    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      reason: '没有可合并的已完成实现节点：检查合并节点是否声明了 dependsOn',
    });
    return;
  }

  const inputs = publishedInputs(upstream);
  const stale = missingVerification(run, upstream, inputs);
  if (stale) {
    await deps.emit({
      type: 'node.failed', at: deps.now(), runId, nodeId: node.id,
      reason: `「${stale.title}」的当前产物版本缺少匹配的审查或人工审批。请重新核对该交付路径。`,
    });
    if(upstream.some(n=>n.externalReview||n.externalImplementation))return; // an external handoff must never schedule a metered re-review on drift
    // Replay the earliest missing evidence, not the already-published implementation.
    const input = inputs.find((item) => item.nodeId === stale.id)!;
    const relevant = upstream.filter((item) => upstreamOf(run, item).some((source) => source.id === stale.id));
    const covers = (item: NodeFacts) => item.verifiedInputs?.some((entry) =>
      entry.nodeId === input.nodeId && entry.commit === input.commit);
    const target = relevant.find((item) => item.type === 'review' && (!covers(item) || item.verdict !== 'approved')) ??
      relevant.find((item) => item.type === 'approval' && !covers(item));
    await reopenIntegrationPath(run, node, target, inputs, 'verify', '集成证据已过期，请核对当前提交。', deps);
    return;
  }

  let result: MergeResult;
  try {
    const reviewed=upstream.find(n=>n.type==='review'&&n.externalReview?.verdict==='approved'&&n.verdict==='approved'&&
      inputs.every(i=>n.verifiedInputs?.some(v=>v.nodeId===i.nodeId&&v.commit===i.commit))&&
      upstream.some(g=>g.type==='approval'&&g.finishedAt&&!g.failureReason&&g.dependsOn.includes(n.id)&&inputs.every(i=>g.verifiedInputs?.some(v=>v.nodeId===i.nodeId&&v.commit===i.commit))));
    result = await merge({ runId, nodeIds, targetBranch, ...(inputs.length ? { expectedCommits: commitMap(inputs) } : {}),
      ...(reviewed?.externalReview?{approvedExternalReview:{nodeId:reviewed.id,head:reviewed.externalReview.reviewHead}}:{}) });
  } catch (error) {
    // 端口约定实现方不抛异常，但宿主实现可能违约。
    // 这里兜住，让它变成一条可读的失败事实，而不是打崩整轮推进。
    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      reason: `合并执行失败：${(error as Error).message}`,
    });
    return;
  }

  if (result.ok) {
    await deps.emit({
      type: 'node.merged',
      at: deps.now(),
      runId,
      nodeId: node.id,
      branch: result.branch,
      merged: result.merged,
      ...(result.commit && { commit: result.commit }),
    });
    await exportMergedDelivery(run, node, deps, result);
    return;
  }

  await deps.emit({
    type: 'node.merge_conflict',
    at: deps.now(),
    runId,
    nodeId: node.id,
    branch: result.branch,
    conflicts: result.conflicts,
    reason: result.reason,
  });

  // 冲突不是「什么都没发生」：已经合进去的那些节点确实进了目标分支，
  // 必须和冲突一起报，否则重试时无法判断该重合哪些。
  const detail =
    result.conflicts.length > 0
      ? `冲突文件：${result.conflicts.join('、')}`
      : result.reason;
  const done =
    result.merged.length > 0 ? `；已合并 ${result.merged.length} 个节点：${result.merged.join('、')}` : '';
  await deps.emit({
    type: 'node.failed',
    at: deps.now(),
    runId,
    nodeId: node.id,
    reason: `${result.conflicts.length > 0 ? '合并冲突' : '合并失败'}（${result.branch}），${detail}${done}`,
  });
  if (!upstream.some(n=>n.externalReview||n.externalImplementation) && result.conflicts.length && result.failedNodeId && nodeIds.includes(result.failedNodeId)) {
    const target = run.nodes[result.failedNodeId];
    await reopenIntegrationPath(run, node, target, inputs, 'conflict',
      '合并「' + (target?.title ?? result.failedNodeId) + '」时冲突。请比对下列版本，协调已有实现，不要覆盖其他节点的改动。冲突文件：' +
      result.conflicts.slice(0, 30).join('、').slice(0, 1800), deps);
  }
}

/**
 * 一个节点的执行结局，从调度角度唯一有意义的那一维。
 *
 * 只区分「这一轮是不是被外部终止了」：失败不需要回报给调度器（失败事实
 * 已经落在事件里，节点自然不会被再次挑中），而被终止的节点会回到就绪集合，
 * 调度器必须知道「不要再往下派了」。
 */
type NodeOutcome = 'interrupted' | undefined;

async function deliveryFingerprint(run: RunFacts, node: NodeFacts,
  handoff: ReturnType<typeof freezeNodeHandoff>, deps: AdvanceDeps) {
  const fields = [run.id, run.goal, run.specVersion, run.artifactGate, run.acceptanceCases,
    run.artifactExpectation, node.id, node.title, node.description, node.dependsOn, node.agentId,
    handoff, humanNotesSection(deps.eventsForRun?.(run.id) ?? [], node.id)];
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2,'0')).join('');
}

async function executeNode(
  runId: string,
  node: NodeFacts,
  deps: AdvanceDeps,
  trigger: 'automatic' | 'manual' | 'direct',
): Promise<NodeOutcome> {
  // 中止后不再开始任何新节点：连审批记录都不补。
  //
  // 为什么静默返回而不是发一条 node.failed：这个节点根本没执行过，把它
  // 记成失败是在伪造事实。真正的终止事实由宿主写成 run.paused，已经在跑的
  // 那几个节点各自按 runner 的结局收尾。
  if (deps.signal?.aborted) {
    return;
  }

  const run = deps.getRun(runId);
  if (!run || Object.values(run.nodes).some(n=>n.ownerReviewGate) || (run.externalRework && !deps.externalWork) || run.nodes[node.id]?.controlEpoch!==node.controlEpoch || supervisorPhaseBlock(run, node.id)) return;
  const epoch=node.controlEpoch??0, writeEvent=deps.emit.bind(deps);
  deps={...deps,emit:async(event)=>{
    if('nodeId' in event && event.nodeId===node.id || event.type==='approval.requested'&&event.record.nodeId===node.id) {
      if((deps.getRun(runId)?.nodes[node.id]?.controlEpoch??0)!==epoch)return;
      if(epoch)return writeEvent({...event,controlEpoch:epoch} as OrchestratorEvent);
    }
    return writeEvent(event);
  }};

  /**
   * 工作区在这一刻按运行取定。
   *
   * 目标仓库在 `run.created` 时就写进事实了，同一个运行里的所有节点共用它；
   * 不同运行之间绝不能共用——共用等于让 A 的产物落进 B 的仓库。
   * 取一次而不是每次调用都取：这一轮执行里 prepare / capture / release
   * 必须是同一个实例，否则产物会被采集到另一个目录上。
   */
  const blocked=upstreamGateBlock(run,node);
  if(blocked){
    await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,beforeDispatch:true,reason:blocked});
    return;
  }
  const workspace = deps.workspaceFor(run);
  // A node stop is durable before the transport can acknowledge cancellation.
  // A prior interruption is resumable, a new one invalidates this reservation.
  const stoppedBeforeStart = () => {
    const latest = deps.getRun(runId);
    const current = latest?.nodes[node.id];
    return !current || Object.values(latest?.nodes??{}).some(n=>n.ownerReviewGate) || (current.controlEpoch??0)!==epoch || !!(latest && supervisorPhaseBlock(latest,node.id)) || (current.interruptedAt !== undefined && current.interruptedAt !== node.interruptedAt);
  };
  let dispatch: NodeFacts['dispatch'];
  const stillRunning = (at: string) => {
    const latest=deps.getRun(runId), current = latest?.nodes[node.id];
    if(deps.externalWork && (latest?.pausedAt || latest?.externalRework?.bundleId!==deps.externalWork.summary.bundleId))return false;
    return current?.startedAt === at && (current.controlEpoch??0)===epoch && current.finishedAt === undefined &&
      (!dispatch || current.dispatch === dispatch);
  };

  // 审批节点：写一条待审批记录就退出，绝不阻塞进程
  if (node.type === 'approval') {
    const at = deps.now();
    await deps.emit({
      type: 'approval.requested',
      at,
      runId,
      record: {
        id: `ap-${globalThis.crypto.randomUUID()}`,
        runId,
        nodeId: node.id,
        status: 'pending',
        requestedAt: at,
        verifiedInputs: publishedInputs(upstreamOf(run, node)),
      },
    });
    return;
  }

  // 路由节点本身没有 Agent，只有声明了 action 的才真干活
  if (node.type === 'route') {
    await deps.emit({ type: 'node.started', at: deps.now(), runId, nodeId: node.id });
    if (node.action === 'merge') {
      await executeMerge(runId, node, run, deps, workspace);
      return;
    }
    // 普通路由节点：纯逻辑、零副作用，直接完成
    await deps.emit({
      type: 'node.completed',
      at: deps.now(),
      runId,
      nodeId: node.id,
    });
    return;
  }

  const upstream = upstreamOf(run, node);
  const inputs = publishedInputs(upstream);
  const handoff = freezeNodeHandoff(node, inputs);
  const canCheckpoint = node.type === 'implement' && workspace.resumePublished &&
    node.deliverables?.length && deps.saveTaskFiles;
  const fingerprint = canCheckpoint ? await deliveryFingerprint(run, node, handoff, deps) : undefined;

  async function saveRecovery(cwd: string) {
    if (node.type !== 'implement') return;
    try {
      const delivery = await deps.saveRecoveryFiles?.(run!, node, cwd);
      if (delivery) await deps.emit({ type: 'node.recovery.saved', at: deps.now(), runId, nodeId: node.id, delivery });
    } catch (error) {
      deps.log?.('未完成文件保存失败', error);
    }
  }

  async function finishDelivery(cwd: string, startedAt: string, publishedCommit?: string) {
    if (!stillRunning(startedAt)) return;
    let delivery: SavedTaskFiles | undefined;
    if (node.type === 'implement') {
      const stopped = new Error('本轮执行已结束，未发布。');
      const checkActive = () => {
        if (deps.signal?.aborted || !stillRunning(startedAt)) throw stopped;
      };
      try {
        if (!publishedCommit) {
          // A saved partial worktree must remain editable on same-session retry. Do not pin
          // an incomplete Git ref or let a caller infer delivery from a model's stop receipt.
          if (node.deliverables?.length && deps.missingWorktreeDeliverables) {
            const missing = await deps.missingWorktreeDeliverables(run!, node, cwd);
            checkActive();
            if (missing?.length) {
              const removals = new Set(node.deliverables.filter(d => d.kind === 'remove').map(d => d.path));
              const remaining = missing.filter(path => removals.has(path));
              if (remaining.length) throw new Error('应删除的文件仍在工程内或无法核验。' + remaining.join('、'));
              throw new Error('未找到已写入的交付文件。' + missing.join('、'));
            }
          }
          // Record the exact ref transition before Git can make it visible.
          // A prepared transition is not a receipt and never skips verification.
          publishedCommit = (await workspace.publish?.(runId, node.id,
            fingerprint && workspace.reconcilePublication ? async plan => {
              checkActive();
              await deps.emit({ type: 'node.publication.prepared', runId, nodeId: node.id, at: deps.now(),
                intent: { ...plan, fingerprint, attempt: node.attempts } });
              checkActive();
            } : undefined,
            node.files?.length ? {
              files: node.files,
              deliverables: (node.deliverables ?? []).map(item => item.path),
            } : undefined)) || undefined;
          if (!stillRunning(startedAt)) return;
          if (publishedCommit && fingerprint) {
            await deps.emit({ type:'node.published', runId, nodeId:node.id, at:deps.now(), commit:publishedCommit, fingerprint });
          }
        }
        if (node.deliverables?.length) {
          if (!stillRunning(startedAt)) return;
          delivery = await deps.saveTaskFiles?.(run!, node, cwd, publishedCommit);
        }
        if (!stillRunning(startedAt)) return;
        await captureArtifact(runId, node.id, workspace, deps, publishedCommit);
      } catch (error) {
        if (!stillRunning(startedAt)) return;
        if (error === stopped) {
          await deps.emit({ type: 'node.interrupted', runId, nodeId: node.id, at: deps.now(), reason: stopped.message });
          return;
        }
        await saveRecovery(cwd);
        const verification=run!.artifactGate ? await checkDelivery(run!,node,deps.now(),publishedCommit) : undefined;
        if (!stillRunning(startedAt)) return;
        await deps.emit({
          type: 'node.failed', at: deps.now(), runId, nodeId: node.id, ...(verification?{verification}:{}),
          reason: `节点产物保存失败：${(error as Error).message}`,
        });
        return;
      }
    }
    const verification=run!.artifactGate && node.type==='implement' ? await checkDelivery(run!,node,deps.now(),publishedCommit,delivery,deps.readExpectedField) : undefined;
    if (!stillRunning(startedAt)) return;
    if(verification && verification.status!=='passed'){
      await saveRecovery(cwd);
      if (!stillRunning(startedAt)) return;
      await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,verification,
        reason:'交付验收未通过：'+verification.checks.find(c=>c.status!=='passed' && c.blocking!==false)?.reason});
      return;
    }
    await deps.emit({ type: 'node.completed', at: deps.now(), runId, nodeId: node.id, ...(verification?{verification}:{}), handoff: freezeNodeHandoff(node, inputs, { publishedCommit, delivery }),
      ...(delivery ? { delivery } : {}),
      ...(publishedCommit ? { publishedCommit } : {}) });
    if (node.type !== 'implement' || !workspace.publish) {
      await workspace.release(runId, node.id).catch(() => {});
    }
  }

  if (stoppedBeforeStart()) return 'interrupted';
  if(deps.externalWork){
    const external=deps.externalWork;
    if(node.type!=='implement'||external.nodeId!==node.id||!run.externalRework||run.externalRework.bundleId!==external.summary.bundleId||
       !run.externalRework.targets.some(t=>t.id===node.id&&t.priorCommit===external.summary.priorCommit)||!workspace.publish||
       node.dependsOn.some(id=>!run.nodes[id]?.finishedAt||run.nodes[id]?.failureReason))return;
    const at=deps.now();await deps.emit({type:'node.started',runId,nodeId:node.id,at,handoff,externalImplementation:{...external.summary,at}});
    if(!stillRunning(at))return;
    try{
      const cwd=await external.prepare(inputs);if(!stillRunning(at))return;
      await external.apply(cwd,()=>stillRunning(at)&&!deps.signal?.aborted);
      if(stillRunning(at))await finishDelivery(cwd,at);
    }catch(e){if(stillRunning(at))await deps.emit({type:'node.failed',runId,nodeId:node.id,at:deps.now(),reason:'外部修订未发布：'+(e instanceof Error?e.message:'版本或文件无法核实')});}
    return;
  }
  if(run.externalRework)return;
  if (node.publication && node.interruptedAt) {
    const {commit} = node.publication;
    let restored: string;
    try {
      if (!workspace.resumePublished || !fingerprint || fingerprint !== node.publication.fingerprint)
        throw new Error('任务、人工要求或依赖已变化，请核对后重置任务。');
      const intent = node.publication.prepared;
      if (intent) {
        if (!workspace.reconcilePublication || intent.attempt !== node.attempts)
          throw new Error('发布轮次或工作区能力已变化，请人工核对。');
        if (deps.signal?.aborted) return 'interrupted';
        restored = await workspace.reconcilePublication(runId, node.id, intent);
      } else {
        restored = await workspace.resumePublished(runId, node.id, commit);
      }
    } catch (error) {
      await deps.emit({ type:'node.failed', at:deps.now(), runId, nodeId:node.id, beforeDispatch:true,
        reason:'无法安全续交：'+(error as Error).message });
      return;
    }
    if (deps.signal?.aborted || stoppedBeforeStart()) return 'interrupted';
    const resumeAt = deps.now();
    await deps.emit({ type:'node.started', at:resumeAt, runId, nodeId:node.id, handoff, restoring:true });
    if (!stillRunning(resumeAt)) return;
    if (node.publication.prepared) {
      await deps.emit({ type: 'node.published', runId, nodeId: node.id, at: deps.now(),
        commit, fingerprint: node.publication.fingerprint });
    }
    await finishDelivery(restored, resumeAt, commit);
    return;
  }

  if (!validMeetingAssignment(run.meetingTeam, node, !!run.modelGrants)) {
    await deps.emit({ type: 'node.failed', at: deps.now(), runId, nodeId: node.id, beforeDispatch: true,
      reason: '会议角色未匹配本次分工，已停止派发。请核对任务草案。' });
    return;
  }
  const temporary=deps.temporaryExecutor?.(run,node);
  const agent = temporary?.agent ?? deps.resolveAgent(node.agentId ?? '');
  if (run.modelGrants) {
    const grant = grantedModel(run.modelGrants, node);
    if (!grant || !agent?.enabled || (!temporary && grant.agentId !== agent.id) || agent.availability === 'missing' ||
      agent.transport === 'http-model' || (node.type === 'implement' && !agent.capabilities.tools)) {
      await deps.emit({ type: 'node.failed', at: deps.now(), runId, nodeId: node.id, beforeDispatch: true,
        reason: '模型许可失效或所选客户端不可用，已停止派发。请检查任务分配与本机配置。' });
      return;
    }
  }
  if (!agent) {
    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      beforeDispatch: true,
      reason: `找不到可用的 Agent：${node.agentId ?? '(未指定)'}`,
    });
    return;
  }

  // 审查节点必须用最保守的权限档位
  const policy = node.type === 'review' ? 'default' : 'accept-edits';
  const prompt = await buildPrompt(run, node, upstream, deps);
  if (deps.signal?.aborted || stoppedBeforeStart()) return 'interrupted';

  // 续跑判定只能在这里做：此刻 node 是「这一轮」的事实快照，
  // attempts 已经反映了被退回的次数，nativeSessionId 也已经是上一轮捕获到的值。
  const deriveId = deps.deriveSessionId;
  const switching=!!temporary && (node.nativeSessionAgentId!==agent.id || node.nativeDispatch?.agentId!==agent.id || node.nativeDispatch?.model!==temporary.model);
  const session = resolveSession(agent, switching ? {...node,nativeSessionId:undefined,nativeSessionAgentId:undefined,nativeDispatch:undefined} : node, deriveId, runId);

  const { model, modelSource } = temporary ? {model:temporary.model,modelSource:'profile' as const}:nodeRequestedModel(run, node, agent);
  const strict = deps.strictNativeSessions && agent.transport !== 'http-model';
  if (strict && !switching && node.nativeDispatch && (!session.resumable || node.nativeDispatch.agentId !== agent.id || node.nativeDispatch.model !== model)) {
    await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,beforeDispatch:true,
      reason:'本节点已经调用过 CLI，未能验证原会话或原模型。未另开对话；请恢复原客户端会话，或明确改派任务。'});
    return;
  }
  let cwd: string;
  try {
    const upstreamIds = upstream
      .filter((item) => item.type === 'implement' && item.finishedAt && !item.failureReason && (!item.completion||item.completion.mode==='agent'))
      .map((item) => item.id);
    cwd = inputs.length
      ? await workspace.prepare(runId, node.id, upstreamIds, commitMap(inputs))
      : await workspace.prepare(runId, node.id, upstreamIds);
    if (node.type === 'review') await workspace.assertReviewInput?.(runId, node.id);
  } catch (error) {
    if (stoppedBeforeStart()) return 'interrupted';
    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      beforeDispatch: true,
      reason: `工作区准备失败：${(error as Error).message}`,
    });
    return;
  }

  const releaseUnused = async () => {
    // A persistent implementation worktree may contain unacknowledged work.
    if (node.type !== 'implement' || (!workspace.publish && !workspace.resumePublished)) {
      await workspace.release(runId, node.id).catch(() => {});
    }
  };
  if (deps.signal?.aborted || stoppedBeforeStart()) {
    await releaseUnused();
    return 'interrupted';
  }
  let argv: string[];
  try {
    argv = buildAgentArgv(agent, {
      prompt, workdir: cwd, policy, model,
      session: session.resumable ? session.sessionId : session.plannedSessionId,
      resume: session.resumable,
    });
  } catch {
    await releaseUnused();
    await deps.emit({
      type: 'node.failed', at: deps.now(), runId, nodeId: node.id, beforeDispatch: true,
      reason: '未启动客户端：请检查模型标识和启动参数。',
    });
    return;
  }

  if (session.resumable && session.sessionId && !strict) {
    // 先落一条「复用会话」事实再启动：CLI 一旦起来，看板就该能解释
    // 这一轮的上下文是接来的还是新开的
    await deps.emit({
      type: 'node.resumed_session',
      at: deps.now(),
      runId,
      nodeId: node.id,
      agentId: agent.id,
      sessionId: session.sessionId,
      reason: agent.session.derive === 'uuidv5' ? '确定性派生' : '沿用捕获的原生会话',
    });
  } else if (session.reason) {
    // 不续跑是常态（首次执行、回放无 hook 拿不到 id），写成事件只会刷屏，
    // 但排障时又必须能回答「这次为什么没接上」，所以只进日志。
    deps.log?.(`节点 ${node.id} 不续跑：${session.reason}`, {
      runId,
      nodeId: node.id,
      agentId: agent.id,
      reason: session.reason,
    });
  }

  if (deps.signal?.aborted || stoppedBeforeStart()) {
    await releaseUnused();
    return 'interrupted';
  }
  const startedAt = deps.now();
  await deps.emit({
    type: 'node.started', at: startedAt, runId, nodeId: node.id, handoff: freezeNodeHandoff(node, inputs),
    dispatch: {
      at: startedAt, trigger, agentId: agent.id, agentLabel: agent.label, ...(model ? { requestedModel: model } : {}),
      modelSource, policy, resumed: session.resumable,
    },
  });
  dispatch = deps.getRun(runId)?.nodes[node.id]?.dispatch;
  if (!stillRunning(startedAt)) {
    await releaseUnused();
    return;
  }
  // profile 里声明的 parser 就是「这台 CLI 的输出怎么读」的唯一事实源。
  // 解析器与事件转发在启动前后建好，Agent 一开口就能按结构入流。
  let parser = createParser(agent.launch.parser);
  let activeCallId: string | undefined;
  const relay = createAgentEventRelay(deps, { runId, nodeId: node.id, agentId: agent.id });
  const timeoutMode = node.type === 'implement' && agent.transport !== 'http-model' ? 'idle' as const : undefined;

  const budget = node.type === 'review' ? executionReviewBudget(agent) : { timeoutMs: agent.timeoutMs };
  let reviewOutput = '', reviewResult = '', reviewOverflow = false;
  let memoryText = '';
  let finalMemoryText = '';
  let observedSession: string | undefined;
  let sessionMismatch=false;
  const forward = (events: ReturnType<typeof parser.push>): void => {
    if(strict) {
      for (const e of events) if(e.kind==='session' && e.sessionId) {
        if((observedSession && observedSession!==e.sessionId) || (session.resumable && session.sessionId!==e.sessionId))sessionMismatch=true;
        else observedSession=e.sessionId;
      }
      if(sessionMismatch || (session.resumable && !observedSession)) return; // never replace the original anchor or publish another thread's answer.
    }
    if (deps.memory) {
      for (const event of events) {
        if (event.kind === 'text' && event.text) memoryText = (memoryText + event.text).slice(-8000);
        if (event.kind === 'result' && event.text) finalMemoryText = event.text.slice(-8000);
      }
    }
    if (node.type === 'review') {
      for (const event of events) {
        if (event.kind === 'text' || event.kind === 'result') {
          // Preserve the complete public trailer. A 4k tail dropped multi-owner ISSUES.
          // Never turn an oversized/ambiguous reply into an executable subset.
          if (event.kind === 'result' && event.text) {
            if(event.text.length>131072)reviewOverflow=true; else reviewResult=event.text;
          } else if (!reviewOverflow && event.text) {
            if(reviewOutput.length + event.text.length>131072)reviewOverflow=true; else reviewOutput+=event.text;
          }
        }
      }
    }
    relay.forward(events);
  };
  const invoke = () => deps.runner.run(
    {
      runId,
      nodeId: node.id,
      agentId: agent.id,
      model,
      ...(temporary && {reasoningEffort:'low'}),
      bin: agent.launch.bin,
      argv,
      stdin: agent.launch.stdin ? prompt : undefined,
      prompt,
      cwd,
      ...budget,
      timeoutMode,
      ...(timeoutMode === 'idle' && agent.id === 'opencode' && node.deliverables?.length && deps.missingWorktreeDeliverables ? {
        declaredOutputsReady: async () => stillRunning(startedAt) && (await deps.missingWorktreeDeliverables!(run!, node, cwd))?.length === 0,
      } : {}),
      onCallStart: (id) => {
        // One node execution can make two independent calls after a reasoning upgrade.
        if (activeCallId !== undefined) {
          forward(parser.finish());
          reviewOutput = '';reviewResult='';reviewOverflow=false;
          parser = createParser(agent.launch.parser);
        }
        relay.beginCall(id);
        activeCallId = id;
      },
      onProcessStatus: relay.processStatus,
      policy,
      // CLI 那条路已经从 argv 里拿到了（`--resume <id>`）；这个字段是给
      // 走 SDK / 走协议的执行器用的——它们的会话是协议对象，不看 argv。
      // 复用它而不是各算一遍：续不续、续哪个，只能由 resolveSession 说了算。
      ...(session.resumable && session.sessionId
        ? { sessionId: session.sessionId, requireSameSession: Boolean(strict) }
        : {}),
      signal: deps.signal,
    },
    (chunk) => {
      // 同步回调里只做解析与排队，绝不 await（理由见 createAgentEventRelay）
      forward(parser.push(chunk));
    },
  );

  // A thrown transport error still needs a durable terminal fact. Surface
  // the original error to the host only after draining output and recording
  // a fixed, public-safe failure. A signal's own rejection is a cancellation.
  let rejection: { cause: unknown } | undefined;
  let result: AgentRunResult;
  try {
    result = await invoke();
  } catch (cause) {
    const cancelled = deps.signal?.aborted && cause === deps.signal.reason;
    if (!cancelled) rejection = { cause };
    result = { ok: false, output: '', exitCode: null, cancelled,
      error: '执行器异常，未收到完整回执。请先核对已有产物，再决定是否重试。' };
  }

  // 收尾：冲掉缓冲区里不完整的行，再把排队的事件全部落盘。
  // 必须放在失败判定之前——超时或非零退出时，Agent 最后说的话往往正是线索。
  try {
    forward(parser.finish());
    await relay.flush();
    if(strict && !result.cancelled) {
      if(sessionMismatch || (result.ok && session.resumable && !observedSession))
        result={ok:false,exitCode:result.exitCode,output:'',error:'客户端未确认原会话或返回 ID 不一致，已拒绝本轮输出；不会另开对话。'};
      else if(session.resumable && observedSession && stillRunning(startedAt))
        await deps.emit({type:'node.resumed_session',at:deps.now(),runId,nodeId:node.id,agentId:agent.id,sessionId:observedSession,reason:'已核实原生会话回执'});
    }
  } catch (cause) {
    rejection ??= {cause};
    result = {ok:false,output:'',exitCode:null,error:'执行输出写入失败，请检查磁盘与运行日志。'};
  }

  // A stopped attempt may still have files. Capture recovery data before
  // releasing a scratch workspace, but never overwrite a newer attempt.
  const settleStale = async (): Promise<NodeOutcome> => {
    const stopped = deps.getRun(runId)?.nodes[node.id]?.interruptedAt !== undefined;
    if (stopped) await saveRecovery(cwd);
    await releaseUnused();
    return stopped ? 'interrupted' : undefined;
  };
  if (!stillRunning(startedAt)) return settleStale();

  if (!rejection && deps.memory) {
    await deps.memory.remember(runId, node.id, agent.id, result,
      [memoryText, finalMemoryText].join('\n').slice(-8000).trim()).catch((error: unknown) => {
      deps.log?.('保存协作记忆失败', error);
    });
    if (!stillRunning(startedAt)) return settleStale();
  }
  if (!result.ok) {
    await saveRecovery(cwd);
    if (!stillRunning(startedAt)) {
      await releaseUnused();
      return;
    }
    // 被用户停下 ≠ 执行失败，两者必须落成不同的事件。
    //
    // 执行层给出的 `cancelled` 说的是「这个进程是人让我停的」，不是「这件事做砸了」。
    // 把它记成 node.failed 的后果是实证过的：节点停在失败状态，就绪集合永远
    // 挑不到它，用户点「继续」也续不上，只能新建一个运行——一条本该可恢复的
    // 中断，被写成了一次需要人介入的失败。
    //
    // 所以这里只问一件事：是人让它停的，还是它自己没跑成。
    if (result.cancelled) {
      await deps.emit({
        type: 'node.interrupted',
        at: deps.now(),
        runId,
        nodeId: node.id,
        reason: '运行被用户停止',
      });
      await releaseUnused();
      return 'interrupted';
    }

    await deps.emit({
      type: 'node.failed',
      at: deps.now(),
      runId,
      nodeId: node.id,
      // 超时与普通非零退出必须分开措辞：前者是 Agent 自己没跑完，
      // 后者是它跑完了但报错，用户看到的下一步动作完全不同。
      reason: node.type === 'review' && result.timedOut && result.diagnostic?.timeoutSource !== 'provider'
        ? (result.diagnostic?.timeoutSource === 'inactivity' ? '审查连续无可观察进展' :
            result.diagnostic?.timeoutSource === 'first-response' ? '审查未收到首个公开进展' : '审查达到本地接收总时限') +
          '（' + Math.round((result.diagnostic?.limitMs ?? budget.timeoutMs) / 1000) +
          ' 秒）。本次调用未取得最终回执；请先核对原会话，不要重复提交。'
        : result.diagnostic?.timeoutSource === 'overall'
        ? `Agent 达到本地总时限（${Math.round((result.diagnostic.limitMs ?? agent.timeoutMs) / 1000)} 秒）`
        : result.diagnostic?.timeoutSource === 'inactivity'
          ? `Agent 连续 ${Math.round((result.diagnostic.limitMs ?? agent.timeoutMs) / 1000)} 秒无可观察进展`
          : result.diagnostic?.timeoutSource === 'provider'
            ? `模型服务返回 HTTP ${result.diagnostic.status} 超时`
            : result.timedOut
        ? timeoutMode === 'idle' ? `Agent 连续 ${Math.round(agent.timeoutMs / 1000)} 秒未输出执行进度` :
          `Agent 超时（${Math.round(agent.timeoutMs / 1000)} 秒）`
        : result.error ?? `退出码 ${result.exitCode ?? '未知'}`,
    });
    await releaseUnused();
    // The HTTP single-node entry point returns the same public node facts
    // as any other failed call. Only the advance loop needs to pause siblings.
    if (rejection && trigger !== 'manual') throw rejection.cause;
    return;
  }

  if (node.type === 'review') {
    // A CLI may publish its analysis as text and a result containing only the verdict.
    // Keep their common call boundary; refuse competing verdicts or truncated evidence.
    const bare=/^VERDICT:\s*(?:APPROVED|CHANGES_REQUESTED)$/i;
    const resultVerdict=reviewResult && parseVerdict(reviewResult), streamedVerdict=reviewOutput && parseVerdict(reviewOutput);
    const conflict=!!resultVerdict && !!streamedVerdict && resultVerdict!==streamedVerdict;
    const output=reviewOverflow || conflict ? '' : reviewResult.trim() ?
      (bare.test(reviewResult.trim()) && reviewOutput.trim() ? (streamedVerdict?reviewOutput:reviewOutput+'\n'+reviewResult) : reviewResult)
      : reviewOutput.trim()?reviewOutput:result.output.length<=131072?result.output:'';
    const verdict = parseVerdict(output);
    try {
      await workspace.assertReviewInput?.(runId, node.id);
    } catch {
      if (!stillRunning(startedAt) || deps.signal?.aborted) return;
      await deps.emit({ type: 'node.failed', at: deps.now(), runId, nodeId: node.id,
        reason: '审查工作区与上游交付版本不一致或无法核验，已保留现场并拒绝裁决。请在原始版本上重新审查。' });
      return;
    }
    if (!stillRunning(startedAt)) { await workspace.release(runId,node.id).catch(()=>{}); return; }
    if (!verdict) {
      await workspace.release(runId,node.id).catch(()=>{});
      await deps.emit({
        type: 'node.failed', at: deps.now(), runId, nodeId: node.id,
        reason: '审查缺少有效的最终裁决（APPROVED 或 CHANGES_REQUESTED）',
      });
      return;
    }
    const issues=verdict==='changes_requested'?parseReviewIssues(output):undefined;
    let receipt:ReviewDecisionReceipt|undefined;
    try{
      if(run.supervisor && deps.assessReview)receipt=await deps.assessReview(deps.getRun(runId)??run,node,verdict,activeCallId,inputs,issues??[],output,cwd);
    } catch(error) {
      if(!deps.reviewOwnerConsent || !run.supervisor)throw error;
      // No provider attribution or invented PM assessment if arbitration could not settle.
    } finally { await workspace.release(runId,node.id).catch(()=>{}); }
    if(deps.signal?.aborted || !stillRunning(startedAt))return;
    if (verdict === 'approved' && !(run.supervisor&&deps.reviewOwnerConsent&&(!receipt||receipt.phase!=='decided'||receipt.action!=='accept'||receipt.hostReason))) {
      if(receipt && (receipt.phase!=='decided'||receipt.action!=='accept'||receipt.hostReason)){
        await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,
          reason:'审查意见尚未获编排器采纳：'+(receipt.hostReason??receipt.reason)});
        return;
      }
      await deps.emit({ type: 'review.verdict', at: deps.now(), runId, nodeId: node.id, verdict, callId: activeCallId, verifiedInputs: inputs, ...(receipt&&{decisionReceipt:receipt}) });
      await deps.emit({ type: 'node.completed', at: deps.now(), runId, nodeId: node.id, handoff: freezeNodeHandoff(node, inputs) });
      return;
    }

    if(run.supervisor && deps.reviewOwnerConsent){
      const current=deps.getRun(runId);
      if(!current?.supervisor || current.pausedAt || current.completedAt)return;
      if(!activeCallId){await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,
        reason:'审查缺少本轮调用标识，已保留现有交付，不会自动返工。'});return;}
      await deps.emit({type:'review.verdict',runId,nodeId:node.id,at:deps.now(),verdict,callId:activeCallId,
        verifiedInputs:inputs,issues:issues??[],rework:{},...(receipt&&{decisionReceipt:receipt}),
        ownerGate:{id:'ap-'+globalThis.crypto.randomUUID(),graphVersion:current.supervisor.graphVersion}});
      return;
    }
    // A reviewer unable to start its own runtime has no evidence that a
    // worker rewrite would help. Preserve the publication for another review.
    const unavailable=/app runtime provisioning service (?:is )?unavailable/i;
    if(issues?.length ? issues.every(issue=>unavailable.test(issue.reason)) : unavailable.test(output)){
      await deps.emit({type:'node.failed',at:deps.now(),runId,nodeId:node.id,
        reason:'审查运行环境无法启动，已保留上游交付。请恢复本机运行服务或更换审查客户端后重审。'});
      return;
    }
    const fresh=deps.getRun(runId)??run;
    // A legacy review with exactly one possible owner is unambiguous. A
    // malformed explicit selection is not permission to substitute an owner.
    const sole=!issues&&!/ISSUES:|["']issues["']\s*:/i.test(output)?reworkTarget(fresh,node):undefined;
    const proposed=issues?[...new Set(issues.map(i=>i.nodeId))]:sole?[sole.id]:[];
    const decision=receipt ? receipt.phase==='decided' && receipt.action==='rework' && !receipt.hostReason ? receipt.targets : [] : fresh.supervisor && deps.assessRework && proposed.length
      ? await deps.assessRework(fresh,node,proposed,output,cwd).catch(()=>undefined) : proposed;
    if(deps.signal?.aborted || !stillRunning(startedAt))return;
    const targets=decision?.length && decision.every(id=>proposed.includes(id)) ? [...new Set(decision)] : [];
    const plan=targets.length?planMinimalRework(fresh,node.id,targets):undefined;
    const safe=!!plan&&!plan.active.some(id=>id!==node.id) && ![...plan.reset,...plan.revalidate].some(id=>id!==node.id&&deps.nodeInFlight?.has(nodeInFlightKey(runId,id)));
    // Infrastructure retries do not consume a round of corrective work.
    // Independent PM decisions spend the allowance of the selected owners,
    // not that of an unrelated target corrected in an earlier round.
    const history=fresh.supervisor && (deps.assessRework||deps.assessReview) && issues?.length && targets.length
      ? deps.eventsForRun?.(runId) : undefined;
    const repairs=history?.filter(e=>e.type==='review.verdict' && e.nodeId===node.id && e.minimalRework);
    const attempt = receipt && history && targets.length ? 1+Math.max(...targets.map(id=>new Set(history.filter(e=>e.type==='review.verdict'&&e.nodeId===node.id&&
      (e.minimalRework?.nodeIds.includes(id)||e.rework?.nodeId===id)).map(e=>e.type==='review.verdict'?(e.callId??e.at):e.at)).size)) : (repairs?.length ? Math.max(...targets.map(id=>repairs.filter(e=>
      e.type==='review.verdict' && e.minimalRework?.nodeIds.includes(id)).length)) : node.reviewRounds ?? node.attempts) + 1;
    const at = deps.now();
    if(receipt && receipt.action==='rework' && (!safe || attempt>node.maxAttempts))receipt={...receipt,hostReason:receipt.hostReason ??
      (receipt.action==='rework'?(attempt>node.maxAttempts?'该节点已用完自动整改次数，需人工决定是否追加预算。':'返工影响范围不明确或有任务运行中，未重置节点。'):
      receipt.reason)};
    await deps.emit({
      type: 'review.verdict', at, runId, nodeId: node.id, verdict, callId: activeCallId, verifiedInputs:inputs,
      ...(receipt && {decisionReceipt:receipt}),
      ...(issues?{issues}:{}),
      ...(safe && attempt<=node.maxAttempts?{minimalRework:{nodeIds:targets,scope:'self' as const}}:{}),
      rework: safe && targets.length===1 && attempt<=node.maxAttempts ? {nodeId:targets[0]!} : {},
    });
    if (!safe || attempt > node.maxAttempts) {
      await deps.emit({
        type: 'review.escalated', at, runId, nodeId: node.id,
        record: { id: `ap-${globalThis.crypto.randomUUID()}`, runId, nodeId: node.id, status: 'pending', requestedAt: at, verifiedInputs: inputs, reworkOnly:true },
      });
    }
    return;
  }

  await finishDelivery(cwd, startedAt);
}

/**
 * 单节点执行，把调度器才需要的那一维结局丢掉。
 *
 * 对外暴露的是这个薄壳而不是 `executeNode` 本身：`NodeOutcome` 回答的是
 * 「这一批里有没有节点被打断、还要不要往下派」，单跑路径没有下一批可派，
 * 把那个维度透出去只会诱使调用方去猜调度语义。
 */
export async function runSingleNode(
  runId: string,
  node: NodeFacts,
  deps: AdvanceDeps,
): Promise<void> {
  const run = deps.getRun(runId);
  if (run?.supervisor) {
    // Direct hosts still go through the same synchronous claim/revalidation as manual callers.
    await runNode(runId, node.id, deps);
    return;
  }
  await executeNode(runId, node, deps, 'direct');
}

type ReleaseSignal = { done: Promise<void>; release: () => void };
// Leases only exist for work actually dispatched by this process. Do not await
// historical node-started facts or some caller's orphaned reservation.
const nodeLeases = new WeakMap<Set<string>, Map<string, ReleaseSignal>>();

function reserveNode(deps: AdvanceDeps, key: string): () => void {
  const owners = deps.nodeInFlight;
  if (!owners) return () => {};
  let leases = nodeLeases.get(owners);
  if (!leases) nodeLeases.set(owners, (leases = new Map()));
  let settle!: () => void;
  const done = new Promise<void>((resolve) => { settle = resolve; });
  const lease: ReleaseSignal = {
    done,
    release: () => {
      if (leases.get(key) === lease) {
        leases.delete(key);
        owners.delete(key);
        settle();
      }
    },
  };
  owners.add(key);
  leases.set(key, lease);
  return lease.release;
}

export function activeNodes(run: RunFacts, deps: Pick<AdvanceDeps, 'nodeInFlight'>): NodeFacts[] {
  return Object.values(run.nodes).filter((item) =>
    (item.startedAt !== undefined && item.finishedAt === undefined && item.type !== 'approval' && !item.escalated) ||
    deps.nodeInFlight?.has(nodeInFlightKey(run.id, item.id)));
}

function waitForReleasedNode(runId: string, active: readonly NodeFacts[], deps: AdvanceDeps): Promise<void> | undefined {
  const leases = deps.nodeInFlight && nodeLeases.get(deps.nodeInFlight);
  if (!leases) return undefined;
  const completions = active.flatMap((node) => {
    const lease = leases.get(nodeInFlightKey(runId, node.id));
    return lease ? [lease.done] : [];
  });
  if (!completions.length) return undefined;
  const signal = deps.signal;
  if (!signal) return Promise.race(completions);
  if (signal.aborted) return Promise.resolve();
  let abort!: () => void;
  const stopped = new Promise<void>((resolve) => {
    abort = resolve;
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([...completions, stopped]).finally(() => signal.removeEventListener('abort', abort));
}

/** 单节点运行的结果。失败时 `reason` 是给人看的一句解释，不是错误码。 */
export interface RunNodeResult {
  ok: boolean;
  reason?: string;
  code?: 'write_scope_busy'|'upstream_not_verified'|'reset_required';
}

/**
 * 跑一个节点，不等整轮编排。
 *
 * 三条语义，都是刻意的：
 *
 * 1. **不检查依赖**。用户显式点「运行此节点」就是要求覆盖调度顺序；依赖检查
 *    是调度器（`pickBatch`）的职责，不是执行器的。在这里补一道依赖闸门，
 *    等于让「上游还卡着但我就要先跑这一个」这件事永远做不到。
 * 2. **拒绝的判据是「这一轮还没结算完」，不是「跑过」**。已经开始且有
 *    `finishedAt` 的节点（失败或完成）允许再跑一次——重跑一个失败节点正是
 *    这个入口存在的理由。而 `node.failed` 也会写 `startedAt`，所以按
 *    「有 startedAt 就拒绝」写，会把最常见的重跑场景一起挡死。
 * 3. **互斥落在 `nodeInFlight` 上**。检查和登记之间没有任何 await，
 *    因此同一拍里的两个请求必然一胜一负；命中即返回失败，由调用方翻成 409。
 *    这张表由宿主注入，整轮推进共用同一份，见 `AdvanceDeps.nodeInFlight`。
 */
export async function runNode(
  runId: string,
  nodeId: string,
  deps: AdvanceDeps,
): Promise<RunNodeResult> {
  const run = deps.getRun(runId);
  if (!run) {
    return { ok: false, reason: `运行不存在：${runId}` };
  }

  if (run.supervisor || run.controlVersion) {
    if(Object.values(run.nodes).some(n=>n.ownerReviewGate))return {ok:false,reason:'请先在审查决策卡选择是否重跑。'};
    if(run.pausedAt)return {ok:false,reason:'运行已暂停。'};
    const reason = supervisorPhaseBlock(run, nodeId);
    if (reason) return {ok:false, reason};
    if (deps.waitBeforeDispatch?.(runId)) return {ok:false, reason:'正在应用编排命令，请稍后重试。'};
  }
  const node = run.nodes[nodeId];
  if (!node) {
    return { ok: false, reason: `节点不存在：${nodeId}` };
  }

  if (run.supervisor && node.action === 'checkpoint') return {ok:false, reason:'协调节点需通过 PM 完成命令确认。'};

  if (node.startedAt !== undefined && node.finishedAt === undefined) {
    return { ok: false, reason: '该节点正在执行，等这一次结束再来' };
  }

  if((run.artifactGate || node.controlEpoch) && node.finishedAt && !node.failureReason)return {ok:false,code:'reset_required',reason:'请先重置已完成节点，使旧证据与下游结果一起失效。'};
  const blocker=upstreamGateBlock(run,node);
  if(blocker)return {ok:false,code:'upstream_not_verified',reason:blocker};
  const key = nodeInFlightKey(runId, nodeId);
  if (deps.nodeInFlight?.has(key)) {
    return { ok: false, reason: '该节点正在执行（已有一条派发在跑）' };
  }

  const conflict = activeNodes(run, deps).find((item) => item.id !== node.id && writeScopeConflict(item, node));
  if (conflict) {
    return { ok: false, code: 'write_scope_busy', reason: '写入范围与「' + conflict.title + '」重叠或未声明，请等该节点结束后再运行。' };
  }
  const release = reserveNode(deps, key);
  try {
    // node 是调用时刻的事实快照，与整轮推进里派发出去的那份同源：
    // 会话续跑与提示词都读它，单跑不该看到另一套上下文。
    await executeNode(runId, node, deps, 'manual');
  } finally {
    // 必须放 finally：执行层抛错时若不撤销标记，这个节点会永远被判成
    // 「正在执行」，从此既跑不了也重置不了。
    release();
  }

  return { ok: true };
}

/**
 * 采集产物 → 落盘 → 发事实。
 *
 * 三步都可以失败，且失败互不牵连：工作区不是 git 就没有 capture，
 * 存盘失败就没有 diffPath，无论哪种，bytes / files 仍会如实入账，
 * 看板至少能看到这次执行到底动了多少东西。
 */
async function captureArtifact(
  runId: string,
  nodeId: string,
  workspace: WorkspacePort,
  deps: AdvanceDeps,
  publishedCommit?: string,
): Promise<void> {
  if (!workspace.capture) {
    return;
  }

  let artifact: NodeArtifact;
  try {
    artifact = await workspace.capture(runId, nodeId, publishedCommit);
  } catch {
    return;
  }

  let diffPath: string | undefined;
  if (deps.saveArtifact) {
    try {
      diffPath = await deps.saveArtifact(runId, nodeId, artifact);
    } catch {
      diffPath = undefined;
    }
  }

  await deps.emit({
    type: 'node.artifact',
    at: deps.now(),
    runId,
    nodeId,
    bytes: artifact.bytes,
    files: artifact.files,
    diffPath,
  });
}

/**
 * Re-evaluate the durable graph when any worker releases its lease. A local
 * owner set also protects callers that do not supply a shared manual-run set.
 * Never return control to resume/retry while our own workers are settling.
 */
export async function advanceRun(runId: string, deps: AdvanceDeps): Promise<AdvanceResult> {
  const executed: string[] = [];
  const initial = deps.getRun(runId);
  if(initial?.externalRework)return {executed,stopped:'awaiting_human'};
  const maxRounds = deps.maxRounds ?? Math.max(50, (initial?.nodeOrder.length ?? 0) * 3 + 1);
  // Only interruptions already present at the start of this advance may
  // resume. A late success can otherwise make a stopped node 'ready' again
  // in this very loop, including when a manual worker held the lease.
  const resumable = new Map(Object.values(initial?.nodes ?? {})
    .filter(n => n.interruptedAt !== undefined).map(n => [n.id, n.interruptedAt]));
  const workers = new Set<Promise<void>>();
  const owners = deps.nodeInFlight ?? new Set<string>();
  const context = deps.nodeInFlight ? deps : { ...deps, nodeInFlight: owners };
  let interrupted = false;
  let failure: { cause: unknown } | undefined;

  function launch(node: NodeFacts) {
    const release = reserveNode(context, nodeInFlightKey(runId, node.id));
    executed.push(node.id);
    const worker = executeNode(runId, node, context, 'automatic')
      .then(outcome => { if (outcome === 'interrupted') interrupted = true; })
      .catch(cause => { failure ??= { cause }; })
      .finally(() => {
        resumable.delete(node.id);
        workers.delete(worker);
        release();
      });
    workers.add(worker);
  }

  async function drive(): Promise<AdvanceResult> {
    let rounds = 0;
    while (rounds < maxRounds) {
      let amendment = deps.waitBeforeDispatch?.(runId);
      while (amendment && !deps.signal?.aborted && !failure && !interrupted) {
        await amendment;
        amendment = deps.waitBeforeDispatch?.(runId);
      }
      if (failure || interrupted || deps.signal?.aborted) return { executed, stopped: 'cancelled' };
      const run = deps.getRun(runId);
      if (!run) return { executed, stopped: 'missing_run' };
      if (Object.values(run.nodes).some(n=>n.ownerReviewGate)) return {executed,stopped:'awaiting_human'};
      if (!run.frozenAt) return { executed, stopped: 'idle' };
      if (run.pausedAt) return { executed, stopped: 'paused' };

      if (Object.values(run.nodes).some(n =>
        n.interruptedAt !== undefined && n.interruptedAt !== resumable.get(n.id))) {
        return { executed, stopped: 'cancelled' };
      }
      const active = activeNodes(run, context);
      const batch = pickBatch(run, run.concurrency ?? deps.concurrency ?? DEFAULT_CONCURRENCY, active);
      if (batch.length) {
        rounds++;
        for (const node of batch) launch(node);
      }
      // Wait only for real leases. Old journal entries have no release signal.
      const wake = waitForReleasedNode(runId, [...active, ...batch], context);
      if (wake) {
        await wake;
        continue;
      }
      if (pendingHumanWork(run).length) return { executed, stopped: 'awaiting_human' };
      const settled = runSettlementEvent(run, deps.now());
      if (settled) await deps.emit(settled);
      if (deps.getRun(runId)?.supervisor?.awaitingConfirmation) return {executed,stopped:'awaiting_human'};
      return { executed, stopped: 'idle' };
    }
    return { executed, stopped: 'max_rounds' };
  }

  let result: AdvanceResult;
  try {
    result = await drive();
  } finally {
    await Promise.all(workers);
  }
  if (failure) throw failure.cause;
  return interrupted || deps.signal?.aborted ? { executed, stopped: 'cancelled' } : result;
}
