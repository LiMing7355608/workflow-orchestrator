import { verifiedConditionalPreview } from './conditional-preview.js';
import { registerShowcaseDelivery } from './showcase-delivery.js';
import { publishedBlobs,readConditionalBlob,checkPublishedRef } from './published-snapshot.js';
import { conditionalTrialLocked, registerTrialReception,trialReception,type TrialReceptionDeps } from './trial-reception.js';
import { conditionalSummary,conditionalDetail } from './conditional-run-view.js';
import {conditionalArchivePath,ownerTrialBasis,mergeConditionalSnapshot} from './owner-trial-package.js';
import {hasOwnerReview,reviewChoiceView} from './owner-review-choice.js';
import { reviewArbitration,reviewArbitrationMaterial,recheckKey,arbitrationImpact } from './review-arbitration.js';
import { registerBrowserScope } from './browser-scope.js';
import { revisedScope, verifyRevisedScope } from './revised-scope.js';
import { editionName, projectLineage } from './run-lineage.js';
import { withNodeCancellation } from './node-cancellation.js';
import { createOpenCodePmRunner, restrictedOpenCode } from './opencode-pm.js';
import { createSupervisorCliRunner, supportsSupervisorCli } from './supervisor-cli.js';
import {pinnedSupervisorProviders,supervisorService} from './supervisor-provider-pin.js';
import { PendingSupervisorAmendments, extensionFromProposal } from './supervisor-proposals.js';
import { explicitAddTitle, prepareRequestedAmendment } from './supervisor-requested-add.js';
import { nodeTokens, impactToken, previewControlImpact, resetPreviewSchema, previewSupervisorAmendment, supervisorCommands, supervisorEnvelope, supervisorView, SupervisorConflict } from './supervisor-commands.js';
import { buildSupervisorContext, createSupervisorHttpInvoker, createSupervisorOpenCodeInvoker, createSupervisorCliInvoker, runSupervisorTurn, supervisorTrigger, SupervisorTriggerQueue, type SupervisorTrigger } from './supervisor-turn.js';
import type {ProjectEdit} from './supervisor-edit.js';
import { implementationBundle, bundlePlan, preflightRepairFiles, applyRepairFiles } from './external-rework.js';
import { nodePublishedInputs, grantedModel, pausedFinalDeliveryReady } from '@orchestrator/core';
import { digest, HandoffError, hideCallsBody, selectHiddenCalls, reviewPreview, externalSubmit, proveSubmission, publicDigest } from './external-review.js';
import {writeScopeConflict} from '@orchestrator/core';
import {appendReceiptAnnotation} from './supervisor-annotations.js';
import { SupervisorToolHostBroker } from './supervisor-tools.js';
import { AttemptChannels, registerAttemptRoutes } from './attempt-channel.js';
import { deliveryLibrary, publishedForRun } from './delivery-library.js';
import { deliveryHandoff } from './delivery-handoff.js';
import { openSingleFile } from './single-file.js';
import { compactSignedCheckouts, readableEvidence, signedCheckoutPlan } from './worktree-retention.js';
import { validArchiveStamp, verifyArchiveIntegrity, verifyOpenArchive } from './archive-integrity.js';
import { releaseRuleDigest, verifyReleaseContract, runtimeArchive, iterationReviewArchive } from './release-contract.js';
import {registerIterationReviews,iterationSelectionSchema,IterationReviewError,type IterationBaseline} from './iteration-review.js';
import {meetingIterationSource,frozenIterationSource,importedIterationSource} from './iteration-plan.js';
import {iterationReviewers,availableIterationReviewAgents,resolveIterationReviewer,invokeIterationReviewer} from './iteration-review-agent.js';
import { compareReleaseContracts, frozenReleaseCases } from './release-regression.js';
import { SnakeArchiveReleaseGate, SNAKE_ARCHIVE_RUN } from './snake-archive-release.js';
import { localWorkbench, publishedSelection, readablePublishedSelection, registerPublishedFiles } from './published-files.js';
import { readVisualEvidence, registerVisualEvidence, visualChoiceInput, visualError, visualFeedbackText } from './visual-evidence.js';
import { registerAppRuntime } from './app-runtime.js';
import { registerDeliveryActions } from './delivery-actions.js';
import { registerWorkspacePreviews } from './workspace-preview.js';
import { readExpectedField, expectationApplies, acceptanceCaseOwners } from './field-check.js';
import { registerDiffComments, executionReviewEvents } from './diff-comments.js';
import { retryPreview } from './retry-preview.js';
import {localCaptureBlock,missingDelivery} from './partial-evidence.js';
import {RetryReceipts,registerRetryReceipts} from './retry-receipts.js';
import { journalAttempts, registerAttemptHistory } from './attempt-history.js';
import { registerRunComparison } from './run-comparison.js';
import { reportDigest } from './meeting-human-brief.js';
import { decisionRunFor, registerMeetingTrace } from './meeting-trace.js';
import { registerNodeDialogueRoutes } from './node-dialogue.js';
import { snapshotRoles } from './meeting-team.js';
import { pmOnly, pmOnlyError, sessionControls } from './session-controls.js';
import { createHash, randomUUID } from 'node:crypto';
import { RunEventReplay } from './run-event-replay.js';
import { createPublicRunProjection } from './public-run-projection.js';
import { pmFlowProjection } from './pm-flow-monitor.js';
import { publicReviewReceipts } from './rework-receipt.js';
import { setTimeout as waitForCooldown } from 'node:timers/promises';
import { latestReviewRequest, parseReviewIssues, staleMergeSource, isHeld, scopeRepairAllowed, scopeRepairCandidate, partialDeliveryFailure, rateLimitedFailure, transientProviderFailure, supervisorAccountBlock, retryableFailedNode } from '@orchestrator/core';
type SupervisorAction =
  | { kind: 'answer'; phase: 'validated'; requestId: string }
  | { kind: 'retry_failed'; phase: 'validated'; requestId: string; nodeId: string; scope: 'self' }
  | { kind: 'resume_failed_node'; phase: 'validated'; requestId: string; nodeId: string }
  | { kind: 'graph_edit'; phase: 'applied' | 'awaiting_confirmation'; requestId: string; graphVersion: number; nodeIds: string[] }
  | { kind: 'dispatch_node'; phase: 'applied'; requestId: string; nodeId: string };
import { createReadStream, existsSync, statSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_AGENT_PROFILES,
  WORKFLOW_OUTPUT,
  isWorkspaceFilePath, upstreamGateBlock, suggestsApplication,
  advanceRun,
  activeNodes,
  planAdmission,
  readyNodes,
  createAgentEventRelay,
  safeToolName,
  sanitizeToolEvidence,
  deriveBoard,
  deriveEdges,
  downstreamIds,
  deriveEvents,
  deriveNodeStatus,
  deriveRunDetail,
  deriveRunStatus,
  deriveRunView,
  findAgent,
  modelSlotKey,
  publicMeetingTeam,
  newSupervisorFacts, archivedSupervisorNode, runSettlementEvent, coldReviewPauseTarget, coldReviewPauseMatches,
  type ColdReviewPause,
  nodeInFlightKey,
  runNode,
  planMinimalRework, previewNodeControl, nodeControlVersion, lastResetOf,
  reduce,
  type AdvanceDeps, type ApprovalRecord,
  type AgentProfile,
  type AgentRunner,
  type NodeFacts,
  type OrchestratorEvent,
  type RunFacts,
  type RunRole,
  type WorkspacePort,
} from '@orchestrator/core';
import {
  DagGenerationError,
  amendDag,
  generateDag,
  parseDag,
  pickPlannerAgent,
  safeParseDag,
  validateDag,
  type AmendedPlan,
  type Dag,
} from '@orchestrator/planner';
import { ArtifactStore } from './artifacts.js';
import { attachment, deliveryDownloadName, deliveryDirectory, deliveryFile, missingWorktreeDeliverables, saveIntegratedDelivery, saveTaskDelivery } from './deliveries.js';
import { HttpModelRunner, ModelProviders, ProviderError } from './model-providers.js';
import type { ProviderKeyProtector } from './provider-key-protector.js';
import { registerModelRoutes } from './model-routes.js';
import { registerMeetingRoutes } from './meeting-routes.js';
import { earlyExecutionSpec, MeetingError, Meetings } from './meetings.js';
import { ModelPool, poolLimits } from './model-pool.js';
import { AgentActivity, bindPlanningRelay, executionModels } from './agent-activity.js';
import { deriveTokenUsage, queryTokenUsage } from './token-usage.js';
import { reasoningIdSchema, type ResolveReasoning } from './reasoning.js';
import { findReviewGrant, modelGrantsSchema, validateGrants, validGrantId } from './model-grants.js';
import { cleanNativeSessions, supportsSessionCleanup, type NativeSession } from './native-sessions.js';
import { buildAmendInstruction, buildAmendmentReply, dagFromFacts, diffDag } from './amend.js';
import type { LockHandle } from './locks.js';
import type { LogFn, LogSink } from './log.js';
import { resolveDataDir } from './paths.js';
import { verifyPlan, type PlanDraft } from './plan-review.js';
import { applicationInstruction, missingApplicationMerges, missingEntryMessage } from './application-integrity.js';
import { preflightPlan, serviceConcurrency } from './plan-preflight.js';
import { inspectWorkspaceReadiness } from './workspace-readiness.js';
import {nativePlannerLane,recoverPublicPlan} from './planning-continuation.js';
import { initializeOutputName, isMissing, PROJECT_DATA, ownedPath, projectOutputPath, projectRunPath, readOptional, writeAtomic } from './project-files.js';
import { probeCatalog } from './probe.js';
import type { ProcessRegistry } from './registry.js';
import { MockAgentRunner } from './runners.js';
import { RoutingAgentRunner, transportResolver } from './runners/routing.js';
import { RunMemory } from './run-memory.js';
import { buildSeedEvents } from './seed.js';
import { SESSION_NAMESPACE, createSessionIdDeriver } from './session-id.js';
import { interviewView, InterviewConflict, SpecInterviews } from './spec-interviews.js';
import { RunStore } from './store.js';
import { WorkflowTemplates, templateIdSchema, templatePreview, templateRevision } from './workflow-templates.js';
import { modelIdSchema, runTextTurn, supportsModel } from './text-turn.js';
import { GitWorktreeWorkspace, TempDirWorkspace, isGitWorkTree } from './workspace.js';

const execFileAsync = promisify(execFile);

export interface AppOptions {
  providerKeyProtector?: ProviderKeyProtector;
  /** 事件日志路径，JSONL 追加写 */
  logPath: string;
  /** Read-only public PR metadata transport (injectable for offline regression). */
  /** 覆盖默认 Agent 目录，测试用 */
  catalog?: AgentProfile[];
  /**
   * 结构化日志开关。缺省按 `LOG_LEVEL`（默认 info）打开 pino；
   * 传 `false` 彻底关掉（单测里不希望有日志噪声时用）。
   */
  logger?: boolean | { level?: string };
  /** 分片参数，覆盖 EventJournal 的默认值（8MB / 5 个活跃归档） */
  journal?: { maxBytesPerShard?: number; maxShards?: number };
  /**
   * 子进程登记簿。传入则真拉起 Agent 时会登记 / 注销；
   * 不传就是「不登记」，与接入登记簿之前的行为一致。
   */
  registry?: ProcessRegistry;
  /**
   * 覆盖执行器。测试用：只有拿到真实发出的 prompt 才能断言「人类补充要求
   * 有没有进提示词」这类端到端行为。
   */
  runner?: AgentRunner;
  /** Test-only model capability fixture paired with an injected mock transport.
   * The real workbench never accepts a catalogue override from requests. */
  mockReasoning?: ResolveReasoning;
  /**
   * 前端构建产物目录（含 index.html）。
   *
   * 给了就由 server 自己托管静态资源与 SPA 兜底路由——桌面版和「单进程生产
   * 形态」都靠它，因为没有 Vite dev server 可依赖。不给就只提供 API。
   */
  webRoot?: string;
  /**
   * 数据目录锁句柄。buildApp 不自己获取也不释放它——锁的生死属于进程
   * 生命周期，不属于应用实例；这里只是接收并带出去，避免调用方为了
   * 把它挂在上下文里再包一层。
   */
  lock?: LockHandle;
}

export interface AppContext {
  app: FastifyInstance;
  store: RunStore;
  getCatalog: () => AgentProfile[];
  /** 原样带出调用方传进来的锁句柄，未传则为 undefined */
  lock?: LockHandle;
}

const approvalBodySchema = z.object({
  expectedApprovalId: z.string().min(1).max(1024),
  decision: z.enum(['approve', 'reject', 'handoff', 'review_rework']),
  targetNodeIds: resetPreviewSchema.shape.nodeIds.optional(),
  scope: resetPreviewSchema.shape.scope.optional(),
  expectedGraphVersion:resetPreviewSchema.shape.expectedGraphVersion.optional(),
  requestReReview:z.boolean().optional(),
  previewToken:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /**
   * 审批人。这里没有默认值：身份的真实来源是 `X-Actor` 请求头，
   * body 只是兼容手工调用（curl、e2e）时的兜底，两边都没有才算 anonymous。
   * 以前默认写死成某个小组名，等于把「谁批的」这件事伪造成常量。
   */
  actor: z.string().min(1).optional(),
  reason: z.string().optional(),
  handoffTo: z.string().min(1).optional(),
});

const runIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const earlyExecutionId = (meetingId: string) => 'run-early-' + meetingId;
const createRunBodySchema = z.object({
  // Compatibility field: modern PM runs always supervise, regardless of the old toggle value.
  supervisorEnabled: z.boolean().optional(),
  title: z.string().min(1),
  goal: z.string().min(1),
  specId: runIdSchema.optional(),
  templateId: templateIdSchema.optional(),
  templateRevision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  sourceMeetingId: runIdSchema.optional(),
  iterateFrom: runIdSchema.optional(),
  expectedIterationCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
  iterationReview: iterationSelectionSchema.optional(),
  iterationRequestId: z.string().uuid().optional(),
  iterationReconfigure: z.literal(true).optional(),
  iterationDeliveryRevision: z.string().uuid().optional(),
  sourceMeetingRound: z.number().int().positive().optional(),
  sourceMeetingRevision: z.number().int().nonnegative().optional(),
  sourceMeetingUpdatedAt: z.string().datetime().optional(),
  sourceMeetingReportSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sourceMeetingTrial: z.boolean().optional(),
  reviewPlan: z.boolean().optional(),
  requireDeliverables: z.boolean().optional(),
  requireApplication: z.boolean().optional(),
  artifactGate: z.literal('nonempty-files-v1').optional(),
  acceptanceCases: z.array(z.object({
    path: z.string().max(240).refine(p=>isWorkspaceFilePath(p) && /\.json$/i.test(p)),
    field: z.string().trim().min(1).max(100),
    check: z.enum(['pointer','count','sum']).optional(),
    equals: z.union([z.string().max(256),z.number().finite(),z.boolean(),z.null()]),
    scenario: z.string().trim().min(1).max(200), blocking: z.boolean(),
  }).strict()).max(8).optional(),
  artifactExpectation: z.object({nodeId:runIdSchema,path:z.string().max(240).refine(isWorkspaceFilePath),
    field:z.string().min(1).max(100),equals:z.union([z.string().max(256),z.number().finite(),z.boolean(),z.null()])}).strict().optional(),
  specSettings: z.object({
    granularity: z.enum(['coarse', 'medium', 'fine']),
    reviewRounds: z.number().int().min(1).max(3),
  }).optional(),
  /** 省略时由 Planner 依据 goal 现生成；显式给出则走客户端手写的老路 */
  dag: z.unknown().optional(),
  /** 用哪个 Agent 拆图。省略时按「装好了 + 能结构化输出」自动挑 */
  plannerAgentId: z.string().min(1).optional(),
  /** 覆盖 DAG 里的实现节点 Agent */
  implementAgentId: z.string().min(1).optional(),
  /** 覆盖 DAG 里的审查节点 Agent；与实现用不同的 Agent 才能有异构视角 */
  reviewAgentId: z.string().min(1).optional(),
  roleModels: z.object({
    plan: modelIdSchema.optional(),
    implement: modelIdSchema.optional(),
    review: modelIdSchema.optional(),
  }).optional(),
  modelGrants: modelGrantsSchema.optional(),
  roleReasoning: z.object({ plan: reasoningIdSchema.optional(), implement: reasoningIdSchema.optional(), review: reasoningIdSchema.optional() }).optional(),
  /**
   * 这次运行在哪儿干活：目标仓库的绝对路径。
   *
   * 省略时按 `AGENT_TARGET_DIR` → 服务启动目录依次回落，但**一旦给了就必须
   * 可用**：路径不存在、或不是 git 仓库时直接 400，绝不静默换成默认目录——
   * 用户填错路径却在他自己的目录里跑，是最糟的一种失败方式。
   */
  workspaceRoot: z.string().min(1).optional(),
  /**
   * 这次运行允许同时跑几个节点。
   *
   * 用户在建运行时就该能决定「开几路」——一个大目标拆出上百个节点时，
   * 按服务的缺省 2 路要跑到天亮。上限 32：再高对单机上的 CLI Agent 没有
   * 意义（进程、内存、模型配额都会先撑不住），且没有上限的并发是另一种
   * 形式的不可控。
   */
  concurrency: z.number().int().min(1).max(32).optional(),
});

/** 编排器对话：一句话指令 + 可选的自报身份。 */
const runMessageBodySchema = z.object({
  visualChoice:visualChoiceInput.optional(),
  text: z.string().trim().min(1).max(8000),
  nodeId:z.string().trim().min(1).max(128).optional(),
  draftRevision:z.string().uuid().optional(),
  expectedGraphVersion:z.number().int().positive().optional(),
  /** 与审批一致：身份优先取请求头，body 只是手工调用的兜底 */
  actor: z.string().min(1).optional(),
});

const roleScopeSchema = z.enum(['product', 'engineering', 'review']);
const roleMessageSchema = z.object({
  requestId: z.string().uuid().optional(),
  expectedAgentId: z.string().min(1).max(160).optional(),
  text: z.string().trim().min(1).max(8000),
  actor: z.string().min(1).optional(),
});
const roleLabels: Record<RunRole, string> = { product: '产品经理', engineering: '工程师', review: '审查员' };

/**
 * 会话里的用户/编排器消息事件。
 *
 * 抽成一个具名类型，是因为「最近几轮对话」这段上下文要在三处使用（落库、
 * 拼指令、回复），每处各写一遍 `Extract<...>` 只会让改动漏掉某处。
 */
type ConversationMessage = Extract<OrchestratorEvent, { type: 'orchestrator.message' }>;

/**
 * 打断一次正在进行的拆解之后，等它让位的上限。
 *
 * 为什么必须等：`startPlanning` 看到表里还有条目就直接复用那条已中止的链，
 * 「按新要求重来」于是变成「什么都没发生」。为什么不能无限等：一个不肯退出
 * 的 CLI 进程不能把用户已经下达的新要求永久挂起——超时之后强制作废表项，
 * 旧链即便还活着也不可能再交出图（冻结之前有一道 `throwIfAborted`）。
 */
const INTERRUPT_SETTLE_TIMEOUT_MS = 2_000;

/**
 * 重新拆解时用的目标：原目标 + 这次中途插进来的要求。
 *
 * 不是「用新要求覆盖原目标」：重拆是从零开始的一次新任务，只给它半句话会
 * 拆出一张只覆盖后半段的图，而人以为自己还在做原来那件事。
 */
function replanGoal(goal: string, instruction: string): string {
  const base = goal.trim();
  return base
    ? `${base}\n\n## 用户的补充要求（中途插入，与上文同等重要）\n${instruction.trim()}`
    : instruction.trim();
}

/** No unguarded fallback: older clients must preview the current scope first. */
const resetNodeBodySchema = z.object({
  previewToken: z.string().regex(/^[a-f0-9]{64}$/),
  requestId: z.string().uuid(),
  reason: z.string().trim().min(1).max(600).default('用户手动重置'),
  cleanupPaths: z.array(z.string().trim().min(1).max(300)).max(32).optional(),
}).strict();
const retryCleanupPathsSchema = z.array(z.string().trim().min(1).max(300)).max(32).optional();

/** Extract literal file candidates from a human confirmation, never globbing. */
function confirmedCleanupPaths(texts: readonly (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(/\b[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.{}\[\]-]+)+/g)) {
      found.add(match[0]!);
    }
  }
  return [...found];
}
const resetRoute = '/api/runs/:id/nodes/:nodeId/reset';

/**
 * 一次异步拆解的输入。
 *
 * 创建运行的请求在返回之后就不存在了，所以它需要的东西必须整包带走：
 * 目标、调用方点名的 Agent、角色覆盖。少带一样，后台那条链就只能去读
 * 已经不在作用域里的请求状态。
 */
interface PlanRequest {
  goal: string;
  resumeReview?: boolean;
  /** 调用方显式指定的拆图 Agent；留空由 Planner 按目录自己挑 */
  requestedAgentId?: string;
  /**
   * 这次运行已经校验过的目标目录（绝对路径）。
   *
   * 必须整包带走：拆解发生在响应返回之后，那一刻请求对象早就不在了，
   * 而 Planner 要为它准备一个落在这个仓库里的工作区。
   */
  workspaceRoot: string;
  /** 角色覆盖：图结构照旧，只换同角色节点的 Agent */
  roles: { implementAgentId?: string; reviewAgentId?: string };
}

/**
 * 把 fastify 自带的 pino 适配成最小日志面。
 *
 * 适配放在这一层，是为了让 store / probe / runners 完全不认识 fastify：
 * 它们只需要「打一条日志」，具体落到 pino、console 还是测试里的数组，
 * 由调用方决定。
 */
function toLogSink(logger: FastifyBaseLogger): LogSink {
  const write =
    (level: 'debug' | 'warn' | 'error'): LogFn =>
    (message, detail) => {
      // Error 必须放 err 字段：pino 对普通对象只会序列化自有可枚举属性，
      // Error 的 message / stack 都在原型与不可枚举位上，直接传就丢了
      if (detail === undefined) {
        logger[level](message);
        return;
      }
      logger[level](detail instanceof Error ? { err: detail } : { detail }, message);
    };

  return { debug: write('debug'), warn: write('warn'), error: write('error') };
}

/** `LOG_LEVEL` 是环境变量的既定名字，缺省 info；`false` 表示彻底关掉。 */
function resolveLogger(option: AppOptions['logger']): false | { level: string } {
  if (option === false) {
    return false;
  }
  const level =
    (typeof option === 'object' ? option.level : undefined) ??
    process.env.LOG_LEVEL ??
    'info';
  return { level };
}

/** 分片参数：显式传入优先，其次环境变量，最后交给 EventJournal 的默认值。 */
function resolveJournal(
  option: AppOptions['journal'],
): { maxBytesPerShard?: number; maxShards?: number } {
  const fromEnv = (name: string): number | undefined => {
    const raw = process.env[name];
    if (!raw) {
      return undefined;
    }
    const value = Number(raw);
    // 非数字或 0 直接当没配：让 EventJournal 用自己的下限兜住，而不是把日志写坏
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  return {
    maxBytesPerShard: option?.maxBytesPerShard ?? fromEnv('JOURNAL_MAX_BYTES_PER_SHARD'),
    maxShards: option?.maxShards ?? fromEnv('JOURNAL_MAX_SHARDS'),
  };
}

/**
 * 解出请求头里的审批人名字。
 *
 * HTTP 头的值只能是 latin-1 字节，中文名字没法直接放进去——浏览器端
 * `Headers.set` 会直接抛 TypeError。所以约定前端一律 `encodeURIComponent`
 * 后再放进头里，这里解码。裸值（curl 手敲的中文会先变成乱码，但 ASCII
 * 名字一直是合法的）原样返回，解码失败也原样返回：宁可名字有点脏，
 * 也不能因为一个请求头让整个取数链路返回 500。
 */
function decodeActorHeader(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/**
 * 把目标压成一行摘要。
 *
 * 前端会把「分解粒度 / 并行度 / 审查轮次」这些设置拼在目标末尾当提示，
 * 摘要只取第一个段落，免得列表页每条都拖着同一串设置。
 */
function summarizeGoal(goal: string, fallbackTitle: string): string {
  const firstBlock =
    goal
      .split(/\n\s*\n/)[0]
      ?.trim()
      .replace(/\s+/g, ' ')
      .trim() ?? '';
  if (!firstBlock) {
    return fallbackTitle.trim() || '未命名运行';
  }
  return firstBlock.length > 90 ? `${firstBlock.slice(0, 90)}…` : firstBlock;
}

/**
 * 按角色覆盖 DAG 里的执行 Agent。
 *
 * 这是「新建运行时就把谁干活定下来」的落点：Planner 拆出的图结构照旧，
 * 只把同一角色节点的 agentId 换掉。审批与路由节点不参与——那不是 Agent。
 */
function applyRoleAgents(
  dag: Dag,
  roles: { implementAgentId?: string; reviewAgentId?: string },
): Dag {
  if (!roles.implementAgentId && !roles.reviewAgentId) {
    return dag;
  }
  return {
    ...dag,
    nodes: dag.nodes.map((node) => {
      if (node.type === 'implement' && roles.implementAgentId) {
        return { ...node, agentId: roles.implementAgentId };
      }
      if (node.type === 'review' && roles.reviewAgentId) {
        return { ...node, agentId: roles.reviewAgentId };
      }
      return node;
    }),
  };
}

/**
 * 把 Planner 产出的图翻成节点事实。
 *
 * 单独抽出来，是因为有两条路径都要冻结同一张图：调用方自带 DAG（同步）与
 * 后台拆解（异步）。各写一份的话迟早会分叉——最典型的是漏掉 `action`，
 * 于是声明了 merge 的 route 节点会退化成一个空转的普通路由节点。
 */
function toNodeFacts(dag: Dag): NodeFacts[] {
  return dag.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    title: node.title,
    description: node.description,
    dependsOn: node.dependsOn,
    files: node.files,
    deliverables: node.deliverables,
    acceptance: node.acceptance,
    ...(node.modelSlot && { modelSlot: node.modelSlot }),
    ...(node.meetingRoleId && { meetingRoleId: node.meetingRoleId }),
    agentId: node.agentId,
    executor: node.executor,
    // 动作必须随事实一起冻结：编排器执行 route 节点时读的是 NodeFacts
    action: node.action,
    attempts: 0,
    maxAttempts: node.maxAttempts,
  }));
}

/**
 * 从统一 diff 里抠出改动路径。
 *
 * 为什么不用节点事实里的 `artifactFiles`：那个字段是采集那一刻的快照，
 * 与磁盘上这份 diff 可能不是同一轮；接口返回的既然是这份 diff，统计量
 * 也必须由它自己推出来，摘要才不会和正文打架。
 *
 * 优先 `diff --git` 头（删除文件也有路径，`+/-` 行里的 `/dev/null` 不会
 * 干扰）；退化到 `+++ b/` 是为了兼容没有 git 前缀的纯 unified diff。
 */
function filesInDiff(diff: string): string[] {
  const fromGitHeader = new Set<string>();
  const fromHunkHeader = new Set<string>();

  for (const line of diff.split('\n')) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitHeader?.[2]) {
      fromGitHeader.add(gitHeader[2].trim());
      continue;
    }
    const target = /^\+\+\+ b\/(.+)$/.exec(line);
    if (target?.[1]) {
      fromHunkHeader.add(target[1].trim());
    }
  }

  return [...(fromGitHeader.size > 0 ? fromGitHeader : fromHunkHeader)];
}

/**
 * Fastify 应用工厂。
 *
 * 拆成工厂而不是直接监听，是为了让 e2e 测试能注入自己的日志路径与目录，
 * 不必起真实端口。`main.ts` 只负责 listen。
 */
export async function buildApp(options: AppOptions): Promise<AppContext> {
  const app = Fastify({ logger: resolveLogger(options.logger) });
  // A separate preview port is cross-origin but can still be same-site.
  // Permit own workbench requests and ordinary native/tool clients, not browser
  // subresources or forms initiated by a preview or another web site.
  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (!(path === '/api' || path.startsWith('/api/') || path === '/events')) return;
    const origin = request.headers.origin;
    const site = request.headers['sec-fetch-site'];
    if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.localAddress ?? '') &&
        !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? '')) {
      return reply.header('Cache-Control', 'no-store').code(421).send({ message: '本机工作台只接受环回主机名。' });
    }
    const fromVite = origin === 'http://127.0.0.1:5173' && site === 'same-origin';
    if ((site && site !== 'same-origin' && site !== 'none') ||
        (origin && origin !== `${request.protocol}://${request.headers.host}` && !fromVite)) {
      return reply.header('Cache-Control', 'no-store').code(403).send({ message: '此接口只能由工作台页面或本机客户端调用。' });
    }
  });
  app.addHook('onSend', async (request, reply, payload) => {
    const path = request.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') && String(reply.getHeader('content-type')).startsWith('text/html')) {
      reply.header('Content-Security-Policy', "frame-ancestors 'none'");
      reply.header('X-Frame-Options', 'DENY');
    }
    return payload;
  });
  const deletingRuns = new Set<string>();
  const recoveryMessage = '运行日志待核验。可以查看已保存的历史，但不能继续、重跑或修改这次运行。';
  const recoveryConflict = { error: 'run_recovery_required', message: recoveryMessage };
  const mutationCounts = new Map<string, number>();
  const retiringRuns = new Map<string,Promise<void>>();
  const resetRequests = new Map<string, number>();
  const resetting = new Set<string>();
  const retrying = new Set<string>();
  const scopeResumeBusy = new Set<string>();
  // Lock the handler, not the HTTP connection. A disconnected browser must neither
  // release an active writer nor leave its lock behind after the writer finishes.
  app.addHook('onRoute', (route) => {
    if (route.method !== 'POST' || !route.url.startsWith('/api/runs/:id/')) return;
    const handle = route.handler;
    route.handler = async function (request, reply) {
      const { id } = request.params as { id: string };
      if (store.isUnavailable(id)) return reply.code(409).send({ message: '项目记录尚未载入，暂不能修改。' });
      if (store.recoveryIssue(id)) return reply.code(409).send(recoveryConflict);
      if (deletingRuns.has(id)) return reply.code(409).send({ message: '正在删除这个运行。' });
      if(!route.url.includes('/trial-reception')&&!route.url.endsWith('/stop')&&!route.url.endsWith('/reset-preview')&&!['/api/runs/:id/app-runtime/start','/api/runs/:id/app-runtime/restart','/api/runs/:id/nodes/:nodeId/preview','/api/runs/:id/showcase/runtime/start','/api/runs/:id/showcase/desktop','/api/runs/:id/conditional-desktop'].includes(route.url)&&await conditionalTrialLocked(store.projectWorkspace(id),id))
        return reply.code(409).send({error:'conditional_trial_reserved',message:'本轮已选择条件交付快照。请在试用审批中处理；不会继续或重跑正式图。'});
      if ((route.url.endsWith('/supervisor/commands') || route.url.endsWith('/instructions')) && !localWorkbench(request))
        return reply.code(403).send({error:'local_workbench_required',message:'仅本机工作台可以提交此命令。'});
      // Only public human routes are gated. Trusted PM dispatch uses the domain service directly.
      // Injected aliases, claimed actors and the local desktop cannot grant node-edit authority.
      const localRun=Object.hasOwn(store.snapshot.runs,id)?store.snapshot.runs[id]:undefined;
      if(hasOwnerReview(localRun)&&!route.url.endsWith('/review-choice')&&!route.url.endsWith('/approve-conditional')&&!route.url.endsWith('/stop')&&
         !route.url.endsWith('/monitor/hidden-calls')&&!route.url.includes('/trial-reception')&&
         !(['/api/runs/:id/app-runtime/start','/api/runs/:id/app-runtime/restart','/api/runs/:id/nodes/:nodeId/preview','/api/runs/:id/showcase/runtime/start','/api/runs/:id/showcase/desktop','/api/runs/:id/conditional-desktop'].includes(route.url)&&await verifiedConditionalPreview(store,id)))
        return reply.code(409).send({error:'review_owner_choice_required',message:'请先在审查决策卡选择；现有节点不会自动重跑。'});
      // A durable targeted handoff owns its pending nodes, including across restart. Status/reads remain live.
      if(localRun?.externalRework && !route.url.includes('/external-review') && !route.url.endsWith('/monitor/hidden-calls') && !route.url.endsWith('/stop'))
        return reply.code(409).send({error:'external_rework_reserved',message:'这次运行正等待具名外部修订或复验，不会调用原模型。'});
      if(localRun && pmOnly(localRun) && (
        route.url==='/api/runs/:id/plan-review/edit' || route.url==='/api/runs/:id/blackboard' ||
        /^\/api\/runs\/:id\/nodes\/:nodeId\/(?:run|stop|reset|instructions|diff-comments(?:\/.*)?)$/.test(route.url)
      ))return reply.code(409).send(pmOnlyError);
      if(retiringRuns.has(id)) return reply.code(409).send({error:'checkout_retention_busy',message:'已签收版本正在收纳工作区，请稍后再试。'});
      const reset = route.url === resetRoute;
      if (!reset && resetting.has(id)) return reply.code(409).send({ message:'正在重置节点，请稍后重试。' });
      if (reset) resetRequests.set(id, (resetRequests.get(id) ?? 0) + 1);
      mutationCounts.set(id, (mutationCounts.get(id) ?? 0) + 1);
      try {
        return await handle.call(this, request, reply);
      } finally {
        const count = (mutationCounts.get(id) ?? 1) - 1;
        if (reset) {
          const pending = (resetRequests.get(id) ?? 1) - 1;
          if (pending) resetRequests.set(id,pending);
          else resetRequests.delete(id);
        }
        if (count === 0) mutationCounts.delete(id);
        else mutationCounts.set(id, count);
      }
    };
  });
  const log = toLogSink(app.log);
  const store = await RunStore.open(options.logPath, buildSeedEvents, {
    journal: resolveJournal(options.journal),
    log,
  });

  const baseline = options.catalog ?? DEFAULT_AGENT_PROFILES;

  const runnerMode = process.env.AGENT_RUNNER ?? 'real';
  const openCodePm = runnerMode === 'mock' ? undefined : createOpenCodePmRunner(options.registry);
  const iterationOpenCode = runnerMode === 'mock' ? undefined : createOpenCodePmRunner(options.registry,{textOnly:true});
  const workspaceMode = process.env.AGENT_WORKSPACE ?? 'git';
  const modelProviders = new ModelProviders(dirname(resolve(options.logPath)), options.providerKeyProtector);
  await modelProviders.load();
  const agentSettingsFile = () => ownedPath(dirname(resolve(options.logPath)), 'agent-settings.json');
  const agentSettingsSchema = z.object({
    enabled: z.record(z.boolean()).default({}),
    verified: z.record(z.object({ at: z.string(), version: z.string().nullable() })).default({}),
  });
  type AgentSettings = z.infer<typeof agentSettingsSchema>;
  const savedAgentSettings = await readOptional(await agentSettingsFile());
  let agentSettings: AgentSettings = { enabled: {}, verified: {} };
  if (savedAgentSettings) {
    try { agentSettings = agentSettingsSchema.parse(JSON.parse(savedAgentSettings)); }
    catch { log.warn('无法读取 Agent 设置，使用预设值'); }
  }
  const loadCatalog = (): Promise<AgentProfile[]> =>
    runnerMode === 'mock' && !options.catalog
      ? Promise.resolve(baseline.map((agent) => ({ ...agent, availability: 'ready' })))
      : probeCatalog(baseline, log);
  let builtinCatalog = await loadCatalog();
  let catalog: AgentProfile[] = [];
  function refreshCatalog() {
    catalog = [...builtinCatalog, ...modelProviders.profiles()].map((agent) => {
      const enabled = Object.hasOwn(agentSettings.enabled, agent.id) ? agentSettings.enabled[agent.id]! : agent.enabled;
      if (runnerMode === 'mock' || agent.transport === 'http-model' || agent.availability === 'missing') return { ...agent, enabled };
      const saved = agentSettings.verified[agent.id];
      const verifiedAt = saved && saved.version === (agent.version ?? null) ? saved.at : undefined;
      return { ...agent, enabled, verifiedAt, availability: verifiedAt ? 'ready' : 'installed' };
    });
  }
  refreshCatalog();
  const modelDirectory = registerModelRoutes(app, modelProviders, dirname(resolve(options.logPath)), () => catalog, refreshCatalog);
  const mockReasoning=runnerMode==='mock'&&options.runner?options.mockReasoning:undefined;
  const resolveReasoning: ResolveReasoning = async (agent, model, workspace, refresh = false) => {
    if(mockReasoning)return mockReasoning(agent,model,workspace,refresh);
    if (runnerMode !== 'real' || options.runner ||
        !(agent.cliModelCatalog || agent.transport === 'codex-app-server' || agent.transport === 'acp' || agent.transport === 'pi-rpc' ||
          agent.transport === 'claude-sdk' || agent.transport === 'http-model')) return undefined;
    const directory = await modelDirectory(agent, workspace, refresh, model).catch((error: unknown) => {
      if (refresh && agent.cliModelCatalog === 'opencode') throw error instanceof ProviderError
        ? error : new ProviderError('当前工作区的 OpenCode 模型目录不可用；不会使用旧档位发送任务。', 503);
      return undefined;
    });
    return directory?.models.find(({ id }) => id === (directory.selectedModel ?? model ?? directory.defaultModel));
  };

  const resolveAgent = (agentId: string | undefined): string | undefined =>
    findAgent(agentId, catalog)?.label;

  const now = (): string => new Date().toISOString();

  /**
   * 当前操作者身份。
   *
   * 顺序：`X-Actor` 请求头 → body 的 `actor` → `'anonymous'`。
   * 头优先，是因为身份属于「谁在用这个会话」，不该被某个请求体里的字段
   * 悄悄覆盖；body 兜底只是为了让 curl 与 e2e 不必伪造请求头。
   * 全部落空时给 `anonymous` 而不是编一个名字——审批记录里最不能接受的
   * 就是看不出「这条是机器写的」。
   */
  const resolveActor = (
    headers: Record<string, string | string[] | undefined>,
    bodyActor?: string,
  ): string => {
    const raw = headers['x-actor'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    const fromHeader = decodeActorHeader(header);
    if (fromHeader) {
      return fromHeader;
    }
    const fromBody = bodyActor?.trim();
    return fromBody ? fromBody : 'anonymous';
  };

  /** 会话 id 派生器只在这里实例化一次：命名空间解析失败要尽早炸，而不是等第一个节点重跑。 */
  const deriveSessionId = createSessionIdDeriver(SESSION_NAMESPACE);

  /**
   * derive 系列要的是可变数组，这里只拷该 run 的事件。
   *
   * 之前传的是 `[...store.history]`——每次请求拷全量事件，run 一多就是
   * 明显的一次性分配；现在只碰自己那个 run。
   */
  // Stable for every projection of the same committed fact during this process,
  // even if a reset changes which earlier events are visible in the snapshot.
  const eventIds = new WeakMap<OrchestratorEvent, string>();
  const eventEpoch = randomUUID();
  let eventCounter = 0;
  const identifyEvent = (event: OrchestratorEvent): string => {
    let id = eventIds.get(event);
    if (!id) {
      id = eventEpoch + ':' + (++eventCounter);
      eventIds.set(event, id);
    }
    return id;
  };
  // A recovery hold preserves historical approvals, but none of them can be acted on.
  function pendingApprovals(runId?: string) {
    return store.snapshot.approvals.filter(a => a.status === 'pending' &&
      (runId === undefined || a.runId === runId) && !store.recoveryIssue(a.runId));
  }

  // The queue is a read-time projection. Never append estimated starts to the journal.
  function dispatchView(run: RunFacts) {
    if (!run.frozenAt || run.completedAt || run.pausedAt || store.recoveryIssue(run.id) || amendChains.has(run.id) ||
        advancing.get(run.id)?.controller.signal.aborted) return {};
    const workers = activeNodes(run, { nodeInFlight });
    const { preview } = planAdmission(readyNodes(run), workers, run.concurrency ?? serviceConcurrency());
    return { dispatchQueue: preview };
  }

  const deriveRunDetailWithIds = (...args: Parameters<typeof deriveRunDetail>) => {
    const models = executionModels(args[0], args[1]);
    const detail = deriveRunDetail(args[0], args[1], args[2], identifyEvent);
    const pending = pendingApprovals(args[0].id);
    const reviewReceipts = publicReviewReceipts(args[0], args[1], pending);
    const ownerSignals:Record<string,string>={};
    // While the actual PM is reading this review, project its real journal receipt, not a timer or an invented success.
    for(const ev of args[1]){
      if(ev.runId!==args[0].id||ev.type!=='orchestrator.message'||ev.role!=='orchestrator'||!ev.decisionReceipt)continue;
      const receipt=ev.decisionReceipt,n=args[0].nodes[receipt.reviewNodeId];
      if(!n?.startedAt||n.finishedAt||n.interruptedAt||n.failureReason||ev.at<n.startedAt||n.type!=='review')continue;
      if(receipt.phase==='requested')ownerSignals[n.id]='编排器研判中';
      else if(receipt.phase==='unavailable')ownerSignals[n.id]='等待编排器回执';
      else delete ownerSignals[n.id];
    }
    for(const record of store.snapshot.approvals.filter(a=>a.ownerReview&&a.runId===args[0].id&&args[0].nodes[a.nodeId]?.ownerReviewGate===a.id)){
      ownerSignals[record.nodeId]=record.ownerChoice?.kind==='waive'?'已条件跳过':'待你决定';
      if(record.ownerChoice?.kind==='waive'){
        const b=ownerTrialBasis(args[0],record);
        if(b){ownerSignals[b.gateId]=record.ownerTrial?'条件审批完成':'待条件验收';
          ownerSignals[b.mergeId]=record.ownerTrial?.stage==='merged'?'已条件交付':record.ownerTrial?'待合并试用包':'等待条件审批';}
      }
    }
    return {
      ...(Object.keys(reviewReceipts).length && {reviewReceipts}),
      ...detail,
      ...pmFlowProjection(args[0],args[1],detail.conversation),
      ...projectLineage(args[0], store.snapshot.runs),
      ...(hasOwnerReview(args[0])&&{ownerReviewChoices:Object.fromEntries(store.snapshot.approvals.filter(a=>a.runId===args[0].id&&a.ownerReview&&args[0].nodes[a.nodeId]?.ownerReviewGate===a.id)
         .flatMap(a=>{const grant=ownerDecision(args[0],a);return grant?[[a.nodeId,grant.view]]:[];}))}),
      supervisorEnabled: Boolean(args[0].supervisor),
      graphVersion:nodeControlVersion(args[0]),nodeTokens:nodeTokens(args[0]),
      ...(args[0].supervisor && { supervisorAwaitingConfirmation: args[0].supervisor.awaitingConfirmation }),
      // Resume uses private NodeFacts on the server. The reader needs the status, not the provider handle.
      nodes: detail.nodes.map(({nativeSessionId:_session,...node})=>({...node,...(models.has(node.id)&&{executionModel:models.get(node.id)}),
        ...(ownerSignals[node.id]&&{ownerReviewLabel:ownerSignals[node.id]})})),
      ...dispatchView(args[0]),
      // Bind what is shown and what may be decided to this exact durable request.
      pendingApprovals: pending
        .map(({id,nodeId,requestedAt,verifiedInputs,handedOffTo,reworkOnly}) => ({id,nodeId,requestedAt,verifiedInputs,handedOffTo,...(reworkOnly&&{reworkOnly})})),
    };
  };
  function trialReceptionDeps():TrialReceptionDeps{return {run:id=>store.snapshot.runs[id],root:id=>store.projectWorkspace(id),events:id=>store.eventsForRun(id),now,
    busy:id=>Boolean(store.recoveryIssue(id)||store.isUnavailable(id)||deletingRuns.has(id)||resetting.has(id)||retrying.has(id)||advancing.has(id)||supervisorTurns.has(id))};}
  async function readConditional(run:RunFacts){
    if(!await conditionalTrialLocked(store.projectWorkspace(run.id),run.id))return null;
    return trialReception(trialReceptionDeps(),run.id).catch(()=>null);
  }
  const deriveEventsWithIds = (...args: Parameters<typeof deriveEvents>) =>
    deriveEvents(args[0], args[1], args[2], identifyEvent);

  const publicRun = createPublicRunProjection();
  const runEvents = (runId: string) => publicRun.history(store.eventsForRun(runId));

  /* ---------------------------------------------------------------- *
   * 执行层：Agent 执行器与工作区
   * ---------------------------------------------------------------- */

  // 默认真跑：用户要的是看到 Agent 实际执行，回放只是没有可执行 Agent 时的兜底。
  //
  // 允许注入：有些行为只有拿到**真实发出的 prompt** 才能断言（比如「人类的补充
  // 要求有没有被拼进去」）。MockAgentRunner 不回显 prompt，光靠类型和代码审查
  // 检查「buildAdvanceDeps 有没有接线」是不够的——删掉那一行不会有任何测试变红。
  const transport: AgentRunner =
    options.runner ??
    (runnerMode === 'real'
      ? new RoutingAgentRunner(transportResolver(() => catalog), {
          registry: options.registry,
          log,
          http: new HttpModelRunner(modelProviders),
        })
      : new MockAgentRunner(workspaceMode === 'git'));
  const poolFile = resolve(dirname(options.logPath), 'model-pool.json');
  const savedPool = await readOptional(poolFile);
  let limits = { total: 8, perModel: 4 };
  if (savedPool !== undefined) {
    try { limits = poolLimits.parse(JSON.parse(savedPool)); }
    catch {
      limits = {total:1,perModel:1};
      log.warn('并发配置不可读，暂按串行执行，请在 Agent 工作台重新保存。');
    }
  }
  const instructionChannels = new AttemptChannels();
  const attemptRoutes = registerAttemptRoutes(app,{store,channels:instructionChannels,now,resolveProfile:(id)=>findAgent(id,catalog),real:runnerMode==='real'});
  const baseRunner = new ModelPool(instructionChannels.wrap(transport),
    limits,
    id => findAgent(id, catalog)?.defaultModel,
    runId => store.bus.publish({ type: 'agent.activity', runId, at: now() }));
  let poolWrite = Promise.resolve();
  app.put('/api/agents/model-pool', async (request, reply) => {
    const parsed = poolLimits.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: '请输入 1 至 64 的整数，单模型上限不能超过总上限。' });
    const change = poolWrite.then(async () => {
      await writeAtomic(poolFile, JSON.stringify(parsed.data));
      baseRunner.configure(parsed.data);
    });
    poolWrite = change.catch(() => {});
    await change;
    return parsed.data;
  });
  const activity = new AgentActivity(
    (id) => store.snapshot.runs[id],
    (runId, scope) => store.bus.publish({ type: 'agent.activity', runId, at: now(), scope }),
    (interval) => store.emit({ type: 'agent.output', at: now(), runId: interval.runId, nodeId: interval.nodeId,
      agentId: interval.agentId, kind: 'usage', model: interval.model, reasoning: interval.reasoning,
      ...(runnerMode !== 'mock' ? { callId: interval.id } : {}),
      chunk: '思考深度 · ' + interval.reasoning?.label + (interval.reasoning?.reason ? ' · ' + interval.reasoning.reason : '') }),
    runnerMode !== 'mock' ? {
      write: (runId, record) => store.emit({type:'agent.usage',at:now(),runId,record})
        .catch(error => log.warn('Token 用量记录未能持久化', {runId,error})),
      attempt: (runId, nodeId) => journalAttempts(store.eventsForRun(runId),nodeId).at(-1)?.number,
    } : undefined,
  );
  const liveDirectory = runnerMode === 'real' && !options.runner;
  const runner = withNodeCancellation(activity.observe(baseRunner, (id) => findAgent(id, catalog), resolveReasoning, liveDirectory));

  // Control-plane calls use a fresh isolated native CLI turn and a validated
  // answer. The outer observer receives only accepted public frames; the model
  // pool and the frozen role grant still govern admission.
  function controlledPmRunner(run: RunFacts, agent: AgentProfile | undefined, effort?: string, pinnedHttp?: HttpModelRunner): AgentRunner | undefined {
    if (!agent?.enabled || agent.availability === 'missing') return;
    const pinned = agent.transport === 'http-model' ? pinnedSupervisorProviders(run, modelProviders) : undefined;
    const openCode = restrictedOpenCode(agent);
    if (pinned ? !pinned.get(agent.id) : !openCode && !supportsSupervisorCli(agent)) return;
    const profile = agent;
    // For a control call "client default" means no effort flag and no automatic second turn.
    // If a tier is explicitly selected the live catalog (or native ACP attestation)
    // must confirm it; never silently substitute a nearby tier or another model.
    const resolveControl: ResolveReasoning = async (current, model, workspace, refresh) => {
      const option = await resolveReasoning(current, model, workspace || run.workspaceRoot, refresh);
      if (model && option && option.id !== model) throw new ProviderError('模型目录与所选 ID 不一致，未发送编排请求。');
      if (effort && !option?.reasoning?.levels.some(level => level.id === effort))
        throw new ProviderError('客户端未确认指定的模型档位，不会自动换档。');
      return option && { ...option, reasoning: effort && option.reasoning
        ? { ...option.reasoning, levels: option.reasoning.levels.filter(level => level.id === effort) } : undefined };
    };
    // Take one slot in the existing pool. Observe the scoped adapter, never its
    // underlying tool/console stream. Profile changes while queued must fail closed.
    return withNodeCancellation({ run: (req, chunk) => baseRunner.withSlot(req, raw => {
      const current = findAgent(profile.id, catalog);
      if (!current?.enabled || current.availability === 'missing' || current.version !== profile.version ||
          current.transport !== profile.transport || current.launch.bin !== profile.launch.bin ||
          current.launch.parser !== profile.launch.parser)
        return Promise.resolve({ok:false,exitCode:null,output:'',error:'排队期间编排客户端已变化，未发送任务。'});
      const scoped = pinned ? pinnedHttp ?? new HttpModelRunner(pinned) : openCode
        ? openCodePm ?? raw // Only synthetic AGENT_RUNNER=mock has no dedicated OpenCode binary.
        : createSupervisorCliRunner(raw, profile, {reasoningEffort:effort,allowFixtureOutput:runnerMode==='mock'});
      return activity.observe(scoped, id => findAgent(id,catalog), resolveControl, liveDirectory)
        .run({...req,exactModel:Boolean(req.model),supervisorControl:true},chunk);
    }) });
  }

  function affectsConfirmedApproval(run:RunFacts,reviewId:string,affected:string[]) {
    const ids=new Set(affected);
    return store.snapshot.approvals.some(x=>x.runId===run.id&&x.nodeId!==reviewId&&!x.supersededAt&&x.status!=='superseded'&&
      (ids.has(x.nodeId)||x.verifiedInputs?.some(v=>ids.has(v.nodeId)&&v.commit===run.nodes[v.nodeId]?.publishedCommit)));
  }
  const reviewPm=reviewArbitration({
    events:runEvents,now,emit:e=>store.emit(e),
    profile:r=>{
      const p=supervisorProfile(r), agent=findAgent(r.plannerAgentId,catalog);
      const selected=r.roleModels?.plan??agent?.defaultModel;
      return p?.id && p.agentId===r.plannerAgentId && p.id===selected ? {agentId:p.agentId,model:p.id,effort:p.reasoningEffort} : undefined;
    },
    active:({run,review,inputs,coldPause})=>{
      const current=store.snapshot.runs[run.id],n=current?.nodes[review.id];
      return !!current?.supervisor && !!n && !!current.frozenAt && !current.completedAt && (coldPause?coldReviewPauseMatches(current,store.snapshot.approvals,coldPause):!current.pausedAt) &&
        !supervisorClosing && !supervisorPausing.has(run.id) && !deletingRuns.has(run.id) && !store.recoveryIssue(run.id) &&
        !current.externalRework && !n.externalReview && !current.supervisor.awaitingConfirmation &&
        current.supervisor.graphVersion===run.supervisor?.graphVersion && n.controlEpoch===review.controlEpoch &&
        n.startedAt===review.startedAt && !isHeld(current,review.id) && !n.controlHold &&
        JSON.stringify(nodePublishedInputs(current,n))===JSON.stringify(inputs);
    },
    guard:(run,review,targets)=>{
      const plan=planMinimalRework(run,review.id,targets);if(!plan)return '返工目标不属于已核验的审查范围。';
      const affected=[...plan.reset,...plan.revalidate];const other=affected.filter(id=>id!==review.id);
      if(plan.active.some(id=>id!==review.id)||other.some(id=>resetHasWorker(run,id)||isHeld(run,id)||run.nodes[id]?.controlHold))
         return '受影响节点仍在运行或已人工暂缓，未重置。';
      if(other.some(id=>{const n=run.nodes[id];return n?.interruptedAt||n?.failureReason||n?.publication||n?.recovery||n?.externalImplementation||n?.externalReview||n?.mergeReceipt;}))
         return '目标含未处置、已发布集成或外部接管的工作；需要明确授权。';
      if(affectsConfirmedApproval(run,review.id,affected))
         return '此次整改会影响已有人工审批，请先确认影响范围；不会代签或撤回原审批。';
    },
    inspect:async(run,inputs,issues)=>{
      const root=store.projectWorkspace(run.id);if(!root||workspaceMode!=='git')return [];
      const evidence:{nodeId:string;path:string;commit:string;excerpt:string}[]=[];
      for(const issue of issues){const n=run.nodes[issue.nodeId],commit=inputs.find(v=>v.nodeId===issue.nodeId)?.commit;
        if(!n||!commit||!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit))continue;
        const delivered=new Set(n.delivery?.files.map(f=>f.path)??[]);for(const path of issue.files){
          if(evidence.length>=12||!delivered.has(path)||!isWorkspaceFilePath(path)||path.startsWith('-')||
             /(?:^|\/)[.][^/]+|(?:credential|password|api[_-]?key|tokens?\.json|secret)/i.test(path)||
             !/\.(?:md|txt|json|csv|py|tsx?|jsx?|css|html)$/i.test(path)||evidence.some(x=>x.commit===commit&&x.path===path))continue;
          try{const spec=commit+':'+path;
            const size=Number((await execFileAsync('git',['cat-file','-s',spec],{cwd:root,windowsHide:true,timeout:3000})).stdout);
            if(!Number.isSafeInteger(size)||size<1||size>131072)continue;
            const txt=(await execFileAsync('git',['cat-file','blob',spec],{cwd:root,windowsHide:true,timeout:3000,maxBuffer:150000})).stdout;
            if(!txt.includes('\0'))evidence.push({nodeId:n.id,path,commit,excerpt:txt.slice(0,1400)});
          }catch{/* No verified blob, not a passing check. */}
        }
      }return evidence;
    },
    invoke:async(run,model,prompt,cwd,signal,onAdmission)=>{
      const p=supervisorProfile(run);if(!p||p.agentId!==model.agentId||p.id!==model.model)return;
      const scoped=controlledPmRunner(run,p.agent,p.reasoningEffort);if(!scoped)return;
      const bound=bindPlanningRelay(scoped,{beginCall:onAdmission});
      const invoker=p.openCode?createSupervisorOpenCodeInvoker(bound,undefined,p.agent.timeoutMs):
        p.transport==='http-model'?createSupervisorHttpInvoker(pinnedSupervisorProviders(run,modelProviders),()=>bound):
        createSupervisorCliInvoker(bound,p.agent,undefined,{scopedRunner:true});
      return invoker.invoke({runId:run.id,agentId:model.agentId,model:model.model,reasoningEffort:p.reasoningEffort,prompt,cwd,signal});
    }
  });
  const meetings = new Meetings(dirname(resolve(options.logPath)), baseRunner, () => catalog,
    (runId) => store.bus.publish({ type: 'meeting.updated', runId, at: now() }), resolveReasoning, runnerMode === 'mock');
  await meetings.load();
  app.addHook('onClose', () => meetings.close());

  // 默认 git：只有真 git worktree 才产得出 diff，审查节点也才有东西可审。
  // temp 保留作为降级选项——在没有 git 的环境里仍能跑通整条编排链路，
  // 代价是审查提示词里只会有一句「该上游节点没有产出 diff」。
  /**
   * 编排器自己的数据根目录，与「这次在哪干活」无关。
   *
   * 规则集中在 `paths.ts`：源码运行时是仓库根下的 `data/`；打包成 exe 之后
   * 没有仓库可溯源，会退到 exe 同级目录或用户目录。这里不重复那套判断——
   * 两处各写一份，迟早出现「锁在一处、journal 在另一处」。
   */
  const dataRoot = resolveDataDir();

  /** 旧运行使用的临时工作区根。 */
  const scratchRoot = process.env.AGENT_WORKTREE_DIR
    ? resolve(process.env.AGENT_WORKTREE_DIR)
    : resolve(dataRoot, 'worktrees');

  /**
   * 服务级默认目标目录：只有运维显式配了 `AGENT_TARGET_DIR` 才有。
   *
   * 早先这里兜底成 `process.cwd()`，结果是「在哪个仓库里启动服务，成果就落
   * 在哪个仓库」——用户新建运行时不填目录也能提交，等他发现时文件已经堆进
   * 了自己没打算动的地方。目标目录必须是一次显式选择，不能有隐式默认。
   */
  const envTargetDir = process.env.AGENT_TARGET_DIR?.trim();
  const defaultWorkspaceRoot: string | null = envTargetDir
    ? resolve(envTargetDir)
    : null;

  /**
   * 按目标目录缓存工作区实例。
   *
   * 复用是安全的：实例本身无状态，真正的隔离是每个节点各自的
   * `<worktreeRoot>/<runId>/<nodeId>`。缓存省下的是重复的目录判断与 git 调用。
   */
  const workspaces = new Map<string, GitWorktreeWorkspace | TempDirWorkspace>();

  /** 老记录保留原路径，新记录的默认工作区在所选项目内。 */
  const worktreeRootOverride = process.env.AGENT_WORKTREE_DIR
    ? resolve(process.env.AGENT_WORKTREE_DIR)
    : undefined;

  function worktreeRootFor(root: string, managed: boolean): string {
    return worktreeRootOverride ?? (managed
      ? resolve(root, PROJECT_DATA, 'worktrees')
      : workspaceMode === 'git' ? resolve(root, '.worktrees') : scratchRoot);
  }

  /** 取出某个目标目录对应的工作区实现。 */
  function workspaceAt(root: string, managed: boolean): GitWorktreeWorkspace | TempDirWorkspace {
    const worktreeRoot = worktreeRootFor(root, managed);
    const key = root + '\0' + worktreeRoot;
    const cached = workspaces.get(key);
    if (cached) {
      return cached;
    }
    const created =
      workspaceMode === 'git'
        ? new GitWorktreeWorkspace(root, worktreeRoot)
        : new TempDirWorkspace(worktreeRoot);
    workspaces.set(key, created);
    return created;
  }

  /**
   * 这个运行该用哪个工作区。
   *
   * 空 `workspaceRoot` 是旧 journal 的兜底值（见 core 里 `run.created` 的归约）：
   * 那些运行创建时还没有「目标目录」这个概念。它们只能靠服务级默认目录继续，
   * 没有那个配置就无解——此时抛出去，由调用方记成「工作区准备失败」，
   * 比随便挑一个目录继续跑诚实。
   */
  function workspaceFor(run: RunFacts): WorkspacePort {
    const root = run.workspaceRoot ? resolve(run.workspaceRoot) : defaultWorkspaceRoot;
    if (!root) {
      throw new Error(
        `运行 ${run.id} 没有记录目标目录（旧数据），且服务未配置 AGENT_TARGET_DIR`,
      );
    }
    return workspaceAt(root, Boolean(store.projectWorkspace(run.id)));
  }

  function planningWorkspace(runId: string, workspace: WorkspacePort): WorkspacePort {
    return {
      prepare: (attempt, node) => workspace.prepare(runId, `plan-${attempt}-${node}`),
      release: (attempt, node) => workspace.release(runId, `plan-${attempt}-${node}`),
    };
  }

  const interviews = new SpecInterviews(
    baseRunner,
    (root) => workspaceAt(root, true),
    (id) => findAgent(id, catalog),
    (runId) => store.bus.publish({ type: 'spec.updated', runId, at: now() }),
    dirname(resolve(options.logPath)),
    resolveReasoning,
  );
  await interviews.load();
  const knownProjects = new Set(Object.values(store.snapshot.runs).map((run) => run.workspaceRoot).filter(Boolean));
  if (defaultWorkspaceRoot) knownProjects.add(defaultWorkspaceRoot);
  await Promise.allSettled([...knownProjects].map((root) => interviews.discover(root)));
  registerMeetingRoutes(app, meetings, resolveActor, (id) => interviews.rootOf(id), (room) => {
    const earlyExecutionRunId = store.snapshot.runs[earlyExecutionId(room.id)]?.id;
    const specRunId = room.sourceSpecId && store.snapshot.runs[room.sourceSpecId]?.id;
    const linkedRunId = earlyExecutionRunId ?? specRunId ?? Object.values(store.snapshot.runs)
      .filter((run) => run.sourceMeetingId === room.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.id;
    return { linkedRunId, earlyExecutionRunId, decisionRunId: decisionRunFor(store, room.id) };
  }, (id) => baseRunner.snapshot(id).waiting);
  const handingOff = new Set<string>();

  /**
   * 保证仓库有一个 HEAD 提交。
   *
   * 新建/就地初始化的仓库是空的，没有 HEAD，而 `git worktree add ... HEAD`
   * 必须有一个有效的起始对象——否则报 `Not a valid object name: 'HEAD'`，
   * 整个拆解阶段直接失败。刚 init 出来的仓库本来就该有个起点，补一个空提交
   * 是最小代价的做法。
   *
   * 身份用 `-c` 临时指定：用户的全局 git 配置可能根本没有 user.name，
   * 那样 commit 会以「Please tell me who you are」失败，把一个内部步骤
   * 变成用户看不懂的错误。
   */
  async function ensureHeadCommit(root: string): Promise<void> {
    try {
      await execFileAsync('git', ['rev-parse', '--verify', 'HEAD'], {
        cwd: root,
        windowsHide: true,
      });
      return;
    } catch {
      // 没有 HEAD：继续往下补一个
    }

    await execFileAsync(
      'git',
      [
        '-c',
        'user.name=orchestrator',
        '-c',
        'user.email=orchestrator@localhost',
        'commit',
        '--allow-empty',
        '-m',
        'chore: 初始化仓库基线',
      ],
      { cwd: root, windowsHide: true },
    );
  }

  /** 目标目录校验的两种结局：可用，或者一句能直接展示给用户的原因。 */
  type WorkspaceCheck =
    | { ok: true; root: string }
    | {
        ok: false;
        code: 'workspace_required' | 'workspace_not_found' | 'workspace_not_git';
        message: string;
      };

  /**
   * 弹一个原生目录选择框，返回用户选的绝对路径。
   *
   * 为什么要后端弹：浏览器拿不到绝对路径。File System Access API 的
   * `showDirectoryPicker()` 只给 handle，路径对前端是保密的，而编排器要的
   * 恰恰是一个能传给 git 的绝对路径。
   *
   * 为什么不用 FolderBrowserDialog：那是 Windows 上最老的树形选择器，不能
   * 直接粘贴路径、没有地址栏、不能新建文件夹后立刻跳进去。这里借用
   * OpenFileDialog 加上「允许不存在的文件名」的开关——它的外壳就是标准的
   * 「打开文件」对话框，有地址栏、有快速访问、能粘贴路径，用户在上面选好
   * 目录后点「打开」，我们取所在目录即得目标路径。
   */
  async function pickDirectory(): Promise<
    | { picked: true; path: string }
    | { picked: false; reason: 'cancelled' | 'unsupported' | 'failed'; message?: string }
  > {
    if (process.platform === 'darwin') {
      try {
        const script = [
          'try',
          'return POSIX path of (choose folder with prompt "选择项目目录")',
          'on error number -128',
          'return ""',
          'end try',
        ].join('\n');
        const { stdout } = await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 300_000 });
        const folder = stdout.replace(/\r?\n$/, '');
        return folder ? { picked: true, path: resolve(folder) } : { picked: false, reason: 'cancelled' };
      } catch (error) {
        app.log.warn({ err: error }, '无法打开 macOS 目录选择框');
        return { picked: false, reason: 'failed', message: '无法打开目录选择框，请粘贴项目的绝对路径。' };
      }
    }
    if (process.platform !== 'win32') {
      return { picked: false, reason: 'unsupported', message: '请直接粘贴目录的绝对路径' };
    }

    // -STA 是 WinForms 的硬要求：MTA 线程里弹窗会直接抛异常。
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      "$dialog.Title = '选择目标目录：进入文件夹后点「打开」'",
      // 关掉文件名合法性校验，用户在同一目录里点「打开」就能确认选这个目录
      '$dialog.ValidateNames = $false',
      '$dialog.CheckFileExists = $false',
      '$dialog.CheckPathExists = $true',
      '$dialog.RestoreDirectory = $true',
      // 这一行是占位文件名：它让对话框把「打开」解释为「选当前目录」
      "$dialog.FileName = '选择当前文件夹'",
      "$dialog.Filter = '文件夹|*.folder'",
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  Write-Output (Split-Path -Parent $dialog.FileName)',
      '} else {',
      "  Write-Output '__CANCELLED__'",
      '}',
    ].join('\n');

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', script],
        { windowsHide: true, timeout: 300_000 },
      );
      const picked = stdout.trim();
      if (!picked || picked === '__CANCELLED__') {
        return { picked: false, reason: 'cancelled' };
      }
      return { picked: true, path: resolve(picked) };
    } catch (error) {
      app.log.warn({ err: error }, '弹目录选择框失败');
      return { picked: false, reason: 'failed', message: (error as Error).message };
    }
  }

  app.get('/api/fs/pick-directory', async () => pickDirectory());

  /**
   * 校验一次创建请求的目标目录。
   *
   * 三道关，顺序是刻意的：
   *   1. 归一化成绝对路径——`./x`、`..`、正反斜杠混写都收敛成一个值，
   *      后面所有比较（缓存键、与旧日志对照）才可能一致；
   *   2. 必须存在且是目录。不存在就 400，**不回退**：用户填错路径、我们却
   *      在他自己的目录里跑，等于让他事后才发现成果落错了地方；
   *   3. git 模式下还必须是 git 工作树。没有 git 就建不出 worktree，而「偷偷
   *      降级成直接在用户目录里跑」会污染他的工作区（Agent 的改动没有隔离、
   *      没有 diff、审查节点也审不了），所以宁可拒绝。
   */
  async function checkWorkspaceRoot(
    requested: string | undefined,
    purpose: 'create' | 'meeting-preview' | 'meeting-confirm' = 'create',
  ): Promise<WorkspaceCheck> {
    const raw = requested?.trim() ? requested.trim() : defaultWorkspaceRoot;
    if (!raw) {
      // 没有请求值、也没有服务级默认：目标目录必须是一次显式选择。
      // 猜一个目录（比如进程的工作目录）会让成果落在用户没打算动的地方，
      // 而他直到发现文件跑错地方才知道。
      return {
        ok: false,
        code: 'workspace_required',
        message: '请先选择目标目录：这是 Agent 干活的地方，成果会落在这里。',
      };
    }
    const root = resolve(raw);

    let isDirectory = false;
    try {
      isDirectory = existsSync(root) && statSync(root).isDirectory();
    } catch {
      // 权限不足、路径中间有普通文件等情况 statSync 会抛：一律按「不可用」处理
      isDirectory = false;
    }
    // 会议保存的是创建时的真实路径。预览不写项目文件；确认也不能重建已移走的会议目录。
    if (purpose !== 'create') {
      const actual = isDirectory ? await realpath(root).catch(() => undefined) : undefined;
      if (actual !== root) {
        return { ok: false, code: 'workspace_not_found', message: '会议目录不可用或位置已变更，请恢复原目录后重试。' };
      }
      if (purpose === 'meeting-preview') return { ok: true, root };
    }
    if (!isDirectory) {
      // 新目录：编排器自己建好并初始化仓库。
      //
      // 用户填一个还不存在的路径，意思就是「在这里开个新项目」。让他先去
      // 手动 mkdir 再 git init 只是仪式——而且他多半会漏掉 git init，然后
      // 被拒绝打回来。
      try {
        await mkdir(root, { recursive: true });
        await execFileAsync('git', ['init', '-q'], {
          cwd: root,
          windowsHide: true,
        });
        // 空的 git 仓库没有 HEAD，worktree add 会直接失败
        await ensureHeadCommit(root);
      } catch (error) {
        return {
          ok: false,
          code: 'workspace_not_found',
          message: `目标目录不存在，自动创建也失败了：${root}（${(error as Error).message}）`,
        };
      }
      return { ok: true, root: await withWorktreeExcluded(await realpath(root)) };
    }

    // 已经存在但不是 git 仓库：同样就地初始化。
    //
    // 早先这里是拒绝，理由是「那是用户的资产，不该擅自塞 .git」。但实际使用
    // 下来这道拦阻只制造摩擦——用户填一个目录就是要在那儿干活，被一句
    // 「请先 git init」挡回来，等于让他退出编排器、去开个终端、再回来。
    // git init 是可逆的（删掉 .git 就回到原样），而卡住流程是不可逆的体验损失。
    //
    // 真要拒绝的只有一种：初始化失败（权限不足、目录只读）。那时候必须把
    // 原因说清，而不是笼统地说「不可用」。
    if (workspaceMode === 'git' && !(await isGitWorkTree(root))) {
      try {
        await execFileAsync('git', ['init', '-q'], {
          cwd: root,
          windowsHide: true,
        });
        await ensureHeadCommit(root);
      } catch (error) {
        return {
          ok: false,
          code: 'workspace_not_git',
          message: `目标目录不是 git 仓库，自动初始化也失败了：${root}（${(error as Error).message}）`,
        };
      }
    }

    if (workspaceMode === 'git') {
      try {
        await ensureHeadCommit(root);
      } catch (error) {
        return { ok: false, code: 'workspace_not_git', message: `准备 Git 基线失败：${(error as Error).message}` };
      }
    }
    return { ok: true, root: await withWorktreeExcluded(await realpath(root)) };
  }

  /**
   * 让目标仓库**本地**忽略 `.worktrees/`，返回原值以便就地串进 return。
   *
   * 写 `.git/info/exclude` 而不是用户的 `.gitignore`：后者会进版本库、被
   * 别的机器和协作者看到，而「这台机器上编排器在这里干活」是纯粹的本地事实。
   * 用户不该因为用了编排器就往自己的仓库里提交一条 `.worktrees/`。
   *
   * 失败不阻断：忽略配不上顶多让 `git status` 多一行，不该让整个运行起不来。
   */
  async function withWorktreeExcluded(root: string): Promise<string> {
    const entries = ['.worktrees/', PROJECT_DATA + '/', '/' + WORKFLOW_OUTPUT + '/'];
    try {
      const gitDir = resolve(root, '.git');
      // worktree 形式的仓库 `.git` 是文件而不是目录，这里只需要常见那种
      if (!existsSync(gitDir) || !statSync(gitDir).isDirectory()) {
        return root;
      }
      const infoDir = resolve(gitDir, 'info');
      const excludeFile = resolve(infoDir, 'exclude');
      const current = existsSync(excludeFile) ? await readFile(excludeFile, 'utf8') : '';
      const existing = current.split(/\r?\n/).map((line) => line.trim());
      const missing = entries.filter((entry) => !existing.includes(entry));
      if (!missing.length) return root;
      await mkdir(infoDir, { recursive: true });
      const prefix = current && !current.endsWith('\n') ? `${current}\n` : current;
      await writeFile(
        excludeFile,
        `${prefix}${missing.join('\n')}\n`,
        'utf8',
      );
    } catch (error) {
      log.debug('写入 .git/info/exclude 失败（不影响运行）', { root, error });
    }
    return root;
  }

  // diff 原文落盘，事件日志里只留统计量与路径。data/* 已在 gitignore 内。
  const artifacts = new ArtifactStore(
    process.env.AGENT_ARTIFACT_DIR ?? resolve(dataRoot, 'artifacts'),
  );
  const memory = new RunMemory(
    (id) => store.projectWorkspace(id),
    (runId) => store.bus.publish({ type: 'blackboard.updated', runId, at: now() }),
  );

  async function artifactsFor(runId: string): Promise<ArtifactStore> {
    const root = store.projectWorkspace(runId);
    return root ? new ArtifactStore(await projectRunPath(root, runId, 'artifacts'), true) : artifacts;
  }

  async function writePlan(runId: string, dag: Dag): Promise<void> {
    const root = store.projectWorkspace(runId);
    if (root) await writeAtomic(await projectRunPath(root, runId, 'plan.json'), JSON.stringify(dag, null, 2) + '\n');
  }

  /**
   * 一条推进链路：能够被中止，且能被人等待完成。
   *
   * 之前这里只是一个 `Set<string>` 占位标记。要做「强制停止」就必须有
   * 中止的对象，而「停止后立刻继续」还必须能等到上一条链路真的让位——
   * 所以两样东西一起存。
   */
  interface AdvanceTask {
    controller: AbortController;
    done: Promise<void>;
  }

  // 同一个运行不允许两条推进链路并行，否则会重复派发同一批节点
  const advancing = new Map<string, AdvanceTask>();

  /**
   * 节点级「进行中」标记，键 `runId/nodeId`。
   *
   * 全进程只有这一份，整轮推进与单节点运行共用：一个节点同时只该有一个
   * Agent 进程，而两条路径看到的节点事实可能都还停在「没开始」。
   */
  const nodeInFlight = new Set<string>();

  /**
   * 编排依赖的唯一构造点。
   *
   * 整轮推进与单节点运行必须用同一组端口：同一个执行器、同一套会话派生、
   * 同一个工作区分派函数与产物存储。两边各写一份的话，单跑产出的 diff 会
   * 落到另一个地方，而「这条 diff 是哪一次执行写的」将成为无法回答的问题。
   *
   * 注意这里给的是 `workspaceFor`（按运行取）而不是某个实例：一条推进链路里
   * 可能混着不同运行的节点，任何「整轮共用一个工作区」的写法都会把 A 的产物
   * 写进 B 的仓库。
   */
  // Explicit, process-local delegation. Never alter stored grants or original role preferences.
  const delegated=(run:RunFacts)=>!!run.supervisor && process.env.ORCHESTRATOR_DELEGATE_RUN===run.id &&
    process.env.ORCHESTRATOR_DELEGATE_MODEL==='gpt-6-luna';
  function buildAdvanceDeps(signal?: AbortSignal): AdvanceDeps {
    return {
      getRun: (id) => store.recoveryIssue(id) ? undefined : store.snapshot.runs[id],
      emit: (event) => store.emit(event),
      readExpectedField,
      missingWorktreeDeliverables: async (run, node, cwd) => store.projectWorkspace(run.id) && node.deliverables?.length
        ? missingWorktreeDeliverables(cwd, node.deliverables) : undefined,
      saveTaskFiles: async (run, node, cwd, commit) => {
        const root = store.projectWorkspace(run.id);
        if (!root || !node.deliverables?.length) return undefined;
        return saveTaskDelivery({ root, runId: run.id, nodeId: node.id, nodeTitle: node.title, cwd, commit, deliverables: node.deliverables });
      },
      saveRecoveryFiles: async (run, node, cwd) => {
        const root = store.projectWorkspace(run.id);
        if (!root || !node.deliverables?.length) return undefined;
        return saveTaskDelivery({ root, runId: run.id, nodeId: node.id, nodeTitle: node.title, cwd, deliverables: node.deliverables, recovery: true });
      },
      exportDelivery: async (run, _node, result) => {
        const root = store.projectWorkspace(run.id);
        if (!root) return undefined;
        const commit = result.commit ?? (await execFileAsync('git', ['rev-parse', '--verify', `refs/orchestrator/integration/${run.id}/commit`], {
          cwd: root, windowsHide: true, timeout: 30_000,
        })).stdout.trim();
        const planned = new Map<string, NonNullable<NodeFacts['deliverables']>[number]>();
        for (const id of result.merged) {
          for (const item of run.nodes[id]?.deliverables ?? []) planned.set(item.path, item);
        }
        return saveIntegratedDelivery(root, run.id, commit, planned.values(),
          (error) => log.warn('普通文件已交付，ZIP 打包失败', { runId: run.id, error }), run.title, run.iteration?.generation ?? 1, run.applicationGate);
      },
      runner,
      // 按运行取：同一个运行里所有节点共用一个目标仓库，不同运行之间不共用
      workspaceFor,
      temporaryExecutor:(run,node)=>{
        if(!delegated(run)||node.agentId!=='opencode')return;
        const agent=findAgent('codex',catalog);
        return agent?.enabled && agent.availability!=='missing' ? {agent,model:'gpt-6-luna'} : undefined;
      },
      reviewOwnerConsent:runnerMode==='real',
      ...(runnerMode==='real' && {assessReview:async(run,review,verdict,callId,inputs,_issues,_evidence,cwd)=>
        reviewPm.assess({run,review:run.nodes[review.id]??review,verdict,callId,inputs,cwd,signal})}),
      resolveAgent: (agentId) => findAgent(agentId, catalog),
      now,
      concurrency: serviceConcurrency(),
      // 每次释放执行位后、再次派发前检查停止信号，已在执行的节点各自收尾。
      // 单节点运行不传——它是用户的一次显式请求，没有「批次」可中止，
      // 要停就走节点级的 /stop。
      signal,
      // 续跑派生：同一对 (runId, nodeId) 永远算出同一个会话 id，
      // 于是重启、重放、重跑都能接上同一轮 Agent 上下文
      deriveSessionId,
      strictNativeSessions:runnerMode === 'real',
      // 续跑降级（首次执行 / 回放无 hook）不写事件，但在日志里必须留痕
      log: (message, detail) => log.debug(message, detail),
      // 产物落盘与读取都走同一个 store，审查节点才能读到实现节点刚写的 diff
      saveArtifact: async (runId, nodeId, artifact) => {
        const storage = await artifactsFor(runId);
        const attempts = journalAttempts(store.eventsForRun(runId), nodeId);
        const current = attempts.at(-1);
        const previous = attempts.at(-2);
        if (previous?.commit && attempts.filter(a => a.commit === previous.commit).length === 1 &&
          !(await storage.loadAttempt(runId,nodeId,previous.number,previous.commit))) {
          const old = await storage.loadComparison(runId,nodeId,previous.commit);
          if (old?.comparison) await storage.save(runId,nodeId,{...old,bytes:Buffer.byteLength(old.diff),capturedAt:previous.finishedAt ?? previous.startedAt},previous.number);
        }
        return storage.save(runId,nodeId,artifact,current?.scope==='running'?current.number:undefined);
      },
      loadArtifact: async (runId, nodeId, commit) => {
        const storage = await artifactsFor(runId);
        return commit ? (await storage.loadComparison(runId, nodeId, commit))?.diff : storage.load(runId, nodeId);
      },
      memory,
      nodeInFlight,
      // 节点提示词要带上「人在开发过程中插的话」。内核不持有事件日志，所以从
      // 这里接出去；整轮推进与单跑共用同一个取值函数，否则同一个节点在两条
      // 路径上会读到不同的补充要求——那正是最难解释的一类不一致。
      eventsForRun: (id) => executionReviewEvents(store.eventsForRun(id),store.snapshot.runs[id]),
      waitBeforeDispatch: (id) => amendChains.get(id),
    };
  }

  /** 推进主循环本体。与 startAdvance 分开，是为了让登记与清理只写一次。 */
  async function advanceLoop(runId: string, signal: AbortSignal): Promise<void> {
    try {
      await advanceRun(runId, buildAdvanceDeps(signal));
    } catch (error) {
      // 推进失败不能吞掉：写成一条事实，让看板能看见
      await store
        .emit({
          type: 'run.paused',
          at: now(),
          runId,
        })
        .catch(() => {});
      if (store.snapshot.runs[runId]?.supervisor && !signal.aborted) {
        await replyToConversation(runId,'调度异常 · 已暂停推进并保留现场。请检查服务日志和工作区，再决定是否继续。')
          .catch(err => log.warn('调度异常回执写入失败',{err}));
      }
      // 事实只能表达「这一轮停了」，原因与堆栈属于运维信息，进日志
      app.log.error({ err: error, runId }, '推进失败，已把运行置为暂停');
    }
  }

  /**
   * 启动（或复用）这个 run 的推进链路。
   *
   * 复用而不是排队：已有链路在跑时再起一条，会让同一批节点被派发两次。
   * 复用返回的是既有的那条，调用方仍可 await 它完成。
   */
  function startAdvance(runId: string): AdvanceTask {
    const existing = advancing.get(runId);
    if (existing) {
      return existing;
    }

    const controller = new AbortController();
    let task: AdvanceTask;
    const done = advanceLoop(runId, controller.signal).finally(() => {
      // 只清理自己那一条：停止之后紧接着 resume，表里可能已经换了新链路，
      // 拿旧链路去 delete 会把新的那条从表里抹掉，造成同一 run 并发推进
      if (advancing.get(runId) === task) {
        advancing.delete(runId);
      }
    });
    task = { controller, done };
    advancing.set(runId, task);
    return task;
  }

  /** 推进到本轮结束。`/advance` 需要这个同步语义，其余调用点 fire-and-forget。 */
  async function advance(runId: string): Promise<void> {
    // 已有链路在推进：直接返回，不排队等它——与改造前一致。
    // 复用它等于把「这一轮」交给已经在跑的那一轮，重复派发才是真问题。
    if (scopeResumeBusy.has(runId) || store.snapshot.runs[runId]?.externalRework || store.recoveryIssue(runId) || advancing.has(runId)) {
      return;
    }
    await startAdvance(runId).done;
  }

  /* ---------------------------------------------------------------- *
   * 异步拆解：创建即返回，图随后由事件推出来
   * ---------------------------------------------------------------- */

  /**
   * 正在拆解的运行。
   *
   * 同一个 run 只允许一条拆解链：两条并行会各自调一次 Agent、各自发一次
   * 冻结事件，后到的那张图会盖掉先到的——同一个运行凭空换了一次图。
   * 与 `advancing` 同一套互斥思路，区别是这里不需要可等待的句柄：
   * 拆解是「发起即忘」，调用方拿不到、也不需要它的结果。
   */
  const planning = new Map<string, AdvanceTask>();

  /**
   * 同一运行上的改图改成排队执行。
   *
   * 两个并发的 `POST /messages` 各自基于同一份旧图快照算 diff，后落地的
   * `dag.amended` 按字段覆盖，先落地那条的改动就被**静默吃掉**了——用户看到
   * 自己说过的两句话都在，却只有一句生效。对话从窄面板变成常驻大窗口之后，
   * 多标签页同时开口的概率明显上升，这个窗口必须堵上。
   *
   * 选排队而不是拒绝：用户只是又补了一句，让他等前一句算完就能基于最新图继续，
   * 比回一个「稍后再试」有用得多。
   */
  const amendChains = new Map<string, Promise<void>>();
  const planControls = new Set<string>();
  const planRechecks = new Map<string, AbortController>();
  app.addHook('preClose', async () => {
    for (const controller of planRechecks.values()) controller.abort();
  });
  type ActiveRoleTurn = {
    id: string; runId: string; controller: AbortController; agentId: string;
    accepted?: Promise<void>; done?: Promise<void>; preview?: string;
  };
  const roleTurns = new Map<string, ActiveRoleTurn>();

  /**
   * 排到该运行的改图队尾，返回释放函数。
   *
   * 调用方拿到名额后必须**重新读快照**：前一个请求可能刚改过图，端着进端点时
   * 那份快照已经过期了。
   */
  async function acquireAmendSlot(runId: string): Promise<() => void> {
    const previous = amendChains.get(runId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mine = previous.then(() => gate);
    amendChains.set(runId, mine);
    await previous;

    return () => {
      release();
      // 队尾还是自己时才把键删掉；后面已经有人在排的话，交给最后那个人收尾
      if (amendChains.get(runId) === mine) {
        amendChains.delete(runId);
      }
    };
  }

  /**
   * 后台拆解任务图：先发 `plan.started`，等 Agent 给出图，再把图冻结进事实。
   *
   * 为什么是 fire-and-forget：`generateDag` 走的是真 CLI Agent，实测 20–40 秒。
   * 让 HTTP 请求挂在这里等，用户点完「开始拆解」看到的是一动不动，像没点上。
   * 请求只负责把「这次意图」变成事实，图由事件推进——这就是参考实现里
   * 「先返回 session 句柄，状态靠事件往前推」的语义：交接点是「这个运行已经
   * 存在」，而不是「这个运行已经准备好了」。
   *
   * 每个出口都必须落事件，否则运行会永远卡在没有图的中间态：
   * 成功落冻结事件（节点图随事件进入事实）并踢一轮推进，失败落 `plan.failed`。
   */
  async function runPlanning(runId: string, request: PlanRequest, signal: AbortSignal): Promise<void> {
    const requestedAgentId =
      request.requestedAgentId || process.env.PLANNER_AGENT_ID || undefined;

    /**
     * 这次拆解用的是谁。
     *
     * `generateDag` 内部按同一份目录、同一个 `pickPlannerAgent` 挑选，所以这里
     * 算出来的就是它将要用的那个。没有可用 Agent 时回落到调用方点名的 id，
     * 再回落到 `orchestrator`——「谁都没得用」同样是一条要被人看见的事实，
     * 留一个空字段就什么都说明不了。
     */
    const agentId =
      pickPlannerAgent(catalog, requestedAgentId)?.id ??
      requestedAgentId ??
      'orchestrator';

    try {
      const planningRun=store.snapshot.runs[runId]!;
      const supervised = Boolean(planningRun.supervisor);
      const pm = findAgent(agentId,catalog);
      if(supervised && planningRun.plannerAgentId !== agentId)throw new Error('本轮选定的 PM 当前不可用，不能改由其他接入代办。');
      const planningRunner=supervised?controlledPmRunner(planningRun,pm,planningRun.roleReasoning?.plan):runner;
      if(!planningRunner)throw new Error('所选 PM 接入不可用、未配置受控适配，或服务地址已变化。未替换模型，也未发送本轮信息。');
      const model=planningRun.roleModels?.plan ?? pm?.defaultModel;
      const native = runnerMode === 'real' && pm?.transport !== 'http-model';
      const records=store.eventsForRun(runId);
      const continuation=native ? nativePlannerLane(records,runId,'generate',agentId,model) : undefined;
      const savedAnswer = request.resumeReview && native ? recoverPublicPlan(planningRun,request.goal,agentId,model,records,catalog) : undefined;
      const existing = request.resumeReview
        ? await readPlanCheckpoint(store.snapshot.runs[runId]!, request.goal) ?? savedAnswer
        : undefined;
      signal.throwIfAborted();
      const generated = existing ?? await (async () => {
        await store.emit({ type: 'plan.started', at: now(), runId, agentId });
        const relay = createAgentEventRelay({ emit: (event) => store.emit(event), now }, { runId, agentId, ...(native && {plannerLane:'generate',sessionModel:model}) });
        const generated = await generateDag(
          request.goal,
          catalog,
          {
            runner: bindPlanningRelay(planningRunner, relay),
            restrictedTextReply: supervised,
            /**
             * 拆解也在同一个目标目录里进行。
             *
             * 看起来「只是生成一张图」不需要仓库，但 Planner 要读现有代码才能
             * 拆得准，它写下的中间产物也该落在这个运行自己的 worktree 里——
             * 用服务启动目录，等于让拆解去看另一个工程。
             */
            workspace: planningWorkspace(runId, workspaceAt(request.workspaceRoot, Boolean(store.projectWorkspace(runId)))),
            onEvents: relay.forward,
            async workspaceFiles() {
              if(supervised)return []; // Control-plane requests do not enumerate the user's repository.
              try {
                const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z'], {
                  cwd: request.workspaceRoot, windowsHide: true, timeout: 4000, maxBuffer: 512_000, signal,
                });
                return stdout.split('\0').filter((item) => item && item.length <= 220).slice(0, 100);
              } catch { return []; }
            },
            onRecoverOutput: async (reason) => {
              await relay.flush();
              await store.emit({ type: 'agent.output', at: now(), runId, agentId, kind: 'status', chunk: reason });
            },
            onRetry: async (attempt, reason) => {
              await relay.flush();
              await store.emit({ type: 'agent.output', at: now(), runId, agentId, kind: 'status',
                chunk: '第 ' + attempt + ' 次拆解未通过 · ' + reason.slice(0, 430) + '。正在重试。' });
            },
          },
          { agentId: requestedAgentId, runId, signal, model, continuation,
            meetingTeam: store.snapshot.runs[runId]?.meetingTeam,
            modelGrants: store.snapshot.runs[runId]?.modelGrants, replayAssignments: runnerMode === 'mock' && !options.runner,
            requireDeliverables: store.snapshot.runs[runId]?.requireDeliverables },
        ).finally(relay.flush);

        // 角色覆盖要在校验之前：校验看的是最终 agentId，不是 Planner 猜的那个
        signal.throwIfAborted();
        const grants = store.snapshot.runs[runId]?.modelGrants;
        const dag = grants ? generated.dag : applyRoleAgents(generated.dag, request.roles);

        // 冻结前的最后一道闸。覆盖可能把 agentId 换成目录里不存在的值，
        // 那样的图必须在这里被拦下——冻结之后再发现，只能靠画布上一个个
        // 节点报错，而不是一句「这张图不能用」。
        const validation = validateDag(dag, catalog, { modelGrants: grants, meetingTeam: store.snapshot.runs[runId]?.meetingTeam, requireDeliverables: store.snapshot.runs[runId]?.requireDeliverables });
        if (!validation.ok) {
          throw new DagGenerationError(
            '角色覆盖之后这张图不再合法',
            generated.attempts,
            validation.issues,
          );
        }
        return { ...generated, dag };
      })();
      const { dag } = generated;
      const run = store.snapshot.runs[runId]!;
      if (run.reviewPlan) {
        const root = store.projectWorkspace(runId)!;
        const checker = [findAgent(run.reviewAgentId ?? '', catalog),
          ...(run.modelGrants || supervised && run.reviewAgentId ? [] : supervised ? [pm] : [...catalog.filter(item => item.id !== agentId), pm])]
          .find((item) => item?.enabled && item.availability !== 'missing' && (!supervised || Boolean(controlledPmRunner(run,item))));
        const checkerRunner = checker && (supervised ? controlledPmRunner(run,checker,
          checker.id === run.reviewAgentId ? run.roleReasoning?.review : run.roleReasoning?.plan) : runner);
        let checkpointHash = existing ? run.planCheckpointHash : undefined;
        if (!checkpointHash) {
          const raw = JSON.stringify({ goalHash: planHash(request.goal), dag, agentId: generated.agentId, attempts: generated.attempts });
          await writeAtomic(await projectRunPath(root, runId, 'plan-checkpoint.json'), raw);
          checkpointHash = planHash(raw);
        }
        signal.throwIfAborted();
        await store.emit({ type: 'plan.checking', at: now(), runId, agentId: checker?.id ?? 'orchestrator', checkpointHash });
        const checkModel=checker && ((checker.id===run.reviewAgentId?run.roleModels?.review:checker.id===run.plannerAgentId?run.roleModels?.plan:undefined)??checker.defaultModel);
        const checkSession=checker&&runnerMode==='real'&&checker.transport!=='http-model'?nativePlannerLane(store.eventsForRun(runId),runId,'check',checker.id,checkModel):undefined;
        const checkerRelay = createAgentEventRelay({ emit: (event) => store.emit(event), now },
          { runId, agentId: checker?.id ?? 'orchestrator',...(checkSession&&{plannerLane:'check',sessionModel:checkModel}) });
        const verification = checker && checkerRunner
          ? await verifyPlan({ runId, meetingTeam: run.meetingTeam, goal: request.goal, dag, agent: checker, runner: bindPlanningRelay(checkerRunner, checkerRelay), signal,
              workspace: workspaceFor(run), onEvents: checkerRelay.forward,
              model: checkModel, continuation:checkSession,
            }).finally(checkerRelay.flush)
          : { status: 'unavailable' as const, agentId: 'orchestrator', summary: '没有可用的核对 Agent。', findings: [] };
        signal.throwIfAborted();
        const draft: PlanDraft = { revision: randomUUID(), dag, attempts: generated.attempts, verification };
        await publishPlanDraft(root, runId, draft, signal);
        return;
      }

      await freezePlan(runId, dag, generated.agentId, generated.attempts, signal);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      // 图不合格与 Agent 跑不起来要分开说：前者是内容问题（带 issues，
      // 用户改目标或换 Agent 就能救），后者是编排器自身的问题。
      const failure =
        error instanceof DagGenerationError
          ? {
              message: error.message,
              issues: error.issues.map((issue) => ({
                kind: issue.kind,
                message: issue.message,
              })),
            }
          : {
              message: error instanceof Error ? error.message : String(error),
            };

      app.log.warn(
        { err: error, runId, agentId },
        '拆解任务图失败，运行停在编排阶段',
      );

      // 结论进事实，堆栈进日志。写事实本身也可能失败（磁盘满），此时已经
      // 没有第二处可写，只能吞掉——异常再往上冒就是未处理的 rejection。
      await store
        .emit({ type: 'plan.failed', at: now(), runId, ...failure })
        .catch((emitError: unknown) => {
          app.log.error({ err: emitError, runId }, 'plan.failed 落盘失败');
        });
    }
  }

  async function freezePlan(runId: string, dag: Dag, agentId: string, attempts: number, signal?: AbortSignal, actor?: string) {
    await writePlan(runId, dag);
    signal?.throwIfAborted();
    await store.emit({ type: 'run.frozen', at: now(), runId, nodes: toNodeFacts(dag), ...(actor ? { actor } : {}) });
    await memory.remember(runId, '_planner', agentId, { ok: true, exitCode: 0, output: '' },
      `生成了 ${dag.nodes.length} 个节点，规划尝试 ${attempts} 次。任务图已通过校验。`,
    ).catch((error: unknown) => log.warn('无法写入规划 Agent 记忆', error));
    await memory.post(runId, {
      source: 'system', author: resolveAgent(agentId) ?? agentId,
      text: `PM 已生成 ${dag.nodes.length} 个任务，执行节点可在共享黑板交接决定和结果。`,
    }).catch((error: unknown) => log.warn('无法写入规划交接记录', error));
    if (!signal?.aborted) void advance(runId);
  }

  function currentPlanningGoal(run: RunFacts) {
    const input = recentConversation(run.id).filter((message) => message.role === 'user').map((message) => message.feedbackNodeId ? '关于草案节点「'+message.feedbackNodeId+'」：'+message.text : message.text);
    return input.length ? replanGoal(run.goal, input.join('\n')) : run.goal;
  }

  function planHash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /** Read only the validated graph bound to this attempt's journal event and current input. */
  async function readPlanCheckpoint(run: RunFacts, goal: string) {
    const root = store.projectWorkspace(run.id);
    if (!root || !run.reviewPlan || !run.planCheckpointHash) return undefined;
    try {
      const raw = await readOptional(await projectRunPath(root, run.id, 'plan-checkpoint.json'));
      if (!raw || planHash(raw) !== run.planCheckpointHash) return undefined;
      const saved = JSON.parse(raw) as { goalHash?: string; dag?: unknown; attempts?: number; agentId?: string };
      if (saved.goalHash !== planHash(goal) || typeof saved.agentId !== 'string' ||
          typeof saved.attempts !== 'number' || !Number.isSafeInteger(saved.attempts) || saved.attempts < 1) return undefined;
      const parsed = safeParseDag(saved.dag);
      if (!parsed.success || !validateDag(parsed.data, catalog, { modelGrants: run.modelGrants, meetingTeam: run.meetingTeam, requireDeliverables: run.requireDeliverables }).ok) return undefined;
      return { dag: parsed.data, agentId: saved.agentId, attempts: saved.attempts };
    } catch (error) {
      app.log.warn({ error, runId: run.id }, '无法读取任务图核对检查点');
      return undefined;
    }
  }

  async function writePlanDraft(root: string, runId: string, draft: PlanDraft): Promise<string> {
    const raw = JSON.stringify(draft, null, 2) + '\n';
    await writeAtomic(await projectRunPath(root, runId, 'plan-draft.' + draft.revision + '.json'), raw);
    return planHash(raw);
  }

  async function publishPlanDraft(root: string, runId: string, draft: PlanDraft, signal?: AbortSignal) {
    // Write a new revision first; a failed publication never overwrites the prior one.
    const contentHash = await writePlanDraft(root, runId, draft);
    signal?.throwIfAborted();
    await store.emit({ type: 'plan.drafted', at: now(), runId, revision: draft.revision, contentHash });
  }

  async function readPlanDraftFile(run: RunFacts, published: { revision: string; hash?: string } | undefined) {
    const root = store.projectWorkspace(run.id);
    if (!root || !published || !z.string().uuid().safeParse(published.revision).success) return undefined;
    let raw = await readOptional(await projectRunPath(root, run.id, 'plan-draft.' + published.revision + '.json'));
    // Legacy revisions can be in the old unversioned file; pinned revisions never fall back.
    if (raw === undefined && published.hash === undefined) raw = await readOptional(await projectRunPath(root, run.id, 'plan-draft.json'));
    if (!raw || (published.hash !== undefined && planHash(raw) !== published.hash)) return undefined;
    try {
      const draft = JSON.parse(raw) as PlanDraft | null;
      return draft?.revision === published.revision ? { raw, draft } : undefined;
    } catch {
      return undefined;
    }
  }

  function activePlanDraft(run: RunFacts) {
    return run.planDraft ? { revision: run.planDraft.revision, hash: run.planDraftHash } : undefined;
  }

  async function readPlanDraft(run: RunFacts): Promise<PlanDraft | undefined> {
    return (await readPlanDraftFile(run, activePlanDraft(run)))?.draft;
  }

  function planDraftView(run: RunFacts, draft: PlanDraft) {
    const verifier = draft.verification;
    const prior = store.eventsForRun(run.id).filter((event): event is Extract<OrchestratorEvent, { type: 'agent.usage' }> =>
      event.type === 'agent.usage' && event.record.agentId === verifier.agentId && event.record.title === '任务草案交叉核对').at(-1);
    const model = verifier.model ?? prior?.record.requestedModel;
    return { ...draft, ...(run.meetingTeam?.length && { meetingTeam: publicMeetingTeam(run.meetingTeam) }),
      ...(run.modelGrants && { modelGrants: run.modelGrants }), verification: { ...verifier, model }, preflight: preflightPlan(draft.dag, run),
      retrying: planRechecks.has(run.id), workspaceRoot: store.projectWorkspace(run.id) };
  }

  app.get<{ Params: { id: string } }>('/api/runs/:id/plan-review', async (request, reply) => {
    const run = store.snapshot.runs[request.params.id];
    const draft = run && await readPlanDraft(run);
    reply.header('Cache-Control', 'no-store');
    return draft && run ? planDraftView(run, draft) : reply.code(404).send({ message: '草案尚未就绪。' });
  });

  app.get<{ Params: { id: string; name: string } }>('/api/runs/:id/plan-files/:name', async (request, reply) => {
    const { id, name } = request.params;
    const run = store.snapshot.runs[id];
    const root = run && store.projectWorkspace(id);
    if (!root || !(name === 'spec.md' || name === 'plan.json' && run.frozenAt ||
        name === 'plan-draft.json' && (run.planDraft || run.frozenAt))) {
      return reply.code(404).send({ message: '规划文件尚未写入。' });
    }
    if (name === 'plan-draft.json') {
      const published = await readPlanDraftFile(run, run.frozenAt ? run.frozenPlanDraft : activePlanDraft(run));
      if (!published) return reply.code(404).send({ message: '未找到与记录一致的草案版本。' });
      return reply.type('application/json').header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff').header('Content-Disposition', attachment(name))
        .send(published.raw);
    }
    const path = await projectRunPath(root, id, name);
    if (!existsSync(path)) return reply.code(404).send({ message: '规划文件尚未写入。' });
    return reply.type(name.endsWith('.json') ? 'application/json' : 'text/markdown; charset=utf-8')
      .header('X-Content-Type-Options', 'nosniff').header('Content-Disposition', attachment(name))
      .send(createReadStream(path));
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/plan-review/retry', async (request, reply) => {
    const runId = request.params.id;
    const input = z.object({
      revision: z.string().uuid(),
      agentId: z.string().min(1).max(120),
      model: modelIdSchema.optional(),
      modelSlot: z.string().regex(/^R[1-8]$/).optional(),
    }).safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '核对选项无效。' });
    const run = store.snapshot.runs[runId];
    if (!run) return reply.code(404).send({ message: '未找到该运行。' });
    if (run.frozenAt || run.pausedAt || run.planDraft?.revision !== input.data.revision ||
        deletingRuns.has(runId) || planControls.has(runId) || planning.has(runId)) {
      return reply.code(409).send({ message: '草案正在更新、已确认或已暂停，请查看最新版本。' });
    }
    const retryGrant = run.modelGrants && findReviewGrant(run.modelGrants, input.data);
    if (run.modelGrants && !retryGrant) return reply.code(422).send({ message: '请选择本次许可中的审查模型。' });
    const checker = findAgent(input.data.agentId, catalog);
    const frozenCheckerModel = checker?.id === run.reviewAgentId ? run.roleModels?.review : run.roleModels?.plan;
    if (run.supervisor && !retryGrant && (input.data.agentId !== (run.reviewAgentId ?? run.plannerAgentId) ||
        input.data.model !== undefined && input.data.model !== frozenCheckerModel))
      return reply.code(422).send({message:'仅可使用本轮已选定的核对 Agent 和模型，不能在重试时更换。'});
    const checkRunner=run.supervisor?controlledPmRunner(run,checker,retryGrant ? retryGrant.reasoning :
      checker?.id === run.reviewAgentId ? run.roleReasoning?.review : run.roleReasoning?.plan):runner;
    if(!checkRunner)return reply.code(422).send({message:'仅可使用本轮已授权且服务未变化的接入核对草案。'});
    if (!checker?.enabled || checker.availability === 'missing' || input.data.model && !supportsModel(checker))
      return reply.code(422).send({ message: '所选核对 Agent 或模型不可用。' });

    const controller = new AbortController();
    planControls.add(runId);
    planRechecks.set(runId, controller);
    try {
      const draft = await readPlanDraft(run);
      const root = store.projectWorkspace(runId);
      if (!draft || !root || draft.verification.status !== 'unavailable') {
        return reply.code(409).send({ message: '没有待重试的核对，请查看最新草案。' });
      }
      const parsed = safeParseDag(draft.dag);
      if (!parsed.success || !validateDag(parsed.data, catalog, { modelGrants: run.modelGrants, meetingTeam: run.meetingTeam, requireDeliverables: run.requireDeliverables }).ok)
        return reply.code(422).send({ message: '原草案未通过结构验证，请先修正草案。' });
      controller.signal.throwIfAborted();
      const model = retryGrant?.model ?? input.data.model ?? (checker.id===run.reviewAgentId?run.roleModels?.review:checker.id===run.plannerAgentId?run.roleModels?.plan:undefined) ?? checker.defaultModel;
      const reviewModelSlot = retryGrant && run.modelGrants ? 'R' + (run.modelGrants.review.indexOf(retryGrant) + 1) : undefined;
      await store.emit({ type: 'plan.checking', at: now(), runId, agentId: checker.id });
      const checkSession=runnerMode==='real'&&checker.transport!=='http-model'?nativePlannerLane(store.eventsForRun(runId),runId,'check',checker.id,model):undefined;
      const relay = createAgentEventRelay({ emit: (event) => store.emit(event), now }, { runId, agentId: checker.id,...(checkSession&&{plannerLane:'check',sessionModel:model}) });
      const verification = await verifyPlan({ runId, meetingTeam: run.meetingTeam, goal: currentPlanningGoal(run), dag: parsed.data, agent: checker, reviewModelSlot, continuation:checkSession,
        runner: bindPlanningRelay(checkRunner, relay), signal: controller.signal, workspace: workspaceFor(run), onEvents: relay.forward, model,
      }).finally(relay.flush);
      controller.signal.throwIfAborted();
      const updated: PlanDraft = { ...draft, revision: randomUUID(), verification: { ...verification, model } };
      await publishPlanDraft(root, runId, updated, controller.signal);
      return { ...planDraftView(run, updated), retrying: false };
    } catch (error) {
      if (controller.signal.aborted) return reply.code(409).send({ message: '核对已停止，原草案仍保留。' });
      throw error;
    } finally {
      planRechecks.delete(runId);
      planControls.delete(runId);
    }
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/plan-review/edit', async (request, reply) => {
    const runId = request.params.id;
    const body = z.object({
      revision: z.string().uuid(),
      nodes: z.array(z.object({
        id: z.string().min(1),
        title: z.string().trim().min(1).optional(),
        description: z.string().optional(),
        dependsOn: z.array(z.string().min(1)).refine((ids) => new Set(ids).size === ids.length).optional(),
      })).min(1),
    }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '草案改动格式有误。' });
    const run = store.snapshot.runs[runId];
    if (!run) return reply.code(404).send({ message: '未找到该运行。' });
    if (run.frozenAt || run.planDraft?.revision !== body.data.revision || run.pausedAt ||
        deletingRuns.has(runId) || planControls.has(runId) || planning.has(runId)) {
      return reply.code(409).send({ message: '草案正在更新、已确认或已暂停，请查看最新版本。' });
    }
    planControls.add(runId);
    try {
      const draft = await readPlanDraft(run);
      const root = store.projectWorkspace(runId);
      if (!draft || !root) return reply.code(409).send({ message: '草案文件已更新，请刷新。' });
      const edits = new Map(body.data.nodes.map(({ id, ...changes }) => [id, changes]));
      const nodeIds = new Set(draft.dag.nodes.map((node) => node.id));
      if (edits.size !== body.data.nodes.length || [...edits.keys()].some((id) => !nodeIds.has(id))) {
        return reply.code(422).send({ message: '编辑的节点有重复或已经不存在。' });
      }
      const parsed = safeParseDag({ ...draft.dag, nodes: draft.dag.nodes.map((node) => ({ ...node, ...edits.get(node.id) })) });
      if (!parsed.success) return reply.code(422).send({ message: '草案内容无效，请重新拆解或恢复草案文件。' });
      const dag = parsed.data;
      const validation = validateDag(dag, catalog, { meetingTeam: run.meetingTeam, modelGrants: run.modelGrants, requireDeliverables: run.requireDeliverables });
      if (!validation.ok) return reply.code(422).send({ message: validation.issues.map((issue) => issue.message).join('；') });
      const updated: PlanDraft = {
        ...draft, dag, revision: randomUUID(),
        verification: { status: 'manual', agentId: 'orchestrator', findings: [],
          summary: '人工编辑后已重新校验结构和依赖。请确认修改后的任务和验收条件。' },
      };
      await publishPlanDraft(root, runId, updated);
      return planDraftView(run, updated);
    } finally {
      planControls.delete(runId);
    }
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/plan-review/approve', async (request, reply) => {
    const runId = request.params.id;
    const revision = z.object({ revision: z.string().uuid() }).safeParse(request.body);
    const run = store.snapshot.runs[runId];
    if (!run) return reply.code(404).send({ message: '未找到该运行。' });
    if (!revision.success || !run.planDraft || run.planDraft.revision !== revision.data.revision || run.pausedAt ||
        deletingRuns.has(runId) || planControls.has(runId) || planning.has(runId)) {
      return reply.code(409).send({ message: '草案正在更新或已暂停，请查看最新版本。' });
    }
    planControls.add(runId);
    try {
      const draft = await readPlanDraft(run);
      if (!draft) return reply.code(409).send({ message: '草案文件已更新，请刷新。' });
      const checked = safeParseDag(draft.dag);
      const blockers=checked.success?preflightPlan(checked.data,run).issues.filter(issue=>issue.severity==='block'):[];
      if(blockers.length)return reply.code(422).send({message:'请先修正草案体检中的阻断项：'+blockers[0]!.title,issues:blockers});
      if (checked.success && !acceptanceCaseOwners(checked.data.nodes,run.acceptanceCases??[]))
        return reply.code(422).send({message:'草案不能冻结：每个验收文件需要恰好一个声明交付它的实施节点。'});
      if (checked.success && run.artifactExpectation && !expectationApplies(checked.data.nodes,run.artifactExpectation)) {
        const e = run.artifactExpectation;
        return reply.code(422).send({ message: '无法冻结草案：请保留实施节点「' + e.nodeId + '」及其验收文件「' + e.path + '」。' });
      }
      if (!checked.success || !validateDag(checked.data, catalog, { modelGrants: run.modelGrants, meetingTeam: run.meetingTeam, requireInstalled: !!run.modelGrants, requireDeliverables: run.requireDeliverables }).ok) {
        return reply.code(422).send({ message: '草案或 Agent 配置已变化，请重新核对。' });
      }
      const actor = resolveActor(request.headers);
      const planner = pickPlannerAgent(catalog, run.plannerAgentId)?.id ?? 'orchestrator';
      await freezePlan(runId, checked.data, planner, draft.attempts, undefined, actor);
      return { ok: true };
    } finally {
      planControls.delete(runId);
    }
  });

  registerAttemptHistory(app, store, artifactsFor, id => findAgent(id,catalog), runnerMode !== 'real' && !options.runner);
  registerRunComparison(app, store, runIdSchema);
  registerMeetingTrace(app, store, meetings, runIdSchema);
  const nodeDialogues = registerNodeDialogueRoutes(app, {
    store, runner, getCatalog: () => catalog, scratchRoot, simulated: runnerMode !== 'real' && !options.runner,
    isDeleting: (id) => deletingRuns.has(id),
    getDetails: (id) => deriveRunDetailWithIds(store.snapshot.runs[id]!, runEvents(id), resolveAgent),
  });
  function roleDialogue(run: RunFacts, scope: RunRole, includeMessages = true) {
    const role = scope === 'product' ? 'plan' : scope === 'engineering' ? 'implement' : 'review';
    const configured = role === 'plan' ? run.plannerAgentId
      : role === 'implement' ? run.implementAgentId : run.reviewAgentId;
    const assigned = role === 'plan' ? pickPlannerAgent(catalog)?.id
      : Object.values(run.nodes).find((node) => node.type === role && node.agentId)?.agentId;
    const agent = findAgent(configured ?? assigned ?? '', catalog);
    const model = (agent?.id === configured || role === 'plan' ? run.roleModels?.[role] : undefined) ?? agent?.defaultModel;
    const history = includeMessages ? store.eventsForRun(run.id) : [];
    const messages = history.filter(
      (event): event is Extract<OrchestratorEvent, { type: 'role.message' }> => event.type === 'role.message' && event.scope === scope,
    );
    const key = run.id + ':' + scope;
    const active = roleTurns.get(key);
    const settled = new Set(messages.filter(m => m.role !== 'user').map(m => m.turnId));
    const completed = new Set(messages.filter(m => m.role === 'agent').map(m => m.turnId));
    const incomplete = new Map(messages.filter(m => m.role === 'user' && m.turnId &&
      !completed.has(m.turnId) && active?.id !== m.turnId).map(m => [m.turnId!, '']));
    if (incomplete.size) {
      for (const event of history) {
        if (event.type !== 'role.preview' || event.scope !== scope) continue;
        const prefix = incomplete.get(event.turnId);
        if (prefix !== undefined && event.offset === prefix.length && typeof event.text === 'string' &&
          prefix.length + event.text.length <= 12000) incomplete.set(event.turnId, prefix + event.text);
      }
    }
    return {
      agent, model, key, messages,
      view: {
        agent: agent && { id: agent.id, label: agent.label, model },
        available: !pmOnly(run) && Boolean(agent?.enabled && agent.availability !== 'missing'),
        pending: !!active,
        capabilities: sessionControls({ surface: 'role', agent, readOnly: pmOnly(run), pending: !!active, active,
          simulated: runnerMode !== 'real' && !options.runner }),
        preview: includeMessages && active?.preview && active.agentId === agent?.id && !settled.has(active.id)
          ? { turnId: active.id, text: active.preview } : undefined,
        messages: messages.map(({ id, at, role, author, text, model, turnId }) => ({
          id, at, role, author, text, model, turnId,
          interrupted: role === 'user' && !!turnId && !settled.has(turnId) && active?.id !== turnId ? true : undefined,
          savedPartial: role === 'user' && turnId ? incomplete.get(turnId) || undefined : undefined,
        })),
      },
    };
  }

  // Only expose address metadata here. A vendor name or historical call alone isn't a chat binding.
  app.get<{ Params: { id: string; agentId: string } }>('/api/runs/:id/members/:agentId/channels', async (request, reply) => {
    const {id, agentId} = request.params;
    const run = store.snapshot.runs[id];
    if (!run) return reply.code(404).send({ message: '没有找到这次运行。' });
    const agent = findAgent(agentId, catalog);
    const channels: Array<{ kind: 'node'|'role'; id: string; title: string; available: boolean }> = [];
    for (const nodeId of run.nodeOrder) {
      const n = run.nodes[nodeId];
      if (n?.agentId === agentId && (n.type === 'implement' || n.type === 'review')) channels.push({
        kind:'node', id:nodeId, title:n.title, available:!pmOnly(run) && Boolean(agent?.enabled && agent.availability !== 'missing'),
      });
    }
    for (const scope of roleScopeSchema.options) {
      const { agent: assigned, view } = roleDialogue(run, scope, false);
      if (assigned?.id === agentId) channels.push({kind:'role',id:scope,title:roleLabels[scope],available:view.available});
    }
    return { agentId, channels };
  });

  app.get<{ Params: { id: string; scope: string } }>('/api/runs/:id/roles/:scope/messages', async (request, reply) => {
    const run = store.snapshot.runs[request.params.id];
    const scope = roleScopeSchema.safeParse(request.params.scope);
    if (!run || !scope.success) return reply.code(404).send({ message: '未找到该运行或角色。' });
    return roleDialogue(run, scope.data, (request.query as {view?:string})?.view !== 'binding').view;
  });

  app.post<{ Params: { id: string; scope: string } }>('/api/runs/:id/roles/:scope/stop', async (request, reply) => {
    const { id } = request.params;
    const scope = roleScopeSchema.safeParse(request.params.scope);
    if (!store.snapshot.runs[id] || !scope.success) return reply.code(404).send({ message: '未找到该运行或角色。' });
    const turn = roleTurns.get(id + ':' + scope.data);
    const body = request.body as { expectedAgentId?: string; turnId?: string } | null;
    const expected = body?.expectedAgentId;
    if (body?.turnId && body.turnId !== turn?.id) return { ok: true, requested: false };
    if (turn && expected && (expected !== turn.agentId || expected !== roleDialogue(store.snapshot.runs[id]!, scope.data, false).agent?.id))
      return reply.code(409).send({ message: '当前没有该成员可停止的回复。' });
    const requested = !!turn && !turn.controller.signal.aborted;
    if (requested) {
      turn.controller.abort();
      store.bus.publish({ type: 'agent.activity', runId: id, at: now(), scope: scope.data, roleControl: true });
    }
    return { ok: true, requested };
  });
  app.post<{ Params: { id: string; scope: string } }>('/api/runs/:id/roles/:scope/messages', async (request, reply) => {
    const { id: runId } = request.params;
    const run = store.snapshot.runs[runId];
    const scope = roleScopeSchema.safeParse(request.params.scope);
    if (!run || !scope.success) return reply.code(404).send({ message: '未找到该运行或角色。' });
    if (pmOnly(run)) return reply.code(409).send(pmOnlyError);
    const body = roleMessageSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '消息或请求编号无效。' });
    const { requestId, expectedAgentId, text: question } = body.data;
    const actor = resolveActor(request.headers, body.data.actor);
    const { key, agent, model, messages, view } = roleDialogue(run, scope.data);
    const nodeId = 'role-' + scope.data + '-' + (requestId ?? randomUUID());
    if (requestId) {
      if (!expectedAgentId) return reply.code(400).send({ message: '发送前必须确认角色绑定。' });
      const pendingWrite = roleTurns.get(key);
      if (pendingWrite?.id === nodeId) await pendingWrite.accepted;
      const current = pendingWrite?.id === nodeId ? roleDialogue(run, scope.data).messages : messages;
      const accepted = current.find(m => m.role === 'user' && m.turnId === nodeId);
      if (accepted) {
        if (accepted.text !== question || accepted.agentId !== expectedAgentId || accepted.author !== actor)
          return reply.code(409).send({ message: '此请求编号已经用于另一条消息。' });
        return reply.code(202).send({ turnId: nodeId, accepted: true });
      }
    }
    if (body.data.expectedAgentId && body.data.expectedAgentId !== agent?.id) return reply.code(409).send({message:'成员绑定已改变，请重新打开对话。'});
    if (!agent || !view.available) return reply.code(409).send({ message: '该角色没有可用的 Agent。' });
    if (roleTurns.has(key) || deletingRuns.has(runId)) return reply.code(409).send({ message: '该角色正在回复，请稍后再发。' });
    const controller = new AbortController();
    const active: ActiveRoleTurn = { id: nodeId, runId, controller, agentId: agent.id };
    roleTurns.set(key, active);
    const relay = createAgentEventRelay({ emit: (event) => store.emit(event), now }, { runId, nodeId, agentId: agent.id });
    const emit = (role: 'user' | 'agent' | 'system', text: string) => store.emit({
      type: 'role.message', id: randomUUID(), at: now(), runId, scope: scope.data, role, text,
      turnId: nodeId, agentId: agent.id,
      author: role === 'user' ? actor : role === 'agent' ? agent.label : '系统',
      model: role === 'agent' ? model : undefined,
    });
    active.accepted = emit('user', question);
    try {
      await active.accepted;
    } catch (error) {
      roleTurns.delete(key);
      throw error;
    }

    const execute = async () => {
      let workspace: WorkspacePort | undefined;
      let prepared = false;
      let preview = '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      let checkpoint: Promise<void> | undefined;
      let closing = false;
      let previewWriteFailed = false;
      let lastCheckpointAt = -Infinity;
      const schedulePreview = () => {
        if (closing || previewWriteFailed || checkpoint || timer || controller.signal.aborted ||
          !preview.trim() || preview === active.preview) return;
        // Anchor batching to the last write, not the first new chunk. After
        // a quiet interval the next chunk can be shown immediately.
        const wait = 64 - (performance.now() - lastCheckpointAt);
        if (wait > 0) timer = setTimeout(() => { timer = undefined; schedulePreview(); }, Math.ceil(wait));
        else publishPreview();
      };
      const publishPreview = () => {
        if (closing || controller.signal.aborted) return;
        lastCheckpointAt = performance.now();
        const saved = preview;
        const offset = active.preview?.length ?? 0;
        // A fragment is visible only after its suffix has reached the run journal.
        checkpoint = store.emit({ type: 'role.preview', runId, at: now(), scope: scope.data,
          turnId: nodeId, offset, text: saved.slice(offset) })
          .then(() => {
            active.preview = saved;
            if (!closing && !controller.signal.aborted) broadcastRolePreview(runId, scope.data, nodeId, saved);
          }).catch((err: unknown) => {
            previewWriteFailed = true;
            app.log.warn({ err, runId, nodeId }, '角色回复预览无法保存，保留已保存的正文');
          }).finally(() => {
            checkpoint = undefined;
            schedulePreview();
          });
      };
      const settlePreview = async () => {
        closing = true;
        if (timer) clearTimeout(timer);
        await checkpoint;
      };
      try {
        const draft = await readPlanDraft(run);
        const tasks = (draft?.dag.nodes ?? run.nodeOrder.map((id) => run.nodes[id]!)).slice(0, 100)
          .map(({ id, title, type, dependsOn, description }) => ({ id, title, type, dependsOn, description: description.slice(0, 280) }));
        const root = store.projectWorkspace(runId);
        workspace = new TempDirWorkspace(root ? worktreeRootFor(root, true) : scratchRoot);
        const cwd = await workspace.prepare(runId, nodeId);
        prepared = true;
        controller.signal.throwIfAborted();
        const prompt = [
          'WORKFLOW_ROLE_DIALOGUE',
          `你是本项目的${roleLabels[scope.data]}。根据规格、任务和既有对话回答用户。用中文给出简短结论和可执行的建议，涉及流程改动时列出受影响的任务和依赖。只提供文字答复，不调用工具或修改文件；计划改动由用户提交给总控。`,
          JSON.stringify({
            goal: run.goal.slice(0, 24000), tasks,
            history: messages.filter((message) => message.role !== 'system').slice(-12)
              .map(({ role, text }) => ({ role, text: text.slice(0, 2400) })),
            question,
          }),
        ].join('\n');
        const replies = await runTextTurn(runner, agent, {
          runId, nodeId, cwd, model, prompt, signal: controller.signal,
          capturePublicAnswer: true,
          publicAnswersOnly: runnerMode === 'real' && !options.runner && agent.capabilities.streaming,
          onEvents: (events) => {
            for (const event of events) {
              // Only normalized public answer text. Never broadcast tool arguments, thinking or raw CLI output.
              if (event.kind === 'text' && event.text && (event.publicText || agent.transport === 'http-model') && agent.capabilities.streaming && preview.length < 12000) {
                preview = (preview + event.text).slice(0, 12000);
                schedulePreview();
              }
              if (event.kind === 'session' || event.kind === 'status') relay.forward([event]);
              if (event.kind === 'tool') relay.forward([{ kind: 'tool', toolName:
                /^[\p{L}\p{N}_./:-]{1,40}$/u.test(event.toolName ?? '') ? event.toolName : '工具' }]);
            }
          },
        });
        controller.signal.throwIfAborted();
        const text = replies.find((value) => value.trim())?.trim();
        if (!text) throw new Error('Agent 没有返回文字答复。');
        await settlePreview();
        controller.signal.throwIfAborted();
        await emit('agent', text.slice(0, 48000));
      } catch {
        await settlePreview();
        await emit('system', controller.signal.aborted ? '本次角色调用已停止。'
          : 'Agent 调用未完成，请检查客户端或接口配置后重试。');
      } finally {
        delete active.preview;
        try {
          await relay.flush();
        } finally {
          try {
            if (prepared) await workspace?.release(runId, nodeId);
          } finally {
            roleTurns.delete(key);
            store.bus.publish({ type: 'agent.activity', runId, at: now(), scope: scope.data, roleControl: true });
          }
        }
      }
    };
    const done = execute().catch((error: unknown) => app.log.error({ err: error, runId, nodeId }, '角色对话收尾未完成'));
    active.done = done;
    if (requestId) return reply.code(202).send({ turnId: nodeId, accepted: true });
    await done;
    return roleDialogue(run, scope.data, (request.query as {view?:string})?.view !== 'binding').view;
  });

  /** 发起一次拆解。已经在拆的直接复用：不排队，也不重复调 Agent。 */
  function startPlanning(runId: string, request: PlanRequest): void {
    if (planning.has(runId)) {
      return;
    }
    // 规划入口同样遵守暂停：暂停后不允许新启动拆解 Agent。
    if (store.snapshot.runs[runId]?.pausedAt !== undefined) {
      return;
    }
    const controller = new AbortController();
    let task: AdvanceTask;
    const done = runPlanning(runId, request, controller.signal)
      .catch((error: unknown) => {
        app.log.error({ err: error, runId }, '拆解链路异常退出');
      })
      .finally(() => {
        /**
         * 只清理自己那一条。
         *
         * 中断重来会先 abort 再登记新链；旧链的收尾早不来就晚不来，无条件
         * `delete(runId)` 会把刚登记的新链从表里抹掉——于是这个 run 又能被
         * 第三条请求并发发起一次拆解，两张图互相覆盖。与 `startAdvance` 同一
         * 套写法，理由也一样。
         */
        if (planning.get(runId) === task) {
          planning.delete(runId);
        }
      });
    task = { controller, done };
    planning.set(runId, task);
  }

  /**
   * 等一段被中止的拆解让位。
   *
   * 返回之后，表里那个 runId 要么已经空出来（正常收尾），要么被强制作废
   * （旧链不肯退出）——两种情况下 `startPlanning` 都能登记新链。
   */
  async function settleAbortedPlanning(runId: string, task: AdvanceTask): Promise<void> {
    await Promise.race([
      task.done.catch(() => {}),
      new Promise<void>((resolve) => {
        // unref：这个兜底计时器不该独自把进程钉住（测试退出时尤其明显）
        setTimeout(resolve, INTERRUPT_SETTLE_TIMEOUT_MS).unref();
      }),
    ]);
    if (planning.get(runId) === task) {
      app.log.warn(
        { runId },
        '被打断的拆解没有在时限内退出，强制作废并开始新的拆解',
      );
      planning.delete(runId);
    }
  }

  /**
   * `stop` 等已中止链路结算的上限。
   *
   * 有一个必须等的理由：abort 只拦「还要不要派发下一批」，已经在跑的
   * `executeNode` 还会走到结算，并在那里落 `node.interrupted`。这些事件决定了
   * 「点继续」时节点能不能被重新调度，所以 stop 的响应不该抢在它们前面——
   * 否则调用方紧接着 GET 会看到「已停止的运行里有个节点还在跑」。
   *
   * 上限存在的理由同样明确：一个不肯退出的 Agent 不能把「停止」本身卡住。
   * 到点就返回，剩余事件随后照常落盘，状态最终一致。
   */
  const STOP_SETTLE_TIMEOUT_MS = 2_000;

  /* ---------------------------------------------------------------- *
   * Agent 目录
   * ---------------------------------------------------------------- */

  // Scope is a management projection, not a second runtime registry. Legacy
  // clients and role pickers still receive the complete catalog without it.
  const agentQuery = z.object({ scope: z.enum(['local', 'api']).optional() });
  function catalogFor(scope?: 'local' | 'api') {
    return scope === undefined ? catalog
      : catalog.filter(agent => (agent.transport === 'http-model') === (scope === 'api'));
  }
  app.get('/api/agents', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const query = agentQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: '未知的 Agent 目录。' });
    return catalogFor(query.data.scope);
  });
  let agentSettingsWrites: Promise<unknown> = Promise.resolve();
  function saveAgentSettings(update: (previous: AgentSettings) => AgentSettings) {
    const write = agentSettingsWrites.catch(() => {}).then(async () => {
      const next = update(agentSettings);
      await writeAtomic(await agentSettingsFile(), JSON.stringify(next) + '\n');
      agentSettings = next;
      refreshCatalog();
    });
    agentSettingsWrites = write;
    return write;
  }
  app.post<{ Params: { id: string } }>('/api/agents/:id/enabled', async (request, reply) => {
    const { id } = request.params;
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: 'Agent 启用设置无效。' });
    const query = agentQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: '未知的 Agent 目录。' });
    if (!findAgent(id, catalogFor(query.data.scope))) return reply.code(404).send({ message: '未找到 Agent。' });
    await saveAgentSettings((previous) => ({
      ...previous, enabled: { ...previous.enabled, [id]: parsed.data.enabled },
    }));
    return catalogFor(query.data.scope);
  });
  const localQuery = z.object({ scope: z.literal('local').optional() });
  const checkingAgents = new Set<string>();
  app.post<{ Params: { id: string } }>('/api/agents/:id/check', async (request, reply) => {
    const { id } = request.params;
    const query = localQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: '仅支持测试本机客户端。' });
    const agent = findAgent(id, catalogFor('local'));
    if (!agent || agent.availability === 'missing') {
      return reply.code(422).send({ message: '请先安装并探测这个客户端。' });
    }
    if (runnerMode === 'mock') return reply.code(409).send({ message: '请在真实模式下测试调用。' });
    if (checkingAgents.has(id)) return reply.code(409).send({ message: '这个客户端正在测试。' });
    checkingAgents.add(id);
    const runId = 'cli-check-' + randomUUID();
    const nodeId = 'reply';
    const scratch = new TempDirWorkspace(dirname(resolve(options.logPath)));
    const marker = 'WORKFLOW_OK';
    let failure = '';
    try {
      try {
        const cwd = await scratch.prepare(runId, nodeId);
        const [answer] = await runTextTurn(baseRunner, agent, {
          runId, nodeId, cwd, timeoutMs: 45000, model: agent.defaultModel,
          prompt: 'Reply with WORKFLOW_OK and nothing else. Do not use tools.',
        });
        // Only the settled final answer counts. A transient streaming prefix is not a receipt.
        if (answer?.trim().replace(/^[`"']|[`"']$/g, '') !== marker) failure = '已启动客户端，但没有收到预期的模型回复。';
      } catch (error) {
        failure = error instanceof Error ? error.message.slice(0, 350) : '客户端调用失败。';
      } finally {
        await scratch.removeRun(runId);
      }
      await saveAgentSettings((previous) => {
        const verified = { ...previous.verified };
        if (failure) delete verified[id];
        else verified[id] = { at: now(), version: agent.version ?? null };
        return { ...previous, verified };
      });
      if (failure) return reply.code(422).send({ message: failure });
      return catalogFor(query.data.scope);
    } finally {
      checkingAgents.delete(id);
    }
  });

  const preferenceRole = z.enum(['design', 'plan', 'implement', 'review']);
  const preferenceChange = z.object({
    role: preferenceRole,
    agentId: z.string().trim().min(1).max(128),
    model: z.union([modelIdSchema, z.literal('')]).optional(),
  });
  type Preferences = Partial<Record<z.infer<typeof preferenceRole>, { agentId: string; models: Record<string, string> }>>;
  let preferenceWrites: Promise<unknown> = Promise.resolve();
  const preferenceFile = () => ownedPath(dirname(resolve(options.logPath)), 'new-run-agents.json');
  async function readPreferences(): Promise<Preferences> {
    const raw = await readOptional(await preferenceFile());
    return raw ? JSON.parse(raw) as Preferences : {};
  }
  app.get('/api/new-run/agents', async () => readPreferences());
  app.post('/api/new-run/agents', async (request, reply) => {
    const parsed = preferenceChange.safeParse(request.body);
    if (!parsed.success || !findAgent(parsed.data.agentId, catalog)) {
      return reply.code(400).send({ message: '执行 Agent 设置无效。' });
    }
    const { role, agentId, model } = parsed.data;
    const write = preferenceWrites.catch(() => {}).then(async () => {
      const all = await readPreferences();
      const models = { ...all[role]?.models };
      if (model === '') delete models[agentId];
      else if (model !== undefined) models[agentId] = model;
      all[role] = { agentId, models };
      await writeAtomic(await preferenceFile(), JSON.stringify(all) + '\n');
      return all;
    });
    preferenceWrites = write;
    return write;
  });

  // Bounded projection only: no journal scans, model calls, raw messages or provider payloads.
  app.get('/api/agents/recent-failures', async (_request,reply) => {
    reply.header('Cache-Control','no-store');
    return { failures: runnerMode === 'real' ? activity.recentFailures(id => Boolean(store.recoveryIssue(id))) : [] };
  });

  app.get<{ Querystring: { runId?: string; summary?: string; active?: string; usageRows?: string } }>('/api/agents/activity', async (request) => {
    const pool = baseRunner.snapshot(request.query.runId);
    const queued = new Set(pool.waiting.map(t=>JSON.stringify([t.runId,t.nodeId,t.agentId])));
    const { runId, active, summary } = request.query;
    const events = runId && active !== 'true' && summary !== 'true' ? store.eventsForRun(runId) : undefined;
    const usage = events ? deriveTokenUsage(events) : undefined;
    const run = events && runId && Object.hasOwn(store.snapshot.runs, runId) ? store.snapshot.runs[runId] : undefined;
    const entries = run && events && usage ? activity.entriesForRun(run, events, usage.rows) : activity.entries;
    const intervals = [...entries, ...interviews.activity, ...meetings.activity]
      .filter(entry => {
        if (entry.status !== 'running' || !queued.size || (entry.role !== 'meeting' && entry.role !== 'spec')) return true;
        const key = entry.role === 'meeting' ? entry.id : entry.id.slice(entry.runId.length+1);
        return !queued.has(JSON.stringify([entry.runId,key,entry.agentId]));
      })
      .filter((entry) => entry.agentId !== 'orchestrator' && (!request.query.runId || entry.runId === request.query.runId)
        && (request.query.active !== 'true' || entry.status === 'running'))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return {
      mode: runnerMode,
      ...(usage ? {tokenUsage:{...usage,rows:request.query.usageRows==='none' ? [] : usage.rows.map(row => ({...row,agentLabel:findAgent(row.agentId,catalog)?.label}))}} : {}),
      pool,
      active: intervals.filter((entry) => entry.status === 'running').length,
      intervals: request.query.summary === 'true' ? [] : intervals.map((entry) => {
        const profile = findAgent(entry.agentId, catalog);
        return { ...entry, model: entry.model ?? profile?.defaultModel,
          agentLabel: profile?.label ?? entry.agentId, agentLogo: profile?.logo };
      }),
    };
  });

  const usageQuery = z.object({
    agentId:z.string().min(1).max(160).optional(), nodeId:z.string().min(1).max(160).optional(),
    status:z.enum(['pending','completed','failed','interrupted']).optional(),
    after:z.string().min(1).max(256).optional(), limit:z.coerce.number().int().min(1).max(100).default(50),
  }).strict();
  app.get<{ Params:{id:string} }>('/api/runs/:id/token-usage', async (request,reply)=>{
    const {id}=request.params;
    if(!Object.hasOwn(store.snapshot.runs,id))return reply.code(404).send({message:'没有找到这次运行。'});
    const query=usageQuery.safeParse(request.query);
    if(!query.success)return reply.code(400).send({message:'用量筛选参数无效。'});
    reply.header('Cache-Control','no-store');
    const result=queryTokenUsage(store.eventsForRun(id),query.data);
    if(!result)return reply.code(409).send({message:'记录已变化，请返回第一页。'});
    const label=(id:string)=>findAgent(id,catalog)?.label ?? id;
    return {...result, agents:result.agents.map(id=>({id,label:label(id)})),
      rows:result.rows.map(row=>({...row,agentLabel:label(row.agentId)}))};
  });

  // Read-only call evidence, independent of the live timeline's reset cutoff and retention.
  app.get<{ Params: { id: string; nodeId: string; callId: string } }>(
    '/api/runs/:id/nodes/:nodeId/calls/:callId', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { id, nodeId, callId } = request.params;
      const run = Object.hasOwn(store.snapshot.runs, id) ? store.snapshot.runs[id] : undefined;
      const missing = () => reply.code(404).send({ error: 'call_not_found' });
      if (!run || !Object.hasOwn(run.nodes, nodeId)) return missing();
      const events = store.eventsForRun(id);
      let owner: string | undefined;
      let bound = false;
      for (const e of events) {
        if (e.runId !== id || e.type !== 'agent.usage' || e.record.id !== callId) continue;
        if (e.record.nodeId !== nodeId || !e.record.agentId || (owner && owner !== e.record.agentId)) return missing();
        owner = e.record.agentId;
        bound ||= e.record.outputBinding === 'admission-v1';
      }
      if (!owner) return missing();
      const scope = { runId: id, nodeId, callId, agentId: owner };
      if (!bound) return { ...scope, binding: 'unassigned', events: [], truncated: false };
      const selected: OrchestratorEvent[] = [];
      let remaining = 128_000;
      let truncated = false;
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i]!;
        if (e.type !== 'agent.output' || e.runId !== id || e.nodeId !== nodeId ||
            e.callId !== callId || e.agentId !== owner) continue;
        if (e.kind !== 'text' && e.kind !== 'summary' && e.kind !== 'result' && e.kind !== 'tool' &&
            e.kind !== 'error' && !(e.kind === 'status' && e.processPhase)) continue;
        // Model-authored public text is preserved. Never forward raw tool arguments or diagnostics.
        const visible = publicRun.project(e);
        if (visible?.type !== 'agent.output') continue;
        const chunk = e.kind === 'tool' ? visible.chunk : e.kind === 'error' ? '调用错误' :
          e.kind === 'status' ? '进程状态更新' : e.chunk;
        if (!chunk.trim()) continue;
        // Do not split JSON before the legacy public-output classifier can inspect it.
        if (selected.length >= 200 || chunk.length > remaining) { truncated = true; break; }
        remaining -= chunk.length;
        selected.push({ type: 'agent.output', runId: id, nodeId, agentId: owner, callId, at: e.at,
          kind: e.kind, chunk, ...(visible.kind === 'tool' ? {
            toolName: visible.toolName, toolPhase: visible.toolPhase, toolEvidence: visible.toolEvidence,
          } : {}) });
      }
      const output = deriveEvents(run, selected.reverse(), resolveAgent)
        .filter(row => row.kind && row.kind !== 'thinking' && row.kind !== 'session')
        .map(({ id, at, type, message, kind, toolName, toolPhase, toolEvidence }) =>
          ({ id, at, type, message, kind, toolName, toolPhase, toolEvidence, nodeId, callId }));
      return { ...scope, binding: 'admission-v1', events: output, truncated };
    },
  );

  const specRoot = z.string().trim().min(1).refine(isAbsolute);
  const startSpec = z.object({
    workspaceRoot: specRoot,
    idea: z.string().trim().min(1).max(16_000),
    agentId: z.string().min(1).optional(),
    model: modelIdSchema.optional(),
    reasoning: reasoningIdSchema.optional(),
  });
  const specAnswer = z.object({
    workspaceRoot: specRoot,
    revision: z.number().int().nonnegative(),
    answer: z.string().trim().min(1).max(12_000).optional(),
  });

  app.post('/api/specs', async (request, reply) => {
    const body = startSpec.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '请输入产品想法并选择目标目录。' });
    const agent = pickPlannerAgent(catalog, body.data.agentId || process.env.PLANNER_AGENT_ID || undefined);
    if (!agent?.enabled || agent.availability === 'missing') {
      return reply.code(422).send({ message: '请选择一个已安装且启用的设计 Agent。' });
    }
    const checked = await checkWorkspaceRoot(body.data.workspaceRoot);
    if (!checked.ok) return reply.code(400).send({ message: checked.message });
    await ownedPath(checked.root, PROJECT_DATA, 'worktrees');
    if (body.data.model && !supportsModel(agent)) {
      return reply.code(422).send({ message: '该设计 Agent 使用客户端默认模型。' });
    }
    return reply.code(201).send(await interviews.start(checked.root, body.data.idea, agent.id, body.data.model ?? agent.defaultModel, body.data.reasoning));
  });

  app.get<{ Querystring: { includeLinked?: string } }>('/api/specs', async (request) => {
    const all = interviews.list();
    return request.query.includeLinked === 'true'
      ? all.map((entry) => ({ ...entry, linked: Boolean(store.snapshot.runs[entry.id]) }))
      : all.filter(({ id }) => !store.snapshot.runs[id]);
  });
  async function cleanRunSessions(runId: string, refs: NativeSession[]) {
    if (runnerMode === 'mock') return { deleted: 0, archived: 0, unmanaged: 0 };
    const otherSessions = new Set(store.history.flatMap((event) =>
      event.type === 'agent.session' && event.runId !== runId ? [event.sessionId] : []));
    return cleanNativeSessions(refs.filter((entry) => !otherSessions.has(entry.sessionId)), (id) => findAgent(id, catalog));
  }
  app.delete<{ Params: { id: string } }>('/api/specs/:id', async (request, reply) => {
    const { id } = request.params;
    if (!runIdSchema.safeParse(id).success || !interviews.rootOf(id)) {
      return reply.code(404).send({ message: '未找到这次规格访谈。' });
    }
    if (handingOff.has(id) || deletingRuns.has(id)) return reply.code(409).send({ message: '访谈正在交接或删除，请稍后重试。' });
    handingOff.add(id);
    try {
      const cleanup = await interviews.remove(id, () => cleanRunSessions(id, interviews.sessionsOf(id)));
      return cleanup ? { ok: true, cleanup } : reply.code(404).send({ message: '未找到这次规格访谈。' });
    } catch (error) {
      log.warn('删除访谈未完成', { id, error });
      return reply.code(409).send({ message: (error as Error).message || '无法删除访谈，请稍后重试。' });
    } finally {
      handingOff.delete(id);
    }
  });
  app.get<{ Params: { id: string }; Querystring: { workspaceRoot?: string } }>('/api/specs/:id', async (request, reply) => {
    const id = runIdSchema.safeParse(request.params.id);
    if (!id.success) return reply.code(400).send({ message: '访谈编号无效。' });
    const root = specRoot.safeParse(interviews.rootOf(id.data) ?? request.query.workspaceRoot);
    if (!root.success) return reply.code(404).send({ message: '找不到访谈目录。' });
    const session = await interviews.recover(resolve(root.data), id.data);
    return session ? interviewView(session) : reply.code(404).send({ message: '未找到这次规格访谈。' });
  });

  app.post<{ Params: { id: string } }>('/api/specs/:id/answer', async (request, reply) => {
    const body = specAnswer.safeParse(request.body);
    const id = runIdSchema.safeParse(request.params.id);
    if (!body.success || !id.success) return reply.code(400).send({ message: '访谈回答或编号无效。' });
    if (handingOff.has(id.data) || Object.hasOwn(store.snapshot.runs, id.data)) {
      return reply.code(409).send({ message: '该访谈正在交接或已经交给 PM。' });
    }
    handingOff.add(id.data);
    try {
      const session = await interviews.answer(resolve(body.data.workspaceRoot), id.data, body.data.revision, body.data.answer);
      return session ? interviewView(session) : reply.code(404).send({ message: '未找到这次规格访谈。' });
    } catch (error) {
      if (error instanceof InterviewConflict) return reply.code(409).send({ message: error.message });
      throw error;
    } finally {
      handingOff.delete(id.data);
    }
  });

  app.post<{ Params: { id: string } }>('/api/specs/:id/adopt-meeting', async (request, reply) => {
    const { id } = request.params;
    const input = z.object({ meetingId: runIdSchema, revision: z.number().int().nonnegative() }).safeParse(request.body);
    const root = interviews.rootOf(id);
    if (!root || !input.success) return reply.code(400).send({ message: '访谈或会议编号无效。' });
    if (handingOff.has(id) || store.snapshot.runs[id]) {
      return reply.code(409).send({ message: '该规格已交给 PM。' });
    }
    handingOff.add(id);
    try {
      const room = meetings.get(input.data.meetingId);
      if (room.needsAdjudication) return reply.code(409).send({ message: '请提交待处理的人工裁决，再采纳会议方案。' });
      if (room.workspaceRoot !== root || room.sourceSpecId !== id || !room.canHandoff || !room.report) {
        return reply.code(422).send({ message: '请选择当前访谈关联的、已汇总的会议方案。' });
      }
      const session = await interviews.adopt(root, id, input.data.revision, { id: room.id, title: room.title,
        report: room.report, at: room.updatedAt, review: room.focused, roles: snapshotRoles(room.roles) });
      return session ? interviewView(session) : reply.code(404).send({ message: '访谈已移走。' });
    } catch (error) {
      if (error instanceof InterviewConflict) return reply.code(409).send({ message: error.message });
      if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
      throw error;
    } finally {
      handingOff.delete(id);
    }
  });

  app.post('/api/workspace/readiness', async (request, reply) => {
    const input = z.object({ workspaceRoot: z.string().trim().min(1).max(4096) }).safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_workspace_path' });
    return inspectWorkspaceReadiness(input.data.workspaceRoot);
  });

  /** 当前执行配置。前端拿它告诉用户「这轮是真的调 Agent 还是回放」 */
  app.get('/api/runtime', async () => ({
    runner: runnerMode,
    workspace: workspaceMode,
    concurrency: serviceConcurrency(),
    plannerAgentId: process.env.PLANNER_AGENT_ID ?? null,
    /**
     * 服务级默认目标目录，没有配置就是 null。
     *
     * 刻意不再兜底成进程的工作目录：目标目录必须由用户显式选择。前端拿到
     * null 就不预填，让「选目录」这件事无法被跳过。
     */
    defaultWorkspaceRoot,
    /**
     * 前端据此决定要不要显示「浏览…」按钮。
     */
    canPickDirectory: process.platform === 'win32' || process.platform === 'darwin',
  }));

  app.post('/api/agents/probe', async (request, reply) => {
    const query = localQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ message: '仅支持探测本机客户端。' });
    // 始终基于基线重新探测：拿上一次探测结果当输入会把 ready 磨成 installed
    builtinCatalog = await loadCatalog();
    refreshCatalog();
    return catalogFor(query.data.scope);
  });

  /* ---------------------------------------------------------------- *
   * 运行读取
   * ---------------------------------------------------------------- */

  function recoveryView<T extends { status: string }>(id: string, view: T) {
    const recoveryIssue = store.recoveryIssue(id);
    return recoveryIssue ? { ...view, status: 'paused' as const, recoveryIssue } : view;
  }

  app.get('/api/unavailable-runs', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return store.unavailableRunIds();
  });
  app.get<{ Params: { id: string } }>('/api/unavailable-runs/:id/check', async (request, reply) => {
    const { id } = request.params;
    if (!store.isUnavailable(id)) return reply.code(404).send({ message: '没有对应的未载入记录。' });
    reply.header('Cache-Control', 'no-store');
    return { readable: await store.checkUnavailable(id) };
  });

  app.get('/api/deliveries', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const historical=new Map<string,RunFacts>();
    for(const run of Object.values(store.snapshot.runs)){if(!await conditionalTrialLocked(store.projectWorkspace(run.id),run.id))continue;const verified=await verifiedConditionalPreview(store,run.id);if(verified?.sourceRun)historical.set(run.id,verified.sourceRun);}
    return deliveryLibrary(store,runnerMode==='real'?'real':'mock',historical);
  });

  app.get('/api/runs', async () => {
    const views=await Promise.all(Object.values(store.snapshot.runs).map(async run=>{
      const actual=recoveryView(run.id,{...deriveRunView(run),...projectLineage(run,store.snapshot.runs)});
      const condition=await readConditional(run);return condition?.view.branch?conditionalSummary(actual,condition):actual;
    }));return views.sort((left,right)=>right.updatedAt.localeCompare(left.updatedAt));
  });

  const cleanupTokenSalt = randomUUID();
  function runSessionCleanupPlan(runId: string, localWorkspace: boolean) {
    const associated = new Map<string, NativeSession>();
    const ambiguous = new Set<string>();
    const keyOf = (id: string) => id.toLowerCase();
    for (const event of store.eventsForRun(runId)) {
      if (event.type !== 'agent.session') continue;
      const key = keyOf(event.sessionId);
      const previous = associated.get(key);
      if (previous && previous.agentId !== event.agentId) ambiguous.add(key);
      else associated.set(key, { agentId: event.agentId, sessionId: event.sessionId });
    }
    const external = new Set([...interviews.nativeSessionIds(), ...meetings.nativeSessionIds(),
      ...store.history.flatMap((event) => event.type === 'agent.session' && event.runId !== runId ? [event.sessionId] : [])].map(keyOf));
    const related = new Set([...associated.keys(), ...interviews.sessionsOf(runId).map(({ sessionId }) => keyOf(sessionId))]);
    const eligible = runnerMode === 'real' && localWorkspace && store.wasCreatedHere(runId)
      ? [...associated.entries()].filter(([key, ref]) => !external.has(key) && !ambiguous.has(key) &&
        supportsSessionCleanup(ref, findAgent(ref.agentId, catalog))).map(([,ref]) => ref)
      : [];
    const token = eligible.length ? planHash(JSON.stringify([cleanupTokenSalt, runId, eligible
      .map(({ agentId, sessionId }) => agentId + ':' + sessionId).sort()])) : undefined;
    return { eligible, token, retained: related.size - eligible.length, total: related.size };
  }

  async function canCheckNativeCleanup(runId: string, root: string | undefined): Promise<boolean> {
    return Boolean(root && workspaceMode === 'git' && store.wasCreatedHere(runId) &&
      await realpath(root).catch(() => undefined) === root && await isGitWorkTree(root));
  }

  app.get<{ Params: { id: string } }>('/api/runs/:id/delete-preview', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    if (!runIdSchema.safeParse(id).success || !Object.hasOwn(store.snapshot.runs, id)) {
      return reply.code(404).send({ message: '未找到这条运行。' });
    }
    const localWorkspace = await canCheckNativeCleanup(id, store.projectWorkspace(id));
    const { eligible, token, retained } = runSessionCleanupPlan(id, localWorkspace);
    return { eligible: eligible.length, retained, token };
  });

  app.delete<{ Params: { id: string }; Querystring: { sessionCleanup?: string } }>('/api/runs/:id', async (request, reply) => {
    const runId = request.params.id;
    if (store.recoveryIssue(runId)) return reply.code(409).send(recoveryConflict);
    const run = store.snapshot.runs[runId];
    if (!Object.hasOwn(store.snapshot.runs, runId) || !run || !runIdSchema.safeParse(runId).success) {
      return reply.code(404).send({ error: 'run_not_found', message: '未找到这条运行。' });
    }
    const busy = () => retiringRuns.has(runId) || isRuntimeActive(runId) || isDeliveryActionActive(runId) || nodeDialogues.pendingForRun(runId) || mutationCounts.has(runId) || handingOff.has(runId) ||
      advancing.has(runId) || planning.has(runId) || amendChains.has(runId) || planControls.has(runId) ||
      [...roleTurns.values()].some((turn) => turn.runId === runId) ||
      run.nodeOrder.some((id) => nodeInFlight.has(nodeInFlightKey(runId, id))) ||
      baseRunner.snapshot(runId).waiting.length > 0 ||
      activity.entries.some((entry) => entry.runId === runId && entry.status === 'running');
    if (deletingRuns.has(runId)) return reply.code(409).send({ error: 'run_busy', message: '正在删除这个运行。' });
    deletingRuns.add(runId);reviewPm.cancel(runId);
    try {
      if (deriveRunStatus(run) === 'paused') {
        const deadline = Date.now() + STOP_SETTLE_TIMEOUT_MS;
        while (busy() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (busy()) return reply.code(409).send({ error: 'run_busy', message: '运行仍有任务正在执行或收尾。请停止后稍候重试。' });
      // Also protect workers inherited across a server restart, without killing any.
      const records = await options.registry?.list();
      if (records?.some((record) => record.runId === runId && (() => {
        try { process.kill(record.pid, 0); return true; }
        catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
      })())) return reply.code(409).send({ error: 'run_busy', message: '仍检测到此运行的 Agent 进程，请先停止再删除。' });
      const managed = store.projectWorkspace(runId);
      const root = managed ?? (run.workspaceRoot || undefined);
      let hasWorkspace = false;
      let outputPath: string | undefined;
      if (root && existsSync(root)) {
        if (managed && await realpath(root) !== root) throw new Error('目标目录的真实位置已变化');
        const worktreeRoot = worktreeRootFor(root, Boolean(managed));
        if (!worktreeRootOverride) {
          if (managed) await ownedPath(root, PROJECT_DATA, 'worktrees');
          else if (workspaceMode === 'git') await ownedPath(root, '.worktrees');
        }
        const workspacePath = await ownedPath(worktreeRoot, runId);
        hasWorkspace = true;
        // Imported project archives can contain the run and its outputs, but no Git repo.
        // Never fall back when Git metadata or a worktree still exists and needs safe cleanup.
        if (managed && workspaceMode === 'git' && !(await isGitWorkTree(root))) {
          const present = (path: string) => lstat(path).then(() => true, (error: unknown) => {
            if (isMissing(error)) return false;
            throw error;
          });
          if (await present(join(root, '.git')) || await present(workspacePath)) {
            return reply.code(409).send({
              error: 'cleanup_failed',
              message: 'Git 工作区无法读取。为保留现有工作树，记录未删除。请恢复仓库访问后重试。',
            });
          }
          hasWorkspace = false;
        }
        if (managed) outputPath = await projectOutputPath(root, runId);
      }
      const token = request.query.sessionCleanup;
      const localWorkspace = Boolean(token && hasWorkspace) && await canCheckNativeCleanup(runId, managed);
      const sessions = runSessionCleanupPlan(runId, localWorkspace);
      if (token !== undefined && (!sessions.token || token !== sessions.token)) {
        return reply.code(409).send({ message: '可清理的 Agent 会话已变化，尚未删除记录。请重新确认。' });
      }
      const cleanup = token
        ? await cleanNativeSessions(sessions.eligible, (id) => findAgent(id, catalog))
        : { deleted: 0, archived: 0, unmanaged: 0 };
      cleanup.unmanaged = Math.max(cleanup.unmanaged, sessions.total - cleanup.deleted - cleanup.archived);
      if (root && hasWorkspace) await workspaceAt(root, Boolean(managed)).removeRun(runId);
      if (root && outputPath) {
        const checkedOutput = await projectOutputPath(root, runId);
        if (checkedOutput !== outputPath) throw new Error('交付目录已变化');
        await rm(checkedOutput, { recursive: true, force: true });
      }
      if (!managed) await artifacts.removeLegacyRun(runId);
      await store.removeRun(runId, now());
      activity.forget(runId);
      await interviews.forget(runId);
      return { ok: true, cleanup };
    } catch (error) {
      log.warn('删除运行未完成', { runId, error });
      return reply.code(409).send({
        error: 'cleanup_failed',
        message: error instanceof Error && error.message.includes('本地会话') ? error.message
          : '清理运行失败。请检查目标目录是否可写或工作区是否被占用，然后重试。',
      });
    } finally {
      deletingRuns.delete(runId);
    }
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/blackboard', async (request, reply) => {
    const { id } = request.params;
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ error: 'run_not_found' });
    const workspaceRoot = store.projectWorkspace(id);
    const directory = workspaceRoot ? await projectRunPath(workspaceRoot, id) : null;
    const visible = workspaceRoot && await projectOutputPath(workspaceRoot, id).catch(() => undefined);
    const merge = integratedNode(id);
    const result = workspaceRoot && merge?.delivery
      ? await deliveryDirectory(workspaceRoot, id, merge.id, merge.delivery, 'integrated').catch(() => undefined) : undefined;
    const savedDirectory = (path?: string | null) => path && statSync(path, { throwIfNoEntry: false })?.isDirectory() ? path : null;
    const candidate = snakeArchiveCandidate(id);
    const releaseGate = candidate && (await snakeArchiveRelease.inspect(candidate)).status;
    const archiveHeld = releaseGate && !['disabled', 'passed'].includes(releaseGate.status);
    const hasOutput = !archiveHeld && Boolean(await runArchive(id));
    const nodeDirectories = Object.fromEntries(await Promise.all(Object.values(store.snapshot.runs[id]!.nodes)
      .filter((node) => workspaceRoot && (node.delivery || node.recovery))
      .map(async (node) => [node.id, {
        ...(node.delivery && { task: await deliveryDirectory(workspaceRoot!, id, node.id, node.delivery,
          node.action === 'merge' ? 'integrated' : 'task').catch(() => undefined) }),
        ...(node.recovery && { recovery: await deliveryDirectory(workspaceRoot!, id, node.id, node.recovery, 'recovery').catch(() => undefined) }),
      }])));
    reply.header('Cache-Control', 'no-store');
    return { directory, nodeDirectories, deliveryDirectory: savedDirectory(visible), resultDirectory: savedDirectory(result),
      hasOutput, outputRevision: merge?.delivery?.revision, releaseGate, archiveStatus: archiveHeld ? 'held' : hasOutput ? 'ready' : merge ? 'unavailable' : 'not-integrated', entries: await memory.board(id) };
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/blackboard', async (request, reply) => {
    const { id } = request.params;
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ message: '未找到这条运行。' });
    const body = z.object({ text: z.string().trim().min(1).max(1500) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '请输入要共享的内容，最多 1500 字。' });
    const post = await memory.post(id, {
      source: 'human', author: resolveActor(request.headers), text: body.data.text,
    });
    return post ?? reply.code(409).send({ message: '这条旧运行没有项目目录内的协作黑板。' });
  });

  function integratedNode(id: string) {
    const run = store.snapshot.runs[id];
    return run && Object.values(run.nodes).filter((node) =>
      node.action === 'merge' && node.finishedAt && !node.failureReason && node.mergedBranch,
    ).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0];
  }

  app.get<{Params:{id:string};Querystring:{revision?:string}}>('/api/runs/:id/local-delivery',async(request,reply)=>{
    const {id}=request.params;
    reply.header('Cache-Control','no-store');
    if(!Object.hasOwn(store.snapshot.runs,id))return reply.code(404).send({error:'missing_run'});
    const root=store.projectWorkspace(id), node=integratedNode(id), delivery=node?.delivery;
    if(!root||!node||!delivery)return reply.code(404).send({error:'no_local_delivery'});
    if(delivery.revision!==request.query.revision)return reply.code(409).send({error:'delivery_changed'});
    try{
      const path=await deliveryDirectory(root,id,node.id,delivery,'integrated');
      const info=await lstat(path);
      if(!info.isDirectory()||info.isSymbolicLink()||integratedNode(id)?.delivery?.revision!==delivery.revision)
        return reply.code(409).send({error:'delivery_unavailable'});
      return {path,revision:delivery.revision};
    }catch{return reply.code(404).send({error:'no_local_delivery'});}
  });

  const snakeArchiveRelease = new SnakeArchiveReleaseGate();

  function snakeArchiveCandidate(id: string) {
    const root = store.projectWorkspace(id);
    const merge = integratedNode(id);
    return root && id === SNAKE_ARCHIVE_RUN ? {
      root, runId: id, revision: merge?.delivery?.revision, integrationCommit: merge?.mergeReceipt?.commit,
    } : undefined;
  }

  app.post<{ Params: { id: string } }>('/api/runs/:id/snake-archive-release', async (request, reply) => {
    const candidate = snakeArchiveCandidate(request.params.id);
    if (!candidate || !Object.hasOwn(store.snapshot.runs, request.params.id)) {
      return reply.code(404).send({ message: '该运行不支持固定归档发布核验。' });
    }
    const input = z.object({ action: z.enum(['enable', 'verify']) }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: '请选择启用或核对固定证据。' });
    try {
      const status = await snakeArchiveRelease.apply(candidate, input.data.action);
      store.bus.publish({ type: 'blackboard.updated', runId: request.params.id, at: now() });
      return reply.header('Cache-Control', 'no-store').send(status);
    } catch {
      return reply.code(409).send({ message: '无法保存发布状态：请检查集成版本、归档文件或进行中的核验。' });
    }
  });

  app.post<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/fixed-behavior-comparison', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const origin = request.headers.origin;
    const site = request.headers['sec-fetch-site'];
    const localVite = origin === 'http://127.0.0.1:5173' && site === 'same-origin';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip) ||
      (origin && origin !== 'http://' + request.headers.host && !localVite) || site === 'cross-site') {
      return reply.code(403).send({ message: '只有本机工作台可以启动浏览器复验。' });
    }
    const id = request.params.id;
    const candidate = snakeArchiveCandidate(id);
    if (!candidate?.revision || !Object.hasOwn(store.snapshot.runs, id)) {
      return reply.code(404).send({ message: '这个运行没有可复验的固定案例。' });
    }
    if (!z.object({}).strict().safeParse(request.body).success) {
      return reply.code(400).send({ message: '固定复验不接受外部程序或凭据。' });
    }
    if (candidate.revision !== request.query.revision) {
      return reply.code(409).send({ message: '交付版本已变化，请刷新后重新核对。' });
    }
    const evidence = await snakeArchiveRelease.runFixedBehavior(candidate).catch(() => undefined);
    const current = snakeArchiveCandidate(id);
    if (!evidence || !current || current.root !== candidate.root || current.revision !== candidate.revision ||
      current.integrationCommit !== candidate.integrationCommit) {
      return reply.code(409).send({ message: '当前交付无法匹配固定案例，或已有复验正在运行。' });
    }
    return evidence;
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/fixed-behavior-comparison', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const candidate = snakeArchiveCandidate(request.params.id);
    if (!candidate?.revision || !Object.hasOwn(store.snapshot.runs, request.params.id)) {
      return reply.code(404).send({ message: '这个运行没有可读取的固定案例。' });
    }
    if (candidate.revision !== request.query.revision) {
      return reply.code(409).send({ message: '交付版本已变化，请刷新后重新核对。' });
    }
    const evidence = await snakeArchiveRelease.compareFixedBehavior(candidate).catch(() => undefined);
    const current = snakeArchiveCandidate(request.params.id);
    if (!evidence || !current || current.root !== candidate.root || current.revision !== candidate.revision ||
      current.integrationCommit !== candidate.integrationCommit) {
      return reply.code(409).send({ message: '未验证：当前 ZIP、交付版本或提交无法匹配固定案例。' });
    }
    return evidence;
  });

  async function runArchive(id: string) {
    const root = store.projectWorkspace(id);
    const merge = integratedNode(id);
    if (!root || !merge) return undefined;
    const path = await (merge.delivery
      ? projectRunPath(root, id, 'output', merge.delivery.revision + '.zip')
      : projectRunPath(root, id, 'output.zip')).catch(() => undefined);
    return path && existsSync(path) ? path : undefined;
  }

  /** Optimization review is a separate text-only desk review of a signed
   * delivery, not a new run/PM turn, worker, source edit or approval. */
  function iterationReviewContext(id:string) {
    const run=Object.hasOwn(store.snapshot.runs,id)?store.snapshot.runs[id]:undefined;
    if(!run)return undefined;
    if(store.recoveryIssue(id)||deletingRuns.has(id)||resetting.has(id)||retrying.has(id)||store.isUnavailable(id))
      return {reason:'来源运行尚在核验或修改中，暂不能审查。'};
    const root=store.projectWorkspace(id),merge=integratedNode(id),delivery=merge?.delivery,commit=merge?.mergeReceipt?.commit;
    if(workspaceMode!=='git'||!root||!merge||!delivery||!commit||delivery.storage!=='project'||!delivery.archive||
      !validArchiveStamp(delivery.archive,commit)||!z.string().uuid().safeParse(delivery.revision).success||!run.completedAt||deriveRunStatus(run)!=='completed')
      return {reason:'须先完成上轮交付签收，且有可核对的集成提交和归档。'};
    const supervisor=run.supervisor;
    const signed=supervisor?.receipts.at(-1),frozen=supervisor?.deliveries.at(-1);
    if(!supervisor||supervisor.awaitingConfirmation||signed?.actor!=='user'||signed.kind!=='confirm'||
      signed.graphVersion!==supervisor.graphVersion||signed.deliveryVersion!==supervisor.deliveryVersion||
      frozen?.version!==supervisor.deliveryVersion||!frozen.outputs.some(x=>x.nodeId===merge.id&&x.revision===delivery.revision&&x.commit===commit)||
      frozen.nodeIds.length!==run.nodeOrder.length||!frozen.nodeIds.every(x=>Object.hasOwn(run.nodes,x)))
      return {reason:'此版本缺少与当前 Git 交付绑定的最终人工确认，不能作为独立审查基线。'};
    const baseline:IterationBaseline={runId:id,commit,deliveryRevision:delivery.revision,generation:run.iteration?.generation??1,
      archiveSha256:delivery.archive.digest};
    const nodes=Object.values(run.nodes);
    // Only public task/acceptance metadata; never project blackboards, sessions,
    // credentials, tool logs or historical private provider material.
    const facts={title:run.title.slice(0,220),goal:run.goal.slice(0,1600),
      settlement:{version:supervisor.deliveryVersion,confirmedAt:signed.at},
      tasks:nodes.slice(0,64).map(n=>({title:n.title.slice(0,180),type:n.type,status:deriveNodeStatus(run,n),
        acceptance:n.handoff?.declared.acceptance.slice(0,3).map(a=>String(a).slice(0,180)),
        review:n.externalReview?.verdict})),applicationGate:run.applicationGate,artifactGate:run.artifactGate};
    function assertStable(){if(store.snapshot.runs[id]!==run||deletingRuns.has(id)||store.recoveryIssue(id))
      throw new IterationReviewError('签收来源已变化，未发送审查或创建迭代。');}
    async function verifiedPath(){
      assertStable();const workspace=workspaceFor(run!);
      if(!(workspace instanceof GitWorktreeWorkspace))throw new IterationReviewError('无法核实原 Git 集成记录。');
      const published=nodes.flatMap(n=>n.publishedCommit?[{nodeId:n.id,commit:n.publishedCommit}]:[]);
      const reviews=nodes.flatMap(n=>n.externalReview?[{nodeId:n.id,head:n.externalReview.reviewHead,inputs:n.verifiedInputs??[]}]:[]);
      await workspace.assertFrozenDelivery(id,baseline.commit,published,reviews);
      const path=await runArchive(id);if(!path)throw Error('archive missing');assertStable();return path;
    }
    const archive=delivery.archive;
    return {baseline,...iterationReviewers(run,catalog,modelProviders),reviewAgents:availableIterationReviewAgents(catalog,modelProviders),
      workspaceRoot:root,previousTeam:{plannerAgentId:run.plannerAgentId,planModel:run.roleModels?.plan,
        planReasoning:run.roleReasoning?.plan,modelGrants:run.modelGrants,concurrency:run.concurrency},
      resolveReviewer:(choice:import('./iteration-review.js').IterationReviewChoice)=>resolveIterationReviewer(run,catalog,modelProviders,choice),facts,
      async readPlanSource(){
        assertStable();
        try{
          // The originally adopted plan is linked by the run-created hash.
          // Read only that bounded owned handoff and select its public plan
          // fields; never expose member responses, issue investigations or raw logs.
          const imported=run.iteration?.review;
          if(imported?.planSha256){
            if(imported.planFile!=='iteration-plan.md'||!imported.planRevision)throw Error('incomplete imported plan');
            const path=await projectRunPath(root,id,'iteration-plan.md');
            const file=await openSingleFile(path,undefined,128*1024);
            try{
              const bytes=await file.readFile();
              if(createHash('sha256').update(bytes).digest('hex')!==imported.planSha256)throw Error('imported plan changed');
              const source=importedIterationSource(bytes.toString('utf8'),imported.planSha256,run.title,imported.planRevision);
              assertStable();return source;
            }finally{await file.close();}
          }
          if(run.meetingHandoff){
            const path=await projectRunPath(root,id,'meeting-handoff.json');
            const file=await openSingleFile(path,undefined,2*1024*1024);
            try{
              const bytes=await file.readFile();
              if(createHash('sha256').update(bytes).digest('hex')!==run.meetingHandoff.hash)throw Error('linked plan changed');
              const ids=[...new Set([run.sourceMeetingId,...(run.sourceMeetingIds??[])].filter((x):x is string=>!!x))];
              const source=meetingIterationSource(bytes.toString('utf8'),run.meetingHandoff.hash,ids,run.meetingHandoff.mode);
              assertStable();return source;
            }finally{await file.close();}
          }
          // Older signed runs may have no separately bound plan at all. The
          // signed run's public requirement/acceptance record is its own source.
          const source=frozenIterationSource(run.title,run.goal,nodes.map(n=>({title:n.title,acceptance:n.acceptance,
            declared:n.handoff?.declared.acceptance})));assertStable();return source;
        }catch{throw new IterationReviewError('原版绑定计划或签收规格无法完整核验；不会编造来源或发送审查。',409,'iteration_review_plan_source');}
      },
      async readSnapshot(){try{
        const bytes=await iterationReviewArchive(await verifiedPath(),archive,baseline.commit);assertStable();return bytes;
      }catch{throw new IterationReviewError('签收归档或发布提交无法核验，未发送或采纳审查。');}},
      async verifyBaseline(){try{
        // Manual iteration need not unpack or send the archive. Verify the same
        // frozen payload through the existing bounded streaming hash path.
        if(await verifyArchiveIntegrity(await verifiedPath(),archive)!=='matched')throw Error('archive changed');assertStable();
      }catch{throw new IterationReviewError('签收归档或发布提交无法核验，未创建下一轮。');}}};
  }
  const iterationReviews=registerIterationReviews(app,{get:iterationReviewContext,
    isReferenced:(id,reviewId)=>Object.values(store.snapshot.runs).some(r=>r.iteration?.parentRunId===id&&r.iteration.review?.receiptId===reviewId),
    historyPath:id=>ownedPath(dirname(resolve(options.logPath)),'iteration-reviews',id+'.json'),
    planArtifactPath:async(id,reviewId)=>{
      const root=store.projectWorkspace(id);if(!root||!z.string().uuid().safeParse(reviewId).success)throw new IterationReviewError('计划书所属项目位置无法核验。');
      return projectRunPath(root,id,'iteration-review-plans',reviewId+'.md');
    },
    mode:runnerMode==='mock'?'mock':'real',now,
    invoke:(ctx,reviewer,prompt,receiptId,signal,reviewSnapshotRead,observe)=>invokeIterationReviewer(reviewer,prompt,receiptId,signal,{reviewSnapshotRead,observe,
      mode:runnerMode==='mock'?'mock':'real',pool:baseRunner,openCode:iterationOpenCode,providers:modelProviders,
      current:()=>{
        const current=iterationReviewContext(ctx.baseline.runId),run=store.snapshot.runs[ctx.baseline.runId];
        return current&&'baseline' in current&&current.baseline.commit===ctx.baseline.commit&&
          current.baseline.deliveryRevision===ctx.baseline.deliveryRevision&&current.baseline.archiveSha256===ctx.baseline.archiveSha256&&run
          ?{run,catalog}:undefined;
      }}),
  });

  /** Editions remain on the original meeting's project record. A linked
   * descendant must follow the actual iteration parent/submission chain in
   * the exact same workspace; titles and provider labels never link records. */
  app.get<{Params:{id:string}}>('/api/meetings/:id/iteration-plans',async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可读取计划书迭代版本。'});
    const meetingId=request.params.id;
    if(!runIdSchema.safeParse(meetingId).success)return reply.code(404).send({message:'未找到项目计划记录。'});
    try{
      const all=Object.values(store.snapshot.runs),byId=new Map(all.map(r=>[r.id,r]));
      const roots=all.filter(r=>!r.iteration&&r.meetingHandoff&&
        (r.sourceMeetingId===meetingId||r.sourceMeetingIds?.includes(meetingId)));
      const linked=new Set<string>();
      // Verify the original signed meeting attachment, not merely its title or
      // a caller-supplied run id, before traversing descendant metadata.
      for(const root of roots){
        const context=iterationReviewContext(root.id);
        if(!context||!('baseline' in context))continue;
        try{
          const source=await context.readPlanSource();
          if(source.source.kind==='meeting-plan')linked.add(root.id);
        }catch{/* An unreadable origin is never projected as a verified edition. */}
      }
      function belongs(id:string,seen=new Set<string>()):boolean{
        if(linked.has(id))return true;
        if(seen.size>=32||seen.has(id))return false;seen.add(id);
        const run=byId.get(id),iteration=run?.iteration;
        const parent=iteration&&byId.get(iteration.parentRunId);
        if(!run||!iteration||!parent||!belongs(parent.id,seen))return false;
        const root=store.projectWorkspace(id),parentRoot=store.projectWorkspace(parent.id);
        const merge=integratedNode(parent.id);
        if(!root||!parentRoot||root!==parentRoot||merge?.mergeReceipt?.commit!==iteration.baseCommit||
          iteration.generation!==(parent.iteration?.generation??1)+1)return false;
        linked.add(id);return true;
      }
      const candidates=all.filter(r=>belongs(r.id)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
      const editions=[],sources=[];
      for(const source of candidates.slice(0,32)){
        const context=iterationReviewContext(source.id);
        if(!context||!('baseline' in context))continue;
        try{await context.readPlanSource();}catch{continue;}
        sources.push({sourceRunId:source.id,baseline:context.baseline,title:source.title});
        let entries:Awaited<ReturnType<typeof iterationReviews.editions>>;
        try{entries=await iterationReviews.editions(source.id);}catch{continue;}
        for(const edition of entries){
          const adoptions=candidates.filter(r=>{
            const review=r.iteration?.review;
            return r.iteration?.parentRunId===source.id&&review?.receiptId===edition.reviewId&&
              review.deliveryRevision===edition.baseline.deliveryRevision&&
              edition.versions.some(v=>v.revision===review.planRevision&&v.sha256===review.planSha256);
          }).map(r=>({runId:r.id,generation:r.iteration!.generation,planRevision:r.iteration!.review!.planRevision!,
            planSha256:r.iteration!.review!.planSha256!,runStatus:deriveRunStatus(r)}));
          editions.push({...edition,adoptions});
        }
        
      }
      editions.sort((a,b)=>b.baseline.generation-a.baseline.generation||b.plan.updatedAt.localeCompare(a.plan.updatedAt));
      return {meetingId,sources,editions:editions.slice(0,24),truncated:candidates.length>32||editions.length>24};
    }catch{return reply.code(409).send({message:'无法核验此项目的迭代计划版本。'});}
  });

  let contractCheckRunning = false;
  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/release-contract', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ status: 'unavailable' });
    const run = store.snapshot.runs[id]!;
    const merge = integratedNode(id);
    const delivery = merge?.delivery;
    if (!delivery) return { status: 'unavailable' };
    const revision = delivery.revision;
    if (!z.string().uuid().safeParse(request.query.revision).success || revision !== request.query.revision)
      return reply.code(409).send({ status: 'stale' });
    const cases = frozenReleaseCases(run);
    const stamp = delivery.archive;
    const commit = merge?.mergeReceipt?.commit;
    if (!stamp || !commit || !cases.length) return { status: 'unavailable', revision };
    if (contractCheckRunning) return reply.code(429).send({ status: 'busy' });
    contractCheckRunning = true;
    try {
      const path = await runArchive(id);
      const result = path ? await verifyReleaseContract(path,stamp,commit,cases) : { status: 'unavailable' };
      const current = integratedNode(id);
      const currentRun = store.snapshot.runs[id];
      if (!currentRun || current?.delivery?.revision !== revision || current.delivery.archive?.digest !== stamp.digest ||
          current.mergeReceipt?.commit !== commit || releaseRuleDigest(frozenReleaseCases(currentRun)) !== releaseRuleDigest(cases))
        return reply.code(409).send({ status: 'stale' });
      return { ...result, revision, ...('evidence' in result && result.evidence ? {
        evidence: { ...result.evidence, revision, checkedAt: now() },
      } : {}) };
    } finally {
      contractCheckRunning = false;
    }
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/release-regression', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ status: 'unavailable' });
    const run = store.snapshot.runs[id]!;
    const iteration = run.iteration;
    const parentId = iteration?.parentRunId;
    const parent = parentId && parentId !== id && Object.hasOwn(store.snapshot.runs,parentId) ? store.snapshot.runs[parentId] : undefined;
    const current = integratedNode(id);
    const revision = current?.delivery?.revision;
    if (!revision || !iteration || !parentId || !parent) return { status: 'unavailable' };
    if (!z.string().uuid().safeParse(request.query.revision).success || revision !== request.query.revision)
      return reply.code(409).send({ status: 'stale' });
    const baselineCases = frozenReleaseCases(parent);
    if (!baselineCases.length) return { status: 'no-baseline' };
    const currentCases = frozenReleaseCases(run);
    if (contractCheckRunning) return reply.code(429).send({ status: 'busy' });
    const baseline = integratedNode(parentId);
    function identity(node: typeof baseline) {
      return JSON.stringify([node?.delivery?.revision,node?.delivery?.archive?.digest,node?.mergeReceipt?.commit]);
    }
    const oldIdentity = identity(baseline), currentIdentity = identity(current);
    async function inspect(runId:string, node:typeof baseline, rules:typeof baselineCases, fixedCommit?:string) {
      const stamp = node?.delivery?.archive, commit = node?.mergeReceipt?.commit;
      if (!stamp || !commit || (fixedCommit && commit!==fixedCommit))
        return { status:'unavailable' as const, checks:undefined, digest:undefined, commit:undefined };
      const path = await runArchive(runId);
      return path ? verifyReleaseContract(path,stamp,commit,rules) :
        { status:'unavailable' as const, checks:undefined, digest:undefined, commit:undefined };
    }
    contractCheckRunning = true;
    try {
      const before = await inspect(parentId,baseline,baselineCases,iteration.baseCommit);
      const after = await inspect(id,current,currentCases);
      if (identity(integratedNode(parentId))!==oldIdentity || identity(integratedNode(id))!==currentIdentity)
        return reply.code(409).send({ status:'stale' });
      return { status:'compared', revision, parentRunId:parentId,
        baseline:{ status:before.status, revision:baseline?.delivery?.revision, commit:before.commit, digest:before.digest },
        current:{ status:after.status, revision, commit:after.commit, digest:after.digest },
        rows:compareReleaseContracts(baselineCases,currentCases,before.checks,after.checks,Object.values(run.nodes)),
      };
    } finally {
      contractCheckRunning = false;
    }
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/delivery-handoff', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ error: 'run_not_found' });
    const run = store.snapshot.runs[id]!;
    const merge = integratedNode(id);
    if (!merge?.delivery) return reply.code(404).send({ error: 'delivery_not_available' });
    if (!z.string().uuid().safeParse(request.query.revision).success || merge.delivery.revision !== request.query.revision)
      return reply.code(409).send({ error: 'delivery_version_changed', message: '交付版本已变化，请刷新后再导出。' });
    return reply.type('application/json').header('Content-Disposition', attachment('workflow-handoff-' + merge.delivery.revision.slice(0, 8) + '.json'))
      .send(deliveryHandoff(run, merge, store.snapshot.approvals, now()));
  });

  // Hash only on an explicit request; viewing a busy workbench must not scan ZIPs.
  let archiveCheckRunning = false;
  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/output-integrity', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    if (!Object.hasOwn(store.snapshot.runs, id)) return reply.code(404).send({ status: 'unavailable' });
    const node = integratedNode(id);
    const delivery = node?.delivery;
    if (!delivery) return { status: 'unavailable' };
    if (delivery.revision !== request.query.revision) return reply.code(409).send({ status: 'stale' });
    const stamp = delivery.archive;
    if (!stamp) return { status: 'unrecorded', revision: delivery.revision };
    if (!validArchiveStamp(stamp, node?.mergeReceipt?.commit)) return { status: 'unavailable' };
    if (archiveCheckRunning) return reply.code(429).send({ status: 'busy' });
    archiveCheckRunning = true;
    const cancel = new AbortController();
    const disconnect = () => cancel.abort();
    reply.raw.once('close', disconnect);
    try {
      const path = await runArchive(id);
      const status = path ? await verifyArchiveIntegrity(path, stamp, cancel.signal) : 'unavailable';
      const latest = integratedNode(id)?.delivery;
      if (latest?.revision !== delivery.revision || latest.archive?.digest !== stamp.digest)
        return reply.code(409).send({ status: 'stale' });
      return { status, revision: delivery.revision, digest: stamp.digest, commit: stamp.commit, bytes: stamp.bytes };
    } finally {
      reply.raw.off('close', disconnect);
      archiveCheckRunning = false;
    }
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/runs/:id/output', async (request, reply) => {
    const { id } = request.params;
    reply.header('Cache-Control', 'no-store');
    const pinned = integratedNode(id);
    const delivered = pinned?.delivery;
    const stale = () => reply.code(409).send({ error: 'delivery_version_changed', message: '交付版本已变化，请刷新后再下载。' });
    if (request.query.revision !== undefined && request.query.revision !== delivered?.revision) return stale();
    const candidate = snakeArchiveCandidate(id);
    const gate = candidate && await snakeArchiveRelease.inspect(candidate);
    if (gate && gate.status.status !== 'disabled' && !gate.bytes) {
      return reply.code(409).header('Cache-Control', 'no-store')
        .send({ error: 'zip_release_held', message: gate.status.message });
    }
    const latest = gate?.bytes && snakeArchiveCandidate(id);
    if (gate?.bytes && (!latest || latest.revision !== candidate?.revision || latest.integrationCommit !== candidate?.integrationCommit)) {
      return reply.code(409).header('Cache-Control', 'no-store')
        .send({ error: 'zip_release_held', message: '集成版本已经变化。请刷新并核对当前归档。' });
    }
    const path = gate?.bytes ? undefined : await runArchive(id);
    if (!path && !gate?.bytes) return reply.code(404).send({ error: 'output_not_found', message: integratedNode(id) ? '源文件已集成，但 ZIP 不可用；请查看本地成品目录。' : '尚未完成集成，没有最终交付包。' });
    const filename=await deliveryDownloadName(store.projectWorkspace(id),id,delivered,store.snapshot.runs[id]?.title || 'Project',store.snapshot.runs[id]?.iteration?.generation ?? 1);
    const file=gate?.bytes ? undefined : await openSingleFile(path!,delivered?.archive?.bytes).catch(()=>undefined);
    if(!gate?.bytes && !file)return reply.code(404).send({error:'output_unavailable',message:'无法确认本版 ZIP；原文件未改动。'});
    const stamp = delivered?.archive;
    const cancel = new AbortController();
    const disconnect = () => cancel.abort();
    reply.raw.once('close', disconnect);
    let streaming = false;
    try {
      if (stamp && (!validArchiveStamp(stamp, pinned?.mergeReceipt?.commit) ||
          (file ? await verifyOpenArchive(path!, file, stamp, cancel.signal) !== 'matched' :
            !gate?.bytes || gate.bytes.length !== stamp.bytes || createHash('sha256').update(gate.bytes).digest('hex') !== stamp.digest))) {
        return reply.code(409).send({ error:'archive_integrity_mismatch', message:'交付包与集成记录不符，已停止下载。请核对本地成品和归档版本。' });
      }
      const current = integratedNode(id);
      if (!current || current.id !== pinned?.id || current.delivery?.revision !== delivered?.revision ||
          current.delivery?.archive?.digest !== stamp?.digest || current.mergeReceipt?.commit !== pinned.mergeReceipt?.commit) return stale();
      const body = gate?.bytes ?? file!.createReadStream();
      const response = reply.type('application/zip').header('Content-Disposition',attachment(filename))
      .header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
        .send(body);
      streaming = true;
      return response;
    } finally {
      reply.raw.off('close', disconnect);
      if (!streaming) await file?.close();
    }
  });

  app.get<{ Params: { id: string; nodeId: string }; Querystring: { path?: string; revision?: string } }>(
    '/api/runs/:id/nodes/:nodeId/file', async (request, reply) => {
      const { id, nodeId } = request.params;
      const run = store.snapshot.runs[id];
      const root = run && store.projectWorkspace(id);
      const node = run && Object.hasOwn(run.nodes, nodeId) ? run.nodes[nodeId] : undefined;
      const current = node?.delivery;
      const { path, revision } = request.query;
      if(root&&typeof path==='string'&&typeof revision==='string'&&isWorkspaceFilePath(path)&&localWorkbench(request)){
        const history=await verifiedConditionalPreview(store,id),old=history?.sourceRun?.nodes[nodeId];
        if(old?.publishedCommit&&old.delivery?.revision===revision&&history?.view.branch?.reusedNodes.some(n=>n.id===nodeId&&n.commit===old.publishedCommit)){
          const selected=await readablePublishedSelection(store,id,nodeId,old.publishedCommit,revision),file=selected?.files.find(f=>f.path===path);
          if(!selected||!file)return reply.code(404).send({message:'该文件不在冻结交付清单中。'});
          try{const blobs=await publishedBlobs(root,id,nodeId,old.publishedCommit,[path]),blob=blobs.get(path);if(!blob||blob.size!==file.bytes)throw Error();
            const data=await readConditionalBlob(root,blob,32*1024*1024);await checkPublishedRef(root,id,nodeId,old.publishedCommit);
            if((await readablePublishedSelection(store,id,nodeId,old.publishedCommit,revision))?.fingerprint!==selected.fingerprint)throw Error();
            return reply.type('application/octet-stream').header('X-Content-Type-Options','nosniff').header('Cache-Control','private, no-store').header('Content-Security-Policy',"default-src 'none'; sandbox").header('Content-Disposition',attachment(path)).send(data);
          }catch{return reply.code(409).send({message:'冻结交付文件无法核验，请重新选择。'});}
        }
      }
      if (!root || !node || !current || typeof path !== 'string' || revision !== current.revision) {
        return reply.code(404).send({ message: '没有找到本次落盘的文件。' });
      }
      if (!localWorkbench(request)) return reply.code(403).send({message:'请在本机工作台下载交付文件。'});
      const file = await deliveryFile(root, id, nodeId, path, current, node.action === 'merge').catch(()=>undefined);
      const bytes=current.files?.find(f=>f.path===path)?.bytes;
      const fd=file && bytes!==undefined ? await openSingleFile(file,bytes).catch(()=>undefined) : undefined;
      return fd ? reply.type('application/octet-stream').header('X-Content-Type-Options','nosniff').header('Cache-Control','private, no-store')
        .header('Content-Security-Policy',"default-src 'none'; sandbox").header('Content-Disposition',attachment(path)).send(fd.createReadStream())
        : reply.code(404).send({ message: '该文件未列入本版清单或已移走；历史版本可尝试下载完整交付包。' });
    },
  );

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    const run = store.snapshot.runs[request.params.id];
    if (!run) {
      if (store.recoveryIssue(request.params.id)) return reply.code(409).send(recoveryConflict);
      const workspaceRoot = store.unavailableWorkspace(request.params.id) ?? store.projectWorkspace(request.params.id);
      if (workspaceRoot) {
        return reply.code(409).send({ error: 'run_workspace_unavailable', workspaceRoot });
      }
      return reply.code(404).send({ error: 'run_not_found' });
    }
    const planner = run.plannerAgentId ? findAgent(run.plannerAgentId, catalog) : undefined;
    const detail = deriveRunDetailWithIds(run, runEvents(run.id), resolveAgent);
    const evidence = new Map(Array.from(publishedForRun(store, run), item => [item.nodeId, item.evidence] as const));
    const actual={
      ...recoveryView(run.id, detail),
      nodes: detail.nodes.map(node => evidence.has(node.id) ? { ...node, deliveryEvidence: evidence.get(node.id) } : node),
      ...(run.plannerAgentId && { coordinator: {
        agentId: run.plannerAgentId,
        agentLabel: planner?.label ?? run.plannerAgentId,
        agentLogo: planner?.logo,
        model: run.roleModels?.plan ?? planner?.defaultModel,
      } }),
    };
    const condition=await readConditional(run);
    if(condition?.sourceRun){const historical=deriveRunDetailWithIds(condition.sourceRun,runEvents(run.id),resolveAgent);
      return conditionalDetail(actual,{...actual,nodes:historical.nodes},condition);}
    return actual;
  });

  app.get<{Params:{id:string}}>('/api/runs/:id/trial-reception/package',async(request,reply)=>{
    const run=store.snapshot.runs[request.params.id],condition=run&&await readConditional(run);
    if(!condition?.view.branch||condition.view.mergeStatus!=='conditional-trial-merged'||!localWorkbench(request))return reply.code(409).send({message:'本机条件交付尚未核验。'});
    return reply.type('application/zip').header('Content-Disposition',attachment(condition.view.packageFile)).header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').send(condition.trialZip);
  });

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/board',
    async (request, reply) => {
      const run = store.snapshot.runs[request.params.id];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      const detail = deriveRunDetailWithIds(run, runEvents(run.id), resolveAgent);
      return {
        runId: run.id,
        lanes: deriveBoard(detail.nodes, deriveEdges(run)),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/events',
    async (request, reply) => {
      const run = store.snapshot.runs[request.params.id];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      return deriveEventsWithIds(run, runEvents(run.id), resolveAgent);
    },
  );

  /**
   * 节点产物 diff。
   *
   * diff 原文不进事件日志（见 ArtifactStore 的注释），所以要看「这个节点
   * 到底改了什么」只能回到磁盘上那份文件。接口原样返回全文：截断与折叠
   * 属于展示层的事，后端一截断，调用方就再也拿不到完整内容了。
   */
  app.get<{ Params: { id: string; nodeId: string } }>(
    '/api/runs/:id/nodes/:nodeId/artifact',
    async (request, reply) => {
      const run = store.snapshot.runs[request.params.id];
      const node = run?.nodes[request.params.nodeId];
      if (!run || !node) {
        // 运行或节点不存在，与「节点存在但没有产物」用同一个 404：
        // 没有可核对的快照。只有比较了两个实际提交，才可以返回空差异。
        return reply.code(404).send({ error: 'artifact_not_found' });
      }

      const storage = await artifactsFor(run.id);
      const published = node.failureReason || !node.finishedAt ? undefined : node.publishedCommit;
      const candidate = node.failureReason ? node.verification?.commit : undefined;
      const comparison = await storage.loadComparison(run.id, node.id, published ?? candidate);
      const diff = comparison?.diff ?? await storage.load(run.id, node.id);
      if (diff === undefined) {
        return reply.code(404).send({ error: 'artifact_not_found' });
      }

      return {
        diff,
        // 统计量按返回的这份 diff 现算，不读节点事实里的 artifactBytes /
        // artifactFiles：那两个字段是采集时刻的旧值，一旦重跑或落盘失败，
        // 就会出现「摘要说有 3 个文件、正文只有 1 个」的自相矛盾。
        files: comparison?.files ?? filesInDiff(diff),
        ...(comparison ? { comparison: comparison.comparison, scope: published ? 'published' : 'rejected-candidate' } : {}),
        bytes: Buffer.byteLength(diff, 'utf8'),
        runId: run.id,
        nodeId: node.id,
      };
    },
  );

  /**
   * 只属于某个节点的事件。
   *
   * 复用 deriveEvents 后按 nodeId 过滤，而不是另写一套翻译：文案只有一处，
   * 前端详情面板与事件流看到的同一件事必然说同一句话。
   */
  app.get<{ Params: { id: string; nodeId: string }; Querystring: { scope?: string } }>(
    '/api/runs/:id/nodes/:nodeId/events',
    async (request, reply) => {
      const run = store.snapshot.runs[request.params.id];
      if (!run || !run.nodes[request.params.nodeId]) {
        return reply.code(404).send({ error: 'node_not_found' });
      }
      if (request.query.scope === 'before-reset') {
        // 独立只读投影：仅补回被默认事件流过滤的状态，不读取旧输出、当前执行人或文件。
        const nodeId = request.params.nodeId;
        const events = runEvents(run.id);
        const border=lastResetOf(events,run).get(nodeId)??-1;
        const states = [];
        // Default and historical views now split at the same journal position.
        // Keep the overlap response field for older clients; no superseded
        // lifecycle event shares the current window merely on wall-clock time.
        for (let i = 0; i < border; i++) {
          const event = events[i]!;
          if (!('nodeId' in event) || event.nodeId !== nodeId) continue;
          if (event.type === 'node.started' || event.type === 'node.completed' ||
              event.type === 'node.failed' || event.type === 'node.interrupted') {
            states.push({ id: identifyEvent(event), at: event.at, lifecycle: event.type });
          }
        }
        return { states, overlap: [] };
      }
      return deriveEventsWithIds(run, runEvents(run.id), resolveAgent).filter(
        (event) => event.nodeId === request.params.nodeId,
      );
    },
  );

  /* ---------------------------------------------------------------- *
   * 运行写入
   * ---------------------------------------------------------------- */

  const templates = new WorkflowTemplates(dirname(resolve(options.logPath)));
  app.get('/api/workflow-templates', async () => templates.list());
  app.get<{Params:{id:string}}>('/api/workflow-templates/:id', async (request,reply) => {
    reply.header('Cache-Control','no-store');
    const template = await templates.get(request.params.id);
    if (!template) return reply.code(404).send({message:'模板不存在或无法读取。'});
    const preview = templatePreview(template);
    if (!preview) return reply.code(422).send({message:'模板的任务依赖无效，无法预览。'});
    return preview;
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/workflow-template', async (request, reply) => {
    const form = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(request.body);
    if (!form.success) return reply.code(400).send({ message: '请填写 1–80 字的模板名称。' });
    const run = store.snapshot.runs[request.params.id];
    if (!run) return reply.code(404).send({ message: '该运行不存在。' });
    if (deriveRunStatus(run) !== 'completed' || !run.nodeOrder.length) {
      return reply.code(409).send({ message: '只有已完成的运行可以另存为模板。' });
    }
    return reply.code(201).send(await templates.save(run, form.data.name, now()));
  });

  app.post('/api/runs', async (request, reply) => {
    const body = createRunBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    if((body.data.iterationReview||body.data.iterationRequestId||body.data.iterationReconfigure||body.data.iterationDeliveryRevision)&&!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可以采纳独立审查建议。'});
    return createRun(body.data, request.headers, reply);
  });

  async function previewMeetingDraft(room: ReturnType<Meetings['get']>) {
    const preferences = await readPreferences();
    const available = catalog.filter((agent) => agent.enabled && agent.availability !== 'missing');
    const planner = preferences.plan ? findAgent(preferences.plan.agentId, available) : pickPlannerAgent(available);
    const engineering = available.filter((agent) => agent.capabilities.tools && agent.transport !== 'http-model');
    const implementer = preferences.implement ? pickPlannerAgent(engineering, preferences.implement.agentId) : pickPlannerAgent(engineering);
    if (!planner || !implementer) throw new MeetingError('请先启用可用的规划 Agent 和支持工程工具的实现 Agent。', 422);
    const reviewer = preferences.review && findAgent(preferences.review.agentId, available);
    const checked = await checkWorkspaceRoot(room.workspaceRoot, 'meeting-preview');
    if (!checked.ok) throw new MeetingError(checked.message, 400);
    // The confirmed legacy preview uses only independent run preferences, never the meeting chair's model.
    const plannerModel = supportsModel(planner) ? preferences.plan?.models[planner.id] : undefined;
    const roleModels = {
      plan: plannerModel,
      implement: supportsModel(implementer) ? preferences.implement?.models[implementer.id] : undefined,
      review: reviewer && supportsModel(reviewer) ? preferences.review?.models[reviewer.id] : undefined,
    };
    const assignment = { plannerAgentId: planner.id, implementAgentId: implementer.id, reviewAgentId: reviewer?.id, roleModels };
    if (preferences.review && !reviewer) throw new MeetingError('已选定的审查 Agent 不可用，请更新配置后重试。', 422);
    const checker = reviewer ?? planner;
    const preview = {
      title: room.title, workspaceRoot: checked.root, replay: runnerMode === 'mock',
      planner: planner.label, checker: checker.label, implementer: implementer.label,
      needsAdjudication: room.needsAdjudication, round: room.round,
    };
    const token = planHash(JSON.stringify({
      id: room.id, revision: room.revision, status: room.status, preview, assignment,
      checker: checker.id, defaults: [planner.defaultModel, checker.defaultModel, implementer.defaultModel],
      spec: earlyExecutionSpec(room),
    }));
    return { preview: { ...preview, token }, assignment };
  }

  app.get<{ Params: { id: string } }>('/api/meetings/:id/draft-preview', async (request, reply) => {
    try {
      reply.header('Cache-Control', 'no-store');
      return (await previewMeetingDraft(meetings.get(request.params.id))).preview;
    } catch (error) {
      if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>('/api/meetings/:id/start-execution', async (request, reply) => {
    const { id } = request.params;
    const runId = earlyExecutionId(id);
    try {
      return await meetings.handoffToExecution(id, async (room) => {
        if (deletingRuns.has(runId)) return reply.code(409).send({ message: '关联运行正在删除，请稍后重试。' });
        const existing = store.snapshot.runs[runId];
        if (existing) return deriveRunDetailWithIds(existing, runEvents(runId), resolveAgent);

        const confirmation = z.object({ token: z.string().min(1) }).safeParse(request.body);
        if (!confirmation.success) return reply.code(400).send({ message: '请先查看会议交接范围，确认后生成草案。' });
        const { preview, assignment } = await previewMeetingDraft(room);
        if (confirmation.data.token !== preview.token) {
          return reply.code(409).send({ message: '会议内容或执行配置已变更，请重新确认交接范围。' });
        }
        const prepared = await checkWorkspaceRoot(preview.workspaceRoot, 'meeting-confirm');
        if (!prepared.ok) throw new MeetingError(prepared.message, 400);
        const snapshot = await meetings.pause(id);
        return createRun({
          title: snapshot.title,
          goal: earlyExecutionSpec(snapshot),
          sourceMeetingId: id,
          ...assignment,
          requireDeliverables: true,
          reviewPlan: true,
        }, request.headers, reply, { room: snapshot, workspaceRoot: prepared.root });
      });
    } catch (error) {
      if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
      throw error;
    }
  });

  async function createRun(input: z.infer<typeof createRunBodySchema>, headers: FastifyRequest['headers'], reply: FastifyReply,
    early?: { room: ReturnType<Meetings['get']>; workspaceRoot: string }) {
    // Modern PM requests always supervise. Historical runs and old direct
    // graph imports without the modern PM markers keep their lifecycle.
    if(input.sourceMeetingId && input.specId) return reply.code(400).send({message:'不能同时使用访谈规格和会议计划书，请选择一份明确来源。'});
    if(input.iterationReview&&!input.iterationRequestId || input.iterationRequestId&&(!input.iterateFrom||!input.expectedIterationCommit))
      return reply.code(400).send({message:'本次优化迭代必须绑定明确的请求编号和精确签收来源。'});
    // One UI intent owns the next run ID. Retransmitting an identical request
    // after a lost response/restart returns the prior run, never replans. A
    // different intent may not adopt the same ID or a partially reserved ref.
    const iterationCreation=input.iterationRequestId?{requestId:input.iterationRequestId,
      requestSha256:createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      ...(input.iterationReconfigure?{reconfigured:true as const,deliveryRevision:input.iterationDeliveryRevision}:{})}:undefined;
    const iterationRunId=iterationCreation?'run-iteration-'+iterationCreation.requestId.toLowerCase():undefined;
    const matchesIteration=(run:RunFacts)=>!!iterationCreation&&!!run.iteration&&run.iteration.parentRunId===input.iterateFrom&&
      run.iteration.baseCommit===input.expectedIterationCommit&&run.iteration.creation?.requestId===iterationCreation.requestId&&
      run.iteration.creation.requestSha256===iterationCreation.requestSha256;
    if(iterationRunId){
      if(store.recoveryIssue(iterationRunId)||store.isUnavailable(iterationRunId)||store.wasDeleted(iterationRunId)||deletingRuns.has(iterationRunId))
        return reply.code(409).send({message:'此迭代请求已有保留或待核验的记录，未重复建立草案。'});
      const prior=store.snapshot.runs[iterationRunId];
      if(prior)return matchesIteration(prior)?deriveRunDetailWithIds(prior,runEvents(prior.id),resolveAgent):
        reply.code(409).send({error:'iteration_request_conflict',message:'此请求编号已绑定其他迭代意图，未重复建立草案。'});
    }
    const reconfigure=input.iterationReconfigure===true;
    // Replay an already-created old intent above, but never start a new
    // interactive iteration by silently inheriting an earlier execution team.
    if((input.iterationRequestId||input.iterationReview||input.iterationDeliveryRevision)&&!reconfigure)
      return reply.code(400).send({error:'iteration_team_required',message:'此迭代尚未建立；请重新选择下一轮编排器、实现和审查模型。'});
    if(reconfigure&&(!input.iterateFrom||!input.expectedIterationCommit||!input.iterationRequestId||!input.iterationDeliveryRevision||
      !input.plannerAgentId||!input.modelGrants||input.concurrency===undefined||input.supervisorEnabled===false||input.reviewPlan===false))
      return reply.code(400).send({error:'iteration_team_required',message:'下一轮须明确选择签收版本、编排器、完整实现/审查权限和并行设置。'});
    if(reconfigure&&input.modelGrants){
      const i=input.modelGrants.implement[0]!,r=input.modelGrants.review[0]!;
      if(input.implementAgentId&&input.implementAgentId!==i.agentId||input.reviewAgentId&&input.reviewAgentId!==r.agentId||
        input.roleModels?.implement&&input.roleModels.implement!==i.model||input.roleModels?.review&&input.roleModels.review!==r.model||
        input.roleReasoning?.implement&&input.roleReasoning.implement!==i.reasoning||input.roleReasoning?.review&&input.roleReasoning.review!==r.reasoning)
        return reply.code(422).send({error:'iteration_grant_conflict',message:'角色模型与明确选择的执行权限表不一致。'});
    }
    const requestedSupervision = input.supervisorEnabled !== undefined ||
      Boolean(input.modelGrants || early || input.iterateFrom || input.plannerAgentId && input.dag === undefined);
    if(input.artifactExpectation && (!input.artifactGate || (!input.dag && !input.templateId)))
      return reply.code(422).send({error:'invalid_artifact_expectation',message:'字段验收须启用交付门禁，并选择已知任务图或模板。'});
    if(input.acceptanceCases?.length){
      if(workspaceMode!=='git')return reply.code(422).send({message:'验收用例卡需要 Git 工作区，以便读取已提交的产物。'});
      if(input.iterateFrom || input.artifactExpectation) return reply.code(422).send({message:'不能混用旧字段验收或覆盖上一版已冻结的用例。'});
      for (const test of input.acceptanceCases) {
        if (test.check && (!test.field.startsWith('/') || /~(?![01])/.test(test.field)))
          return reply.code(422).send({message:'嵌套验收请使用 JSON Pointer，例如 /orders/0/total。'});
        if ((test.check==='sum' || test.check==='count') && (typeof test.equals!=='number' || !Number.isSafeInteger(test.equals) || (test.check==='count' && test.equals<0)))
          return reply.code(422).send({message:'数组求和预期须为安全整数，数量还须非负。'});
      }
      const keys=input.acceptanceCases.map(c=>JSON.stringify([c.path.toLowerCase(),c.field]));
      if(new Set(keys).size!==keys.length)return reply.code(422).send({message:'同一个文件字段只能配置一个验收用例。'});
      input.artifactGate='nonempty-files-v1';
    }
    if(input.artifactGate)input.requireDeliverables=true;
    if(input.iterationReview&&(!input.iterateFrom||!input.expectedIterationCommit))
      return reply.code(400).send({message:'采纳独立建议必须指定已签收来源与精确集成提交。'});
    let adoptedIterationReview:Awaited<ReturnType<typeof iterationReviews.selection>>|undefined;
    if (input.expectedIterationCommit && !input.iterateFrom) {
      return reply.code(400).send({ message: '必须选择该提交对应的来源运行。' });
    }
    const parent = input.iterateFrom && Object.hasOwn(store.snapshot.runs, input.iterateFrom)
      ? store.snapshot.runs[input.iterateFrom] : undefined;
    if (input.iterateFrom) {
      if (store.recoveryIssue(input.iterateFrom)) return reply.code(409).send(recoveryConflict);
      if (!parent) return reply.code(404).send({ message: '找不到上一版运行。' });
      const parentReceipt=integratedNode(parent.id)?.mergeReceipt?.commit;
      if (input.expectedIterationCommit && parentReceipt && parentReceipt !== input.expectedIterationCommit) {
        return reply.code(409).send({ message: '原交付的集成提交已变化，请重新生成修复草案。' });
      }
      if (input.specId || input.templateId || input.sourceMeetingId || input.dag !== undefined || input.workspaceRoot !== undefined ||
          !input.goal.trim()) return reply.code(400).send({ message: '迭代必须填写新需求，且不能覆盖来源项目目录或混用其他规格。' });
      if (workspaceMode !== 'git' || !store.projectWorkspace(parent.id) || !integratedNode(parent.id) ||
          deriveRunDetailWithIds(parent, runEvents(parent.id), resolveAgent).status !== 'completed') {
        return reply.code(409).send({ message: '只能从已完成且有 Git 集成交付的项目版本发起迭代。' });
      }
      if(reconfigure){
        const origin=iterationReviewContext(parent.id);
        if(!origin||!('baseline' in origin)||origin.baseline.commit!==input.expectedIterationCommit||origin.baseline.deliveryRevision!==input.iterationDeliveryRevision)
          return reply.code(409).send({error:'iteration_source_changed',message:'上一版签收来源、集成提交或交付版本无法核对，请重新载入。'});
      }else if(input.plannerAgentId||input.implementAgentId||input.reviewAgentId||input.modelGrants||input.roleModels||input.roleReasoning||input.concurrency!==undefined)
        return reply.code(400).send({error:'iteration_team_required',message:'如需改变执行团队，请使用明确的下一轮团队配置。'});
      if(!reconfigure&&parent.supervisor && (parent.supervisor.pmService || parent.supervisor.reviewService)){
        const pinned=pinnedSupervisorProviders(parent,modelProviders);
        if(parent.supervisor.pmService && (!parent.plannerAgentId||!pinned.get(parent.plannerAgentId)) ||
           parent.supervisor.reviewService && (!parent.reviewAgentId||!pinned.get(parent.reviewAgentId)))
          return reply.code(409).send({error:'iteration_provider_changed',message:'上一版使用的模型服务已变化，不能自动继承。'});
      }
      if(input.iterationReview){
        try{
          adoptedIterationReview=await iterationReviews.selection(parent.id,input.expectedIterationCommit!,input.iterationReview);
          input.goal=input.goal.trim()+'\n\n'+adoptedIterationReview.text;
        }catch(e){return reply.code(409).send({error:'iteration_review_selection',message:e instanceof IterationReviewError?e.message:'独立审查回执无法核验，未创建迭代。'});}
      }
      Object.assign(input, { workspaceRoot: parent.workspaceRoot, supervisorEnabled:reconfigure?true:input.supervisorEnabled??Boolean(parent.supervisor), reviewPlan: true, requireDeliverables: true,
        // Only version identity and regression gates inherit in the explicit
        // new-team flow. The old legacy API keeps its historical contract.
        ...(!reconfigure?{plannerAgentId: parent.plannerAgentId, implementAgentId: parent.implementAgentId, reviewAgentId: parent.reviewAgentId,
          roleModels: parent.roleModels, roleReasoning: parent.roleReasoning, modelGrants: parent.modelGrants, concurrency: parent.concurrency}:{}),
        artifactGate: parent.artifactGate ?? (reconfigure ? input.artifactGate : undefined), artifactExpectation: parent.artifactExpectation, acceptanceCases: parent.acceptanceCases });
    }
    // Explicit UI/API choice takes precedence over the new-run suggestion. Never
    // infer a new requirement on replay, or drop a gate inherited from a parent.
    const requireApplication = Boolean(parent?.applicationGate) || (input.requireApplication ??
      (workspaceMode === 'git' && !early && !input.sourceMeetingTrial && suggestsApplication(input.goal)));
    if (requireApplication) {
      if (workspaceMode !== 'git') return reply.code(422).send({
        error: 'application_requires_git', message: '应用源码核对需使用 Git 工作区，以便确认当前集成版本。',
      });
      input.requireDeliverables = true;
      input.reviewPlan = true;
    }
    if(requestedSupervision || input.modelGrants || parent?.supervisor)input.supervisorEnabled=true;
    const grants = input.modelGrants;
    if (grants) {
      if (!input.plannerAgentId || input.dag !== undefined)
        return reply.code(422).send({ message: '模型许可需要指定编排器，不能与外部任务图混用。' });
      // A template reuses the graph without a PM turn. There is no model picker at this
      // stage: never silently choose the first of several granted models.
      if (input.templateId && (grants.implement.length !== 1 || grants.review.length !== 1))
        return reply.code(422).send({ message: '模板沿用任务图，不重新拆解。请为实现和审查各选一个模型与档位。' });
      // The first entry binds role-level dialogues and the draft checker. Actual DAG nodes use the PM's slots.
      input.implementAgentId = grants.implement[0]!.agentId;
      input.reviewAgentId = grants.review[0]!.agentId;
      input.roleModels = { plan: input.roleModels?.plan, implement: grants.implement[0]!.model, review: grants.review[0]!.model };
      input.roleReasoning = { plan: input.roleReasoning?.plan, implement: grants.implement[0]!.reasoning, review: grants.review[0]!.reasoning };
      input.reviewPlan = true;
    }
    let templateDag: Dag | undefined;
    let strictTemplate = false;
    const templateId = input.templateId;
    if (input.templateRevision && !templateId) {
      return reply.code(400).send({message:'模板预览版本必须与模板一起提交。'});
    }
    if (templateId) {
      if (input.specId || input.sourceMeetingId || input.dag !== undefined ||
          !input.workspaceRoot?.trim() || !isAbsolute(input.workspaceRoot.trim())) {
        return reply.code(400).send({ message: '使用模板时需重新选择绝对路径，且不能同时导入旧规格、会议或外部任务图。' });
      }
      const template = await templates.get(templateId);
      if (!template) return reply.code(404).send({ message: '工作流模板不存在或无法读取。' });
      if (input.templateRevision && input.templateRevision !== templateRevision(template)) {
        return reply.code(409).send({error:'template_preview_changed',message:'模板已变化，请重读预览后再创建草案。'});
      }
      strictTemplate = template.requireDeliverables || Boolean(input.requireDeliverables);
      templateDag = applyRoleAgents(template.dag, {
        implementAgentId: input.implementAgentId,
        reviewAgentId: input.reviewAgentId,
      });
      if (grants) {
        templateDag.nodes = templateDag.nodes.map(node =>
          node.type === 'implement' || node.type === 'review'
            ? { ...node, modelSlot: modelSlotKey(node.type, 0) } : node);
      }
      const validation = validateDag(templateDag, catalog, { requireDeliverables: strictTemplate, modelGrants: grants });
      if (!validation.ok) return reply.code(422).send({ error: 'template_rejected', issues: validation.issues,
        message: validation.issues.map((issue) => issue.message).slice(0, 4).join('；') });
    }

    // 显式任务图可先校验，避免拒绝的请求创建目录或初始化仓库。
    let submittedDag: Dag | undefined;
    if (input.dag !== undefined) {
      const parsed = safeParseDag(input.dag);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_dag', issues: parsed.error.issues });
      }

      // 角色覆盖要在校验之前：校验看的是最终 agentId，不是 Planner 猜的那个
      submittedDag = applyRoleAgents(parsed.data, {
        implementAgentId: input.implementAgentId,
        reviewAgentId: input.reviewAgentId,
      });

      // 冻结前的最后一道闸：不合法就不许进执行阶段
      const validation = validateDag(submittedDag, catalog, { requireDeliverables: input.requireDeliverables||input.supervisorEnabled });
      if (!validation.ok) {
        return reply.code(422).send({ error: 'dag_rejected', issues: validation.issues });
      }
    }

    const declaredDag = submittedDag ?? templateDag;
    if (requireApplication && declaredDag && missingApplicationMerges(declaredDag).length) {
      return reply.code(422).send({ error: 'application_plan_incomplete', message: missingEntryMessage });
    }
    if(!parent && input.artifactExpectation && !expectationApplies((submittedDag??templateDag)?.nodes??[],input.artifactExpectation))
      return reply.code(422).send({error:'invalid_artifact_expectation',message:'固定验收必须指向图中实施节点的已声明交付文件。'});
    let meetingSource: ReturnType<Meetings['get']> | undefined;
    if (input.sourceMeetingId && !early) {
      try {
        const room = meetings.get(input.sourceMeetingId);
        if (!room.runHandoff || !room.report ||
            input.sourceMeetingUpdatedAt !== undefined && room.updatedAt !== input.sourceMeetingUpdatedAt ||
            input.sourceMeetingReportSha256 !== undefined && (reportDigest(room.report) !== input.sourceMeetingReportSha256 || room.runHandoff !== (input.sourceMeetingTrial === true ? 'trial' : 'confirmed')) ||
            input.sourceMeetingRevision !== undefined && room.revision !== input.sourceMeetingRevision ||
            input.sourceMeetingRound !== undefined && room.focused?.number !== input.sourceMeetingRound) {
          return reply.code(409).send({ message: '会议规格尚未生成或已经更新，请返回会议重新载入计划书。' });
        }
        if (room.runHandoff === 'trial' && (!input.sourceMeetingTrial || submittedDag)) {
          return reply.code(409).send({ message: '请从会议发起试运行，由 PM 拆解并确认任务草案后执行。' });
        }
        meetingSource = room;
      } catch (error) {
        if (error instanceof MeetingError) return reply.code(error.code).send({ message: error.message });
        throw error;
      }
    }
    const trial = meetingSource?.runHandoff === 'trial';
    const cases=input.acceptanceCases??[];
    if (cases.length && (submittedDag||templateDag) && !acceptanceCaseOwners((submittedDag??templateDag)!.nodes,cases))
      return reply.code(422).send({message:'每个验收文件必须由唯一一个实施节点声明为非删除交付。'});
    const reviewPlan = input.supervisorEnabled || !submittedDag && (Boolean(templateDag) || trial || input.reviewPlan || cases.length>0);
    const checked = early ? { ok: true as const, root: early.workspaceRoot } : await checkWorkspaceRoot(input.workspaceRoot);
    if (!checked.ok) {
      return reply.code(400).send({ error: checked.code, message: checked.message });
    }
    const workspaceRoot = checked.root;
    const implementer = findAgent(input.implementAgentId, catalog);
    if (implementer?.transport === 'http-model' || implementer?.capabilities?.tools === false) {
      return reply.code(422).send({ message: '实现角色需要具备工程工具的 Agent。' });
    }
    let models = input.roleModels;
    const planner = pickPlannerAgent(catalog, input.plannerAgentId || process.env.PLANNER_AGENT_ID || undefined);
    if (input.supervisorEnabled &&
      (!planner?.enabled || planner.availability==='missing' ||
       planner.transport!=='http-model' && !restrictedOpenCode(planner) && !supportsSupervisorCli(planner))) {
      return reply.code(422).send({
        error: 'unsupported_supervisor_planner',
        message: '请选择已启用、可用且支持受控编排的 PM 接入；不会替换你的选定模型或绕过运行监督。',
      });
    }
    if (!reconfigure && input.supervisorEnabled && restrictedOpenCode(planner) && planner && !models?.plan && !planner.defaultModel && liveDirectory) {
      // Isolated OpenCode deliberately ignores project config. Resolve the native
      // directory's actual default once, before creating a run, and freeze that ID.
      const resolved = await resolveReasoning(planner, undefined, workspaceRoot, true).catch(() => undefined);
      if (!resolved || !validGrantId(planner, resolved.id) || !resolved.id.includes('/'))
        return reply.code(422).send({error:'supervisor_model_required',message:'未能确认 OpenCode 客户端的默认模型，请指定具体模型后再开始。'});
      models = { ...models, plan: resolved.id };
    }
    const reviewer = findAgent(input.reviewAgentId, catalog);
    let reconfiguredPmPin:string|undefined,reconfiguredPmService:string|undefined;
    const selectedPmPin=()=>{
      const active=findAgent(input.plannerAgentId,catalog);
      if(!active?.enabled||active.availability==='missing')return;
      const service=active.transport==='http-model'?modelProviders.get(active.id):undefined;
      const servicePin=service?supervisorService(active.id,service):undefined;
      if(active.transport==='http-model'&&!servicePin)return;
      return createHash('sha256').update(JSON.stringify([active.id,active.version,active.transport,active.launch.bin,active.launch.parser,servicePin,service?.reasoning])).digest('hex');
    };
    if(reconfigure){
      if(!planner||planner.id!==input.plannerAgentId||!(reconfiguredPmPin=selectedPmPin()))
        return reply.code(422).send({error:'iteration_pm_unavailable',message:'所选编排器当前不可用，不会自动换用上一版或其他模型。'});
      reconfiguredPmService=planner.transport==='http-model'?supervisorService(planner.id,modelProviders.get(planner.id)):undefined;
      const canSelect=supportsModel(planner);
      if(canSelect&&!input.roleModels?.plan||!canSelect&&(input.roleModels?.plan||input.roleReasoning?.plan))
        return reply.code(422).send({error:'iteration_pm_exact_model_required',message:'请选择此编排器的精确模型；固定模型的客户端必须保持客户端默认。'});
      if(canSelect&&models?.plan){
        if(!validGrantId(planner,models.plan))return reply.code(422).send({error:'iteration_pm_invalid_model',message:'所选编排模型标识不可用。'});
        const hasDirectory=Boolean(planner.cliModelCatalog||['acp','pi-rpc','codex-app-server','claude-sdk','http-model'].includes(planner.transport??'cli'));
        if((liveDirectory||mockReasoning)&&hasDirectory){
          let capability:Awaited<ReturnType<ResolveReasoning>>;
          try{capability=await resolveReasoning(planner,models.plan,workspaceRoot,true);}catch{return reply.code(422).send({error:'iteration_pm_catalog_unavailable',message:'无法确认所选编排器模型目录，请核对原客户端。'});}
          // A configured HTTP default ID is also a fixed explicit route when
          // the service does not publish model listings. Never choose a fallback.
          const fixedHttp=planner.transport==='http-model'?modelProviders.get(planner.id):undefined;
          const explicitHttp=fixedHttp?.model===models.plan&&(!input.roleReasoning?.plan||fixedHttp.reasoning?.levels.includes(input.roleReasoning.plan));
          if((capability?.id!==models.plan||input.roleReasoning?.plan&&!capability.reasoning?.levels.some(level=>level.id===input.roleReasoning?.plan))&&!explicitHttp)
            return reply.code(422).send({error:'iteration_pm_catalog_mismatch',message:'当前编排器未确认所选精确模型或档位，不会自动换模或换档。'});
        }else if(input.roleReasoning?.plan&&(!hasDirectory||!liveDirectory&&!mockReasoning))
          return reply.code(422).send({error:'iteration_pm_effort_unverified',message:'无法核对所选编排器思考档位。'});
      }
      if(selectedPmPin()!==reconfiguredPmPin)return reply.code(409).send({error:'iteration_pm_changed',message:'编排器配置已改变，请重新选择。'});
    }
    if (grants) {
      if (!planner?.enabled || planner.availability === 'missing' || models?.plan && !validGrantId(planner, models.plan))
        return reply.code(422).send({ message: '请检查指定编排器是否可用及其模型标识。' });
      const issue = await validateGrants(grants, catalog, workspaceRoot, resolveReasoning, liveDirectory||Boolean(mockReasoning));
      if (issue) return reply.code(422).send({ message: issue });
    }
    if ((models?.plan && (!planner || !supportsModel(planner))) ||
        (models?.implement && (!implementer || !supportsModel(implementer))) ||
        (models?.review && (!reviewer || !supportsModel(reviewer)))) {
      return reply.code(422).send({ message: '有角色的客户端不支持所选模型，请检查执行 Agent 设置。' });
    }
    if (input.specId && submittedDag) {
      return reply.code(400).send({ message: '规格访谈需要交给 PM 拆解，不能同时指定任务图。' });
    }
    const runId = iterationRunId??(early ? earlyExecutionId(early.room.id) : input.specId ?? 'run-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 8));
    if (handingOff.has(runId) || deletingRuns.has(runId)) {
      return reply.code(409).send({ message: '正在处理同一条运行，请稍后重试。' });
    }
    handingOff.add(runId);
    try {
      const existing = store.snapshot.runs[runId];
      if (existing) {
        if(iterationCreation&&!matchesIteration(existing))return reply.code(409).send({error:'iteration_request_conflict',message:'同一请求编号已被其他迭代占用。'});
        if (existing.workspaceRoot !== workspaceRoot) {
          return reply.code(409).send({ message: '规格访谈与目标目录不匹配。' });
        }
        return deriveRunDetailWithIds(existing, runEvents(runId), resolveAgent);
      }
      const spec = input.specId ? await interviews.read(workspaceRoot, input.specId) : undefined;
      if (input.specId && (spec?.status !== 'ready' || !spec.spec)) {
        return reply.code(409).send({ message: '请先完成访谈并确认规格。' });
      }
      // Catalog probes may outlive an edit to this meeting. Never combine an old
      // displayed handoff with a superseded specification or decision snapshot.
      if (meetingSource) {
        const latest = meetings.get(meetingSource.id);
        if (latest.updatedAt !== meetingSource.updatedAt || latest.revision !== meetingSource.revision || latest.report !== meetingSource.report ||
            latest.runHandoff !== meetingSource.runHandoff || latest.focused?.number !== meetingSource.focused?.number) {
          return reply.code(409).send({ message: '会议角色或规格已更新，请回到会议重新载入。' });
        }
      }
      const meetingReport = meetingSource?.report?.trim();
      const userGoal = input.goal.trim();
      const originalSpec = spec?.spec ?? (meetingReport ? [
        meetingReport,
        ...(userGoal === meetingReport ? [] : ['## 本次运行的人工补充', userGoal]),
      ].join('\n\n') : userGoal);
      const adoptedPlans = new Map(spec?.meetings?.map((entry) => [entry.id, entry]));
      if (meetingSource && meetingReport) adoptedPlans.set(meetingSource.id, { id: meetingSource.id, title: meetingSource.title,
        report: meetingReport, at: meetingSource.updatedAt, review: meetingSource.focused });
      // A plan transfers requirements and decisions, not execution personas. Explicit
      // iteration alone may inherit the already-existing execution's historical team.
      const team = reconfigure ? [] : parent?.meetingTeam ?? [];
      const supportingPlans = [...adoptedPlans.values()].filter((entry) => !originalSpec.includes(entry.report.trim()));
      const trialInstructions = [
        '## 本次试运行范围',
        '根据已明确的需求拆解原型和验证实验。为每个实验列出输入、操作、预期结果和留存证据。',
        '保留会议中的待决条件与争议编号。依赖这些条件的功能暂缓实施，将可执行的证据核查或对照实验列入任务草案。',
      ].join('\n\n');
      const movedFromMeeting = meetingSource && meetingSource.workspaceRoot !== workspaceRoot;
      const executionDirectory = [
        '## 本次运行目录',
        '目标工程目录为 `' + workspaceRoot + '`。请把会议材料中的工程路径映射为当前项目的相对路径。',
        '生成的代码、数据库和实验结果均使用编排器为本次运行分配的工作区。',
      ].join('\n\n');
      let iteration: RunFacts['iteration'];
      if (parent) {
        const workspace = workspaceAt(workspaceRoot, true);
        if (!(workspace instanceof GitWorktreeWorkspace)) return reply.code(409).send({ message: '版本迭代需要 Git 工作区。' });
        try {
          if(reconfigure){
            // Re-check the signed archive immediately before creating a new
            // branch pin, even for a manual-only iteration without advice.
            const origin=iterationReviewContext(parent.id);
            if(!origin||!('baseline' in origin)||origin.baseline.commit!==input.expectedIterationCommit||origin.baseline.deliveryRevision!==input.iterationDeliveryRevision)
              throw new IterationReviewError('来源交付已变化，未创建迭代。');
            await origin.verifyBaseline();
            if(selectedPmPin()!==reconfiguredPmPin)throw new IterationReviewError('所选编排服务发生变化，未创建迭代。');
          }
          if(input.iterationReview){
            const confirmed=await iterationReviews.selection(parent.id,input.expectedIterationCommit!,input.iterationReview);
            if(confirmed.provenance.receiptSha256!==adoptedIterationReview?.provenance.receiptSha256)throw new IterationReviewError('审查收据已变化，请重新选择。');
          }
          const baseCommit = await workspace.pinIterationBase(runId, parent.id, input.expectedIterationCommit??integratedNode(parent.id)?.mergeReceipt?.commit);
          iteration = { parentRunId: parent.id, baseCommit, generation: (parent.iteration?.generation ?? 1) + 1,
            ...(adoptedIterationReview?{review:{...adoptedIterationReview.provenance,...(adoptedIterationReview.planImport?{planFile:'iteration-plan.md' as const}:{})}}:{}),...(iterationCreation?{creation:iterationCreation}:{}) };
        } catch (error) {
          return reply.code(409).send({...(error instanceof IterationReviewError?{error:'iteration_review_selection'}:{}),message:error instanceof Error ? error.message : '无法固定上一版交付'});
        }
      }
      const inheritedCheck = parent?.artifactExpectation;
      const frozenCheckInstruction = inheritedCheck ? [
        '## 上一版已冻结的回归验收',
        '必须保留实施节点 ID ' + JSON.stringify(inheritedCheck.nodeId) + '，并把 ' + JSON.stringify(inheritedCheck.path) + ' 声明为该节点的非删除交付文件。',
        '系统会检查该文件的顶层字段 ' + JSON.stringify(inheritedCheck.field) + ' 是否严格等于 ' + JSON.stringify(inheritedCheck.equals) + '。不要修改这项原有验收规则。',
      ].join('\n') : '';
      const caseInstruction=cases.length?['## 人工确认的验收用例',
        '为每个 JSON 验收文件分配唯一一个实施节点，将文件声明为非删除交付，并生成来自实际业务结果的 JSON。不要修改或替代预期。',
        ...(cases.some(c=>c.check) ? ['check 指定的 field 使用 JSON Pointer 路径。pointer 核对值，count 统计数组元素数，sum 对整数数组求和。交付原始数据供系统复算。'] : []),
        ...cases.map(c=>JSON.stringify(c)),
      ].join('\n'):'';
      const specification = [...(iteration ? ['## 版本迭代', '基于上一运行 ' + iteration.parentRunId + ' 已交付的代码（' + iteration.baseCommit + '）。保留未要求变动的已有功能。', '## 本次人工要求'] : []), ...(movedFromMeeting ? [executionDirectory] : []), ...(trial ? [trialInstructions] : []),
        originalSpec, ...(requireApplication ? [applicationInstruction] : []), ...(frozenCheckInstruction ? [frozenCheckInstruction] : []), ...(caseInstruction ? [caseInstruction] : []), ...supportingPlans.map((entry) =>
        '## 已采纳会议的开发计划 · ' + entry.title + '\n\n当前已确认规格优先，使用附录中的任务依赖与验收细则。\n\n' + entry.report,
      )].join('\n\n');
      const meetingScope = !team.length&&(early||adoptedPlans.size>0)
        ? '\n\n本次运行的人员与模型依据新建运行的执行配置。会议资料中的署名、专业职责和负责人仅为原计划的工作分工与追溯信息，不是执行 Agent、模型或权限授权。请依本次许可与实际任务重新分工，不沿用会议角色标识或角色提示。'
        : '';
      const settings = input.specSettings;
      const granularity = settings ? { coarse: '粗', medium: '中', fine: '细' }[settings.granularity] : undefined;
      const goal = settings
        ? specification + meetingScope + '\n\n编排设置：分解粒度 ' + granularity + '，并行上限 ' +
          (input.concurrency ?? serviceConcurrency()) + '，审查轮次建议 ' + settings.reviewRounds + '。'
        : specification + meetingScope;
      const submittedTitle = input.title.trim() || submittedDag?.title || summarizeGoal(goal, '未命名运行');
      const title = parent ? editionName(projectLineage(parent, store.snapshot.runs).title,
        adoptedIterationReview?.planImport?.title || submittedTitle) : submittedTitle;
      const at = now();
      const nodes = submittedDag && !input.supervisorEnabled ? toNodeFacts(submittedDag) : [];
      const run: RunFacts = {
        id: runId,
        title,
        summary: summarizeGoal(goal, title) || submittedDag?.summary || '未命名运行',
        goal,
        workspaceRoot,
        sourceMeetingId: input.sourceMeetingId,
        ...(team.length && { meetingTeam: team }),
        ...(adoptedPlans.size && { sourceMeetingIds: [...adoptedPlans.keys()] }),
        ...(iteration ? { iteration } : {}),
        ...(input.concurrency === undefined ? {} : { concurrency: input.concurrency }),
        specVersion: (submittedDag ?? templateDag)?.specVersion ?? 'v1.0',
        ...(requireApplication ? { applicationGate: 'source-entry-v1' as const } : {}),
        ...(input.artifactGate?{artifactGate:input.artifactGate}:{}),
        ...(input.artifactExpectation?{artifactExpectation:input.artifactExpectation}:{}),
        ...(cases.length?{acceptanceCases:cases}:{}),
        ...(reviewPlan ? { reviewPlan: true } : {}),
        ...((templateDag ? strictTemplate : input.requireDeliverables || reviewPlan) ? { requireDeliverables: true } : {}),
        ...(input.supervisorEnabled && {supervisor:{...newSupervisorFacts(),
          pmService:reconfigure?reconfiguredPmService:supervisorService(planner?.id,planner && modelProviders.get(planner.id)),
          reviewService:supervisorService(reviewer?.id,reviewer && modelProviders.get(reviewer.id)),
        }}),
        plannerAgentId: input.plannerAgentId ?? (input.supervisorEnabled ? planner?.id : undefined),
        implementAgentId: input.implementAgentId,
        reviewAgentId: input.reviewAgentId,
        roleModels: {
          plan: models?.plan ?? planner?.defaultModel,
          implement: models?.implement ?? implementer?.defaultModel,
          review: models?.review ?? reviewer?.defaultModel,
        },
        roleReasoning: input.roleReasoning,
        ...(grants && { modelGrants: grants }),
        stage: submittedDag ? 'decompose' : 'orchestrate',
        createdAt: at,
        nodeOrder: nodes.map((node) => node.id),
        nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
      };
      await ownedPath(workspaceRoot, PROJECT_DATA, 'worktrees');
      await store.registerProjectRun(runId, workspaceRoot, true);
      await initializeOutputName(workspaceRoot, runId, title);
      await writeAtomic(await projectRunPath(workspaceRoot, runId, 'spec.md'), specification.trim() + '\n');
      if(adoptedIterationReview?.planImport){
        // Copy the user's explicitly selected exact latest plan into the new
        // run's own managed metadata. Never replace an untracked source file or
        // an existing differing import; PM receives the content in goal as well.
        const plan=adoptedIterationReview.planImport,bytes=Buffer.from(plan.markdown,'utf8');
        if(createHash('sha256').update(bytes).digest('hex')!==plan.sha256)throw new IterationReviewError('所选计划书字节无法核验。');
        const filePath=await projectRunPath(workspaceRoot,runId,'iteration-plan.md');
        try{await writeFile(filePath,bytes,{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
        const file=await openSingleFile(filePath,bytes.length,128*1024);
        try{if(createHash('sha256').update(await file.readFile()).digest('hex')!==plan.sha256)throw new IterationReviewError('下一轮已有不同的计划文件，未覆盖。');}
        finally{await file.close();}
      }
      const handoffs = [...adoptedPlans.values()].flatMap(({ id, title, at, review }) =>
        review?.plan ? [{ meetingId: id, title, checkedAt: at, review }] : []);
      if (early || handoffs.length) {
        const snapshot = early ? { mode: 'early', meetings: [{
          meetingId: early.room.id, title: early.room.title, checkedAt: early.room.updatedAt, review: early.room.focused,
        }] } : { ...(meetingSource && { mode: meetingSource.runHandoff }), meetings: handoffs };
        const handoff = JSON.stringify(snapshot, null, 2) + '\n';
        await writeAtomic(await projectRunPath(workspaceRoot, runId, 'meeting-handoff.json'), handoff);
        run.meetingHandoff = { hash: planHash(handoff), mode: early ? 'early' : trial ? 'trial' : meetingSource ? 'formal' : 'interview' };
      }
      if (submittedDag) await writePlan(runId, submittedDag);
      // A template always creates a fresh, versioned draft. No planner/runner is started here.
      const suppliedDraft = templateDag ?? (input.supervisorEnabled ? submittedDag : undefined);
      const templateDraft: PlanDraft | undefined = suppliedDraft ? {
        revision: randomUUID(), dag: { ...suppliedDraft, title }, attempts: 0,
        verification: { status: 'manual', agentId: 'orchestrator', findings: [],
          summary: '已载入提交的任务图。请核对工程路径、角色和验收条件，确认后开工。' },
      } : undefined;
      const templateHash = templateDraft ? await writePlanDraft(workspaceRoot, runId, templateDraft) : undefined;
      await store.emit({ type: 'run.created', at, runId, run });
      if (templateDraft) {
        await store.emit({ type: 'plan.drafted', at: now(), runId, revision: templateDraft.revision, contentHash: templateHash });
      } else if (submittedDag) {
        await store.emit({ type: 'run.frozen', at: now(), runId });
        void advance(runId);
      } else if(reconfigure&&selectedPmPin()!==reconfiguredPmPin){
        // At this point the user's own new draft request is durable, so keep
        // that exact ID/receipt rather than orphaning or duplicating it. Do not
        // send a prompt to a changed client or newly configured endpoint.
        await store.emit({type:'plan.failed',at:now(),runId,message:'编排器配置在建草案过程中已变化，未启动模型；请核对新团队。'});
      } else {
        const actor = resolveActor(headers);
        app.log.debug({ runId, actor }, '运行已创建，转为后台拆解');
        startPlanning(runId, {
          goal,
          requestedAgentId: input.plannerAgentId,
          workspaceRoot,
          roles: {
            implementAgentId: input.implementAgentId,
            reviewAgentId: input.reviewAgentId,
          },
        });
      }
      return reply.code(201).send({
        ...deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
        plan: null,
      });
    } finally {
      handingOff.delete(runId);
    }
  }

  /**
   * 总控（改图 / 规划）调用登记表。
   *
   * 每条登记既带中止控制器，也带一个结算 promise：`/stop` 与 `/pause`
   * 必须等被打断的改图请求真正退出，不能在它仍要把迟到结果落账时提前返回。
   */
  type CoordinatorTurn = { controller: AbortController; done: Promise<void> };
  const coordinatorTurns = new Map<string, Set<CoordinatorTurn>>();

  /**
   * 硬暂停 / 强制停止的共同实现。
   *
   * 四步的顺序不是随便排的：
   *   1. 先 abort，保证不再派发新一批节点，也不让改图/规划调用继续消费；
   *   2. 再 cancel，把已经在跑的进程请走（SIGTERM → 宽限 → SIGKILL）；
   *   3. 等已中止的链路结算完（`STOP_SETTLE_TIMEOUT_MS`）——在跑的
   *      `executeNode` 会在这一步落 `node.interrupted`，正在改图的请求也会
   *      在回复落盘后退出；这是「继续」时能让节点重新被调度的前提；
   *   4. 最后返回/写事件：状态是派生的，它必须反映前几步的真实结果。
   *
   * `/pause` 与 `/stop` 共用这一条路径，避免出现界面显示暂停而 Agent 继续跑完。
   */
  async function hardStopRun(runId: string): Promise<{ cancelledAgents: number; status: string }> {
    // 没有在推进的链路也照样往下走：进程可能只是上一轮遗留的，
    // 对用户来说停止是幂等的，不是「必须先有活跃链路」。
    const pausingSupervised=Boolean(store.snapshot.runs[runId]?.supervisor);
    if(pausingSupervised){supervisorPausing.add(runId);reviewPm.cancel(runId);supervisorQueue.cancel(runId);supervisorTurns.get(runId)?.abort();}
    const task = advancing.get(runId) ?? planning.get(runId);
    task?.controller.abort();
    planRechecks.get(runId)?.abort();
    nodeDialogues.stopRun(runId);
    const turns = [...(coordinatorTurns.get(runId) ?? [])];
    for (const turn of turns) turn.controller.abort();
    for (const turn of roleTurns.values()) {
      if (turn.runId === runId) turn.controller.abort();
    }

    // 先落暂停事实，再去做清理。
    //
    // 这个顺序是被真实体验逼出来的：先 cancel 再等结算，一旦进程杀不掉、
    // 或者节点还在长时间执行，`run.paused` 就迟迟写不下去，用户点完停止
    // 看到界面一动不动，会以为整个停止是假的。状态是给人看的第一反馈，
    // 它必须立刻反映「编排器已经不再推进这个运行」这件事——而这在 abort
    // 返回的那一刻就已经成立了，与进程能不能杀掉无关。
    const pauseSlot=pausingSupervised?await acquireAmendSlot(runId):undefined;
    try{await store.emit({ type: 'run.paused', at: now(), runId });}
    finally{supervisorPausing.delete(runId);pauseSlot?.();}

    // cancel 是可选能力：实现方没有它时数量就是 0，绝不假装停掉了什么
    let cancelledAgents = 0;
    if (runner.cancel) {
      try {
        cancelledAgents = await runner.cancel({ runId });
      } catch (error) {
        // 终止出错不能让「停止」整体失败：调度已经中止，暂停事实也已落下。
        // 但数量保持 0——没被确认终止的进程一律不算数。
        app.log.warn({ err: error, runId }, '终止 Agent 进程时出错');
      }
    }

    if (cancelledAgents === 0 && options.registry) {
      // 兜底：runner 的进程表里没找到句柄（键对不上、或者进程已经被接管），
      // 就按登记表把这个 run 名下还活着的子进程一并终止。
      // 用户按下停止意味着「不要再烧了」，此时宁可多做一步清理。
      try {
        const reaped = await options.registry.reap({
          shouldReap: (record) => record.runId === runId,
        });
        cancelledAgents = reaped.terminated.length;
      } catch (error) {
        app.log.warn({ err: error, runId }, '按登记表终止 Agent 进程时出错');
      }
    }

    if (cancelledAgents === 0) {
      // 明确记一笔：用户以为停了，实际可能还有进程在烧。这条日志是排查入口。
      app.log.warn(
        { runId, hasTask: Boolean(task) },
        '停止请求没有确认终止任何 Agent 进程',
      );
    }

    // 给已中止的链路一点时间把在跑的节点结算成 interrupted（它自己发事实，
    // 这里不补），并让进行中的改图请求退出；等不到也无妨，状态已经是 paused。
    const pending: Promise<void>[] = turns.map((turn) => turn.done.catch(() => {}));
    if (task) pending.push(task.done.catch(() => {}));
    if (pending.length) {
      await Promise.race([
        Promise.all(pending).then(() => undefined),
        new Promise<void>((resolve) => {
          // unref：这个兜底计时器不该独自把进程钉住（测试退出时尤其明显）
          setTimeout(resolve, STOP_SETTLE_TIMEOUT_MS).unref();
        }),
      ]);
    }

    const next = store.snapshot.runs[runId];
    return {
      cancelledAgents,
      status: next ? deriveRunStatus(next) : 'paused',
    };
  }

  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/pause',
    async (request, reply) => {
      if (!store.snapshot.runs[request.params.id]) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      // 暂停与停止同义：都是硬暂停，不能只写 pausedAt 而让 Agent 继续跑。
      await hardStopRun(request.params.id);
      return { ok: true };
    },
  );

  /**
   * 重试失败的节点。
   *
   * 执行阶段卡死的运行（有节点失败、也没有任何就绪节点）在事实层是 `failed`，
   * 但它跟「拆解失败」不是一回事：图是好的，只是没人能往下跑。这种运行给一个
   * 「继续」按钮没有意义——没有就绪节点可调度，点了什么都不会发生。
   *
   * 所以恢复动作是「把挂掉的节点重置回可调度状态，再推进一次」。重置会连带
   * 作废它们已经跑完的下游，这一点如实报给调用方，别让人以为只是重跑一个节点。
   */
  const retryReceipts=new RetryReceipts(async id=>{
    const root=store.projectWorkspace(id);
    return root?projectRunPath(root,id,'retry-receipts.json'):ownedPath(dirname(resolve(options.logPath)),'retry-receipts',id+'.json');
  });
  registerRetryReceipts(app,retryReceipts,({id,nodeId})=>Object.hasOwn(store.snapshot.runs,id)&&Object.hasOwn(store.snapshot.runs[id]!.nodes,nodeId));
  // A PM rescue holds the amendment slot and revalidates affected workers.
  // Unrelated tasks in the same wave cannot invalidate its local evidence.
  const previewSelected=(run:RunFacts,id:string,incident=false)=>retryPreview(store.snapshot,run,id,
    (!incident && advancing.has(run.id))||retrying.has(run.id)||[id,...downstreamIds(run,id)].some(n=>resetHasWorker(run,n)),
    'retry',findAgent(run.nodes[id]?.agentId,catalog));
  async function verifyPartialPublication(run:RunFacts,id:string,status:string) {
    if(!partialDeliveryFailure(run,id) || workspaceMode!=='git' || !run.workspaceRoot)return false;
    const workspace=workspaceFor(run);
    if(!(workspace instanceof GitWorktreeWorkspace))return false;
    const node=run.nodes[id]!;
    if(scopeRepairCandidate(run,id) && status!=='clean')return false;
    if(revisedScope(run,id,store.eventsForRun(run.id))){
      if(status!=='changes'||!store.projectWorkspace(run.id))return false;
      return verifyRevisedScope(run,id,store.eventsForRun(run.id),workspace,
        await ownedPath(worktreeRootFor(run.workspaceRoot,true),run.id,id));
    }
    if(rateLimitedFailure(node.failureReason) || transientProviderFailure(node.failureReason) || (!node.publication && !node.publishedCommit && Array.isArray(node.recovery?.recoveryMissing))){
      if(!node.recovery || !['clean','changes'].includes(status))return false;
      const recovery=node.recovery, missing=recovery.recoveryMissing;
      // Older or partially inspected snapshots cannot prove that an unrecorded path
      // was absent. Do not schedule an automatic rescue over later user additions.
      if(!Array.isArray(missing) || node.deliverables?.some(d=>d.kind==='remove') || recovery.fileCount!==recovery.files.length)return false;
      const declared=node.deliverables?.map(d=>d.path)??[];
      const observed=[...recovery.files.map(f=>f.path),...missing];
      if(observed.length!==declared.length || new Set(observed).size!==declared.length ||
         !observed.every(path=>typeof path==='string'&&declared.includes(path)))return false;
      const savedRoot=await projectRunPath(run.workspaceRoot,run.id,'evidence','recovery',id,recovery.revision);
      return workspace.matchesRecovery(run.id,id,savedRoot,recovery.files,missing);
    }
    if(status!=='clean')return false;
    const history=store.eventsForRun(run.id);
    let saved=false;
    for(let i=history.length-1;i>=0;i--){
      const e=history[i]!;
      if(!('nodeId' in e) || e.nodeId!==id)continue;
      if(e.type==='node.started'||e.type==='node.reset')break;
      if(e.type==='node.recovery.saved')saved=e.delivery.revision===run.nodes[id]!.recovery?.revision;
      if(e.type==='node.published' && saved){
        try{await workspace.resumePublished(run.id,id,e.commit);return true;}
        catch{return false;}
      }
    }
    return false;
  }
  async function evidencePreview(run:RunFacts,id:string,incident=false) {
    const preview=previewSelected(run,id,incident);
    const node=run.nodes[id]!;
    const blocked={...preview,overrideAllowed:false};
    if(!preview.allowed || workspaceMode!=='git' || node.type!=='implement' ||
       !node.dispatch || node.dispatch.at!==node.startedAt || !run.workspaceRoot) return blocked;
    const workspace=workspaceFor(run);
    if(!(workspace instanceof GitWorktreeWorkspace))return blocked;
    // 只核验节点声明的交付物；node.files 是可写范围（可能含通配符），不是产物清单。
    const paths=[...new Set(node.deliverables?.map(d=>d.path)??[])];
    // Historical nodes may have no declared deliverables at all. This is not an I/O failure.
    if(!paths.length)return blocked;
    const scope=revisedScope(run,id,store.eventsForRun(run.id));
    const evidence=await workspace.retryEvidence(run.id,id,paths,node.files ?? [],
      incident && missingDelivery(node) ? new Set(node.recovery!.files.map(f=>f.path)) : undefined);
    const interruptedArtifacts={status:evidence.status,...('count' in evidence && {count:evidence.count}),
      ...('reason' in evidence && {reason:evidence.reason})};
    const token=createHash('sha256').update(JSON.stringify([preview.token,evidence])).digest('hex');
    if(evidence.status==='conflict')return {...blocked,token,interruptedArtifacts,
      cleanupCandidates: confirmedCleanupPaths([node.failureReason]),
      allowed:false,overrideAllowed:false,
      blockReason:`工作区归属或文件状态存在冲突，请人工核对后再试：${evidence.reason}`};
    // Without a complete fingerprint an unchanged token cannot attest to unchanged files.
    // It can still be retried after an explicit human override.
    if(evidence.status==='unavailable')return {...blocked,token,interruptedArtifacts,allowed:false,overrideAllowed:true,
      blockReason:`无法完整核验声明产物，已暂停重跑：${evidence.reason} 请检查工作区、文件权限和核验范围（最多 128 个文件、合计 32 MiB）后刷新，或人工确认未核验重跑。`};
    if (pmOnly(run) && node.recovery && partialDeliveryFailure(run,id) &&
        !await verifyPartialPublication(run,id,evidence.status)) return {...blocked,token,interruptedArtifacts,allowed:false,overrideAllowed:false,
      blockReason:'原恢复快照与当前工作区不一致，或不能核实未交付文件；已保留现场，请先核对原会话和本地改动。'};
    if(scope){
      if(handoffBusy(run)||isHeld(run,id)||preview.execution?.modelChange!=='same'||
         preview.nodes.some(n=>n.effect==='invalidate')||
         store.snapshot.approvals.some(a=>a.runId===run.id&&[id,...downstreamIds(run,id)].includes(a.nodeId))||
         !await verifyPartialPublication(run,id,evidence.status))
        return {...blocked,token,interruptedArtifacts,allowed:false,blockReason:'浏览器范围已调整，但原模型、审批或留存产物无法核验。'};
      return {...blocked,token,interruptedArtifacts,browserScopeRecovery:true as const};
    }
    return {...blocked,token,interruptedArtifacts,...(incident && 'ownPartialAdditions' in evidence && evidence.ownPartialAdditions && {ownPartialAdditions:true as const})};
  }
  app.get<{Params:{id:string;nodeId:string}}>('/api/runs/:id/nodes/:nodeId/retry-preview',async (request,reply)=>{
    if (store.recoveryIssue(request.params.id)) return reply.code(409).send(recoveryConflict);
    const run=store.snapshot.runs[request.params.id];
    if(!run) return reply.code(404).send({error:'run_not_found'});
    if(!Object.hasOwn(run.nodes,request.params.nodeId)) return reply.code(404).send({error:'node_not_found'});
    return evidencePreview(run,request.params.nodeId);
  });
  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/retry-failed',
    async (request, reply) => {
      const runId = request.params.id;
      const run = store.snapshot.runs[runId];
      if (!run) return reply.code(404).send({error:'run_not_found'});

      const options = z.object({
        nodeId: z.string().min(1).optional(),
        previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        requestId: z.string().uuid().optional(),
        allowUnverified: z.boolean().optional(),
        reason: z.string().trim().min(1).max(600).optional(),
        cleanupPaths: retryCleanupPathsSchema,
      }).strict().safeParse(request.body ?? {});
      if (!options.success) return reply.code(400).send({ error: 'invalid_retry_scope' });
      const selected = options.data.nodeId;
      const selectedRetryable = Boolean(selected && options.data.previewToken && run.nodes[selected]?.failureReason && retryableFailedNode(run, selected, {allowRecovery:partialDeliveryFailure(run,selected)}));
      if(pmOnly(run) && !selectedRetryable){
        // Only the host's export of an ALREADY MERGED result may be retried here; never reset a worker.
        const failed=Object.values(run.nodes).filter(n=>n.failureReason);
        if(Object.keys(options.data).length || !failed.length || !failed.every(n=>n.action==='merge' && n.mergeReceipt))
          return reply.code(409).send(pmOnlyError);
      }
      if (selected && !Object.hasOwn(run.nodes, selected)) return reply.code(404).send({ error: 'node_not_found' });
      if(options.data.previewToken && !selected)return reply.code(400).send({error:'invalid_retry_scope'});
      if(options.data.allowUnverified===true && !selected)
        return reply.code(409).send({error:'retry_blocked',message:'人工确认未核验重跑必须指定具体节点并提交最新预览。'});
      const allowUnverified=options.data.allowUnverified===true;
      if(options.data.requestId){
        if(!selected||!options.data.previewToken)return reply.code(400).send({error:'invalid_receipt_scope'});
        const action={nodeId:selected,previewToken:options.data.previewToken,
          ...(allowUnverified&&{allowUnverified:true}),
          ...(options.data.reason&&{reason:options.data.reason}),
          ...(options.data.cleanupPaths&&{cleanupPaths:options.data.cleanupPaths})};
        // Reuse the local retry checks without recursively requesting another receipt.
        const result=await retryReceipts.execute(runId,options.data.requestId,action,async()=>{
          const actor=request.headers['x-actor'];
          const inner=await app.inject({method:'POST',url:'/api/runs/'+encodeURIComponent(runId)+'/retry-failed',payload:action,
            ...(typeof actor==='string'&&{headers:{'x-actor':actor}})});
          if(inner.statusCode>=500)return {state:'unknown',message:'服务未能确认最终结果，请核对节点记录；不会自动再试。'};
          const body=inner.json();
          if(inner.statusCode>=400)return {state:'failed',message:typeof body.message==='string'?body.message.slice(0,600):'请求未通过本地重跑校验，请重新预览。'};
          const target=store.snapshot.runs[runId]?.nodes[selected];
          if(target?.failureReason)return {state:'failed',message:'本次执行仍未通过：'+target.failureReason.slice(0,500)};
          if(target?.finishedAt)return {state:'succeeded',message:'此节点本次执行已完成。不代表整次运行或全部业务验收已通过。'};
          return {state:'unknown',message:'已处理请求，但没有该节点完成的证据，请查看节点记录。'};
        });
        if(result.kind==='conflict')return reply.code(409).send({error:'request_id_conflict',message:'这个请求编号已用于另一项确认。'});
        if(result.kind==='limit')return reply.code(409).send({error:'receipt_limit',message:'本次运行的操作回执已达上限，请新建迭代。'});
        return {receipt:result.receipt,reused:result.kind==='existing',ok:result.receipt.state==='succeeded'};
      }
      let overrideAccepted=false;
      let resumeBrowserScope=false;
      if(selected){
        let preview=await evidencePreview(run,selected);
        if(pmOnly(run) && run.nodes[selected]?.recovery &&
            (!('interruptedArtifacts' in preview) || !preview.allowed ||
             preview.nodes.some(n=>n.effect==='invalidate') || !(await verifyPartialPublication(run,selected,preview.interruptedArtifacts.status))))
          return reply.code(409).send({error:'retry_blocked',message:'恢复文件或发布工作区已变化，保留原现场。'});
        if(store.snapshot.runs[runId]!==run)
          return reply.code(409).send({error:'retry_preview_stale',message:'运行已变化，请重新预览。'});
        if(options.data.previewToken && options.data.previewToken!==preview.token)
          return reply.code(409).send({error:'retry_preview_stale',message:'运行已变化，请重新预览。'});
        // A preview token authenticates the exact dirty state the user saw. A
        // retry request may additionally confirm one literal orphan from the
        // failed CLI attempt; clean only then, and re-read evidence afterwards.
        if(!preview.allowed) {
          const cleanupPaths=confirmedCleanupPaths([
            ...(options.data.cleanupPaths ?? []), options.data.reason,
            run.nodes[selected]?.failureReason,
          ]);
          if (cleanupPaths.length) {
            const problem=await checkControlWorkspace(run,[selected],options.data.reason,cleanupPaths);
            if (problem) return reply.code(409).send({error:'workspace_recovery_required',message:problem});
            preview=await evidencePreview(run,selected);
          }
        }
        if(!preview.allowed && allowUnverified){
          if(!options.data.previewToken)
            return reply.code(409).send({error:'retry_preview_stale',message:'未核验重跑需要先获取并提交最新预览。'});
          if(preview.overrideAllowed===true)overrideAccepted=true;
          else return reply.code(409).send({error:'retry_blocked',message:preview.blockReason});
        }
        resumeBrowserScope=Boolean(run.pausedAt && options.data.previewToken && !allowUnverified &&
          'browserScopeRecovery' in preview && preview.browserScopeRecovery===true && preview.allowed);
        if(!preview.allowed && !overrideAccepted)
          return reply.code(409).send({error:'retry_blocked',message:preview.blockReason});
      }
      const failed = Object.values(run.nodes).filter(
        (node) => node.failureReason !== undefined && (!selected || node.id === selected),
      );
      if (failed.length === 0) {
        return reply.code(409).send({
          error: 'no_failed_nodes',
          message: '这个运行没有失败的节点可重试',
        });
      }

      if(run.supervisor && ((run.pausedAt&&!resumeBrowserScope) || run.completedAt || run.supervisor.awaitingConfirmation || failed.some(node=>archivedSupervisorNode(run,node.id))))
        return reply.code(409).send({error:'protected_version',message:'已暂停或已交付的节点不能原地重跑。'});
      if(!selected && failed.some(node=>previewSelected(run,node.id).protectDelivered))
        return reply.code(409).send({error:'delivered_version_protected',message:'已交付的版本不能原地重跑，请新建迭代。'});
      if(!selected){
        const checked=await Promise.all(failed.map(node=>evidencePreview(run,node.id)));
        const denied=checked.find(p=>!p.allowed);
        if(denied||store.snapshot.runs[runId]!==run)return reply.code(409).send({error:'retry_blocked',message:denied?.blockReason??'运行已变化，请重新预览。'});
      }
      const currentRun=run;
      const affected = new Set(failed.flatMap((node) => [node.id, ...downstreamIds(currentRun, node.id)]));
      if ([...affected].some((id) => resetHasWorker(run, id)) || advancing.has(runId) || retrying.has(runId)) {
        return reply.code(409).send({ error: 'recovery_busy', message: '返工路径上仍有任务在处理，请稍后再试。' });
      }
      if (selected && !run.nodes[selected]!.dependsOn.every((id) =>
        run.nodes[id] && deriveNodeStatus(run, run.nodes[id]!) === 'completed')) {
        return reply.code(409).send({ error: 'dependencies_pending', message: '请先修复上游任务。' });
      }
      retrying.add(runId);
      if(resumeBrowserScope)scopeResumeBusy.add(runId);
      try {
      const finishedCount = (): number =>
        Object.values(store.snapshot.runs[runId]!.nodes).filter(
          (node) => node.finishedAt !== undefined,
        ).length;

      // 重置会连带作废失败节点已经跑完的下游，这个数量要如实报出去：
      // 用户以为「只重跑这一两个」，实际会往回退好几个节点
      const before = finishedCount();

      // Explicit scoped retry is also the user's resume action. Do not enter
      // ordinary /resume's scheduler before the selected target has finished.
      if(resumeBrowserScope){
        if(!selected||!run.pausedAt||store.snapshot.runs[runId]!==run)return reply.code(409).send({error:'retry_preview_stale'});
        await store.emit({type:'run.resumed',at:now(),runId});
        if(store.snapshot.runs[runId]?.pausedAt)return reply.code(409).send({error:'retry_blocked',message:'用户已重新暂停，本次续跑未启动。'});
      }

      for (const node of failed) {
        await store.emit({
          type: 'node.reset',
          at: now(),
          runId,
          nodeId: node.id,
          reason: node.mergeReceipt ? '重试交付导出'
            : overrideAccepted && node.id === selected ? '未核验声明产物后重跑'
            : '重试失败节点',
          ...(node.mergeReceipt && { retryDelivery: true }),
        });
      }

      const invalidatedNodes = Math.max(0, before - finishedCount());

      // 重置后立刻推进：用户点这个按钮的意思就是「接着跑」
      if (selected) {
        const outcome = await runNode(runId, selected, buildAdvanceDeps());
        if (!outcome.ok) return reply.code(409).send({ error: 'retry_blocked', message: outcome.reason });
        // A supervised automatic wave must continue after a successful one-node
        // repair. Direct/manual retries stay local. Never override a pause.
        const latest=store.snapshot.runs[runId];
        scopeResumeBusy.delete(runId);
        if(run.supervisor && (delegated(run) || run.nodes[selected]?.dispatch?.trigger==='automatic') &&
           latest?.supervisor && !latest.pausedAt && !latest.completedAt && latest.nodes[selected] &&
           deriveNodeStatus(latest,latest.nodes[selected]!)==='completed')void advance(runId);
      } else {
        void advance(runId);
      }

      return {
        ok: true,
        resetNodes: failed.length,
        invalidatedNodes,
        run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
      };
      } finally { scopeResumeBusy.delete(runId); retrying.delete(runId); }
    },
  );

  /**
   * 强制停止：中止调度、终止 Agent 进程、落一条 run.paused。
   *
   * 四步的顺序不是随便排的：
   *   1. 先 abort，保证不再派发新一批节点——否则刚停下的运行会被自己推出
   *      一个新节点，用户看到的是「点了停止它还在动」；
   *   2. 再 cancel，把已经在跑的进程请走（SIGTERM → 宽限 → SIGKILL）；
   *   3. 等已中止的链路结算完（`STOP_SETTLE_TIMEOUT_MS`）——在跑的
   *      `executeNode` 会在这一步落 `node.interrupted`，正是「继续」时能让
   *      该节点重新被调度的前提；
   *   4. 最后写事件：状态是派生物，它必须反映前几步的真实结果，不能预先宣称。
   *
   * 复用 run.paused 而不是新增事件类型：停止与暂停在事实层是同一件事——
   * 这个运行现在不由编排器推进了；区别只在有没有把正在跑的进程杀掉，
   * 而「有没有杀掉」属于这次请求的返回值，不是持久事实。
   */
  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/stop',
    async (request, reply) => {
      const runId = request.params.id;
      if (!store.snapshot.runs[runId]) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      const { cancelledAgents, status } = await hardStopRun(runId);
      return { ok: true, cancelledAgents, status };
    },
  );

  const originalRuntime = registerAppRuntime(app, store);
  const showcaseRuntime=registerShowcaseDelivery(app,store);
  const isRuntimeActive=(id:string)=>originalRuntime.isRuntimeActive(id)||showcaseRuntime.isRuntimeActive(id);
  const { isDeliveryActionActive } = registerDeliveryActions(app, store);
  registerPublishedFiles(app, store, runnerMode === 'real' ? 'real' : 'mock');
  registerVisualEvidence(app,store);
  registerWorkspacePreviews(app, (id) => store.snapshot.runs[id], (id) => store.projectWorkspace(id), store);
  registerDiffComments(app,store,artifactsFor,(run,id)=>!!run.supervisor && (Boolean(run.pausedAt || run.completedAt)||run.supervisor.awaitingConfirmation||archivedSupervisorNode(run,id)) || resetHasWorker(run,id)||retrying.has(run.id)||advancing.has(run.id)||deletingRuns.has(run.id),resolveActor);
  const resumeTransitions = new Map<string, Promise<void>>();
  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/resume',
    async (request, reply) => {
      const runId = request.params.id;
      if (!store.snapshot.runs[runId]) {
        return reply.code(404).send({ error: 'run_not_found' });
      }

      if(scopeResumeBusy.has(runId))return {ok:true};
      const pausedScope=store.snapshot.runs[runId]!;
      if(pausedScope.pausedAt && pausedScope.nodeOrder.some(id=>revisedScope(pausedScope,id,store.eventsForRun(runId))))
        return reply.code(409).send({error:'retry_scope_required',message:'浏览器范围已确认。请先在对应失败节点中核验原产物并重试；不会先启动其他节点。'});
      // 停止之后紧接着继续：上一条链路可能还在收尾，它的 signal 已经 abort。
      // 必须先等它让位，否则 startAdvance 会把那条已中止的链路复用回来，
      // 表现为「点了继续，什么都没发生」。正常在跑的链路不动它。
      //
      // 这里能续上的前提是 stop 那次已经让被打断的节点落下 `node.interrupted`
      // （投影层因此清空了它的 startedAt / finishedAt，节点回到 ready），
      // 所以下面的 advance 会把它当作一个没跑过的节点重新派发。
      const current = advancing.get(runId) ?? planning.get(runId);
      if (current?.controller.signal.aborted) {
        await current.done.catch(() => {});
      }

      // A concurrent double click should share one journal transition. A later click can
      // still kick the existing scheduler, but did not actually resume a paused run.
      let transition = resumeTransitions.get(runId);
      if (!transition && store.snapshot.runs[runId]?.pausedAt) {
        transition = store.emit({ type: 'run.resumed', at: now(), runId });
        resumeTransitions.set(runId, transition);
      }
      if (transition) {
        try {
          await transition;
        } finally {
          if (resumeTransitions.get(runId) === transition) resumeTransitions.delete(runId);
        }
      }
      const run = store.snapshot.runs[runId]!;
      if (run.planDraft) return { ok: true };
      if(run.frozenAt && run.supervisor && !run.pausedAt && !run.completedAt){
        const resumedAt=transition && store.eventsForRun(runId).filter(e=>e.type==='run.resumed').at(-1)?.at;
        // A pause correctly cancels pending work. Only an actual explicit resume can re-arm the
        // interrupted incidents; a restart, refresh or second click is not new authorization.
        const interrupted=resumedAt ? Object.values(run.nodes).filter(n=>n.finishedAt && n.failureReason &&
          !run.supervisor!.rescueUsed[n.id] && (rateLimitedFailure(n.failureReason)||transientProviderFailure(n.failureReason))) : [];
        for(const n of interrupted)supervisorQueue.enqueue({kind:'blocked',runId,nodeId:n.id,failureAt:n.finishedAt,
          key:'explicit-resume:'+resumedAt+':'+n.id+':'+n.finishedAt},dispatchSupervisor);
        const failed=Object.values(run.nodes).find(n=>staleMergeSource(run,n.id) || (!run.supervisor!.rescueUsed[n.id] && scopeRepairAllowed(run,n.id)));
        if(failed){
          supervisorQueue.enqueue({kind:'blocked',runId,nodeId:failed.id,key:'node.failed:'+failed.id+':'+failed.finishedAt},dispatchSupervisor);
          return {ok:true};
        }
        // Continue the normal scheduler as well: unrelated ready nodes need not wait for cooldown.
      }
      if (!run.frozenAt) {
        // 还没拆完的运行要继续拆，必须知道在哪儿建 planner 的 worktree。
        // 旧数据没记目录、服务也没配默认值时就只能拒绝——猜一个目录继续跑，
        // 等于替用户决定成果落在哪。
        const planningRoot = run.workspaceRoot || defaultWorkspaceRoot;
        if (!planningRoot) {
          return reply.code(409).send({
            error: 'workspace_missing',
            message: '这个运行没有记录目标目录（旧数据），无法继续拆解，请新建一个运行',
          });
        }
        startPlanning(runId, {
          goal: currentPlanningGoal(run),
          resumeReview: true,
          requestedAgentId: run.plannerAgentId,
          workspaceRoot: planningRoot,
          roles: { implementAgentId: run.implementAgentId, reviewAgentId: run.reviewAgentId },
        });
      } else {
        void advance(runId);
      }
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/advance',
    async (request, reply) => {
      const run = store.snapshot.runs[request.params.id];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      await advance(request.params.id);
      return deriveRunDetailWithIds(
        store.snapshot.runs[request.params.id]!,
        runEvents(request.params.id),
        resolveAgent,
      );
    },
  );

  /* ---------------------------------------------------------------- *
   * 节点级控制：单跑 / 停止 / 重置
   *
   * 粒度细到单个节点，是因为「整轮跑完再看」和「先跑这一个看看」是两种
   * 完全不同的工作节奏。为了重跑一个节点去新建一次运行，代价是把前面
   * 所有的执行事实一起丢掉。
   *
   * 单跑只执行一个节点，节点停止不暂停整轮。
   * 重置保留图结构。整轮推进和停止分别走 /advance 与 /stop。
   * ---------------------------------------------------------------- */

  /**
   * 这个节点现在有人在跑它吗。
   *
   * 两条判据都要看：`nodeInFlight` 覆盖「请求已登记、`node.started` 还没落盘」
   * 那一小段空窗；节点事实覆盖整轮推进派发出去的执行（它不经过这张表）。
   * 只看其中一个，都会在某些时刻得出「它没在跑」。
   */
  const nodeIsRunning = (run: RunFacts, nodeId: string): boolean => {
    if (nodeInFlight.has(nodeInFlightKey(run.id, nodeId))) {
      return true;
    }
    const node = run.nodes[nodeId];
    return node?.startedAt !== undefined && node.finishedAt === undefined;
  };

  const resetHasWorker = (run: RunFacts, id: string) => nodeInFlight.has(nodeInFlightKey(run.id, id)) ||
    (run.nodes[id] !== undefined && deriveNodeStatus(run, run.nodes[id]!) === 'running');
  app.post<{ Params: { id: string; nodeId: string } }>(
    '/api/runs/:id/nodes/:nodeId/run',
    async (request, reply) => {
      const { id: runId, nodeId } = request.params;
      const run = store.snapshot.runs[runId];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      if (!run.nodes[nodeId]) {
        return reply.code(404).send({ error: 'node_not_found' });
      }

      const node = run.nodes[nodeId]!;
      if (node.action === 'merge' && !node.dependsOn.every((id) =>
        run.nodes[id] && deriveNodeStatus(run, run.nodes[id]!) === 'completed')) {
        return reply.code(409).send({ error: 'merge_dependencies_pending', message: '请先完成合并节点依赖的任务和审批' });
      }

      // 同步跑完这一个节点再返回：一次执行就是这个请求的全部意义，
      // 提前 200 只会让调用方以为它已经跑完了。重复派发由 runNode 内部的
      // 标记互斥挡成 409——那是全进程唯一的一张表，与这里会不会并发无关。
      const result = await runNode(runId, nodeId, buildAdvanceDeps());
      if (!result.ok) {
        // 走到这里只剩「互斥命中」一种可能（运行与节点已经在上面 404 过）。
        // 与 404 分开报，前端才能说「等一等」而不是「这个节点不存在」。
        return reply.code(409).send({
          error: result.code ?? 'node_running',
          message: result.reason ?? '该节点正在执行',
        });
      }

      const next = store.snapshot.runs[runId]!;
      // 单跑也能收尾整轮：最后一个节点如果是靠单跑跑完的，运行必须落
      // run.completed，否则它会永远停在「运行中」——派生状态只看事实，
      // 没人替它下这个结论。
      const settlement=runSettlementEvent(next,now());
      if(settlement)await store.emit(settlement);

      return {
        ok: true,
        run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
      };
    },
  );

  async function interruptWorker(run: RunFacts, nodeId: string) {
    const runId = run.id;
    // Fence late results first. A scheduler interruption is not a process-exit receipt.
    await store.emit({
      type: 'node.interrupted',
      at: now(),
      runId,
      nodeId,
      reason: '用户停止了该节点',
    });

    // 再尽力终止进程。返回值是**确认**终止的数量，不是发出去的请求数。
    let cancelled = false;
    if (runner.cancel) {
      try {
        cancelled = (await runner.cancel({ runId, nodeId })) > 0;
      } catch (error) {
        // 终止出错不能让这个接口整体失败，但也不能假装停掉了什么：
        // cancelled 保持 false，真实结局由执行层的 cancelled 说明。
        app.log.warn({ err: error, runId, nodeId }, '终止节点 Agent 时出错');
      }
    }

    // runner 的进程表只认识本次进程生命周期里拉起的 Agent。服务重启过、
    // 或者句柄因为别的原因丢了，它就会返回 0——而进程可能还在烧。
    // 这时用登记表按 pid 兜底，这是「停止」唯一能在重启后依然有效的手段。
    if (!cancelled && options.registry) {
      try {
        const reaped = await options.registry.reap({
          shouldReap: (record) =>
            record.runId === runId && record.nodeId === nodeId,
        });
        cancelled = reaped.terminated.length > 0;
      } catch (error) {
        app.log.warn(
          { err: error, runId, nodeId },
          '按登记表终止节点 Agent 时出错',
        );
      }
    }

    if (!cancelled) {
      app.log.warn(
        { runId, nodeId },
        '停止节点时没有确认终止任何 Agent 进程（可能已经没有进程在跑）',
      );
    }

    if (run.supervisor) await replyToConversation(runId,
      '节点 ' + nodeId + (cancelled ? ' · 执行端已确认终止。' : ' · 调度已中断，未收到 CLI 退出确认。请检查本机进程后再重跑。'));
    return cancelled;
  }

  app.post<{ Params: { id: string; nodeId: string } }>(
    '/api/runs/:id/nodes/:nodeId/stop',
    async (request, reply) => {
      const { id: runId, nodeId } = request.params;
      const run = store.snapshot.runs[runId];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      if (!run.nodes[nodeId]) {
        return reply.code(404).send({ error: 'node_not_found' });
      }

      const cancelled = await interruptWorker(run,nodeId);
      const next = store.snapshot.runs[runId]!;
      return {
        ok: true,
        cancelled,
        run: deriveRunDetailWithIds(next, runEvents(runId), resolveAgent),
      };
    },
  );

  const resetBusy = (run:RunFacts,nodeId:string) =>
    Boolean(run.supervisor && (run.pausedAt||run.completedAt||run.supervisor.awaitingConfirmation||archivedSupervisorNode(run,nodeId))) ||
    advancing.has(run.id) || retrying.has(run.id) || resetting.has(run.id) || amendChains.has(run.id) ||
    [nodeId,...downstreamIds(run,nodeId)].some(id=>resetHasWorker(run,id));
  app.get<{ Params:{id:string;nodeId:string} }>(resetRoute+'-preview', async (request,reply)=>{
    const {id,nodeId}=request.params;
    if (store.recoveryIssue(id)) return reply.code(409).send(recoveryConflict);
    if (!Object.hasOwn(store.snapshot.runs,id)) return reply.code(404).send({error:'run_not_found'});
    const run=store.snapshot.runs[id]!;
    if (!Object.hasOwn(run.nodes,nodeId)) return reply.code(404).send({error:'node_not_found'});
    reply.header('Cache-Control','no-store');
    return retryPreview(store.snapshot,run,nodeId,resetBusy(run,nodeId),'reset');
  });
  app.post<{ Params: { id: string; nodeId: string } }>(
    resetRoute,
    async (request, reply) => {
      const { id: runId, nodeId } = request.params;
      const run = Object.hasOwn(store.snapshot.runs,runId) ? store.snapshot.runs[runId] : undefined;
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      if (!Object.hasOwn(run.nodes, nodeId)) return reply.code(404).send({error:'node_not_found'});
      const parsed = resetNodeBodySchema.safeParse(request.body);
      if (!parsed.success) {
        if (resetBusy(run, nodeId)) return reply.code(409).send({error:'node_running',message:'节点正在执行，等它结束后再重置。'});
        return reply.code(400).send({error:'reset_confirmation_required',message:'请先预览影响，再确认重置。'});
      }
      const { previewToken, requestId, reason, cleanupPaths } = parsed.data;
      const result = await retryReceipts.execute(runId, requestId, {
        operation:'reset', nodeId, previewToken, reason,
        ...(cleanupPaths&&{cleanupPaths}),
      }, async () => {
        // Reserve before reading the latest facts. A receipt is not permission to
        // apply an old snapshot, and the only side effect here is a reset event.
        const latest = store.snapshot.runs[runId];
        if (!latest || !Object.hasOwn(latest.nodes,nodeId) || resetBusy(latest,nodeId) ||
            (mutationCounts.get(runId) ?? 0) > (resetRequests.get(runId) ?? 0)) {
          return {state:'failed',message:'运行正在变化，请等待处理完成后重新预览。'};
        }
        const preview = retryPreview(store.snapshot,latest,nodeId,false,'reset');
        if (preview.token !== previewToken) return {state:'failed',message:'运行版本或影响范围已变化，请重新预览。'};
        if (!preview.allowed) return {state:'failed',message:preview.blockReason ?? '当前不能重置。'};
        const cleanupCandidates=confirmedCleanupPaths([
          ...(cleanupPaths ?? []), reason, latest.nodes[nodeId]?.failureReason,
        ]);
        const recoveryProblem=await checkControlWorkspace(latest,[nodeId],reason,cleanupCandidates);
        if (recoveryProblem) return {state:'failed',message:recoveryProblem};
        const invalidatedNodes = preview.nodes.filter(n=>n.effect==='invalidate').length;
        resetting.add(runId);
        try {
          await store.emit({type:'node.reset',at:now(),runId,nodeId,reason});
          return {state:'succeeded',invalidatedNodes,
            message:'已重置此节点，作废 '+invalidatedNodes+' 个下游节点的状态。未启动执行。'};
        } finally { resetting.delete(runId); }
      });
      if (result.kind==='conflict') return reply.code(409).send({error:'request_id_conflict',message:'此编号已用于另一项确认。'});
      if (result.kind==='limit') return reply.code(409).send({error:'receipt_limit',message:'操作回执已达上限，请新建迭代。'});
      const {receipt} = result;
      const response = {receipt,reused:result.kind==='existing',ok:receipt.state==='succeeded'};
      if (receipt.state==='failed') return reply.code(409).send({...response,error:'reset_rejected',message:receipt.message});
      if (!response.ok) return response;
      const invalidatedNodes = receipt.invalidatedNodes ?? 0;
      return {...response,resetNodes:invalidatedNodes+1,invalidatedNodes,
        run:deriveRunDetailWithIds(store.snapshot.runs[runId]!,runEvents(runId),resolveAgent)};
    },
  );

  /* ---------------------------------------------------------------- *
   * 编排器对话：把一句话落成事实，再决定它是「改图」还是「重拆」
   * ---------------------------------------------------------------- */

  /**
   * 最近几轮编排器对话，按落盘顺序。
   *
   * 只取 `orchestrator.message`：系统行（拆解开始/失败、改图结果）是派生视图，
   * 不是人说过的话，拼进 prompt 只会让 Agent 以为有人在跟它对话。
   */
  function recentConversation(runId: string): ConversationMessage[] {
    const messages: ConversationMessage[] = [];
    for (const event of store.eventsForRun(runId)) {
      if (event.type === 'orchestrator.message') {
        messages.push(event);
      }
    }
    return messages;
  }

  /** 把编排器的一句话落成事实。回复与用户消息走同一条通道，界面只有一个来源。 */
  async function replyToConversation(runId: string, text: string, supervisorAction?: SupervisorAction): Promise<void> {
    await store.emit({
      type: 'orchestrator.message',
      at: now(),
      runId,
      role: 'orchestrator',
      text,
      ...(supervisorAction && { supervisorAction }),
    });
  }

  // One validated authority for PM proposals and explicit human confirmations. The
  // model adapter has no HTTP client for these routes, and cannot set actor.
  const pendingAmendments=new PendingSupervisorAmendments();
  const supervisorPausing = new Set<string>();
  const supervisorTurns = new Map<string,AbortController>();
  const supervisorQueue = new SupervisorTriggerQueue();

  // Reset and manual disposition cannot silently throw away a failed CLI's
  // unpublished output. Use the same bounded Git inspection as the established
  // failure recovery route; cleanup is permitted only when the caller supplied
  // an explicit human confirmation and a literal orphan path.
  async function checkControlWorkspace(
    run:RunFacts,
    ids:string[],
    confirmationReason?:string,
    cleanupPaths?:readonly string[],
  ):Promise<string|undefined>{
    if(workspaceMode!=='git')return;
    for(const id of ids){
      const node=run.nodes[id];
      if(!node||node.type!=='implement'||!(node.failureReason||node.interruptedAt||node.publication))continue;
      if(node.publication)return '节点 '+id+' 有尚未核对的发布记录，请先通过恢复入口续交或处置。';
      // Before-dispatch errors do not own a native worktree. An interrupted
      // attempt can have its dispatch cleared on replay: its workspace still matters.
      if(!node.dispatch&&!node.interruptedAt)continue;
      const workspace=workspaceFor(run), paths=[...new Set(node.deliverables?.map(d=>d.path)??[])];
      if(!(workspace instanceof GitWorktreeWorkspace)||!run.workspaceRoot||!paths.length)
        return '无法核对节点 '+id+' 的遗留工作区，请先在失败重试／产物恢复入口处理。';
      const confirmed=confirmedCleanupPaths([
        ...(cleanupPaths ?? []), confirmationReason,
        ...(confirmationReason ? [node.failureReason] : []),
      ]);
      if (confirmed.length) {
        const cleanup=await workspace.cleanupFailedAttempt(run.id,id,confirmed,paths,node.startedAt);
        if(cleanup.status==='conflict' || cleanup.status==='unavailable')
          return '节点 '+id+' 的清理失败，无法安全重跑失败尝试：'+cleanup.reason;
      }
      const evidence=await workspace.retryEvidence(run.id,id,paths,node.files ?? []);
      if(evidence.status!=='clean')return '节点 '+id+' 的遗留产物尚未确认：'+
        ('reason' in evidence?evidence.reason:'存在未发布的声明交付文件')+'。工作区已保留，请先使用产物恢复或显式失败重试。';
    }
  }
  /** Start one task that a PM start request named. The request itself is the
   * receipt; this is the executor behind it. A refused start is logged, never
   * swallowed, and the node's own events stay the only truth about the run. */
  function startDispatchedNode(runId: string, nodeId: string): void {
    void runNode(runId, nodeId, buildAdvanceDeps()).then(result => {
      if (!result.ok) log.warn('启动命令未能开始节点', { runId, nodeId, reason: result.reason });
    }).catch((error: unknown) => log.warn('启动命令执行失败', { runId, nodeId, error }));
  }
  const submitSupervisor = supervisorCommands({
    store,now,catalog:()=>catalog,acquire:acquireAmendSlot,checkWorkspace:checkControlWorkspace,
    async checkDelivery(run) {
      // A supervisor signoff acknowledges durable output; it must never start
      // a worker, nor race a producer, review, mutation or pending PM turn.
      if(run.pausedAt && handoffBusy(run))return '仍有执行或状态变化，未签收。';
      const node = integratedNode(run.id);
      const root = store.projectWorkspace(run.id);
      const delivery = node?.delivery;
      if (node && delivery?.storage === 'project') {
        const readable = root && await deliveryDirectory(root, run.id, node.id, delivery, 'integrated')
          .then(folder => readableEvidence(folder, delivery)).catch(() => false);
        if (!readable) return '本地成品目录缺失或清单文件与记录不符。未签收，工作区已保留。';
      }
      const stamp = delivery?.archive;
      if (!stamp) return run.pausedAt ? '暂停记录缺少可核验的归档交付，未签收。' : undefined; // legacy normal confirmation behavior
      const path = await runArchive(run.id);
      if (!path || !validArchiveStamp(stamp, node?.mergeReceipt?.commit) ||
          await verifyArchiveIntegrity(path, stamp) !== 'matched') {
        return '签收前核验未通过，交付包缺失或与集成记录不符。未签收，工作区已保留。';
      }
      if(run.pausedAt){
        // Revalidate exact on-disk output and the actual published/review
        // refs before granting the narrowly scoped paused-final acknowledgement.
        try{
          if(!root||!node||!delivery||!node.mergeReceipt?.commit||!pausedFinalDeliveryReady(run,store.snapshot.approvals))
            return '当前冻结交付或人工审批已变化，未签收。';
          const ws=workspaceFor(run);
          if(!(ws instanceof GitWorktreeWorkspace))return '无法核实已集成的 Git 交付，未签收。';
          const nodes=Object.values(run.nodes);
          const published=nodes.flatMap(n=>n.publishedCommit?[{nodeId:n.id,commit:n.publishedCommit}]:[]);
          const reviews=nodes.flatMap(n=>n.externalReview?[{nodeId:n.id,head:n.externalReview.reviewHead,inputs:n.verifiedInputs??[]}]:[]);
          await ws.assertFrozenDelivery(run.id,node.mergeReceipt.commit,published,reviews);
          const folder=await deliveryDirectory(root,run.id,node.id,delivery,'integrated');
          const bytes=await runtimeArchive(path,stamp,node.mergeReceipt.commit);
          if(!bytes.size)return '交付内容为空，未签收。';
          for(const [name,content] of bytes){
            const file=await openSingleFile(join(folder,...name.split('/')),content.length);
            try{if(!(await file.readFile()).equals(content))return '本地成品内容与归档不符，未签收。';}finally{await file.close();}
          }
          const active=await options.registry?.list();
          if(active?.some(r=>r.runId===run.id&&(()=>{try{process.kill(r.pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}})())||handoffBusy(run)||store.snapshot.runs[run.id]!==run)
            return '签收核验期间出现运行进程或状态变化，未签收。';
        }catch{return '暂停交付的归档、发布版本或本地成品无法完整核验，未签收，工作区已保留。';}
      }
    },
    busy:(id,n)=>nodeInFlight.has(nodeInFlightKey(id,n)),
    paused:id=>supervisorPausing.has(id)||deletingRuns.has(id)||resetting.has(id)||retrying.has(id),
    retryEvidence:async(run,id)=>{
      const target=run.nodes[id]!;
      // A node that failed before any dispatch never ran an attempt, so there is
      // no workspace or declared output to verify and a plain retry is safe —
      // the same skip `checkControlWorkspace` already applies.  Only a real
      // dispatch that can no longer be tied to this attempt stays blocked.
      if(workspaceMode==='git' && target.type==='implement' && target.dispatch &&
         (!run.workspaceRoot||target.dispatch.at!==target.startedAt||!target.deliverables?.length))
        return {allowed:false,blockReason:'无法可靠核对该尝试的工作区及声明产物，需由用户处置。'};
      const p=await evidencePreview(run,id,true);
      if(target.recovery && (!('interruptedArtifacts' in p) || !(await verifyPartialPublication(run,id,p.interruptedArtifacts.status))))
        return {allowed:false,blockReason:'恢复文件或发布工作区未经核验，已保留现场。'};
      const ownPartial='ownPartialAdditions' in p && p.ownPartialAdditions===true;
      if('interruptedArtifacts' in p && p.interruptedArtifacts.status!=='clean' && !ownPartial &&
         !(target.recovery && (rateLimitedFailure(target.failureReason) || transientProviderFailure(target.failureReason))))
        return {allowed:false,blockReason:'工作区存在未被原恢复快照覆盖的改动，已保留文件，请先核对。'};
      if((scopeRepairCandidate(run,id) ? !scopeRepairAllowed(run,id) : p.nodes.some(n=>n.effect==='invalidate')) ||
         store.snapshot.approvals.some(a=>a.runId===run.id && (!a.supersededAt || !scopeRepairCandidate(run,id)) &&
           [id,...downstreamIds(run,id)].includes(a.nodeId)))
        return {allowed:false,blockReason:'补救将作废现有审批或执行事实，需要用户决定。'};
      const captureBlock=await localCaptureBlock(target);
      if(captureBlock)return {allowed:false,blockReason:captureBlock};
      return p;
    },
    schedule:id=>{
      const wave=advancing.get(id);
      if (!wave) { void advance(id); return; }
      // A command can now commit while unrelated workers are still settling.
      void wave.done.then(()=>{
        const latest=store.snapshot.runs[id];
        if(!wave.controller.signal.aborted && !supervisorClosing && latest && !latest.pausedAt &&
            !latest.completedAt && !supervisorPausing.has(id)) return advance(id);
      }).catch(error=>log.warn('调度接续失败',{error}));
    },
    dispatch:(id,nodeId)=>{ startDispatchedNode(id,nodeId); },
  });
  // Source commits, branches, history and revision-specific downloads stay in place. Only
  // host-enrolled, clean checkouts get retired; the same final receipt is safe to retry after a crash.
  let retentionClosing=false;
  function scheduleSignedCompaction(id:string, confirming=false) {
    if(retentionClosing || workspaceMode!=='git' || worktreeRootOverride || retiringRuns.has(id) ||
       !store.wasCreatedHere(id) || store.recoveryIssue(id)) return;
    const run=store.snapshot.runs[id], root=store.projectWorkspace(id);
    // Externally re-reviewed records remain available for later evidence audit and
    // iteration. Do not infer permission to retire those source checkouts from
    // the final signature (even when the workbench itself was restarted).
    if(run&&Object.values(run.nodes).some(n=>n.externalImplementation||n.externalReview))return;
    const plan=run && signedCheckoutPlan(run);
    if(!root || !plan)return;
    const free=()=>!retentionClosing && !deletingRuns.has(id) && !resetting.has(id) && !retrying.has(id) &&
      !isRuntimeActive(id) && !isDeliveryActionActive(id) && !nodeDialogues.pendingForRun(id) && (mutationCounts.get(id)??0)===(confirming?1:0) &&
      !handingOff.has(id) && !advancing.has(id) && !planning.has(id) && !amendChains.has(id) && !planControls.has(id) &&
      ![...roleTurns.values()].some(t=>t.runId===id) && !run.nodeOrder.some(n=>nodeInFlight.has(nodeInFlightKey(id,n))) &&
      !baseRunner.snapshot(id).waiting.length && !activity.entries.some(e=>e.runId===id && e.status==='running') &&
      !store.recoveryIssue(id) && store.snapshot.runs[id]===run;
    if(!free())return;
    // Reserve synchronously, before checking the asynchronous process registry.
    const task=(async()=>{
      try {
        // A durable native preview binding may still represent an application
        // launched outside the workbench, even before a new bridge is mounted.
        try{await lstat(await projectRunPath(root,id,'native-preview-binding.json'));return;}
        catch(e){if(!isMissing(e))return;}
        const records=await options.registry?.list();
        if(records?.some(r=>r.runId===id && (()=>{try{process.kill(r.pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}})()))return;
        const result=await compactSignedCheckouts(root,run,free);
        if(result.removed.length)app.log.info({run:id,removed:result.removed.length,retained:result.kept.length},'已签收工作区安全收纳；分支和交付均保留。');
      } catch { /* Unavailable status is not permission to delete. */ }
    })();
    retiringRuns.set(id,task);
    return task.finally(()=>retiringRuns.delete(id));
  }
  app.addHook('preClose',async()=>{retentionClosing=true;await Promise.allSettled([...retiringRuns.values()]);});
  function supervisorProfile(run:RunFacts) {
    const agent=findAgent(run.plannerAgentId,catalog);
    if(!agent || !controlledPmRunner(run,agent))return undefined;
    const model=delegated(run)&&agent.id==='codex'?'gpt-6-luna':run.roleModels?.plan??agent.defaultModel;
    if((agent.transport==='http-model' || restrictedOpenCode(agent)) && !model)return undefined;
    return {agent,agentId:agent.id,id:model,transport:agent.transport,reasoningEffort:delegated(run)&&agent.id==='codex'?'low':run.roleReasoning?.plan,
      openCode:restrictedOpenCode(agent)};
  }
  app.get<{Params:{id:string}}>('/api/runs/:id/supervisor',async(req,reply)=>{
    const run=Object.hasOwn(store.snapshot.runs,req.params.id)?store.snapshot.runs[req.params.id]:undefined;
    if(!run)return reply.code(404).send({error:'run_not_found'});
    const profile=supervisorProfile(run);
    const integration = integratedNode(run.id);
    reply.header('Cache-Control','no-store');
    const oversight = {
      stage: run.stage,
      paused: Boolean(run.pausedAt)&&!pausedFinalDeliveryReady(run,store.snapshot.approvals), completed: Boolean(run.completedAt),
      activeNodeIds: run.nodeOrder.filter(id => nodeInFlight.has(nodeInFlightKey(run.id, id))),
      failedNodeIds: run.nodeOrder.filter(id => run.nodes[id]?.failureReason),
      pendingApprovalIds: store.snapshot.approvals.filter(a => a.runId === run.id && a.status === 'pending').map(a => a.id),
      handlingEvent: supervisorTurns.has(run.id),
      projectEdit: !profile || !projectTurnWritable(run) ? 'unavailable' : 'host-checked',
      integration: integration && {
        nodeId: integration.id, commit: integration.mergeReceipt?.commit,
        revision: integration.delivery?.revision, archiveRecorded: Boolean(integration.delivery?.archive),
      },
    };
    return {...supervisorView(run),oversight,pendingAmendment:pendingAmendments.current(run),adapterStatus:!run.supervisor?'disabled':profile?'ready':'degraded',
      ...(run.supervisor&&!profile&&{degradedReason:'所选 PM 接入不可用、适配不受支持或服务地址已变化。监督与权限门禁仍保留；已确认的图可继续执行。'})};
  });

  registerTrialReception(app,{...trialReceptionDeps(),finalPm:{
    profile:run=>{
      const p=supervisorProfile(run);
      // Do not allow delegated-model override, fallback provider, or a new
      // writable worker. This lane only supports the verified native PM CLI.
      if(runnerMode!=='real'||!p||p.transport==='http-model'||p.openCode||!p.id||p.id!==run.roleModels?.plan||p.agentId!==run.plannerAgentId||p.reasoningEffort!==run.roleReasoning?.plan)return;
      return {agentId:p.agentId,model:p.id,reasoning:p.reasoningEffort};
    },
    invoke:async(run,profile,prompt)=>{
      const p=supervisorProfile(run);
      if(!p||p.id!==profile.model||p.agentId!==profile.agentId||p.reasoningEffort!==profile.reasoning||p.transport==='http-model'||p.openCode)return {};
      const scoped=controlledPmRunner(run,p.agent,p.reasoningEffort);if(!scoped)return {};
      let callId:string|undefined;
      const result=await scoped.run({runId:run.id,nodeId:'supervisor:final-delivery',agentId:profile.agentId,model:profile.model,reasoningEffort:profile.reasoning,prompt,
        bin:p.agent.launch.bin,argv:[],cwd:run.workspaceRoot??'',timeoutMs:Math.max(30000,Math.min(900000,p.agent.timeoutMs)),
        signal:AbortSignal.timeout(Math.max(30000,Math.min(900000,p.agent.timeoutMs))),policy:'default',observeTurnActivity:true,
        onCallStart:id=>{callId=id;}},()=>{});
      return {callId,output:result.ok?result.output:undefined};
    },
    publish:async(runId,profile,result)=>{
      if(result.status==='returned'&&result.answer&&result.callId){
        await store.emit({type:'agent.output',at:now(),runId,agentId:profile.agentId,callId:result.callId,model:profile.model,kind:'result',chunk:JSON.stringify(result.answer)});
        await replyToConversation(runId,'条件交付最终核对 · '+result.answer.summary+'\n'+result.answer.knownLimits.join('；')+'\n本机试用范围 · '+profile.model+' · 实际调用 '+result.callId+'；原宿主合并凭证与正式未验收状态保留。');
      }else await replyToConversation(runId,'条件交付最终核对未收到有效回执，不会重试。原人工审批与宿主合并凭证保留。');
    }
  }});
  registerBrowserScope(app,{store,now,acquire:acquireAmendSlot,
    canInspect:run=>runnerMode==='real'&&workspaceMode==='git'&&Boolean(store.projectWorkspace(run.id))&&
      !store.recoveryIssue(run.id)&&!pendingAmendments.current(run)&&
      !store.snapshot.approvals.some(a=>a.runId===run.id&&a.status==='pending'),
    root:run=>worktreeRootFor(run.workspaceRoot,true),
    busy:run=>handoffBusy(run)});
  app.post<{Params:{id:string}}>('/api/runs/:id/supervisor/reset-preview',async(req,reply)=>{
    const input=resetPreviewSchema.safeParse(req.body);
    if(!input.success)return reply.code(400).send({error:'invalid_preview',message:'请选择节点和预览范围。'});
    const run=Object.hasOwn(store.snapshot.runs,req.params.id)?store.snapshot.runs[req.params.id]:undefined;
    if(!run)return reply.code(404).send({error:'run_not_found'});
    if(nodeControlVersion(run)!==input.data.expectedGraphVersion)return reply.code(409).send({error:'graph_version_conflict',message:'图版本已变化，请重新预览。'});
    if(input.data.nodeIds.some(n=>!Object.hasOwn(run.nodes,n)))return reply.code(404).send({error:'unknown_node'});
    reply.header('Cache-Control','no-store');
    const {approvalNodeId,requestReReview}=input.data;
    const reviewPlan=approvalNodeId?planMinimalRework(run,approvalNodeId,input.data.nodeIds,input.data.scope,requestReReview??true):undefined;
    if(approvalNodeId && !reviewPlan)
      return reply.code(422).send({error:'invalid_rework_targets',message:'请选择本次审批的上游实施任务；要求额外复审时还须有已授权的审查 Agent。'});
    const busy=(id:string,n:string)=>nodeInFlight.has(nodeInFlightKey(id,n));
    const preview=previewControlImpact(run,input.data.nodeIds,input.data.scope,busy);
    return {...preview,...(reviewPlan?.extraReview&&{extraReview:reviewPlan.extraReview,staleEvidence:[...new Set([...preview.staleEvidence,reviewPlan.extraReview])]}),graphVersion:nodeControlVersion(run),
      previewToken:impactToken(run,input.data.nodeIds,input.data.scope,busy,store,approvalNodeId,requestReReview)};
  });
  app.post<{Params:{id:string}}>('/api/runs/:id/supervisor/commands',async(req,reply)=>{
    const input=supervisorEnvelope.safeParse(req.body);
    if(!input.success)return reply.code(400).send({error:'invalid_command',message:'命令格式无效。',issues:input.error.issues});
    const run=Object.hasOwn(store.snapshot.runs,req.params.id)?store.snapshot.runs[req.params.id]:undefined;
    if(run && pmOnly(run) && input.data.command.kind!=='confirm')return reply.code(409).send(pmOnlyError);
    try{
      const {fingerprint:_fingerprint,...receipt}=await submitSupervisor(req.params.id,'user',input.data);
      // Windows cannot move a project while a Git child has a directory open. Finish before acknowledging signoff.
      if (receipt.kind==='confirm') await scheduleSignedCompaction(req.params.id,true);
      return {ok:true,...receipt,deliveryVersion:String(receipt.deliveryVersion)};
    }catch(e){if(e instanceof SupervisorConflict)return reply.code(e.status).send({error:e.code,message:e.message});throw e;}
  });
  app.post<{Params:{id:string;proposalId:string}}>('/api/runs/:id/supervisor/proposals/:proposalId/confirm',async(req,reply)=>{
    const input=z.object({expectedGraphVersion:z.number().int().positive()}).strict().safeParse(req.body);
    if(!input.success)return reply.code(400).send({error:'invalid_confirmation'});
    const {id,proposalId}=req.params;
    const saved=pendingAmendments.current(store.snapshot.runs[id]);
    if(!saved||saved.proposalId!==proposalId||saved.expectedGraphVersion!==input.data.expectedGraphVersion)
      return reply.code(409).send({error:'stale_proposal',message:'提案已过期或图有变化，请重新查看。'});
    try{
      const command=saved.deliveryVersion?extensionFromProposal(saved.command,saved.deliveryVersion):saved.command;
      if(!command)return reply.code(409).send({error:'stale_proposal'});
      const {fingerprint:_fingerprint,...receipt}=await submitSupervisor(id,'user',{requestId:'proposal:'+proposalId,
        expectedGraphVersion:saved.expectedGraphVersion,command},undefined,
        ()=>pendingAmendments.current(store.snapshot.runs[id])?.proposalId===proposalId);
      pendingAmendments.clear(id,proposalId);
      await replyToConversation(id,'已按你的确认修改任务图（v'+receipt.graphVersion+'），相关节点：'+receipt.nodeIds.join('、')+'。');
      return {ok:true,...receipt,deliveryVersion:String(receipt.deliveryVersion)};
    }catch(e){if(e instanceof SupervisorConflict)return reply.code(e.status).send({error:e.code,message:e.message});throw e;}
  });
  let supervisorClosing=false;
  function hostReceiptEvidence(receipt: { tool: string; operation: string; summary: string; exitCode?: number; durationMs?: number }, phase: 'tool_completed' | 'tool_failed') {
    const toolName = safeToolName(receipt.operation) ?? safeToolName(receipt.tool) ?? 'tool';
    const operation = receipt.tool === 'shell'
      ? receipt.operation === 'read_file' || receipt.operation === 'list_files' || receipt.operation === 'file_info' ? 'read'
        : receipt.operation === 'search_text' ? 'search' : 'other'
      : receipt.tool === 'git' ? 'shell' : receipt.tool === 'cleanup' || receipt.tool === 'project' ? 'write' : 'other';
    return sanitizeToolEvidence(toolName, phase, { source: 'host', operation,
      resultSummary: receipt.summary, exitCode: receipt.exitCode, durationMs: receipt.durationMs });
  }
  // Run-level availability only. Each file still requires a fresh version, path and ownership check.
  function projectTurnWritable(run: RunFacts) {
    return Boolean(!hasOwnerReview(run) && run.supervisor && run.frozenAt && !run.pausedAt && !run.completedAt &&
      !run.supervisor.awaitingConfirmation && store.projectWorkspace(run.id) && !supervisorClosing &&
      !deletingRuns.has(run.id) && !supervisorPausing.has(run.id) && !resetting.has(run.id) &&
      !retrying.has(run.id) && !store.recoveryIssue(run.id));
  }
  async function dispatchSupervisor(trigger:SupervisorTrigger) {
    const {runId}=trigger,run=store.snapshot.runs[runId];
    if(hasOwnerReview(run)||supervisorClosing||!run?.supervisor||run.pausedAt||!run.frozenAt||run.completedAt||store.recoveryIssue(runId)||supervisorPausing.has(runId))return;
    // An externally taken-over run must not silently spend the exhausted provider's quota for an automatic
    // failure rescue or a final PM summary. Explicit later user dialogue is a different request.
    if(trigger.kind!=='user_message' && (run.externalRework||Object.values(run.nodes).some(n=>n.externalImplementation||n.externalReview))){
      const note=trigger.kind==='awaiting_confirmation'?'本机试运行交付已生成，等待签收。':'本机试运行遇到阻断，已保留原证据，请核对后再继续。';
      await replyToConversation(runId,note).catch(e=>log.warn('外部接管状态回执未写入',{e}));return;
    }
    const failed = trigger.kind === 'blocked' && trigger.nodeId ? run.nodes[trigger.nodeId] : undefined;
    if (trigger.failureAt && (!failed?.failureReason || failed.finishedAt!==trigger.failureAt))return;
    if (trigger.key.startsWith('node.failed:') && (!failed?.failureReason || (failed.finishedAt && trigger.key !== 'node.failed:'+failed.id+':'+failed.finishedAt))) return;
    const controller=new AbortController();
    supervisorTurns.set(runId,controller);
    try{
      const expectedGraphVersion=run.supervisor.graphVersion;
      const attempts=run.nodeOrder.flatMap(nodeId=>{
        const active=instructionChannels.inspect(runId,nodeId);
        return active?.ready ? [{nodeId,attemptId:active.attemptId}]:[];
      });
      // Reuse the same evidence checks and durable one-shot allowance as model decisions.
      const stale=failed && staleMergeSource(run,failed.id);
      if(stale && failed && workspaceMode==='git' && run.workspaceRoot && !run.supervisor.awaitingConfirmation){
        const affected=[stale,...downstreamIds(run,stale)];
        const reason='上游版本已变更，重新验证依赖分支 '+stale+'@'+run.nodes[stale]!.publishedCommit;
        const blocked=()=>affected.some(id=>{
          const n=run.nodes[id]!;
          return resetHasWorker(run,id)||archivedSupervisorNode(run,id)||isHeld(run,id)||n.controlHold||
            n.interruptedAt||n.escalated||n.mergeReceipt||n.recovery|| (id!==failed.id && n.failureReason) ||
            (n.type!=='implement' && (n.startedAt||n.finishedAt||n.verdict)) ||
            (id!==failed.id && n.finishedAt && (!n.publishedCommit || n.handoff?.observed.publishedCommit!==n.publishedCommit));
        }) || store.snapshot.approvals.some(a=>a.runId===runId && !a.supersededAt && affected.includes(a.nodeId));
        const workspace=workspaceFor(run);
        if(!blocked() && workspace instanceof GitWorktreeWorkspace &&
           !store.eventsForRun(runId).some(e=>e.type==='node.reset' && e.reason===reason) &&
           await workspace.cleanPublishedBranch(runId,affected.map(id=>({id,commit:run.nodes[id]!.publishedCommit}))) &&
           store.snapshot.runs[runId]===run && !blocked() && !controller.signal.aborted && !supervisorClosing && !supervisorPausing.has(runId)){
          await store.emit({type:'node.reset',runId,nodeId:stale,at:now(),reason});
          await replyToConversation(runId,'已定位旧版输入 · '+run.nodes[stale]!.title+'。原提交与证据保留，按最新上游重新验证该节点及其下游，再进行集成与审查。');
          const wave=advancing.get(runId);
          if(wave)void wave.done.then(()=>{if(!wave.controller.signal.aborted)void advance(runId);});
          else void advance(runId);
          return;
        }
      }
      // A confirmed, frozen browser requirement cannot be fulfilled by retrying
      // the same environment. Report immediately without spending a PM/worker turn.
      const browserBlock=failed && workspaceMode==='git' && await localCaptureBlock(failed);
      if(browserBlock){
        if(!controller.signal.aborted && store.snapshot.runs[runId]?.nodes[failed!.id]?.failureReason===failed!.failureReason)
          await replyToConversation(runId,'需要处理 · '+failed!.title+'：'+browserBlock);
        return;
      }
      const account=supervisorAccountBlock(failed?.failureReason);
      if(failed && account){
        // Retrying credentials/quota is not a recovery strategy and may spend another model's quota.
        await replyToConversation(runId,'需要处理 · '+failed.title+'：'+
          (account==='quota'?'当前模型额度已用尽，请恢复额度后续跑。':'当前客户端未通过账号或模型权限校验，请修复登录和授权后续跑。')+
          '原会话、已完成任务和失败证据已保留；未另开对话或改派模型。');return;
      }
      const scopeRepair=failed && scopeRepairAllowed(run,failed.id);
      if (failed?.failureReason && !run.supervisor.rescueUsed[failed.id] &&
          (scopeRepair || rateLimitedFailure(failed.failureReason) || transientProviderFailure(failed.failureReason))) {
        const limited=rateLimitedFailure(failed.failureReason);
        if(limited){
          await replyToConversation(runId,'服务限流 · '+failed.title+'。等待 60 秒后核验工作区，最多自动续跑一次。');
          await waitForCooldown(60_000,undefined,{signal:controller.signal}).catch(()=>{});
          const current=store.snapshot.runs[runId];
          if(controller.signal.aborted || supervisorClosing || !current || current.pausedAt || current.completedAt ||
             current.nodes[failed.id]?.finishedAt!==failed.finishedAt || !current.nodes[failed.id]?.failureReason)return;
        }
        try {
          const receipt = await submitSupervisor(runId, 'pm', {
            requestId:'pm:'+createHash('sha256').update(trigger.key).digest('hex'), expectedGraphVersion,
            command:{kind:'rescue',nodeId:failed.id,
              ...(scopeRepair && {instructions:'仅修正本次产物越界。'+failed.failureReason.slice(0,480)+
                ' 对照 Git 差异，将本轮自己新增的越界报告和原始数据迁入已授权的目录，更新脚本和所有引用，保留实测证据。禁止删除用户文件、扩大授权或重新采集耗时样本。完成必要校验后立即交付。'}),
              reason:scopeRepair?'产物超出文件范围，保留证据并按原分工修正一次':limited?'服务限流，冷却后按原分工续跑一次':'连接暂时中断，按原分工重新调度一次'},
          }, run);
          await replyToConversation(runId,(scopeRepair?'产物范围修正 · ':limited?'服务限流 · ':'网络中断 · ')+failed.title+'\n已通过工作区检查并重新调度一次 · 图 v'+receipt.graphVersion+'。');
          return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (!(error instanceof SupervisorConflict)) throw error;
          // A concrete host receipt matters even if the PM itself is unavailable.
          await replyToConversation(runId,'自动补救未执行 · '+failed.title+'：'+error.message+' 原失败证据已保留。');
          // The normal PM analysis may still propose a bounded correction.
        }
      }
      const model = supervisorProfile(run);
      const trace = model && model.transport!=='http-model'
        ? createAgentEventRelay({ emit: event => store.emit(event), now }, { runId, agentId:model.agentId })
        : undefined;
      const scoped = model && controlledPmRunner(run,model.agent,model.reasoningEffort);
      const invoke = model?.openCode && scoped ? createSupervisorOpenCodeInvoker(scoped,trace,model.agent.timeoutMs)
        : model && model.transport!=='http-model' && scoped
          ? createSupervisorCliInvoker(scoped,model.agent,trace,{scopedRunner:true})
          : createSupervisorHttpInvoker(pinnedSupervisorProviders(run,modelProviders), model?.transport === 'http-model' && scoped
            ? pinned => controlledPmRunner(run,model.agent,model.reasoningEffort,pinned)! : undefined);
      const controlRoot = store.projectWorkspace(runId) ?? run.workspaceRoot ?? defaultWorkspaceRoot ?? '';
      const toolTurnId = randomUUID();
      // Reuse the eventual supervisor.command request id so tool receipts and
      // the graph mutation share one auditable correlation key.
      const toolRequestId = 'pm:' + createHash('sha256').update(trigger.key).digest('hex');
      const hostTools = new SupervisorToolHostBroker({runId,turnId:toolTurnId,requestId:toolRequestId,
        workspaceRoot:controlRoot,maxOutputChars:8_000,
        appendCorrection:(targetId,note)=>appendReceiptAnnotation({runId,requestId:toolRequestId,targetId,note,
          events:store.eventsForRun(runId),now,emit:e=>store.emit(e),active:()=>{
            const active=store.snapshot.runs[runId];return !!active && projectTurnWritable(active) && !controller.signal.aborted &&
              store.projectWorkspace(runId)===controlRoot && active.supervisor?.graphVersion===expectedGraphVersion;
          }}),
        canWrite:path=>{
          const active=store.snapshot.runs[runId];
          if(!active?.supervisor || !projectTurnWritable(active) ||
            controller.signal.aborted || store.projectWorkspace(runId)!==controlRoot ||
            active.supervisor.graphVersion!==expectedGraphVersion || trigger.kind==='awaiting_confirmation')return false;
          if(failed && (active.nodes[failed.id]?.finishedAt!==failed.finishedAt ||
            active.nodes[failed.id]?.controlEpoch!==failed.controlEpoch || active.supervisor.rescueUsed[failed.id]))return false;
          const key=path.replaceAll('\\','/').toLowerCase();
          // A second run may have reserved the same project path.
          const target = { id: 'supervisor', type: 'implement' as const, files: [key] };
          return !Object.entries(store.snapshot.runs).some(([id, other]) => {
            const root = store.projectWorkspace(id) ?? other.workspaceRoot;
            if (!root || relative(controlRoot, root)) return false;
            return other.nodeOrder.some(nodeId => nodeInFlight.has(nodeInFlightKey(id, nodeId)) &&
              writeScopeConflict(other.nodes[nodeId]!, target));
          });
        }}, receipt => {
          const toolPhase = receipt.phase === 'tool_completed' ? 'tool_completed' as const : 'tool_failed' as const;
          const toolName = safeToolName(receipt.operation) ?? safeToolName(receipt.tool) ?? 'tool';
          const evidence = hostReceiptEvidence(receipt, toolPhase);
          if (trace) {
            trace.forward([{kind:'tool',toolName,toolPhase,toolCallId:receipt.toolCallId,requestId:receipt.requestId,
              toolEvidence:evidence} as any]);
            return trace.flush();
          }
          return store.emit({type:'agent.output',at:now(),runId,agentId:model?.agentId ?? 'supervisor',
            kind:'tool',chunk:toolName,toolName,toolPhase,toolCallId:receipt.toolCallId,requestId:receipt.requestId,toolEvidence:evidence} as any);
        });
      // Keep model prose provisional. Only the host's validated response and command receipt
      // belong in the conversation; a streamed "already applied" is not a graph transition.
      const edited=new Set<string>();
      const patches:ProjectEdit[]=[];
      const result = await runSupervisorTurn({
        model, context:buildSupervisorContext(run,runEvents(runId),attempts,trigger.text,trigger.kind==='user_message'?trigger.nodeId:undefined,
          {turnId:toolTurnId,requestId:toolRequestId},trigger.kind==='blocked'?trigger.nodeId:undefined), signal:controller.signal, invoke,
        tools: hostTools,
        onToolReceipt:(call,receipt)=>{
          if(call.tool==='project' && receipt.ok){edited.add(call.path);patches.push(call);}
        },
      }).finally(() => trace?.flush());
      if(edited.size && !deletingRuns.has(runId))await replyToConversation(runId,
        '项目修复 · 已变更 '+[...edited].join('、')+'。文件已落盘，验收以重跑结果为准。');
      const current=store.snapshot.runs[runId];
      if(controller.signal.aborted||supervisorClosing||!current||current.pausedAt||current.completedAt||supervisorPausing.has(runId)||store.recoveryIssue(runId))return;
      const title=trigger.kind==='user_message'?explicitAddTitle(trigger.text):undefined;
      if(result.status==='degraded'){
        if(result.reason!=='cancelled')await replyToConversation(runId,'主 Agent 暂不可用（'+({unsupported_adapter:'当前接入不支持受控监督',unavailable:'接入不可用',invalid_reply:'回复未通过结构校验'+(result.detail?'：'+result.detail:'')}[result.reason])+'）。未执行新的调度命令，请查看项目修复回执。');
        return;
      }
      const semanticAction = result.status === 'ready' ? result.action : undefined;
      let command=result.command;
      // Newer models may return the semantic retry action without the legacy
      // low-level command.  Materialize only this narrow, state-bound command;
      // graph edits still require the explicit amend command payload.
      if (!command && (trigger.kind === 'user_message' || trigger.kind === 'blocked') && semanticAction?.kind === 'retry_failed') {
        command = {kind:'retry_node', nodeId:semanticAction.nodeId, reason:semanticAction.reason};
      } else if (!command && (trigger.kind === 'user_message' || trigger.kind === 'blocked') && semanticAction?.kind === 'resume_failed_node') {
        command = {kind:'rescue', nodeId:semanticAction.nodeId, reason:semanticAction.reason};
      } else if (!command && semanticAction?.kind === 'dispatch_node') {
        // A start request is executable on its own: it names a ready node and
        // the host re-checks that fact before anything starts.
        command = {kind:'dispatch_node', nodeId:semanticAction.nodeId, reason:semanticAction.reason};
      }

      // User recovery requests are routed by the supervisor, then surfaced as
      // a validated action for the existing evidence/preview UI.  Do not call
      // submitSupervisor here: the UI must still obtain a fresh host preview
      // and the user must confirm it.  This is intentionally based on the
      // structured proposal and current facts, never on message keywords.
      if (trigger.kind === 'user_message' && command &&
          (command.kind === 'retry_node' || (command.kind === 'rescue' &&
            !command.instructions && !command.agentId && !command.modelSlot)) &&
          current.supervisor?.graphVersion === expectedGraphVersion &&
          // A PM-only run has no direct retry endpoint: handing the proposal to
          // the UI preview would dead-end on pm_dialogue_only, so its PM command
          // is applied through supervisorCommands below instead.
          !pmOnly(current) &&
          retryableFailedNode(current, command.nodeId, { allowRecovery: true }) &&
          !nodeInFlight.has(nodeInFlightKey(runId, command.nodeId))) {
        const retryCommand = {kind:'retry_node' as const, nodeId:command.nodeId, reason:command.reason};
        const checked = supervisorEnvelope.safeParse({requestId:toolRequestId, expectedGraphVersion, command:retryCommand});
        if (checked.success) {
          const action: SupervisorAction = command.kind === 'retry_node'
            ? {kind:'retry_failed',phase:'validated',requestId:toolRequestId,nodeId:command.nodeId,scope:'self'}
            : {kind:'resume_failed_node',phase:'validated',requestId:toolRequestId,nodeId:command.nodeId};
          await replyToConversation(runId,
            (result.message || '已识别失败节点恢复请求。') + '\n已通过当前失败事实校验，请在预览中确认执行。', action);
          return;
        }
      }
      if (trigger.kind === 'blocked' && failed?.failureReason && trigger.nodeId) {
        const latest=current.nodes[trigger.nodeId];
        if(!latest?.failureReason || latest.finishedAt!==failed.finishedAt || latest.controlEpoch!==failed.controlEpoch) return;
      }
      if (!command && !semanticAction && edited.size && trigger.kind==='blocked' && failed?.failureReason)
        command={kind:'rescue',nodeId:failed.id,reason:'编排器已修复项目文件，重跑验证'};
      if (trigger.kind === 'blocked' && command) {
        // An automatic retry may never use a reset to bypass the rescue limit or saved evidence.
        if (command.kind === 'retry_node' || (command.kind === 'reset_node' && command.scope === 'self'))
          command = {kind:'rescue',nodeId:command.nodeId,reason:command.reason};
        if (command.kind === 'set_node_status' || command.kind === 'complete' || command.kind === 'reset_node' ||
            (command.kind === 'rescue' && command.nodeId !== trigger.nodeId)) {
          await replyToConversation(runId,'需要裁决 · '+trigger.nodeId+'：自动处置不能跳过验收、跨节点重试或级联重置。');
          return;
        }
      }
      let outcome='未更改运行。';
      let supervisorAction: SupervisorAction = {kind:'answer',phase:'validated',requestId:toolRequestId};
      if(command && current.supervisor?.graphVersion!==expectedGraphVersion)outcome='图版本已更新，建议未执行。';
      else if(title && command && command.kind!=='amend')outcome='本次仅要求新增「'+title+'」，未执行其他命令。';
      else if(command?.kind==='instruction'){
        const {nodeId,attemptId,text}=command;
        const prior=attempts.find(a=>a.nodeId===nodeId && a.attemptId===attemptId);
        if(!prior)outcome='当前任务没有可确认的在途通道，未发送。';
        else try{
          const digest=createHash('sha256').update('pm-instruction:'+runId+':'+trigger.key).digest('hex');
          const requestId=digest.slice(0,8)+'-'+digest.slice(8,12)+'-4'+digest.slice(13,16)+'-8'+digest.slice(17,20)+'-'+digest.slice(20,32);
          const sent=await attemptRoutes.send({runId,nodeId,attemptId,text,requestId},'supervisor');
          outcome='节点 '+nodeId+' 在途指令：'+({acknowledged:'执行接入已确认收到',unsupported:'不支持',expired:'尝试已结束',unconfirmed:'未确认收到'}[sent.status])+'。';
        }catch{outcome='未收到送达回执；不会自动重发。';}
      }else if(command){
        let proposed;
        try {
          proposed=title?prepareRequestedAmendment(current,title,command):command;
        }catch(e){
          if(!controller.signal.aborted)await replyToConversation(runId,'未修改任务图：'+(e instanceof Error?e.message:'提案与本次请求不符。'));
          return;
        }
        const checked=supervisorEnvelope.safeParse({requestId:'pm:'+createHash('sha256').update(trigger.key).digest('hex'),expectedGraphVersion,command:proposed});
        if(!checked.success)outcome='建议未通过命令校验，没有更改运行。';
        else if(current.supervisor?.awaitingConfirmation && trigger.kind==='user_message' && checked.data.command.kind==='amend'){
          // The PM may propose follow-on work, but cannot start it, alter the settled revision or confirm delivery.
          const version=String(current.supervisor.deliveryVersion);
          const ext=extensionFromProposal(checked.data.command,version);
          const recent=runEvents(runId).slice().reverse().find(e=>e.type==='orchestrator.message'&&e.role==='user');
          if(!ext || !recent || supervisorTrigger(recent)?.key!==trigger.key)outcome='交付未变更；续版提案只能包含新的实施任务且必须对应最新反馈。';
          else try{
            previewSupervisorAmendment(current,ext,{catalog:()=>catalog,busy:(id,n)=>nodeInFlight.has(nodeInFlightKey(id,n))});
            const saved=pendingAmendments.offer(current,checked.data.command,version);
            outcome=saved?'当前交付未更改；请核对并确认 PM 提出的下一版任务。':'续版提案范围不明确，未修改运行。';
            if (saved) supervisorAction = {
              kind:'graph_edit', phase:'awaiting_confirmation', requestId:toolRequestId,
              graphVersion:expectedGraphVersion, nodeIds:checked.data.command.operations.flatMap(op => op.kind === 'add' ? [op.node.id] : [op.nodeId]),
            };
          }catch(e){outcome='续版提案未通过校验：'+(e instanceof SupervisorConflict?e.message:'未能验证。');}
        }else try{
          let discard:(()=>void)|undefined;
          if(patches.length && checked.data.command.kind==='rescue' && workspaceMode==='git'){
            const node=current.nodes[checked.data.command.nodeId];
            const workspace=workspaceFor(current);
            if(node?.type==='implement' && workspace instanceof GitWorktreeWorkspace){
              const scoped = await workspace.scopedRepairs(patches, [
                ...node.files, ...(node.deliverables ?? []).map(d => d.path),
              ]);
              if(scoped.length)discard=workspace.queueRepair(runId,node.id,scoped,()=>{
                const active=store.snapshot.runs[runId];
                return !!active?.supervisor?.receipts.some(r=>r.requestId===toolRequestId && r.kind==='rescue') &&
                  !active.pausedAt && !active.completedAt && !supervisorClosing && !supervisorPausing.has(runId) &&
                  !deletingRuns.has(runId) && !store.recoveryIssue(runId);
              });
            }
          }
          const receipt=await submitSupervisor(runId,'pm',checked.data,run).catch(error=>{discard?.();throw error;});
          if (checked.data.command.kind === 'dispatch_node') {
            // The receipt proves the start request was accepted. The run itself
            // continues in the node's own events.
            outcome='已发布启动命令：节点 '+receipt.nodeIds.join('、')+' 开始执行（结果以节点事件为准）。';
            supervisorAction = {kind:'dispatch_node', phase:'applied', requestId:toolRequestId, nodeId:receipt.nodeIds[0]!};
          } else {
            outcome='已执行 '+receipt.kind+'，图版本 '+receipt.graphVersion+'；相关节点：'+receipt.nodeIds.join('、')+'。';
            if (checked.data.command.kind === 'amend') supervisorAction = {
              kind:'graph_edit', phase:'applied', requestId:toolRequestId,
              graphVersion:receipt.graphVersion, nodeIds:receipt.nodeIds,
            };
          }
        }catch(e){
          outcome='命令未应用：'+(e instanceof SupervisorConflict?e.message:'执行未获确认，请核对当前状态。');
          if(e instanceof SupervisorConflict && e.code==='user_scope_required' && trigger.kind==='user_message' && checked.data.command.kind==='amend'){
            try{
              previewSupervisorAmendment(current,checked.data.command,{catalog:()=>catalog,busy:(id,n)=>nodeInFlight.has(nodeInFlightKey(id,n))});
              const recentUser=runEvents(runId).slice().reverse().find(ev=>ev.type==='orchestrator.message' && ev.role==='user');
              const latest=recentUser && supervisorTrigger(recentUser)?.key===trigger.key;
              const saved=latest && pendingAmendments.offer(current,checked.data.command);
              outcome=!latest?'此提案已被较新的用户消息取代，未修改任务图。':saved?'任务图未更改：提案需要新的写入范围或交付文件。请查看具体提案后点「确认并应用这次改图」。':'任务图未更改：实施范围不是明确的仓库相对路径，请指定要修改的文件。';
            }catch(preview){outcome='任务图未更改：'+(preview instanceof SupervisorConflict?preview.message:'提案校验失败。');}
          }
        }
      }
      if(!controller.signal.aborted)await replyToConversation(runId,command?'服务端结果：'+outcome+
        ('reason' in command ? '\n调度依据：'+command.reason : ''):
        '未修改任务图。'+(title?'未收到与新增「'+title+'」相符的有效命令。':result.status==='ready'?'\n主 Agent 建议（不是执行结果）：'+result.message:''), supervisorAction);
    } catch (error) {
      const latest = store.snapshot.runs[runId];
      if (!controller.signal.aborted && !supervisorClosing && !deletingRuns.has(runId) &&
          latest?.supervisor && !latest.pausedAt && !latest.completedAt) {
        log.warn('监督调度异常', {runId, kind: trigger.kind, error: error instanceof Error ? error.name : 'unknown'});
        await replyToConversation(runId, '监督调度中断 · ' + (failed ? failed.title.slice(0,72) + ' · ' : '') +
          '本次处理结果未确认，请核对工具回执与节点状态。');
      }
    }finally{if(supervisorTurns.get(runId)===controller)supervisorTurns.delete(runId);}
  }
  const unsubscribeSupervisor=store.bus.subscribe(event=>{
    // Progress is a read projection of committed events, not a turn by PM.
    if(event.type==='run.deleted')return;
    const run=store.snapshot.runs[event.runId];
    if(!run?.supervisor||supervisorClosing||hasOwnerReview(run))return;
    if(run.pausedAt||!run.frozenAt||run.completedAt)return;
    // This review already went to the selected PM in the execution path. Do not start a
    // second generic "blocked" conversation for its verdict AND again for its escalation.
    if(event.type==='review.verdict'&&event.decisionReceipt)return;
    if(event.type==='node.failed'&&event.reason.startsWith('审查意见尚未获编排器采纳：'))return;
    if(event.type==='review.escalated'&&event.record){
      const n=run.nodes[event.nodeId],dec=n&&latestReviewRequest(runEvents(run.id),run.id,n)?.verdict.decisionReceipt;
      if(dec){
        if(dec.phase==='decided'&&dec.action==='recheck'&&!dec.hostReason&&runnerMode==='real'){
          const wave=advancing.get(run.id),approval=event.record;
          // Keep the just-finishing review's dispatch lease until publication completes.
          const later=async()=>{if(wave?.controller.signal.aborted||supervisorClosing)return;
            const release=await acquireAmendSlot(run.id);try{
              const r=store.snapshot.runs[run.id],review=r?.nodes[event.nodeId];
              if(!r||!review||r.pausedAt||r.completedAt||!store.snapshot.approvals.some(x=>x.id===approval.id&&x.status==='pending'))return;
              const result=await settlePmReview(r,review,approval,'model');
              if(!('applied'in result.body)||!result.body.applied)await replyToConversation(r.id,'复验未启动：'+('message'in result.body?result.body.message:'状态已变化。'));
            }finally{release();}};
          // Manual single-node execution may still hold the lease for the current turn.
          void (wave?.done??new Promise<void>(done=>setTimeout(done,0))).then(later).catch(err=>log.warn('定点复验未能启动',{err}));
        }
        return;
      }
    }
    const trigger=supervisorTrigger(event);
    if(trigger?.kind==='user_message') pendingAmendments.clear(event.runId);
    if (trigger?.kind === 'blocked' && advancing.has(event.runId)) {
      // Wait only for this worker's publication lock, not every parallel worker.
      const wave=advancing.get(event.runId)!;
      const release=()=>{
        if(wave.controller.signal.aborted||supervisorClosing||supervisorPausing.has(event.runId))return;
        if(trigger.nodeId && nodeInFlight.has(nodeInFlightKey(event.runId,trigger.nodeId))){
          setTimeout(release,120).unref();
          return;
        }
        supervisorQueue.enqueue(trigger,dispatchSupervisor);
      };
      queueMicrotask(release);
    } else if(trigger) supervisorQueue.enqueue(trigger,dispatchSupervisor);
  });
  app.addHook('preClose',async()=>{
    supervisorClosing=true;reviewPm.cancel();unsubscribeSupervisor();
    for(const [id,c] of supervisorTurns){supervisorQueue.cancel(id);c.abort();}
  });

  // A coordinator stop must not stop implementation, review or a separate role chat.
  app.get<{ Params: { id: string } }>('/api/runs/:id/messages/status', async ({ params }, reply) => {
    if (!store.snapshot.runs[params.id]) return reply.code(404).send({ error: 'run_not_found' });
    return { pending: planning.has(params.id) || coordinatorTurns.has(params.id) || supervisorTurns.has(params.id) || reviewPm.has(params.id) };
  });
  app.post<{ Params: { id: string } }>('/api/runs/:id/messages/stop', async ({ params }, reply) => {
    const runId = params.id;
    if (!store.snapshot.runs[runId]) return reply.code(404).send({ error: 'run_not_found' });
    const pm=supervisorTurns.get(runId);
    supervisorQueue.cancel(runId);pm?.abort();const decisions=reviewPm.cancel(runId);
    const plan = planning.get(runId);
    const turns = coordinatorTurns.get(runId);
    for (const turn of turns ?? []) turn.controller.abort();
    if (plan && !plan.controller.signal.aborted) {
      plan.controller.abort();
      await store.emit({ type: 'plan.failed', at: now(), runId, message: '用户停止了本次任务拆解。' });
    }
    return { ok: true, requested: Boolean(plan || turns?.size || pm || decisions) };
  });
  /**
   * 与编排器对话。
   *
   * 这个接口承担两件在事实层完全不同的事，靠「这个运行有没有图」区分：
   *
   * - **还没有图**（拆解进行中，或上一次拆解失败了）：这句话的语义是「停下，
   *   按我说的重来」。那一刻没有任何图可改，拿 amendDag 去改一张空图，只会
   *   得到一句「没有需要修改的地方」——而用户真正要求的是换个方向重拆，这句
   *   回复会被读成「它没听懂」。
   * - **图已经冻结**：这句话是对那张图的修改指令，走白名单比对。
   *
   * 两条路径之前都先做同一件事：把用户这句话落成事实。不管后面成不成功，
   * 「人说过这句话」都不是结论而是已经发生的事——改图失败时用户回头还要能
   * 看见自己要求过什么。编排器的回复同样落库，否则刷新之后只剩单方面的问话。
   */
  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/messages',
    async (request, reply) => {
      const runId = request.params.id;
      const run = store.snapshot.runs[runId];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }

      const body = runMessageBodySchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      // 暂停是硬暂停：运行冻结后不能继续让 Agent 为改图/重拆消费。
      if (run.pausedAt !== undefined) {
        return reply.code(409).send({
          error: 'run_paused',
          message: '运行已暂停，请先继续运行再修改计划。',
        });
      }

      const {nodeId:feedbackNodeId,draftRevision,expectedGraphVersion}=body.data;
      if(body.data.visualChoice && (!feedbackNodeId || draftRevision || !localWorkbench(request)))
        return reply.code(403).send({message:'只能在本机向编排器提交明确版本的视觉反馈。'});
      if((draftRevision || expectedGraphVersion!==undefined) && !feedbackNodeId)
        return reply.code(400).send({error:'missing_feedback_node'});
      if(feedbackNodeId){
        if(!run.frozenAt){
          const draft=await readPlanDraft(run);
          const latest=store.snapshot.runs[runId];
          if(!latest || latest.frozenAt || latest.pausedAt || latest.planDraft?.revision!==run.planDraft?.revision ||
              expectedGraphVersion!==undefined || (draftRevision && draftRevision!==draft?.revision))
            return reply.code(409).send({error:'stale_feedback_node',message:'草案已更新，请重新选择节点。'});
          if(!draft?.dag.nodes.some(n=>n.id===feedbackNodeId))return reply.code(404).send({error:'node_not_found',message:'当前草案中没有该节点。'});
        }else{
          if(draftRevision || (expectedGraphVersion!==undefined && expectedGraphVersion!==nodeControlVersion(run)))
            return reply.code(409).send({error:'stale_feedback_node',message:'任务图已更新，请重新选择节点。'});
          if(!Object.hasOwn(run.nodes,feedbackNodeId))return reply.code(404).send({error:'node_not_found',message:'本次运行中没有该节点。'});
        }
      }
      const actor = resolveActor(request.headers, body.data.actor);
      let text = body.data.text.trim();
      let visualChoice: ConversationMessage['visualChoice'];
      const visual = body.data.visualChoice;
      if (visual && feedbackNodeId) {
        if(text.length > 2000) return reply.code(400).send({message:'视觉反馈请控制在 2000 字以内。'});
        const releaseVisual = await acquireAmendSlot(runId);
        try {
          const initialGraph=expectedGraphVersion ?? nodeControlVersion(run);
          const {item}=await readVisualEvidence(store,runId,feedbackNodeId,visual);
          const latest=store.snapshot.runs[runId];
          if(!latest || latest.pausedAt || nodeControlVersion(latest)!==initialGraph || !publishedSelection(store,runId,feedbackNodeId,visual.expectedCommit,visual.expectedRevision))
            return reply.code(409).send({message:'运行状态或版本已变化，请重新选择。'});
          const closed=Boolean(latest.completedAt);
          visualChoice={commit:visual.expectedCommit,revision:visual.expectedRevision,path:item.path,blob:item.blob,kind:item.kind,
            intent:closed?'revision-proposal':'preference'};
          text=visualFeedbackText(item,visual,text,closed);
          if(closed) {
            // The accepted version is immutable. Record a proposal for the PM, never reopen the run or sign anything.
            await store.emit({type:'orchestrator.message',role:'user',runId,at:now(),text,feedbackNodeId,visualChoice});
            return {ok:true,reply:'已在编排器对话中记录新修订提议；已签收版本未改动。',applied:[],rejected:[]};
          }
          if(latest.supervisor && latest.frozenAt){
            await store.emit({type:'orchestrator.message',role:'user',runId,at:now(),text,feedbackNodeId,visualChoice});
            return {ok:true,reply:'已记录；本轮主 Agent 将按可用接入处理。',applied:[],rejected:[],run:deriveRunDetailWithIds(store.snapshot.runs[runId]!,runEvents(runId),resolveAgent)};
          }
        } catch(error) { const e=visualError(error); return reply.code(e.status).send({message:e.message}); }
        finally { releaseVisual(); }
      }
      const at = now();

      /**
       * 这句话之前的对话，不含它自己——它马上就是这条指令的正文，再拼一遍
       * 等于让 Agent 以为自己被要求了两次。
       */
      if(run.supervisor && run.frozenAt){
        if(run.completedAt)return reply.code(409).send({error:'finished',message:'本轮已确认完成。'});
        if(!text||text.length>8000)return reply.code(400).send({error:'invalid_message'});
        await store.emit({type:'orchestrator.message',role:'user',runId,at,text,...(feedbackNodeId&&{feedbackNodeId}),...(visualChoice&&{visualChoice})});
        return {ok:true,reply:'已记录；本轮主 Agent 将按可用接入处理。',applied:[],rejected:[],run:deriveRunDetailWithIds(store.snapshot.runs[runId]!,runEvents(runId),resolveAgent)};
      }
      const history = recentConversation(runId);

      /**
       * 有没有打断一次正在进行的拆解。
       *
       * 必须在落事件之前判定：`interrupt` 是这条消息自身的属性，事件一旦写下去
       * 就改不了；靠随后补一条「其实刚才打断了」的更正事件，只会让重放多出一份
       * 需要互相解释的记录。
       */
      const interrupted = planning.get(runId);
      /**
       * 这个运行还没有图。
       *
       * 两种情形都算：拆解正在进行中，或者上一次拆解就失败了。判据用
       * `frozenAt` 而不是「planning 里有没有它」——对一张还不存在的图做 amend
       * 永远只会得到「没有需要修改的地方」，而用户其实在要求换个方向重来。
       * 这条线只在「图已经冻结」时才落到改图逻辑上，与界面那句提示一致。
       */
      const noGraphYet = run.frozenAt === undefined;
      if (planControls.has(runId)) {
        return reply.code(409).send({ message: '草案正在提交，请稍后再补充。' });
      }
      const coordinator = new AbortController();
      let settleTurn!: () => void;
      const turnDone = new Promise<void>((resolve) => {
        settleTurn = resolve;
      });
      const turn: CoordinatorTurn = { controller: coordinator, done: turnDone };
      const turns = coordinatorTurns.get(runId) ?? new Set<CoordinatorTurn>();
      coordinatorTurns.set(runId, turns);
      turns.add(turn);
      const cancelled = async () => {
        const message = '本次总控指令已停止，未应用改动。';
        await replyToConversation(runId, message);
        return { ok: false, interrupted: true, reply: message, applied: [], rejected: [],
          run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent) };
      };
      try {
      if (noGraphYet) planControls.add(runId);
      try {
        /**
         * 先 abort，再落事件。
         *
         * 顺序反过来就会多出一个窗口：中间那一次磁盘写虽然只有几毫秒，却也够
         * 拆解把图冻出来——那就成了一次没有打断可言的「打断」，紧接着的重拆还会
         * 把刚生成的图整个换掉。
         */
        interrupted?.controller.abort();

        await store.emit({
          type: 'orchestrator.message',
          at,
          runId,
          role: 'user',
          text,
          ...(feedbackNodeId && {feedbackNodeId}),
          ...(visualChoice && {visualChoice}),
          ...(interrupted ? { interrupt: true } : {}),
        });

        // ---- 一、还没有图：这句话是「停下重来」 ----
        if (noGraphYet) {
          if (interrupted) {
            // abort 之后必须等它让位：见 settleAbortedPlanning 的注释
            await settleAbortedPlanning(runId, interrupted);
          }

          if (coordinator.signal.aborted) return await cancelled();
          if (store.snapshot.runs[runId]?.pausedAt !== undefined)
            return reply.code(409).send({ error: 'run_paused', message: '运行已暂停，请先继续运行再修改计划。' });
          const planningRoot = run.workspaceRoot || defaultWorkspaceRoot;
          if (!planningRoot) {
            // 旧日志没记目标目录：猜一个目录继续跑，等于替用户决定成果落在哪
            const replyText =
              '这个运行没有记录目标目录，我没法重新拆解。请新建一个运行并选定目录。';
            await replyToConversation(runId, replyText);
            return reply.code(409).send({
              error: 'workspace_missing',
              message: replyText,
              reply: replyText,
              applied: [],
              rejected: [],
              run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
            });
          }

          startPlanning(runId, {
            goal: currentPlanningGoal(run),
            requestedAgentId: run.plannerAgentId,
            workspaceRoot: planningRoot,
            roles: {
              implementAgentId: run.implementAgentId,
              reviewAgentId: run.reviewAgentId,
            },
          });

          // 两种结局都算「重来」，但对人要说清是打断了在跑的活，还是接着上一次失败
          const replyText = interrupted
            ? '已打断正在进行的拆解，并按你这条要求重新拆解。新的任务图会随事件出现在运行详情里。'
            : '已将你的补充要求并入原目标。重新拆解的结果会出现在运行详情里。';
          await replyToConversation(runId, replyText);
          return {
            ok: true,
            // 界面据此说「这次是打断了拆解」，而不是「改了一下图」
            interrupted: Boolean(interrupted),
            reply: replyText,
            applied: [],
            rejected: [],
            run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
          };
        }
      } finally {
        if (noGraphYet) planControls.delete(runId);
      }

      // ---- 二、图已经冻结：这句话是对那张图的修改指令 ----
      //
      // 改图必须串行：两个并发的请求各自端着一份旧快照算 diff，后落地的
      // dag.amended 按字段覆盖，先落地那条的改动就被静默吃掉了。排队拿到
      // 名额之后**重新读快照**——前一个请求可能刚改过图。
      const releaseAmend = await acquireAmendSlot(runId);
      try {
        if (coordinator.signal.aborted) return await cancelled();
        // 排队期间可能被暂停：拿到名额后重新核对，避免暂停后仍启动改图 Agent。
        if (store.snapshot.runs[runId]?.pausedAt !== undefined)
          return reply.code(409).send({ error: 'run_paused', message: '运行已暂停，请先继续运行再修改计划。' });
        const current = store.snapshot.runs[runId] ?? run;
        const currentDag = dagFromFacts(current);
        // 已经产生执行事实的节点：它们不许再被改，必须让 Planner 事先知道
        const lockedNodeIds = Object.values(current.nodes)
          .filter((node) => Boolean(node.startedAt || node.finishedAt))
          .map((node) => node.id);

        let amended: AmendedPlan;
        const amendAgent = pickPlannerAgent(catalog, current.plannerAgentId || process.env.PLANNER_AGENT_ID || undefined);
        const amendId=amendAgent?.id??'orchestrator';
        const amendModel=current.roleModels?.plan??amendAgent?.defaultModel;
        const nativeAmend=runnerMode==='real' && amendAgent?.transport!=='http-model';
        const amendSession=nativeAmend ? nativePlannerLane(store.eventsForRun(runId),runId,'amend',amendId,amendModel) : undefined;
        const amendRelay = createAgentEventRelay({ emit: (event) => store.emit(event), now },
          { runId, agentId:amendId,...(nativeAmend && {plannerLane:'amend',sessionModel:amendModel}) });
        try {
          amended = await amendDag(
            current.goal || current.title,
            currentDag,
          // 指令之前先给它前文：用户会说「刚才那个改动再收一点」，而
          // 「刚才」只在对话里存在，不在指令里
          buildAmendInstruction(
            text,
            history.map((message) => ({ role: message.role, text: message.text })),
          ),
          catalog,
          {
            runner: bindPlanningRelay(runner, amendRelay),
            // 改图同样在运行自己的目标目录里做：它要读的是这个工程的代码
            workspace: planningWorkspace(runId, workspaceFor(current)),
            onEvents: amendRelay.forward,
            onOutput: (chunk) => {
              // 与规划同理：截断后入日志，全文会淹掉启动日志
              app.log.debug(
                { chunk: chunk.trim().slice(0, 200) },
                'amend 输出',
              );
            },
          },
          {
            agentId: current.plannerAgentId || process.env.PLANNER_AGENT_ID || undefined,
            model: amendModel,
            continuation: amendSession,
            modelGrants: current.modelGrants,
            meetingTeam: current.meetingTeam,
            runId,
            lockedNodeIds,
            requireDeliverables: current.requireDeliverables,
            signal: coordinator.signal,
          },
        ).finally(amendRelay.flush);
      } catch (error) {
        /**
         * 失败也是这个会话的一部分，必须落成一条回复。
         *
         * 否则界面上只剩用户单方面说过的话，而下一次打开面板的人会以为那句话
         * 被照办了。失败原因原样写进回复——它是人决定「换个说法还是换个 Agent」
         * 的唯一依据。
         */
        if (coordinator.signal.aborted) return await cancelled();
        const issues = error instanceof DagGenerationError ? error.issues : [];
        const message = error instanceof Error ? error.message : String(error);
        const replyText = [
          `没能改这张图：${message}`,
          ...issues.slice(0, 3).map((issue) => `- ${issue.message}`),
        ].join('\n');
        await replyToConversation(runId, replyText);

        if (error instanceof DagGenerationError) {
          // 指令落不成图属于「内容问题」：把 issues 交给调用方去展示
          return reply.code(422).send({
            error: 'instruction_rejected',
            message,
            reply: replyText,
            issues,
            applied: [],
            rejected: [],
            run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
          });
        }
        return reply.code(502).send({
          error: 'planner_failed',
          message,
          reply: replyText,
          issues: [],
          applied: [],
          rejected: [],
          run: deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent),
        });
      }

      if (coordinator.signal.aborted) return await cancelled();
      const latest = store.snapshot.runs[runId] ?? current;
      const plan = diffDag(dagFromFacts(latest), amended.dag, latest);
      if (plan.applied.length > 0) {
        const amendment: OrchestratorEvent = {
          type: 'dag.amended', at: now(), runId, actor, reason: text, changes: plan.applied,
        };
        if (latest.modelGrants || latest.meetingTeam?.length) {
          const candidate = reduce(store.snapshot, amendment).runs[runId]!;
          if (!validateDag(dagFromFacts(candidate), catalog, { modelGrants: latest.modelGrants, meetingTeam: latest.meetingTeam }).ok) {
            const message = '改动后的任务图或模型分配不再合法，未应用。';
            await replyToConversation(runId, message);
            return reply.code(422).send({ message, reply: message, applied: [], rejected: plan.rejected });
          }
        }
        if (latest.requireDeliverables || latest.artifactGate) {
          const candidate = reduce(store.snapshot, amendment).runs[runId]!;
          if (latest.applicationGate && missingApplicationMerges(dagFromFacts(candidate)).length) {
            await replyToConversation(runId, missingEntryMessage);
            return reply.code(422).send({ message: missingEntryMessage, reply: missingEntryMessage, applied: [], rejected: plan.rejected });
          }
          if(latest.artifactExpectation && !expectationApplies(Object.values(candidate.nodes),latest.artifactExpectation)){
            const message='修改会移除已固定验收的任务或文件，不能应用。';
            await replyToConversation(runId,message);
            return reply.code(422).send({message,reply:message,applied:[],rejected:plan.rejected});
          }
          const cases=latest.acceptanceCases??[];
          const before=acceptanceCaseOwners(Object.values(latest.nodes),cases);
          const after=acceptanceCaseOwners(Object.values(candidate.nodes),cases);
          if(!after || JSON.stringify(before)!==JSON.stringify(after)){
            const message='变更会移除、重复分配或更换冻结用例的交付节点，不能应用。';
            await replyToConversation(runId,message);
            return reply.code(422).send({message,reply:message,applied:[],rejected:plan.rejected});
          }
          const verification = validateDag(dagFromFacts(candidate), catalog, { requireDeliverables: true, modelGrants: latest.modelGrants, meetingTeam: latest.meetingTeam });
          if (!verification.ok) {
            const message = verification.issues.map((issue) => issue.message).slice(0, 4).join('。');
            await replyToConversation(runId, message);
            return reply.code(422).send({ message, reply: message, applied: [], rejected: plan.rejected });
          }
        }
        await store.emit(amendment);
        await writePlan(runId, dagFromFacts(store.snapshot.runs[runId]!)).catch(
          (error: unknown) => log.warn('无法更新任务图备份', error),
        );
        // 图变了就继续跑：新加/改过的节点应当在下一批被派发出去。
        // 但 `advance` 内部会复用已有链路，所以这里 fire-and-forget 是安全的。
        void advance(runId);
      }

      const replyText = buildAmendmentReply(plan);
      await replyToConversation(runId, replyText);

      const detail = deriveRunDetailWithIds(
        store.snapshot.runs[runId]!,
        runEvents(runId),
        resolveAgent,
      );

      return {
        ok: true,
        reply: replyText,
        applied: plan.applied,
        rejected: plan.rejected,
        run: detail,
        // 显式再给一份：只想要会话（不关心图）的调用方不必从 run 里挖
        conversation: detail.conversation,
      };
      } finally {
        // 无论成功、被拒还是抛错，名额都要还回去，否则这个运行的改图就永久卡住
        releaseAmend();
      }
      } finally {
        turns.delete(turn);
        if (turns.size === 0) coordinatorTurns.delete(runId);
        settleTurn();
      }
    },
  );

  /* ---------------------------------------------------------------- *
   * 审批：不可变追加，不阻塞进程
   * ---------------------------------------------------------------- */

  app.get('/api/approvals', async () => {
    return pendingApprovals().map((record) => ({
      ...record,
      runTitle: store.snapshot.runs[record.runId]?.title ?? record.runId,
      nodeTitle:
        store.snapshot.runs[record.runId]?.nodes[record.nodeId]?.title ??
        record.nodeId,
    }));
  });

  // Immutable external review ≠ provider retry. It neither starts a CLI nor signs an approval.
  const externalWorkers=new Set<string>();
  app.post<{Params:ExternalParams}>('/api/runs/:id/nodes/:nodeId/external-review/rework', {bodyLimit:2300000}, async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    const parsed=implementationBundle.safeParse(request.body);if(!parsed.success)return reply.code(422).send({error:'invalid_rework_bundle'});
    const b=parsed.data,{id,nodeId}=request.params;if(b.runId!==id||b.reviewId!==nodeId)return reply.code(409).send({error:'foreign_bundle'});
    const r=getHandoffRun(id);if(!r||!Object.hasOwn(r.nodes,nodeId))return reply.code(404).send({error:'node_not_found'});
    if(externalWorkers.has(id))return reply.code(409).send({error:'run_busy'});
    const release=await acquireAmendSlot(id);let released=false,owned=false;
    const again=()=>store.snapshot.runs[id]!, requireQuiescent=()=>{
      if(handoffBusy(again())||(mutationCounts.get(id)??0)>1 || again().pausedAt || again().completedAt)throw new HandoffError('原运行并非空闲可用状态');
    };
    try{
      requireQuiescent();if(externalWorkers.has(id))throw new HandoffError('外部返工执行中');
      const plan=bundlePlan(again(),b,now()),ws=workspaceFor(r);
      if(!(ws instanceof GitWorktreeWorkspace)||!store.projectWorkspace(id))throw new HandoffError('需要本机版本工作区');
      if(!again().externalRework){
        const original=store.eventsForRun(id).find((e):e is Extract<OrchestratorEvent,{type:'review.external'}>=>
          e.type==='review.external'&&e.nodeId===nodeId&&e.summary.receiptId===b.priorReceipt&&e.summary.verdict==='changes_requested');
        if(!original||!original.body||original.body.decision!=='changes_requested'||JSON.stringify(nodePublishedInputs(r,r.nodes[nodeId]!))!==JSON.stringify(original.verifiedInputs)||
          !planMinimalRework(r,nodeId,b.targets.map(t=>t.id),'self'))throw new HandoffError('原复验的输入、当前发布和返工范围不一致');
        if(await ws.externalReviewHead(id,nodeId,original.verifiedInputs)!==b.previousHead)throw new HandoffError('复验基线已变化');
        for(const t of b.targets){const dir=await ws.externalRepairCheckout(id,t.id,t.priorCommit);await preflightRepairFiles(dir,r.nodes[t.id]!,t.files);}
        requireQuiescent();if(again()!==r)throw new HandoffError('运行已变化，仅核对未写入');
        await store.emit({type:'external.rework_opened',runId:id,at:plan.at,plan});
      }
      if(again().externalRework?.bundleId!==plan.bundleId)throw new HandoffError('返工未获受理');
      externalWorkers.add(id);owned=true;release();released=true;
      const acknowledged:Record<string,string>={};
      for(const targetId of r.nodeOrder.filter(i=>b.targets.some(t=>t.id===i))){
        const current=again(),n=current.nodes[targetId]!,t=b.targets.find(x=>x.id===targetId)!;
        if(current.externalRework?.bundleId!==plan.bundleId||current.pausedAt||current.completedAt)throw new HandoffError('返工已暂停或被替代');
        if(n.externalImplementation?.bundleId===plan.bundleId && n.publishedCommit && !n.failureReason){acknowledged[targetId]=n.publishedCommit;continue;}
        if(n.startedAt||n.dependsOn.some(dep=>!current.nodes[dep]?.finishedAt||current.nodes[dep]?.failureReason))throw new HandoffError('节点有未结算尝试或依赖，已保留现场；不会覆盖');
        const external={nodeId:targetId,prepare:(inputs:{nodeId:string;commit:string}[])=>ws.prepareExternalImplementation(id,targetId,t.priorCommit,inputs),summary:{executor:b.executor,bundleId:plan.bundleId,priorCommit:t.priorCommit,
          assignedModel:grantedModel(current.modelGrants,n)?.model,evidenceSha256:b.evidence.sha256,paths:t.files.map(f=>f.path),at:now()},
          apply:async(cwd:string,active:()=>boolean)=>applyRepairFiles(cwd,n,t.files,()=>active()&&!again().pausedAt&&again().externalRework?.bundleId===plan.bundleId)};
        const result=await runNode(id,targetId,{...buildAdvanceDeps(),externalWork:external});
        const done=again().nodes[targetId]!;
        if(!result.ok||done.failureReason||done.externalImplementation?.bundleId!==plan.bundleId||!done.publishedCommit||!done.finishedAt)
          throw new HandoffError(done.failureReason||'原交付流程尚未确认修订；不会继续其余节点');
        acknowledged[targetId]=done.publishedCommit;
      }
      const current=again(),review=current.nodes[nodeId]!;
      if(current.externalRework?.bundleId!==plan.bundleId||current.pausedAt||current.completedAt)throw new HandoffError('运行变化');
      const inputs=nodePublishedInputs(current,review);
      const prior=store.eventsForRun(id).find((e):e is Extract<OrchestratorEvent,{type:'review.external'}>=>e.type==='review.external'&&e.nodeId===nodeId&&e.summary.receiptId===plan.priorReceipt);
      if(!prior||prior.summary.verdict!=='changes_requested')throw new HandoffError('原独立复验回执缺失');
      await ws.assembleExternalReview(id,nodeId,plan.previousHead,prior.verifiedInputs,inputs,b.targets);
      const freshHead=await ws.externalReviewHead(id,nodeId,inputs);
      if(again()!==current)throw new HandoffError('复验汇集期间运行已变化');
      return {ok:true,bundleId:plan.bundleId,acknowledged,reviewHead:freshHead,verifiedInputs:inputs,awaiting:'independent_review',modelCallsStarted:0};
    }catch(e){return reply.code(e instanceof HandoffError?e.status:409).send({error:'rework_stopped',message:e instanceof HandoffError?e.message:'Git 工作区、范围或证据无法核实；现有版本保留'});}
    finally{if(!released)release();if(owned)externalWorkers.delete(id);}
  });
  const handoffBusy=(r:RunFacts)=>deletingRuns.has(r.id)||retiringRuns.has(r.id)||resetting.has(r.id)||retrying.has(r.id)||
    advancing.has(r.id)||planning.has(r.id)||supervisorPausing.has(r.id)||coordinatorTurns.has(r.id)||supervisorTurns.has(r.id)||
    nodeDialogues.pendingForRun(r.id)||baseRunner.snapshot(r.id).waiting.length>0||activity.entries.some(e=>e.runId===r.id&&e.status==='running')||
    r.nodeOrder.some(id=>resetHasWorker(r,id))||Boolean(store.recoveryIssue(r.id));
  const handoffHead=async(r:RunFacts,id:string,inputs:{nodeId:string;commit:string}[])=>{
    const w=workspaceFor(r); if(!(w instanceof GitWorktreeWorkspace)||!store.projectWorkspace(r.id))throw new HandoffError('需要本机已登记的版本工作区');
    return w.externalReviewHead(r.id,id,inputs);
  };
  type ExternalParams={id:string; nodeId:string};
  const getHandoffRun=(id:string)=>Object.hasOwn(store.snapshot.runs,id)?store.snapshot.runs[id]:undefined;
  const pausedHandoff=async(r:RunFacts,nodeId:string)=>{
    const n=Object.hasOwn(r.nodes,nodeId)?r.nodes[nodeId]:undefined;
    if(!r.pausedAt||!n||n.externalReview?.verdict==='approved'||externalWorkers.has(r.id)||handoffBusy(r)||
       store.snapshot.approvals.some(a=>a.runId===r.id&&a.status==='pending'))throw new HandoffError('没有空闲、待外部终审的暂停运行');
    if(r.externalRework?.reviewId===nodeId){
      const plan=r.externalRework, ws=workspaceFor(r), previous=store.eventsForRun(r.id).find((e):e is Extract<OrchestratorEvent,{type:'review.external'}>=>e.type==='review.external'&&e.nodeId===nodeId&&e.summary.receiptId===plan.priorReceipt&&e.summary.verdict==='changes_requested');
      if(!previous || !r.frozenAt || !r.supervisor || r.supervisor.awaitingConfirmation || r.completedAt || !(ws instanceof GitWorktreeWorkspace)||!store.projectWorkspace(r.id)||
        n.startedAt || Object.values(r.supervisor.holds).some(Boolean))throw new HandoffError('外部返工暂停现场需核实');
      await ws.assertReviewInput(r.id,nodeId);
      const state=plan.targets.map(t=>{const v=r.nodes[t.id]!;if(!v||v.controlHold||v.failureReason||(v.startedAt&&!v.finishedAt)||
        (v.publishedCommit && (v.externalImplementation?.bundleId!==plan.bundleId||v.externalImplementation.priorCommit!==t.priorCommit)))throw new HandoffError('有未结算或不一致的外部执行');return [t.id,v.publishedCommit??null];});
      if(store.snapshot.runs[r.id]!==r||handoffBusy(r))throw new HandoffError('核对期间运行发生变化');
      const details={mode:'external_review_only' as const,runId:r.id,nodeId,pausedAt:r.pausedAt,head:plan.previousHead,priorReceipt:plan.priorReceipt,graphToken:digest(JSON.stringify([plan.bundleId,state]))};
      return {...details,token:digest(JSON.stringify(details))};
    }
    // This virtual shape is for read-only eligibility verification; never modify a projected node or erase a receipt.
    const candidate={...r,pausedAt:undefined,nodes:{...r.nodes,[nodeId]:{...n,externalReview:undefined}}};
    const p=await reviewPreview(candidate,nodeId,handoffHead);
    if(store.snapshot.runs[r.id]!==r || handoffBusy(r))throw new HandoffError('核对期间运行发生变化');
    const details={mode:'external_review_only' as const,runId:r.id,nodeId,pausedAt:r.pausedAt,head:p.reviewHead,priorReceipt:n.externalReview?.receiptId??null,graphToken:p.token};
    return {...details,token:digest(JSON.stringify(details))};
  };
  app.get<{Params:ExternalParams}>('/api/runs/:id/nodes/:nodeId/external-review/resume-preview',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    reply.header('Cache-Control','no-store');const r=getHandoffRun(request.params.id);
    if(!r)return reply.code(404).send({error:'run_not_found'});
    try{return await pausedHandoff(r,request.params.nodeId);}catch(e){return reply.code(409).send({error:'resume_unavailable',message:e instanceof HandoffError?e.message:'原复验基线无法核实'});}
  });
  app.post<{Params:ExternalParams}>('/api/runs/:id/nodes/:nodeId/external-review/resume',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    const b=z.object({mode:z.literal('external_review_only'),expectedToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(request.body);
    if(!b.success)return reply.code(422).send({error:'invalid_handoff_resume'});
    const {id,nodeId}=request.params,release=await acquireAmendSlot(id);
    try{const r=getHandoffRun(id);if(!r)return reply.code(404).send({error:'run_not_found'});
      const p=await pausedHandoff(r,nodeId);if(p.token!==b.data.expectedToken || (mutationCounts.get(id)??0)>1)throw new HandoffError('暂停时间或目标终审已变化');
      // Unlike normal /resume do not enqueue a supervisor, amend, generic advance, or a model.
      await store.emit({type:'run.resumed',at:now(),runId:id,externalOnly:{nodeId,reviewHead:p.head,pausedAt:p.pausedAt}});
      return {ok:true,mode:'external_review_only',reviewHead:p.head,modelCallsStarted:0};
    }catch(e){return reply.code(409).send({error:'handoff_resume_blocked',message:e instanceof HandoffError?e.message:'原复验基线无法核实'});}finally{release();}
  });
  app.get<{Params:ExternalParams}>('/api/runs/:id/nodes/:nodeId/external-review/preview',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    reply.header('Cache-Control','no-store');const {id,nodeId}=request.params,r=getHandoffRun(id);
    if(!r)return reply.code(404).send({error:'run_not_found'});
    if(externalWorkers.has(id)||handoffBusy(r))return reply.code(409).send({error:'run_busy'});
    try{const p=await reviewPreview(r,nodeId,handoffHead);if(store.snapshot.runs[id]!==r||handoffBusy(r))throw new HandoffError('运行状态已变化');
      return p;
    }catch(e){return reply.code(e instanceof HandoffError?e.status:409).send({error:'unavailable',message:e instanceof HandoffError?e.message:'审查工作树或已发布版本不一致'});}
  });
  app.get<{Params:ExternalParams & {receiptId:string}}>('/api/runs/:id/nodes/:nodeId/external-review/receipts/:receiptId',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    const {id,nodeId,receiptId}=request.params;reply.header('Cache-Control','no-store');
    if(!getHandoffRun(id)||!/^[a-f0-9]{64}$/.test(receiptId))return reply.code(404).send({error:'receipt_not_found'});
    const e=store.eventsForRun(id).find((x):x is Extract<OrchestratorEvent,{type:'review.external'}>=>
      x.type==='review.external'&&x.nodeId===nodeId&&x.summary.receiptId===receiptId);
    return e?.body??reply.code(404).send({error:'receipt_not_found'});
  });
  app.post<{Params:ExternalParams}>('/api/runs/:id/nodes/:nodeId/external-review',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    const body=externalSubmit.safeParse(request.body); if(!body.success)return reply.code(422).send({error:'invalid_external_receipt'});
    const {receipt,expectedToken}=body.data,{id,nodeId}=request.params,receiptId=publicDigest(receipt);
    if(receipt.runId!==id||receipt.nodeId!==nodeId)return reply.code(409).send({error:'foreign_receipt'});
    const release=await acquireAmendSlot(id);let released=false;try{
      const r=getHandoffRun(id);if(!r||!Object.hasOwn(r.nodes,nodeId))return reply.code(404).send({error:'node_not_found'});
      const existing=r.nodes[nodeId]?.externalReview; let gate:string;
      if(existing?.receiptId===receiptId){
        const found=store.eventsForRun(id).find((x):x is Extract<OrchestratorEvent,{type:'review.external'}>=>
          x.type==='review.external'&&x.nodeId===nodeId&&x.summary.receiptId===receiptId&&x.binding===expectedToken);
        if(!found)return reply.code(409).send({error:'stale_token'});
        gate=found.gate;
      }else{
        if(externalWorkers.has(id)||handoffBusy(r)|| (mutationCounts.get(id)??0)>1)throw new HandoffError('运行正在变化');
        const p=await reviewPreview(r,nodeId,handoffHead);
        proveSubmission(p,expectedToken,receipt);
        if(store.snapshot.runs[id]!==r||handoffBusy(r)||(mutationCounts.get(id)??0)>1)throw new HandoffError('核验期间运行状态已变化');
        const at=now();gate=p.gate;
        await store.emit({type:'review.external',runId:id,nodeId,at,controlEpoch:p.controlEpoch,failedAt:p.failedAt,binding:p.token,gate,
          verifiedInputs:p.verifiedInputs,body:receipt,summary:{executor:receipt.executor,verdict:receipt.decision,reviewHead:p.reviewHead,
          at,receiptId,assignedModel:p.assignedModel,reportSha256:receipt.report.sha256}});
        if(store.snapshot.runs[id]?.nodes[nodeId]?.externalReview?.receiptId!==receiptId)throw new HandoffError('收据不再适用于当前轮次');
      }
      release();released=true;
      // Only the pre-bound human gate is opened; never run the general advance loop on receipt.
      let current=store.snapshot.runs[id]!;
      const approval=current.nodes[gate];
      if(receipt.decision==='approved'&&approval?.type==='approval'&&!approval.startedAt&&
         current.nodes[nodeId]?.externalReview?.receiptId===receiptId&&!current.pausedAt&&!current.completedAt&&!handoffBusy(current)&&
         approval.dependsOn.length===1&&approval.dependsOn[0]===nodeId&&deriveNodeStatus(current,current.nodes[nodeId]!)==='completed'&&
         !upstreamGateBlock(current,approval)){
        const opened=await runNode(id,gate,buildAdvanceDeps());if(!opened.ok)return reply.code(409).send({error:'gate_pending',accepted:true,receiptId,message:opened.reason});
      }
      current=store.snapshot.runs[id]!;
      return {accepted:true,receiptId,verdict:receipt.decision,approval:store.snapshot.approvals.find(x=>x.runId===id&&x.nodeId===gate&&x.status==='pending')?.id,
        nodeStatus:deriveNodeStatus(current,current.nodes[nodeId]!),modelCallsStarted:0};
    }catch(e){return reply.code(e instanceof HandoffError?e.status:409).send({error:'external_receipt_rejected',message:e instanceof HandoffError?e.message:'版本或收据无法核实'});}
    finally{if(!released)release();}
  });
  app.post<{Params:{id:string}}>('/api/runs/:id/monitor/hidden-calls',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({error:'local_workbench_required'});
    const q=hideCallsBody.safeParse(request.body); if(!q.success)return reply.code(422).send({error:'invalid_visibility_selection'});
    const {id}=request.params,release=await acquireAmendSlot(id);
    try{const r=getHandoffRun(id);if(!r)return reply.code(404).send({error:'run_not_found'});
      const ids=selectHiddenCalls(store.eventsForRun(id),id,q.data.expectedModel,q.data.callIds).filter(x=>!r.monitorHiddenCallIds?.includes(x));
      if(ids.length)await store.emit({type:'monitor.calls_hidden',runId:id,at:now(),callIds:ids});
      return {hidden:store.snapshot.runs[id]!.monitorHiddenCallIds??[],audit:'retained'};
    }catch(e){return reply.code(e instanceof HandoffError?e.status:409).send({error:'invalid_selection'});}finally{release();}
  });


  /** A restart may mark one fully-quiescent, bound review as paused. Only the exact operator
   * review handoff can assess it; workers must remain stopped until an atomic valid decision. */
  function exactColdReviewPause(run:RunFacts,node:NodeFacts|undefined,record:ApprovalRecord|undefined) {
    const cold=run.coldReviewPause;
    if(!cold||!node||!record||cold.reviewNodeId!==node.id||cold.approvalId!==record.id||!coldReviewPauseMatches(run,store.snapshot.approvals,cold)||
      supervisorClosing||supervisorPausing.has(run.id)||store.recoveryIssue(run.id)||advancing.has(run.id)||retrying.has(run.id)||
      resetting.has(run.id)||scopeResumeBusy.has(run.id)||supervisorTurns.has(run.id)||
      Object.values(run.nodes).some(n=>resetHasWorker(run,n.id)))return;
    const source=latestReviewRequest(runEvents(run.id),run.id,node);
    if(!source||source.verdict.callId!==cold.reviewCallId||JSON.stringify(record.verifiedInputs)!==JSON.stringify(nodePublishedInputs(run,node)))return;
    return cold;
  }
  /** The original review receipt is a reason to ask the PM, never permission from a human.
   * Used by an explicit legacy handoff and by a live, genuine PM recheck; never on app startup. */
  async function settlePmReview(run:RunFacts,node:NodeFacts,record:ApprovalRecord,sourceKind:'operator'|'model') {
    const runId=run.id,nodeId=node.id,inputs=record.verifiedInputs??[],events=runEvents(runId);
    const latest=latestReviewRequest(events,runId,node),callId=latest?.verdict.callId;
    const blocked=(message:string)=>({status:409,body:{ok:false,disposition:'human',message}});
    if(!run.supervisor||!record.reworkOnly||record.status!=='pending'||node.type!=='review'||!node.escalated||node.verdict!=='changes_requested'||
       !callId||!inputs.length||JSON.stringify(inputs)!==JSON.stringify(nodePublishedInputs(run,node))||store.recoveryIssue(runId))return blocked('原审批、审查调用或冻结输入不一致，未调用编排器。');
    const coldPause=run.pausedAt&&sourceKind==='operator'?exactColdReviewPause(run,node,record):undefined;
    if(run.pausedAt&&!coldPause)return blocked('仅可研判服务重启暂停的原审查；其他暂停保持不变。');
    const base={run,review:node,callId,inputs,verdict:'changes_requested' as const,cwd:store.projectWorkspace(runId)??run.workspaceRoot,...(coldPause&&{coldPause})};
    const source=reviewArbitrationMaterial(base,events);
    if(!source)return blocked('缺少同一审查调用的公开结算及完整原文，未安排返工。');
    if(sourceKind==='operator'&&!events.some(e=>e.type==='orchestrator.message'&&e.reviewHandoff?.approvalId===record.id&&e.reviewHandoff.reviewCallId===callId)){
      await store.emit({type:'orchestrator.message',runId,at:now(),role:'orchestrator',
        reviewHandoff:{approvalId:record.id,reviewCallId:callId,reviewNodeId:nodeId,graphVersion:run.supervisor.graphVersion,kind:'request_pm_assessment',...(coldPause&&{coldPause})},
        text:'已收到本机转交请求 · '+node.title+'。仅请求编排器独立研判，不代表人工批准返工或签收。'});
    }
    const decision=await reviewPm.assess(base);
    const pending=store.snapshot.approvals.find(a=>a.runId===runId&&a.nodeId===nodeId&&a.id===record.id&&a.status==='pending');
    const current=store.snapshot.runs[runId];
    if(!pending||!current?.supervisor||current.completedAt||current.supervisor.graphVersion!==run.supervisor.graphVersion||
       current.nodes[nodeId]?.controlEpoch!==node.controlEpoch||(current.pausedAt??null)!==(run.pausedAt??null)||
       JSON.stringify(nodePublishedInputs(current,current.nodes[nodeId]!))!==JSON.stringify(inputs))
      return blocked('研判期间审批或冻结输入已变化，未重置。');
    if(!pending.ownerReview)await store.emit({type:'review.escalated',at:now(),runId,nodeId,...(node.controlEpoch&&{controlEpoch:node.controlEpoch}),
      record:{...pending,ownerReview:{graphVersion:current.supervisor.graphVersion,callId,verdict:'changes_requested',receipt:decision,issues:source.issues}}});
    return {status:200,body:{ok:true,disposition:'human',applied:false,decisionReceipt:decision,
      message:'编排器分析已返回，请在 PM 对话决定是否重跑。原节点和发布未更改。'}};
  }

  function ownerDecision(r:RunFacts,record:ApprovalRecord){
    const events=runEvents(r.id);
    return reviewChoiceView(r,record,events,affected=>
      affected.some(id=>resetHasWorker(r,id))?'有受影响的节点正在执行。':
      affectsConfirmedApproval(r,record.nodeId,affected)?'范围内已有人工审批或已签收交付，不会作废。':undefined);
  }
  const ownerChoiceBody=z.object({approvalId:z.string().min(1).max(180),token:z.string().regex(/^[0-9a-f]{64}$/),
    kind:z.enum(['rerun','waive']),scope:z.enum(['formal-rerun','conditional-only'])}).strict();
  app.post<{Params:{id:string;nodeId:string}}>('/api/runs/:id/nodes/:nodeId/review-choice',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可决定本轮审查。'});
    const parsed=ownerChoiceBody.safeParse(request.body);
    if(!parsed.success)return reply.code(422).send({message:'审查决定或范围无效。'});
    const {id,nodeId}=request.params,{kind,scope,token,approvalId}=parsed.data;
    if((kind==='waive')!==(scope==='conditional-only'))return reply.code(422).send({message:'范围与决定不符。'});
    const release=await acquireAmendSlot(id);
    let kick=false;
    try{
      const r=store.snapshot.runs[id],record=store.snapshot.approvals.find(a=>a.id===approvalId&&a.runId===id&&a.nodeId===nodeId);
      if(!r||!record?.ownerReview)return reply.code(404).send({message:'没有对应的审查决策单。'});
      const old=record.ownerChoice;
      if(old)return old.token===token&&old.kind===kind&&old.scope===scope?{ok:true,replayed:true,choice:kind,scope}:
        reply.code(409).send({message:'此审查已按另一份决定处理，不会重复派工。'});
      const read=()=>{const current=store.snapshot.runs[id],record=store.snapshot.approvals.find(a=>a.id===approvalId&&a.runId===id&&a.status==='pending');
        return current&&record&&ownerDecision(current,record);};
      const grant=read();
      if(!grant||grant.view.token!==token)return reply.code(409).send({message:'审查回执、范围或运行状态已变化，请查看当前决策卡。'});
      if(!(kind==='waive'?grant.view.canWaive:grant.view.canRerun))return reply.code(409).send({message:kind==='waive'?grant.view.hardBlock:grant.view.rerunBlock});
      if(supervisorClosing||supervisorPausing.has(id)||resetting.has(id)||retrying.has(id)||store.recoveryIssue(id))return reply.code(409).send({message:'工作台正在切换状态，未提交。'});
      if(kind==='rerun'){
        const problem=await checkControlWorkspace(r,[...grant.view.reset,...grant.view.revalidate]);
        if(problem||read()?.view.token!==token)return reply.code(409).send({message:problem??'核对期间版本变化，未重跑。'});
      }
      const choice=grant.choice(kind);
      await store.emit({type:'approval.decided',runId:id,nodeId,at:now(),expectedGraphVersion:choice.graphVersion,approvalId,
        ownerChoice:choice,decision:'reject',actor:'local-workbench-owner',
        reason:kind==='waive'?'拒绝重跑，仅转入有条件验收；原审查结论和正式门槛不变。':'同意编排器推荐的定点范围：'+choice.roots.join('、')+'。'+grant.view.reason});
      if(!store.snapshot.approvals.some(a=>a.id===approvalId&&a.runId===id&&a.ownerChoice?.token===token))
        return reply.code(409).send({message:'版本已变化，主机未执行该决定。'});
      kick=kind==='rerun';return {ok:true,choice:kind,scope,formalStatus:'not-accepted',next:kind==='waive'?'conditional-acceptance':'approved-rerun'};
    }finally{release();if(kick)void advance(id);}
  });
  // Export the frozen *handoff*, not a new release or an attestation that blocked artifacts passed.
  app.get<{Params:{id:string;nodeId:string}}>('/api/runs/:id/nodes/:nodeId/conditional-review',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可读取条件交接单。'});
    const {id,nodeId}=request.params,r=store.snapshot.runs[id],a=store.snapshot.approvals.find(a=>a.runId===id&&a.nodeId===nodeId&&a.id===r?.nodes[nodeId]?.ownerReviewGate);
    if(!r||!a?.ownerReview||a.ownerChoice?.kind!=='waive')return reply.code(404).send({message:'没有本轮的条件验收交接单。'});
    return reply.header('Cache-Control','no-store').header('Content-Disposition','attachment; filename="conditional-review-handoff.json"').send({
      schema:'owner-conditional-review/v1',runId:id,nodeId,graphVersion:a.ownerReview.graphVersion,scope:'conditional-only',formalStatus:'not-accepted',
      next:'awaiting-separate-human-acceptance',reviewCallId:a.ownerReview.callId,originalVerdict:a.ownerReview.verdict??'changes_requested',
      verifiedInputs:a.verifiedInputs,findings:a.ownerReview.issues,pmReceipt:a.ownerReview.receipt,ownerDecision:a.ownerChoice,decidedAt:a.decidedAt});
  });
  // A separate, genuine local-owner acceptance advances only the already approved scoped branch.
  // Formal graph events, protected review, worker assignments and original publications are unchanged.
  app.post<{Params:{id:string;nodeId:string}}>('/api/runs/:id/nodes/:nodeId/approve-conditional',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可核准条件合并。'});
    const parsed=z.object({approvalId:z.string().min(1).max(180),token:z.string().regex(/^[a-f0-9]{64}$/),
      projection:z.string().regex(/^[a-f0-9]{64}$/),scope:z.literal('merge-published-files-only')}).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(422).send({message:'请明确核准仅打包已发布文件，不作正式验收。'});
    const {id,nodeId}=request.params,{approvalId,token,projection}=parsed.data,release=await acquireAmendSlot(id);
    try{
      const locate=()=>{const r=getHandoffRun(id),a=store.snapshot.approvals.find(a=>a.id===approvalId&&a.runId===id&&a.nodeId===nodeId);
        const b=r&&a&&ownerTrialBasis(r,a);
        if(!r||!a||!b||r.nodes[nodeId]?.ownerReviewGate!==approvalId||a.ownerChoice?.kind!=='waive'||a.ownerChoice.token!==token||
           b.projection!==projection||r.completedAt||r.supervisor?.awaitingConfirmation||store.recoveryIssue(id)||supervisorClosing||supervisorPausing.has(id))return;
        return {r,a,b};};
      const input=locate(),root=store.projectWorkspace(id);
      if(!input||!root)return reply.code(409).send({message:'不可核实当前候选和后续审批、合并节点，不会重跑或改正式记录。'});
      const {r,a,b}=input;
      if(a.ownerTrial?.stage==='merged')return {ok:true,stage:'merged',package:a.ownerTrial.package,replayed:true};
      const facts={token,approvalId,reviewId:nodeId,gateId:b.gateId,mergeId:b.mergeId,graphVersion:r.supervisor!.graphVersion,projection};
      if(!a.ownerTrial)await store.emit({type:'orchestrator.message',runId:id,at:now(),role:'user',
        text:'同意仅合并当前已发布文件作为有条件交付；保留原审查和未达标项，不作正式验收。',ownerTrial:{...facts,stage:'accepted'}});
      const current=locate();
      if(current?.a.ownerTrial?.stage!=='accepted')return reply.code(409).send({message:'审批状态已变化。'});
      const pack=await mergeConditionalSnapshot(root,current.r,current.a,current.b,()=>locate()?.a.ownerTrial?.stage==='accepted');
      await store.emit({type:'orchestrator.message',runId:id,at:now(),role:'orchestrator',
        text:'条件文件包已合并：'+pack.fileCount+' 个已发布文件。正式验收未签收。',
        ownerTrial:{...facts,stage:'merged',package:pack}});
      if(locate()?.a.ownerTrial?.stage!=='merged')return reply.code(409).send({message:'条件交付回执未确认，正式运行未改变。'});
      return {ok:true,stage:'merged',package:pack};
    }catch{return reply.code(409).send({message:'条件合并未完成，请核对冻结文件与交付清单；不会自动重跑。'});}
    finally{release();}
  });
  app.get<{Params:{id:string;nodeId:string}}>('/api/runs/:id/nodes/:nodeId/conditional-archive',async(request,reply)=>{
    if(!localWorkbench(request))return reply.code(403).send({message:'仅本机工作台可读取条件交付。'});
    const {id,nodeId}=request.params,r=getHandoffRun(id),root=store.projectWorkspace(id),
      a=store.snapshot.approvals.find(x=>x.runId===id&&x.nodeId===nodeId&&r?.nodes[nodeId]?.ownerReviewGate===x.id),t=a?.ownerTrial;
    if(!r||!root||t?.stage!=='merged'||!t.package||!a?.ownerChoice)return reply.code(404).send({message:'尚未形成可核验的条件文件包。'});
    try{const p=await conditionalArchivePath(root,r,t.token),m=await lstat(p);
      if(!m.isFile()||m.isSymbolicLink()||m.nlink!==1||m.size!==t.package.bytes||m.size>272*1024*1024)throw Error();
      const bytes=await readFile(p);
      if(bytes.length!==t.package.bytes||createHash('sha256').update(bytes).digest('hex')!==t.package.digest)throw Error();
      return reply.header('Content-Disposition','attachment; filename="conditional-delivery.zip"').header('Cache-Control','no-store').type('application/zip').send(bytes);
    }catch{return reply.code(409).send({message:'交付包变化或不可读，未提供。'});}
  });
  const deciding = new Set<string>();

  app.post<{ Params: { id: string; nodeId: string } }>(
    '/api/runs/:id/nodes/:nodeId/approval',
    async (request, reply) => {
      const { id: runId, nodeId } = request.params;
      const release=await acquireAmendSlot(runId);
      try {
      const run = store.snapshot.runs[runId];
      if (!run) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      const node = run.nodes[nodeId];
      const replay=approvalBodySchema.safeParse(request.body);
      if(runnerMode==='real' && run.supervisor && localWorkbench(request) && replay.success &&
        replay.data.decision==='review_rework' && !replay.data.targetNodeIds && !replay.data.scope &&
        replay.data.requestReReview===undefined && !replay.data.previewToken &&
        store.snapshot.approvals.some(x=>x.id===replay.data.expectedApprovalId&&x.runId===runId&&x.nodeId===nodeId&&x.reworkOnly&&x.status==='superseded')){
        const es=runEvents(runId),ap=replay.data.expectedApprovalId;
        const applied=es.find(e=>e.type==='review.verdict'&&e.nodeId===nodeId&&e.recoveredApprovalId===ap&&e.decisionReceipt?.phase==='decided'&&e.minimalRework?.nodeIds.length);
        if(applied?.type==='review.verdict')return {ok:true,applied:true,replayed:true,disposition:'rework',targets:applied.minimalRework!.nodeIds,decisionReceipt:applied.decisionReceipt};
        const reset=es.find(e=>e.type==='node.reset'&&e.nodeId===nodeId&&e.integrationRecovery?.sourceApprovalId===ap&&e.integrationRecovery?.reviewDecisionRequestId);
        if(reset?.type==='node.reset'){
          const pm=es.find(e=>e.type==='orchestrator.message'&&e.decisionReceipt?.phase==='decided'&&e.decisionReceipt.action==='recheck'&&e.decisionReceipt.requestId===reset.integrationRecovery?.reviewDecisionRequestId);
          if(pm?.type==='orchestrator.message')return {ok:true,applied:true,replayed:true,disposition:'recheck',targets:[nodeId],decisionReceipt:pm.decisionReceipt};
        }
      }
      const pausedReviewGrant=runnerMode==='real'&&localWorkbench(request)&&replay.success&&replay.data.decision==='review_rework'&&
        !replay.data.targetNodeIds&&!replay.data.scope&&replay.data.requestReReview===undefined&&!replay.data.previewToken&&
        exactColdReviewPause(run,node,store.snapshot.approvals.find(a=>a.id===replay.data.expectedApprovalId&&a.runId===runId&&a.nodeId===nodeId));
      if(run.supervisor && (run.pausedAt&&!pausedReviewGrant||supervisorPausing.has(runId)||run.completedAt||run.supervisor.awaitingConfirmation||archivedSupervisorNode(run,nodeId)))
        return reply.code(409).send({error:'protected_version',message:'暂停或已交付时不能更改审批。'});
      if (!node || (node.type !== 'approval' && !node.escalated)) {
        return reply.code(404).send({ error: 'approval_node_not_found' });
      }
      const body = approvalBodySchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }

      const record = store.snapshot.approvals.find(
        (item) => item.runId === runId && item.nodeId === nodeId && item.status === 'pending',
      );
      if (!record || deciding.has(record.id) || deriveNodeStatus(run, node) !== 'waiting_approval') {
        return reply.code(409).send({ error: 'no_pending_approval', message: '当前节点没有可提交的审批' });
      }
      if (record.id !== body.data.expectedApprovalId) {
        return reply.code(409).send({ error: 'approval_request_changed', message: '审批轮次已变化。本次操作未提交，请核对新审批单。' });
      }
      const { decision, reason } = body.data;
      if(decision==='review_rework'){
        // A repair supersedes this failed review. It never signs for the assignee.
        if(!localWorkbench(request)||!run.supervisor||!record.reworkOnly||node.type!=='review'||
           !node.escalated||node.verdict!=='changes_requested'||store.recoveryIssue(runId))
          return reply.code(409).send({message:'只可在本机将未通过的监督审查交给编排器。'});
        if(runnerMode==='real'){
          if(body.data.targetNodeIds||body.data.scope||body.data.requestReReview!==undefined||body.data.previewToken)
            return reply.code(422).send({message:'应由编排器独立选择返工范围，不能从客户端指定节点或直接批准。'});
          const settled=await settlePmReview(run,node,record,'operator');return reply.code(settled.status).send(settled.body);
        }
        const latest=latestReviewRequest(runEvents(runId),runId,node);
        const issues=latest?.verdict.issues ?? (latest?.body
          ? parseReviewIssues(latest.body+'\nVERDICT: CHANGES_REQUESTED') : undefined);
        if(!issues?.length && latest?.verdict.callId && !body.data.targetNodeIds && record.verifiedInputs?.length &&
           record.verifiedInputs.every(i=>i.commit && run.nodes[i.nodeId]?.publishedCommit===i.commit)){
          const fingerprint=createHash('sha256').update(JSON.stringify(['review-detail',nodeId,record.verifiedInputs])).digest('hex');
          if(run.reworkBoundaries?.some(b=>b.id===fingerprint)||advancing.has(runId)||resetHasWorker(run,nodeId))
            return reply.code(409).send({message:'相同输入仅补审一次，请核对已有审查回执。'});
          await store.emit({type:'node.reset',runId,nodeId,at:now(),scope:'self',integrationRecovery:{gateId:nodeId,fingerprint},
            reason:'上次只有驳回结论，缺少具体证据。请重新读取当前 HEAD 的最新文件，核对上一轮阻断项是否仍成立。已解决的问题不能重复驳回。仅在仍有实际阻断时列出 ISSUES 及证据；区分审查环境限制与交付缺陷。独立给出本次裁决。'});
          if(!store.snapshot.approvals.some(a=>a.id===record.id&&a.status==='superseded'))
            return reply.code(409).send({message:'未能安全安排补审。'});
          void advance(runId);
          return {ok:true,targets:[nodeId]};
        }
        const proposed=[...new Set(issues?.map(i=>i.nodeId))];
        const targets=body.data.targetNodeIds ? [...new Set(body.data.targetNodeIds)] : proposed;
        if(!targets.length || targets.some(id=>!proposed.includes(id)) ||
           (targets.length!==proposed.length && !reason?.trim()))
          return reply.code(422).send({message:'定点返工必须选择审查涉及的节点，并说明缩小范围的依据。'});
        const plan=planMinimalRework(run,nodeId,targets,'self');
        if(!latest?.verdict.callId||!issues?.length||!plan)
          return reply.code(409).send({message:'未能从本轮审查中核实返工对象。请向编排器补充具体问题，不会猜测或重置节点。'});
        const inputs=record.verifiedInputs;
        if(!inputs?.length || inputs.some(i=>!i.commit||run.nodes[i.nodeId]?.publishedCommit!==i.commit||
          !run.nodes[i.nodeId]?.finishedAt||run.nodes[i.nodeId]?.failureReason)||
          targets.some(id=>!inputs.some(i=>i.nodeId===id)))
          return reply.code(409).send({message:'上游版本与审查输入不一致，已停止返工。'});
        const affected=[...plan.reset,...plan.revalidate];
        const conflict=await checkControlWorkspace(run,affected);
        if(conflict||plan.active.length||affected.some(id=>resetHasWorker(run,id))||
           advancing.has(runId)||retrying.has(runId)||supervisorPausing.has(runId)||
           store.snapshot.runs[runId]!==run||!store.snapshot.approvals.some(a=>a.id===record.id&&a.status==='pending'))
          return reply.code(409).send({message:conflict||'运行状态已变化或仍有任务在执行，请刷新后重试。'});
        await store.emit({type:'review.verdict',runId,nodeId,at:now(),verdict:'changes_requested',
          ...(node.controlEpoch && {controlEpoch:node.controlEpoch}),callId:latest.verdict.callId,recoveredApprovalId:record.id,issues:issues.map(issue=>reason?.trim()&&targets.includes(issue.nodeId)
            ? {...issue,reason:issue.reason+'；本轮复核依据：'+reason.trim().slice(0,1000)} : issue),
          minimalRework:{nodeIds:targets,scope:'self'},rework:{}});
        if(!store.snapshot.approvals.some(a=>a.id===record.id&&a.status==='superseded'))
          return reply.code(409).send({message:'原审批尚未失效，请刷新核对。'});
        void advance(runId);
        return {ok:true,targets};
      }
      if(record.reworkOnly&&decision==='approve')return reply.code(409).send({error:'review_rework_required',message:'请指定返工任务并重新审查，不能直接批准未通过的审查。'});
      const rework=decision==='reject' && body.data.targetNodeIds
        ? {nodeIds:body.data.targetNodeIds,scope:body.data.scope??'self' as const,requestReReview:body.data.requestReReview??true}:undefined;
      const pmDenial=decision==='reject' && !!run.supervisor;
      if(pmDenial && (rework || body.data.scope || body.data.requestReReview!==undefined || body.data.previewToken))
        return reply.code(409).send(pmOnlyError);
      if(pmDenial && body.data.expectedGraphVersion!==undefined && body.data.expectedGraphVersion!==nodeControlVersion(run))
        return reply.code(409).send({error:'graph_version_conflict',message:'任务图已变化，请核对当前审批。'});
      if(pmDenial && (!reason?.trim() || reason.length>2000))
        return reply.code(422).send({error:'rejection_reason_required', message:'请说明没有通过的原因，PM 将据此安排修正。'});
      if(decision==='reject' && !pmDenial){
        if(!rework||!reason?.trim()||reason.length>2000)return reply.code(422).send({error:'rework_selection_required',message:'请输入驳回理由，并选择需要返工的上游实施任务。'});
        if(nodeControlVersion(run)!==body.data.expectedGraphVersion)return reply.code(409).send({error:'graph_version_conflict',message:'任务图已变化，请重新预览返工范围。'});
        if(body.data.previewToken && body.data.previewToken!==impactToken(run,rework.nodeIds,rework.scope,(id,n)=>nodeInFlight.has(nodeInFlightKey(id,n)),store,nodeId,rework.requestReReview))
          return reply.code(409).send({error:'preview_changed',message:'节点执行、审批或证据已变化，请重新预览。'});
        const plan=planMinimalRework(run,nodeId,rework.nodeIds,rework.scope,rework.requestReReview);
        if(!plan)return reply.code(422).send({error:'invalid_rework_targets',message:'返工目标必须是本次审批的上游实施任务；额外复审需已授权的审查 Agent。'});
        if(plan.active.length||[...plan.reset,...plan.revalidate].some(n=>nodeInFlight.has(nodeInFlightKey(runId,n))))
          return reply.code(409).send({error:'rework_running',message:'请先停止受影响的执行任务，再确认返工。'});
        const busy=(id:string,n:string)=>nodeInFlight.has(nodeInFlightKey(id,n));
        const observed=impactToken(run,rework.nodeIds,rework.scope,busy,store,nodeId,rework.requestReReview);
        const problem=await checkControlWorkspace(run,[...plan.reset,...plan.revalidate]);
        if(problem)return reply.code(409).send({error:'workspace_recovery_required',message:problem});
        const current=store.snapshot.runs[runId];
        if(!current||current.pausedAt||current.completedAt||supervisorPausing.has(runId)||!store.snapshot.approvals.some(a=>a.id===record.id&&a.status==='pending')||
          observed!==impactToken(current,rework.nodeIds,rework.scope,busy,store,nodeId,rework.requestReReview))
          return reply.code(409).send({error:'preview_changed',message:'核验期间审批或执行状态已变化，请重新预览。'});
      }
      const blocked = upstreamGateBlock(run,node);
      if(decision==='approve' && blocked)return reply.code(409).send({error:'upstream_not_verified',message:blocked});
      if (record.verifiedInputs?.some(({ nodeId: id, commit }) =>
        run.nodes[id]?.publishedCommit !== commit || !run.nodes[id]?.finishedAt || run.nodes[id]?.failureReason)) {
        return reply.code(409).send({ error: 'approval_input_changed', message: '审批所对应的产物版本已变化，请重置审批节点并核对新版本。' });
      }
      const actor = resolveActor(request.headers, body.data.actor);
      const handoffTo = body.data.handoffTo?.trim();
      if (decision === 'handoff' && !handoffTo) {
        return reply.code(400).send({ error: 'handoff_target_required', message: '请填写接收审批的人' });
      }
      if (record.handedOffTo && record.handedOffTo !== actor) {
        return reply.code(403).send({ error: 'approval_assigned', message: `该审批已转交给 ${record.handedOffTo}` });
      }

      deciding.add(record.id);
      const at = now();
      try {
        await store.emit({
          type: 'approval.decided',
          at,
          runId,
          nodeId,
          approvalId: record.id,
          decision,
          actor,
          reason,
          ...(pmDenial&&{pmRework:true as const}),
          ...(rework&&{rework,expectedGraphVersion:body.data.expectedGraphVersion}),
          nextRecord: decision === 'handoff' ? {
            id: `ap-${randomUUID()}`,
            runId,
            nodeId,
            status: 'pending',
            requestedAt: at,
            handedOffTo: handoffTo,
            verifiedInputs: record.verifiedInputs,
            ...(record.reworkOnly&&{reworkOnly:true as const}),
          } : undefined,
        });
      } finally {
        deciding.delete(record.id);
      }

      if(decision==='reject'&&!store.snapshot.approvals.some(a=>a.id===record.id&&a.status==='rejected'))
        return reply.code(409).send({error:'approval_changed',message:'审批或目标状态变化，未应用返工。'});
      if(pmDenial)await store.emit({type:'orchestrator.message',role:'user',runId,at:now(),feedbackNodeId:nodeId,text:'审批已驳回：'+reason});
      void advance(runId);
      return deriveRunDetailWithIds(store.snapshot.runs[runId]!, runEvents(runId), resolveAgent);
      } finally {release();}
    },
  );

  /* ---------------------------------------------------------------- *
   * SSE：编排层只发布，看板只订阅
   * ---------------------------------------------------------------- */

  const eventStreams = new Set<ServerResponse>();
  const replayStream = new RunEventReplay();
  const writeFrame = (response: ServerResponse, wire: string) => {
    // Never queue an unbounded history behind a slow client. Its Last-Event-ID
    // allows replay or a fresh snapshot when the bounded buffer has rolled over.
    if (response.destroyed || response.writableEnded) return;
    if (response.writableLength + Buffer.byteLength(wire) > 5 * 1024 * 1024) response.destroy();
    else response.write(wire);
  };
  function broadcastRolePreview(runId: string, scope: RunRole, turnId: string, text: string) {
    // SSE snapshots don't advance the shared cursor. Reconnect reads the role projection via GET.
    const wire = 'data: ' + JSON.stringify({ runId, checkpoint: true, rolePreview: { scope, turnId, text } }) + '\n\n';
    for (const response of eventStreams) writeFrame(response, wire);
  }
  const stopBroadcast = store.bus.subscribe((event: OrchestratorEvent) => {
    if (event.type === 'role.preview') return; // Broadcast as a bounded role snapshot, not workflow activity.
    const run = store.snapshot.runs[event.runId];
    if (run && event.type === 'agent.usage' && event.record.nodeId && !run.nodes[event.record.nodeId]?.finishedAt) {
      activity.recordOutcome(run,event.record);
    }
    // RunStore publishes the tombstone only after durable removal. Retire prior
    // frames now, not at DELETE start (a refused cleanup must stay replayable).
    if (event.type === 'run.deleted') replayStream.forgetRun(event.runId);
    else if (!run && store.wasDeleted(event.runId)) return;
    const raw = publicRun.project(event);
    if (!raw) return;
    const view = run ? deriveEvents(run, [raw], resolveAgent, identifyEvent, false)[0] : undefined;
    if (raw.type === 'agent.output' && (!view || view.kind === 'thinking')) return;
    const notice = publicRun.notice(raw);
    const wire = replayStream.append({ runId: event.runId, event: view, raw: notice }, event.runId);
    for (const response of eventStreams) writeFrame(response, wire);
  });
  app.addHook('preClose', async () => {
    stopBroadcast();
    const tasks = [...advancing.values(), ...planning.values()];
    const activeIds = new Set([...advancing.keys(), ...planning.keys()]);
    for (const task of tasks) task.controller.abort();
    for (const controller of planRechecks.values()) controller.abort();
    await Promise.race([
      Promise.allSettled([
        ...tasks.map(task => task.done),
        ...Array.from(activeIds, async runId => runner.cancel?.({ runId })),
      ]),
      new Promise<void>(resolve => setTimeout(resolve, 4000).unref()),
    ]);
    for (const response of eventStreams) response.end();
    const turns = [...roleTurns.values()];
    for (const turn of turns) turn.controller.abort();
    if (turns.length) await Promise.race([
      Promise.allSettled(turns.map(turn => turn.done ?? turn.accepted)),
      new Promise<void>(resolve => setTimeout(resolve, 2000).unref()),
    ]);
  });

  app.get('/events', async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    eventStreams.add(reply.raw);
    const heartbeat = setInterval(() => writeFrame(reply.raw, ': ping\n\n'), 15_000);
    reply.raw.once('close', () => {
      eventStreams.delete(reply.raw);
      clearInterval(heartbeat);
    });
    const cursor = request.headers['last-event-id'];
    if (typeof cursor === 'string' && cursor) {
      for (const wire of replayStream.resume(cursor)) writeFrame(reply.raw, wire);
    }
    writeFrame(reply.raw, replayStream.checkpoint());
  });

  /* ---------------------------------------------------------------- *
   * 身份
   * ---------------------------------------------------------------- */

  /**
   * 当前操作者。前端只拿它做展示与校验，真正的身份判定仍在每个写接口里
   * 各自解析（只要请求头的来源不变，两边结果必然一致）。
   */
  app.get('/api/identity', async (request) => ({
    actor: resolveActor(request.headers),
  }));

  /**
   * 启动自愈：把「事实说在跑、实际没有进程」的节点收敛掉。
   *
   * 服务重启时，上一轮拉起的 Agent 已经随父进程消失，但事实里还留着
   * `startedAt`、没有 `finishedAt`——投影出来就是永远的「运行中」。这种
   * 僵死状态骗的不只是界面：调度器也不会再碰它（它不在就绪集合里），
   * 用户只能一个个手动点停止。
   *
   * 判据是「登记表里有没有这个 runId/nodeId 的活进程」，而不是「有没有
   * startedAt」——正在跑的节点当然也有 startedAt。
   *
   * 刻意不自动往下推进：重启不代表用户想继续烧钱，恢复执行必须由人发起。
   */
  async function reconcileStaleNodes(): Promise<{
    recovered: number;
    pausedRuns: number;
    /** 停在拆解中途、被收敛成失败的运行数 */
    interruptedPlans: number;
  }> {
    const active = new Set<string>();
    if (options.registry) {
      try {
        for (const record of await options.registry.list()) {
          active.add(`${record.runId}\u0000${record.nodeId}`);
        }
      } catch (error) {
        app.log.warn({ err: error }, '读取进程登记表失败，按「全部已退出」处理');
      }
    }

    let recovered = 0;
    for (const [runId, run] of Object.entries(store.snapshot.runs)) {
      if (store.recoveryIssue(runId)) continue;
      for (const nodeId of run.nodeOrder) {
        const node = run.nodes[nodeId];
        if (!node || node.startedAt === undefined || node.finishedAt !== undefined) {
          continue;
        }
        if (deriveNodeStatus(run, node) === 'waiting_approval' ||
            active.has(`${runId}\u0000${nodeId}`)) {
          continue;
        }
        await store.emit({
          type: 'node.interrupted',
          at: now(),
          runId,
          nodeId,
          reason: '服务重启，执行进程已不存在',
        });
        recovered += 1;
      }
    }

    if (recovered > 0) {
      app.log.warn({ recovered }, '启动自愈：收敛了上次遗留的运行中节点');
    }

    // 运行级也要收敛：重启之后没有任何推进链路，一个仍然宣称自己在 running
    // 的运行是同一类谎言。标成 paused 既是事实（编排器没在推进它），也把
    // 「继续」这个入口交回给人——重启不代表用户想接着烧钱。
    // waiting_for_boss 不受影响：它的优先级高于 paused，审批仍等着人。
    let pausedRuns = 0;
    let interruptedPlans = 0;
    for (const [runId, run] of Object.entries(store.snapshot.runs)) {
      if (store.recoveryIssue(runId)) continue;
      if (run.pausedAt !== undefined || run.completedAt !== undefined ||
          ((!run.supervisor || !run.frozenAt) && ['waiting_for_boss', 'failed'].includes(deriveRunStatus(run))) ||
          (run.supervisor?.awaitingConfirmation && deriveRunStatus(run) === 'waiting_for_boss' &&
            Object.values(run.nodes).length > 0 && Object.values(run.nodes).every(n => n.finishedAt && !n.failureReason))) {
        continue;
      }
      if (run.frozenAt === undefined) {
        if (await readPlanCheckpoint(run, currentPlanningGoal(run))) {
          await store.emit({ type: 'run.paused', at: now(), runId });
          pausedRuns += 1;
          continue;
        }
        /**
         * 还没有图的运行停在拆解中途。
         *
         * 没有可验证任务图时，明确报告本轮中断。可恢复的核对在上面收敛为暂停，
         * 不会因重启自动调用 Agent，也不会让重新拆解静默重复付费。
         *
         * 已经收敛过就不再记一遍：同一次中断被两次重启写两条失败，事件流
         * 会显得这个运行反复出事。
         */
        if (run.planFailure) {
          continue;
        }
        await store.emit({
          type: 'plan.failed',
          at: now(),
          runId,
          message: '服务重启，任务图拆解被中断',
        });
        interruptedPlans += 1;
        continue;
      }
      const at=now();
      let coldReviewPause:ColdReviewPause|undefined;
      const pending=store.snapshot.approvals.filter(a=>a.runId===runId&&a.status==='pending');
      const record=pending.length===1?pending[0]:undefined,review=record&&run.nodes[record.nodeId];
      const original=review&&latestReviewRequest(runEvents(runId),runId,review),callId=original?.verdict.callId;
      if(record?.reworkOnly&&review&&run.supervisor&&callId&&record.verifiedInputs?.length){
        const candidate={pausedAt:at,approvalId:record.id,reviewNodeId:review.id,reviewCallId:callId,graphVersion:run.supervisor.graphVersion};
        if(coldReviewPauseTarget(run,store.snapshot.approvals,candidate)&&
            JSON.stringify(record.verifiedInputs)===JSON.stringify(nodePublishedInputs(run,review))&&
            reviewArbitrationMaterial({run,review,verdict:'changes_requested',callId,inputs:record.verifiedInputs,cwd:''},runEvents(runId)))
          coldReviewPause=candidate;
      }
      await store.emit({type:'run.paused',at,runId,...(coldReviewPause&&{coldReviewPause})});
      pausedRuns += 1;
    }
    if (pausedRuns > 0) {
      app.log.warn({ pausedRuns }, '启动自愈：把未完成的运行标为暂停');
    }
    if (interruptedPlans > 0) {
      app.log.warn({ interruptedPlans }, '启动自愈：把拆解中断的运行标为失败');
    }

    return { recovered, pausedRuns, interruptedPlans };
  }

  const recovery = await reconcileStaleNodes();
  app.addHook('onReady',async()=>{ // Preserve old projects; only new, enrolled checkouts qualify.
    setImmediate(async()=>{for(const run of Object.values(store.snapshot.runs)) {
      if(retentionClosing)break;
      if(run.completedAt)await scheduleSignedCompaction(run.id);
    }});
  });
  for (const run of Object.values(store.snapshot.runs)) activity.restore(run, store.eventsForRun(run.id));

  app.get('/api/health', async () => ({
    ok: true,
    runs: Object.keys(store.snapshot.runs).length,
    approvals: pendingApprovals().length,
    events: store.history.length,
    /** 本次启动自愈收敛了几个僵死节点、几个未完成的运行、几个中断的拆解 */
    recoveredNodes: recovery.recovered,
    pausedRuns: recovery.pausedRuns,
    interruptedPlans: recovery.interruptedPlans,
    recoveryHeldRuns: store.heldRunCount,
    legacyJournalIssues: store.legacyJournalIssues,
  }));

  /**
   * 托管前端构建产物。
   *
   * 之前这条路根本不存在：开发时前端跑在 Vite dev server 上、由它代理 `/api`，
   * 所以「生产形态」一直是空缺的。桌面版没有 Vite 可依赖，必须由 server
   * 自己把 `index.html` 与 assets 发出去。
   *
   * 两个细节：
   * - `wildcard: false` + 兜底的 `index.html`，因为前端用的 history 路由，
   *   刷新 `/runs/xxx` 时文件系统里没有对应路径。API 请求和缺失的静态文件返回 404。
   * - 目录不存在就跳过（测试、纯 API 场景不需要它）。
   */
  const webRoot = options.webRoot ?? process.env.AGENT_WEB_DIR;
  if (webRoot && existsSync(join(webRoot, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      // `/api` 与 `/events` 不是静态资源，别让通配把它们吞了
      prefix: '/',
    });
    app.setNotFoundHandler((request, reply) => {
      const pathname = (request.raw.url ?? '').split('?')[0] ?? '';
      const reserved = ['/api', '/events', '/assets'].some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      );
      const acceptsHtml = request.headers.accept?.split(',').some(
        (type) => type.trim().split(';')[0] === 'text/html',
      );
      if ((request.method === 'GET' || request.method === 'HEAD') &&
          acceptsHtml && !reserved && !extname(pathname)) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found', message: `找不到资源：${pathname}` });
    });
    log.debug(`静态前端：${webRoot}`);
  } else if (webRoot) {
    log.warn(`静态前端目录里没有 index.html，跳过托管：${webRoot}`);
  }

  return { app, store, getCatalog: () => catalog, lock: options.lock };
}

export { parseDag };
