export { nodeControlVersion,nodeControlReceipt,previewNodeControl,validateNodeControl,planMinimalRework } from './node-control.js';
export type { NodeControlCommand,NodeControlEvent,ControlPreview,CompletionFact,ControlReceipt,ReviewIssue,ReworkSelection,ControlScope } from './node-control.js';
export { canCompleteCoordinationTask } from './scheduler.js';
/**
 * @orchestrator/core —— 编排内核。
 *
 * 三层职责，严格单向依赖：
 *   OBSERVE  外部事实经事件进入日志（journal）
 *   UPDATE   事件归约成持久事实（reduce），展示状态不入库
 *   DERIVE   读取时计算视图、进度与泳道（derive / scheduler）
 *
 * 本包不引入任何 Node 内置模块，前端可以直接打包同一份类型与 Agent 目录。
 */

export type {
  ExternalImplementation, ExternalRework, ExternalReviewSummary, ExternalReviewBody, AcceptanceCase, ArtifactExpectation, ArtifactVerification, FieldScalar,
  ApprovalDecision,
  ApprovalRecord, OwnerReviewChoice, OwnerTrialUpdate,
  ApprovalStatus,
  ApprovalView,
  BaseEvent,
  BoardLane,
  ConversationEntry,
  DagAmendment,
  EdgeView,
  EventType,
  ReasoningReceipt,
  EventView,
  NodeFacts,
  MeetingRole,
  ModelGrant,
  ModelGrants,
  NodeHandoff,
  NodeStatus,
  NodeType,
  NodeView,
  OrchestratorEvent,
  PlanFailure,
  PlanIssue,
  ProjectState,
  PublishedInput,
  ReviewVerdict,
  ReviewDecisionReceipt,
  ColdReviewPause,
  RunDetailView,
  RunFacts,
  RunRole,
  RunStage,
  RunStatus,
  RunView,
  SavedTaskFiles,
  SupervisorAction,
  TaskDeliverable,
} from './types.js';

export type { ToolEvidence } from './tool-evidence.js';
export { acpCommand, leadingCommand, publicToolFields, safeToolCallId, safeToolName, sanitizeToolEvidence, toolEvidence } from './tool-evidence.js';
export { publicMeetingTeam, validMeetingAssignment } from './meeting-team.js';
export { grantedModel, modelSlotKey, modelGrantPrompt } from './model-grants.js';
export { reviveLegacyAgentText } from './legacy-text.js';
export { suggestsApplication } from './application-intent.js';
export { upstreamGateBlock } from './artifact-gate.js';
export { supervisedAcceptanceCaseOwners, acceptanceCaseOwners, deliveryEvidenceFor, hasPublishedDelivery, type DeliveryEvidence } from './delivery-evidence.js';
export { boardLaneOrder } from './types.js';
export { isWorkspaceFilePath, WORKFLOW_OUTPUT } from './workspace-file.js';

export {
  lastResetOf,
  deriveBoard,
  deriveConversation,
  deriveEdges,
  deriveEvents,
  deriveNodeConversation,
  deriveNodeStatus,
  deriveNodeStatusFor,
  deriveNodeView,
  deriveNodes,
  deriveProgress,
  deriveRunDetail,
  deriveRunStatus,
  deriveRunView,
  deriveUpdatedAt,
} from './derive.js';

export type { AgentLabelResolver, BoardCardView } from './derive.js';

export {
  DEFAULT_CONCURRENCY,
  filesConflict,
  isRunSettled,
  pendingHumanWork,
  pickBatch,
  readyNodes,
  shouldEscalate,
} from './scheduler.js';

export {
  DEFAULT_AGENT_PROFILES,
  buildAgentArgv,
  findAgent,
  findAgentByLabel,
} from './agents.js';

export type {
  AgentAvailability,
  AgentCapabilities,
  AgentConfigFile,
  AgentLaunchSpec,
  AgentParserId,
  AgentProfile,
  AgentSessionSpec,
  AgentTransport,
  PermissionPolicy,
  SessionDerive,
} from './agents.js';

export { EventBus, emptyState, reduce, replay } from './journal.js';

export type { EventListener } from './journal.js';

export { longTurnLimitMs } from './long-turn.js';
export { createParser } from './parsers.js';

export type {
  AgentEvent,
  AgentEventKind,
  AgentOutputParser,
  AgentUsage,
} from './parsers.js';

export { resolveSession } from './session.js';

export type { SessionResolution } from './session.js';

export {
  activeNodes,
  advanceRun,
  createAgentEventRelay,
  nodeInFlightKey,
  nodePublishedInputs,
  nodeRequestedModel,
  parseVerdict, parseReviewIssues, latestReviewRequest,
  reworkTarget,
  runNode,
  runSingleNode,
} from './orchestrator.js';

export type {
  AdvanceDeps,
  AdvanceResult,
  AdvanceStopReason,
  RunNodeResult,
} from './orchestrator.js';

export type {
  AgentCancelRequest,
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  MergeRequest,
  MergeResult,
  NodeArtifact,
  WorkspacePort,
  PublicationPlan,
  AgentUsageReport,
  AgentUsageRow,
  TokenUsage,
} from './execution.js';

export { cliProcessStatusText } from './execution.js';

export { downstreamIds, scopeRepairAllowed } from './journal.js';
export type { DispatchPreview, DispatchWait } from './write-scope.js';
export { writeScopeConflict, planAdmission } from './write-scope.js';

export { freezeNodeHandoff } from './handoff.js';

export { newSupervisorFacts, supervisorReceipt, supervisorNodeLocked, staleMergeSource, scopeRepairCandidate, partialDeliveryFailure, rateLimitedFailure, transientProviderFailure, supervisorAccountBlock, retryableFailedNode, archivedSupervisorNode, supervisorPhaseBlock, isHeld } from './supervision.js';
export type { SupervisorFacts, SupervisorActor, SupervisorReceipt, SupervisorDelivery, SupervisorEvent, SupervisorCommandEvent, SupervisorCommandKind } from './supervision.js';
export { runSettlementEvent, pausedFinalDeliveryReady, coldReviewPauseTarget, coldReviewPauseMatches } from './scheduler.js';

export { browserScopePlan,browserScopeMatches,replacementCapture,type BrowserScopePlan,type BrowserScopeProof } from './browser-scope.js';
