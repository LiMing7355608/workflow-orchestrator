import type { AgentProfile, ModelDirectory, ModelProvider, ModelProviderSettings } from '../types/agent';
import type { ActivityView, AgentPreferenceRole, AgentPreferences, BlackboardView, InterviewSummary, InterviewView, MeetingSettings, MeetingSummary, MeetingView, PlanDraftView, TokenUsagePage, TokenUsageView, RoleDialogueView, RunRole, SessionCleanup } from '../types/operations';
import type {
  AmendmentRejection,
  ConversationEntry,
  DagAmendment,
  WorkflowEvent,
  WorkflowRunDetail,
  WorkflowRunSummary,
} from '../types/workflow';
import { getActor } from './identity';
import type { DeliveryIndex } from './delivery-library';

/**
 * 后端接口封装。
 *
 * 全部函数在失败时返回 null 而不抛异常——调用方据此决定回落静态数据，
 * 这样没起后端时页面照样能看，不会整页白屏。
 */

const API_BASE = '';

export class HttpOperationError extends Error {
  constructor(message: string, readonly status: number, readonly code?:string) { super(message); }
}

export async function operation<T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<T> {
  const response = await fetch(API_BASE + path, {
    method,
    headers: {
      Accept: 'application/json',
      'X-Actor': encodeURIComponent(getActor()),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null) as (T & { message?: string; error?:string; diagnostic?: { requestId?: string } }) | null;
  if (!response.ok || !data) {
    const message = data?.message ?? '操作失败，请检查本地服务后重试。';
    throw new HttpOperationError(data?.diagnostic?.requestId ? message + ' 请求 ID ' + data.diagnostic.requestId : message, response.status,typeof data?.error==='string'?data.error:undefined);
  }
  return data;
}

export function startInterview(idea: string, workspaceRoot: string, agentId: string, model?: string, reasoning?: string) {
  return operation<InterviewView>('/api/specs', 'POST', { idea, workspaceRoot, agentId, model, reasoning });
}

export function fetchInterviews(includeLinked = false) {
  return requestJson<Array<InterviewSummary & { linked?: boolean }>>('/api/specs' + (includeLinked ? '?includeLinked=true' : ''));
}

export function deleteInterview(id: string) {
  return operation<{ ok: boolean; cleanup?: SessionCleanup }>('/api/specs/' + encodeURIComponent(id), 'DELETE');
}

export function fetchAgentPreferences() {
  return operation<AgentPreferences>('/api/new-run/agents', 'GET');
}

export function saveAgentPreference(role: AgentPreferenceRole, agentId: string, model?: string) {
  return operation<AgentPreferences>('/api/new-run/agents', 'POST', { role, agentId, model });
}

export function fetchInterview(id: string, workspaceRoot?: string | null, signal?: AbortSignal) {
  const query = workspaceRoot ? '?' + new URLSearchParams({ workspaceRoot }) : '';
  return requestJson<InterviewView>('/api/specs/' + encodeURIComponent(id) + query, { signal });
}

export function adoptMeeting(session: InterviewView, meetingId: string) {
  return operation<InterviewView>('/api/specs/' + encodeURIComponent(session.id) + '/adopt-meeting', 'POST', {
    meetingId, revision: session.revision,
  });
}

export function submitInterviewAnswer(session: InterviewView, answer?: string) {
  return operation<InterviewView>('/api/specs/' + encodeURIComponent(session.id) + '/answer', 'POST', {
    workspaceRoot: session.workspaceRoot, revision: session.revision, answer,
  });
}

export function startRunIteration(id: string, requirement: string, expectedIterationCommit?: string, iterationReview?: import('./iteration-review').IterationPick, iterationRequestId?: string, configuration?: import('./iteration-review').IterationTeam, deliveryRevision?:string) {
  return operation<WorkflowRunDetail>('/api/runs', 'POST', {
    iterateFrom: id, title: requirement.trim().slice(0, 60), goal: requirement.trim(), expectedIterationCommit, supervisorEnabled: true, ...(iterationReview ? {iterationReview} : {}), ...(iterationRequestId ? {iterationRequestId} : {}), ...(configuration ? {iterationReconfigure:true,iterationDeliveryRevision:deliveryRevision,
      ...(configuration.requireApplication!==undefined?{requireApplication:configuration.requireApplication}:{}),
      ...(configuration.verifyDeliveryFiles?{artifactGate:'nonempty-files-v1'}:{}),concurrency:configuration.concurrency,plannerAgentId:configuration.plannerAgentId,modelGrants:configuration.modelGrants,roleModels:{plan:configuration.planModel||undefined},roleReasoning:{plan:configuration.planReasoning},reviewPlan:true,specSettings:{granularity:configuration.granularity,reviewRounds:configuration.reviewRounds}} : {}),
  });
}

export interface RunDeletePreview {
  eligible: number;
  retained: number;
  token?: string;
}

export function fetchDeliveryIndex() {
  return requestJson<DeliveryIndex>('/api/deliveries', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
}

export function fetchUnavailableRuns() {
  return requestJson<string[]>('/api/unavailable-runs', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
}

export function checkUnavailableRun(id: string) {
  return requestJson<{ readable: boolean }>('/api/unavailable-runs/' + encodeURIComponent(id) + '/check',
    { cache: 'no-store', signal: AbortSignal.timeout(8000) });
}

export function previewRunDeletion(id: string) {
  return operation<RunDeletePreview>('/api/runs/' + encodeURIComponent(id) + '/delete-preview', 'GET');
}

export function deleteRun(id: string, sessionCleanup?: string) {
  const query = sessionCleanup ? '?' + new URLSearchParams({ sessionCleanup }) : '';
  return operation<{ ok: boolean; cleanup?: SessionCleanup }>('/api/runs/' + encodeURIComponent(id) + query, 'DELETE');
}

export function fetchBlackboard(id: string) {
  return requestJson<BlackboardView>('/api/runs/' + encodeURIComponent(id) + '/blackboard');
}

export function nodeFileHref(runId: string, nodeId: string, path: string, revision: string) {
  return '/api/runs/' + encodeURIComponent(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/file?' +
    new URLSearchParams({ path, revision });
}

export function postBlackboard(id: string, text: string) {
  return operation<BlackboardView['entries'][number]>('/api/runs/' + encodeURIComponent(id) + '/blackboard', 'POST', { text });
}

export function fetchPlanDraft(id: string, signal?: AbortSignal) {
  return requestJson<PlanDraftView>('/api/runs/' + encodeURIComponent(id) + '/plan-review', { signal });
}

export function retryPlanReview(id: string, revision: string, agentId: string, model?: string, modelSlot?: string) {
  return operation<PlanDraftView>('/api/runs/' + encodeURIComponent(id) + '/plan-review/retry', 'POST', { revision, agentId, model, modelSlot });
}

export function confirmPlanDraft(id: string, revision: string) {
  return operation<{ ok: boolean }>('/api/runs/' + encodeURIComponent(id) + '/plan-review/approve', 'POST', { revision });
}

export function editPlanDraft(id: string, revision: string, nodes: Array<{
  id: string; title?: string; description?: string; dependsOn?: string[];
}>) {
  return operation<PlanDraftView>('/api/runs/' + encodeURIComponent(id) + '/plan-review/edit', 'POST', { revision, nodes });
}

const roleMessagesUrl = (id: string, role: RunRole) => '/api/runs/' + encodeURIComponent(id) + '/roles/' + role + '/messages';

export function fetchRoleMessages(id: string, role: RunRole, bindingOnly = false) {
  return requestJson<RoleDialogueView>(roleMessagesUrl(id, role) + (bindingOnly ? '?view=binding' : ''));
}

export type MemberChannel = {kind:'node';id:string;title:string;available:boolean} | {kind:'role';id:RunRole;title:string;available:boolean};
export function fetchMemberChannels(id:string, agentId:string) {
  return requestJson<{agentId:string;channels:MemberChannel[]}>('/api/runs/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(agentId) + '/channels');
}

export function fetchMeetings(signal?: AbortSignal, specId?: string) {
  return requestJson<MeetingSummary[]>('/api/meetings' + (specId ? '?specId=' + encodeURIComponent(specId) : ''), { signal });
}

export function fetchMeeting(id: string, signal?: AbortSignal) {
  return requestJson<MeetingView>('/api/meetings/' + encodeURIComponent(id), { signal });
}

export function deleteMeeting(id: string) {
  return operation<{ ok: boolean }>('/api/meetings/' + encodeURIComponent(id), 'DELETE');
}

export function createMeeting(settings: MeetingSettings & { workspaceRoot: string; sourceSpecId?: string }) {
  return operation<MeetingView>('/api/meetings', 'POST', settings);
}

export function updateMeeting(id: string, settings: MeetingSettings & { revision: number }) {
  return operation<MeetingView>('/api/meetings/' + encodeURIComponent(id) + '/settings', 'POST', settings);
}

export function meetingAction(id: string, action: 'organize' | 'discuss' | 'summarize' | 'pause' | 'clarify') {
  return operation<MeetingView>('/api/meetings/' + encodeURIComponent(id) + '/' + action, 'POST');
}

export function decideMeetingTurn(id: string, turnId: string, decision: import('../types/operations').MeetingTurnDecision) {
  return operation<{ ok: true }>('/api/meetings/' + encodeURIComponent(id) + '/turns/' + encodeURIComponent(turnId) + '/decision',
    'POST', { decision });
}

export function previewMeetingDraft(id: string) {
  return operation<{
    token: string; title: string; workspaceRoot: string; replay: boolean;
    planner: string; checker: string; implementer: string; needsAdjudication: boolean; round: number;
  }>('/api/meetings/' + encodeURIComponent(id) + '/draft-preview', 'GET');
}

export function startMeetingExecution(id: string, token: string) {
  return operation<{ id: string }>('/api/meetings/' + encodeURIComponent(id) + '/start-execution', 'POST', { token });
}

export function askMeetingChair(id:string,text:string,requestId:string) {
  return operation<MeetingView>('/api/meetings/'+encodeURIComponent(id)+'/chair-reply','POST',{text,requestId});
}

export function sendMeetingNote(id: string, text: string, interrupt = false) {
  return operation<MeetingView>('/api/meetings/' + encodeURIComponent(id) + (interrupt ? '/interrupt' : '/note'), 'POST', { text });
}

export function submitMeetingAdjudication(id: string, batchId: string, answers: import('../types/operations').AdjudicationAnswer[]) {
  return operation<MeetingView>('/api/meetings/' + encodeURIComponent(id) + '/adjudicate', 'POST', { batchId, answers });
}

export function inviteMeetingMember(id: string, role: string, text: string) {
  return operation<MeetingView>('/api/meetings/' + encodeURIComponent(id) + '/invite', 'POST', { role, text });
}

export function saveModelPool(total: number, perModel: number) {
  return requestJson<{total:number; perModel:number}>('/api/agents/model-pool',
    { method:'PUT', body:JSON.stringify({ total, perModel }) });
}

export function fetchAgentActivity(runId?: string, activeOnly = false, compactUsage = false) {
  const params = new URLSearchParams();
  if (runId) params.set('runId', runId);
  if (activeOnly) params.set('active', 'true');
  if (compactUsage) params.set('usageRows','none');
  return requestJson<ActivityView>('/api/agents/activity?' + params);
}

export function fetchMeetingTokenUsage(id: string, signal?: AbortSignal) {
  return requestJson<TokenUsageView>('/api/meetings/' + encodeURIComponent(id) + '/token-usage',{signal});
}

export function fetchRunTokenUsage(
  id: string, filters: {agentId?:string;nodeId?:string;status?:string;after?:string}, signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(filters)) if(value) params.set(key,value);
  return requestJson<TokenUsagePage>('/api/runs/' + encodeURIComponent(id) + '/token-usage?' + params,{signal});
}

export function fetchAgentModels(id: string, refresh = false, workspaceRoot?: string, model?: string) {
  const params = new URLSearchParams();
  if (refresh) params.set('refresh', 'true');
  if (workspaceRoot) params.set('workspaceRoot', workspaceRoot);
  if (model) params.set('model', model);
  return operation<ModelDirectory>('/api/agents/' + encodeURIComponent(id) + '/models' + (params.size ? '?' + params : ''), 'GET');
}

export function fetchModelProviders() {
  return requestJson<ModelProvider[]>('/api/model-providers');
}

export function discoverModelProvider(settings: ModelProviderSettings) {
  return operation<ModelDirectory>('/api/model-providers/discover', 'POST', settings);
}

export function checkModelProvider(settings: ModelProviderSettings) {
  return operation<{ model: string; timeMs: number; requestId?: string }>('/api/model-providers/check', 'POST', settings);
}

export function saveModelProvider(settings: ModelProviderSettings) {
  return operation<ModelProvider[]>('/api/model-providers', 'POST', settings);
}

export function removeModelProvider(id: string) {
  return operation<ModelProvider[]>('/api/model-providers/' + encodeURIComponent(id), 'DELETE');
}

export interface CallEvidence {
  runId: string; nodeId: string; callId: string; agentId: string;
  binding: 'admission-v1' | 'unassigned'; truncated: boolean;
  events: import('../types/workflow').WorkflowEvent[];
}

export async function fetchCallEvidence(runId: string, nodeId: string, callId: string, agentId: string, signal: AbortSignal) {
  const path = '/api/runs/' + encodeURIComponent(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/calls/' + encodeURIComponent(callId);
  const data = await requestJson<CallEvidence>(path, { signal });
  if (!data || data.runId !== runId || data.nodeId !== nodeId || data.agentId !== agentId || data.callId !== callId ||
      !Array.isArray(data.events) || !data.events.every(e => e?.nodeId === nodeId && e.callId === callId) ||
      !(data.binding === 'admission-v1' || (data.binding === 'unassigned' && !data.events.length))) return null;
  return data;
}

async function requestJson<T>(
  path: string,
  init?: RequestInit,
  acceptedStatus: number | readonly number[] = [],
): Promise<T | null> {
  try {
    // 用 Headers 而不是内联对象：把 init.headers 一并继承下来，
    // 将来某个调用点自带请求头时不会因为展开顺序把身份头整片覆盖掉
    const headers = new Headers(init?.headers);
    headers.set('Accept', 'application/json');
    // 每个请求都带上当前身份：后端按 X-Actor → body.actor → anonymous 的顺序解析。
    // 头里只能放 latin-1，中文名字必须先编码——直接塞会让 Headers.set 抛
    // TypeError，而那个异常会被这里吞掉，表现为「所有接口都失败」。
    headers.set('X-Actor', encodeURIComponent(getActor()));
    if (init?.body) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
    if (!response.ok && !(typeof acceptedStatus === 'number' ? [acceptedStatus] : acceptedStatus).includes(response.status)) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export type WorkspaceReadiness = {
  checks: Array<{ label: string; status: 'observed' | 'notice' | 'blocked'; detail: string }>;
};

export function fetchWorkspaceReadiness(workspaceRoot: string): Promise<WorkspaceReadiness | null> {
  return requestJson('/api/workspace/readiness', { method: 'POST', body: JSON.stringify({ workspaceRoot }), signal: AbortSignal.timeout(8_000) });
}

export interface RecentFailure { id: string; runId: string; nodeId: string; agentId: string; finishedAt: string }
export function fetchRecentFailures(signal: AbortSignal) {
  return requestJson<{ failures: RecentFailure[] }>('/api/agents/recent-failures', { signal, cache: 'no-store' });
}

export function fetchRuns(): Promise<WorkflowRunSummary[] | null> {
  return requestJson<WorkflowRunSummary[]>('/api/runs', { signal: AbortSignal.timeout(8_000) });
}

export function fetchRunDetail(
  runId: string,
  signal?: AbortSignal,
): Promise<WorkflowRunDetail | null> {
  return requestJson<WorkflowRunDetail>(`/api/runs/${encodeURIComponent(runId)}`, { signal });
}

export function fetchRunDetailState(runId: string) {
  return requestJson<WorkflowRunDetail | { error: 'run_workspace_unavailable'; workspaceRoot: string } | { error: 'run_not_found' }>(
    `/api/runs/${encodeURIComponent(runId)}`, undefined, [404, 409],
  );
}

export interface WorkflowTemplateSummary {
  id: string;
  name: string;
  createdAt: string;
  nodeCount: number;
  requireDeliverables: boolean;
}

export interface WorkflowTemplatePreview extends WorkflowTemplateSummary {
  revision: string;
  nodes: Array<{
    id: string; title: string; rank: number; type: import('../types/workflow').WorkflowNode['type'];
    dependsOn: string[]; acceptance: string[]; deliverables: Array<{path:string; kind?:'file'|'remove'}>;
    action?: 'merge';
  }>;
}

export async function fetchWorkflowTemplatePreview(id: string, signal: AbortSignal) {
  const value = await requestJson<WorkflowTemplatePreview>('/api/workflow-templates/' + encodeURIComponent(id), {signal});
  return value?.id === id && /^[0-9a-f]{64}$/.test(value.revision) && Array.isArray(value.nodes) &&
    value.nodes.length > 0 && value.nodes.length === value.nodeCount ? value : null;
}

export const fetchWorkflowTemplates = () => requestJson<WorkflowTemplateSummary[]>('/api/workflow-templates');

export async function saveWorkflowTemplate(runId: string, name: string): Promise<WorkflowTemplateSummary> {
  const response = await fetch(`${API_BASE}/api/runs/${encodeURIComponent(runId)}/workflow-template`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ name }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.message || '模板保存失败。');
  return value as WorkflowTemplateSummary;
}

export interface CreateRunInput {
  /** PM supervision is mandatory for new runs initiated by the workbench. */
  supervisorEnabled?: true;
  modelGrants?: import('../types/agent').ModelGrants;
  artifactGate?: import('../types/workflow').ArtifactGate;
  artifactExpectation?: import('../types/workflow').ArtifactExpectation;
  acceptanceCases?: import('../types/workflow').AcceptanceCase[];
  templateId?: string;
  templateRevision?: string;
  title: string;
  goal: string;
  specId?: string;
  sourceMeetingId?: string;
  sourceMeetingRound?: number;
  sourceMeetingRevision?: number;
  sourceMeetingUpdatedAt?: string;
  sourceMeetingReportSha256?: string;
  sourceMeetingTrial?: boolean;
  reviewPlan?: boolean;
  requireDeliverables?: boolean;
  requireApplication?: boolean;
  specSettings?: { granularity: 'coarse' | 'medium' | 'fine'; reviewRounds: number };
  /** 省略时由 Planner 现生成；给出则跳过规划直接冻结 */
  dag?: unknown;
  /**
   * 这次运行在哪儿干活：目标仓库的绝对路径。
   *
   * 省略时后端按 `AGENT_TARGET_DIR` → 服务启动目录回落。给了就必须可用：
   * 路径不存在或不是 git 仓库时后端返回 400，绝不静默换成默认目录
   * （用户填错路径却在他自己的目录里跑，是最糟的失败方式）。
   */
  workspaceRoot?: string;
  /** 拆图用哪个 Agent */
  plannerAgentId?: string;
  /** 覆盖 DAG 里的实现节点 Agent */
  implementAgentId?: string;
  /** 覆盖 DAG 里的审查节点 Agent */
  reviewAgentId?: string;
  roleModels?: { plan?: string; implement?: string; review?: string };
  roleReasoning?: { plan?: string; implement?: string; review?: string };
  /**
   * 这次运行允许同时跑几个节点。
   *
   * 省略时按服务级配置。给了就是运行自己的属性：调度器一次派发的节点数
   * 直接按它来，而不是永远按服务的缺省值排队。
   */
  concurrency?: number;
}

/** 当前执行配置：真实执行器还是回放。 */
export interface RuntimeInfo {
  runner: string;
  workspace: string;
  concurrency: number;
  plannerAgentId: string | null;
  /**
   * 服务级默认目标目录，没有配置就是 null。
   *
   * null 表示「必须由用户自己选」——前端不要预填任何东西。
   */
  defaultWorkspaceRoot: string | null;
  /** 前端据此决定要不要显示「浏览…」 */
  canPickDirectory: boolean;
}

export function fetchRuntime(): Promise<RuntimeInfo | null> {
  return requestJson<RuntimeInfo>('/api/runtime', { signal: AbortSignal.timeout(8_000) });
}

export interface PickDirectoryResult {
  /** 用户选了路径。取消或失败时为 false */
  picked: boolean;
  path?: string;
  /** 目录选择失败原因 */
  reason?: 'cancelled' | 'unsupported' | 'failed';
  message?: string;
}

/**
 * 弹原生的目录选择框。
 *
 * 网页版由本地服务弹出，浏览器的 File System Access API 只给 handle，拿不到绝对路径，
 * 而编排器要的正是能传给 git 的绝对路径。
 */
export async function pickDirectory(): Promise<PickDirectoryResult> {
  const failed = { picked: false, reason: 'failed', message: '无法打开目录选择框，请粘贴项目路径。' } as const;
  if (window.orchestratorDesktop?.pickDirectory) {
    try {
      const result = await window.orchestratorDesktop.pickDirectory();
      return result.picked ? result : { picked: false, reason: 'cancelled' };
    } catch {
      return failed;
    }
  }
  return await requestJson<PickDirectoryResult>('/api/fs/pick-directory') ?? failed;
}

export interface CreateRunResult extends WorkflowRunDetail {
  /**
   * 规划摘要。
   *
   * 拆解改成异步之后它恒为 `null`：图是在这个响应返回之后才生成的，
   * 摘要没有地方可以随响应带出来。字段留着是为了不改变响应形状。
   */
  plan?: {
    attempts: number;
    agentId: string;
    agentLabel: string;
    issues: unknown[];
  } | null;
}

/**
 * 创建失败的形状。
 *
 * 拆解失败不再走这里——它发生在响应返回之后，以 `plan.failed` 事件的形式
 * 进事实，由详情页呈现。这里保留 `issues` / `attempts` 是为了兼容只可能
 * 出现在旧后端上的两条错误码（`plan_rejected` / `planner_failed`）。
 */
export interface CreateRunFailure {
  error: string;
  message?: string;
  issues?: unknown[];
  attempts?: number;
}

export type CreateRunOutcome =
  | { ok: true; run: CreateRunResult }
  | { ok: false; failure: CreateRunFailure };

/**
 * 创建运行。
 *
 * 后端已经把「拆解」挪到后台：这个请求只负责落一条 `run.created` 就返回，
 * 拿到 `id` 就可以跳转，不必等图。所以这里不再需要像以前那样为 422 的
 * 校验问题单独铺一条展示路径——真正的失败会以事件形式到达详情页。
 *
 * 仍然不走通用的 requestJson：body 不合法（400）时后端会带上具体字段问题，
 * 那是「为什么没建成」的唯一解释，不能在失败分支上丢掉。
 */
export async function createRun(
  input: CreateRunInput,
): Promise<CreateRunOutcome> {
  try {
    const response = await fetch(`${API_BASE}/api/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        // 与 requestJson 保持同一约定：头里只放编码后的名字
        'X-Actor': encodeURIComponent(getActor()),
      },
      body: JSON.stringify({ ...input, supervisorEnabled: true }),
    });
    const payload = (await response.json().catch(() => undefined)) as
      | CreateRunResult
      | CreateRunFailure
      | undefined;

    if (!response.ok || !payload) {
      return {
        ok: false,
        failure:
          (payload as CreateRunFailure | undefined) ?? {
            error: `http_${response.status}`,
          },
      };
    }
    return { ok: true, run: payload as CreateRunResult };
  } catch (error) {
    return {
      ok: false,
      failure: { error: 'network', message: (error as Error).message },
    };
  }
}

export function fetchAgents(): Promise<AgentProfile[] | null> {
  return requestJson<AgentProfile[]>('/api/agents');
}

/** Older servers may ignore the scope, so never trust it as the only UI boundary. */
export async function fetchLocalClients(): Promise<AgentProfile[] | null> {
  const entries = await requestJson<AgentProfile[]>('/api/agents?scope=local');
  return entries?.filter(profile => profile.transport !== 'http-model') ?? null;
}

export function setAgentEnabled(id: string, enabled: boolean, scope: 'local' | 'api') {
  return operation<AgentProfile[]>('/api/agents/' + encodeURIComponent(id) + '/enabled?scope=' + scope, 'POST', { enabled });
}

export function checkAgent(id: string) {
  return operation<AgentProfile[]>('/api/agents/' + encodeURIComponent(id) + '/check?scope=local', 'POST');
}

export function probeAgents(): Promise<AgentProfile[] | null> {
  return requestJson<AgentProfile[]>('/api/agents/probe?scope=local', { method: 'POST' });
}

/** 后端认定当前请求的审批人是谁。用于核对本地身份是否被网关注入的头覆盖。 */
export function fetchIdentity(): Promise<{ actor: string } | null> {
  return requestJson<{ actor: string }>('/api/identity');
}

export function pauseRun(runId: string): Promise<unknown> {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}/pause`, {
    method: 'POST',
  });
}

export function resumeRun(runId: string): Promise<unknown> {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}/resume`, {
    method: 'POST',
  });
}

/**
 * 重试失败的节点。
 *
 * 执行阶段卡死的运行不能靠「继续」恢复：没有就绪节点可调度。这个接口把
 * 失败的节点重置回可调度状态，再推进一次。
 */
export interface NodeRetryPreview {
  interruptedArtifacts?: {
    status: 'changes' | 'clean' | 'conflict' | 'unavailable';
    count?: number;
    reason?: string;
  };
  /** Literal, host-validated candidates from a failed CLI attempt. */
  cleanupCandidates?: string[];
  nodeId: string;
  token: string;
  allowed: boolean;
  /**
   * 旧产物无法完整核验时，后端仍允许人工确认后重跑。
   * 前端必须显式传 allowUnverified 才会放行，不是自动提交。
   */
  overrideAllowed?: boolean;
  blockReason?: string;
  supersededApprovals?: number;
  execution?: {
    specVersion: string;
    previous?: { agentId: string; agentLabel: string; model?: string };
    current?: { agentId: string; agentLabel?: string; model?: string };
    modelChange: 'same' | 'changed' | 'unknown';
    inputChange: 'same' | 'changed' | 'unknown';
    previousInputsRecorded: boolean;
    currentInputsKnown: boolean;
    inputs: Array<{ id: string; title: string; previousCommit?: string; currentCommit?: string }>;
  };
  nodes: { id: string; title: string; status: WorkflowRunDetail['nodes'][number]['status']; effect: 'retry' | 'reset' | 'invalidate' | 'wait' | 'preserve' }[];
}

export function fetchNodeRetryPreview(runId: string, nodeId: string) {
  return operation<NodeRetryPreview>(`/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/retry-preview`, 'GET');
}

export interface NodeRetryReceipt {
  operation?: 'reset';
  requestId:string;runId:string;nodeId:string;state:'accepted'|'running'|'succeeded'|'failed'|'unknown';
  createdAt:string;updatedAt:string;message:string;signal?:'ci'|'review'|'conflict';
}
export function confirmRetryWithReceipt(runId:string,nodeId:string,previewToken:string,requestId:string,allowUnverified=false,cleanupCandidates?:string[],reason?:string){
  return operation<{ok:boolean;reused:boolean;receipt:NodeRetryReceipt}>('/api/runs/'+encodeURIComponent(runId)+'/retry-failed','POST',
    {nodeId,previewToken,requestId,...(allowUnverified?{allowUnverified:true}:{}),...(reason?.trim()?{reason:reason.trim().slice(0,600)}:{}),...(cleanupCandidates?.length?{cleanupPaths:cleanupCandidates}:{})});
}
export function getRetryReceipts(runId:string,nodeId:string){
  return operation<{receipts:NodeRetryReceipt[]}>('/api/runs/'+encodeURIComponent(runId)+'/nodes/'+encodeURIComponent(nodeId)+'/retry-receipts','GET');
}
export function getRetryReceipt(runId:string,nodeId:string,requestId:string){
  return operation<{receipt:NodeRetryReceipt}>('/api/runs/'+encodeURIComponent(runId)+'/nodes/'+encodeURIComponent(nodeId)+'/retry-receipts/'+encodeURIComponent(requestId),'GET');
}
/**
 * 强制停止的结果。
 *
 * `cancelledAgents` 是后端**确认**终止的 Agent 数量，不是「发过几次终止请求」：
 * 这个区别决定提示文案能不能说「已停止」。所以成功与失败要分开看——
 * 请求失败（null）时组件只说「停止请求没有成功」，绝不说停止已生效。
 */
export interface StopRunResult {
  ok: boolean;
  cancelledAgents: number;
  status: string;
}

export function stopRun(runId: string): Promise<StopRunResult | null> {
  return requestJson<StopRunResult>(
    `/api/runs/${encodeURIComponent(runId)}/stop`,
    { method: 'POST' },
  );
}

export interface ApprovalDecisionInput {
  // A human approves or rejects a pinned request, never provides a reset plan.
  expectedApprovalId: string;
  decision: 'approve' | 'reject' | 'handoff' | 'review_rework';
  actor: string;
  reason?: string;
  handoffTo?: string;
}

export async function decideApproval(
  runId: string,
  nodeId: string,
  input: ApprovalDecisionInput,
): Promise<{ ok: true } | { ok: false; message: string; stale?: boolean }> {
  const fallback = '审批没有提交，请检查后端连接。';
  try {
    const response = await fetch(
      `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/approval`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    );
    if (response.ok) {
      return { ok: true };
    }
    const body = await response.json() as { error?: string; message?: string };
    const stale = response.status === 409 && ['approval_request_changed','no_pending_approval','approval_input_changed'].includes(body.error ?? '');
    return { ok: false, stale, message: body.message ?? fallback };
  } catch {
    return { ok: false, message: fallback };
  }
}

/* ------------------------------------------------------------------ *
 * 节点级控制：单跑 / 停止 / 重置
 *
 * 粒度细到单个节点，是因为「整轮跑完再看」与「先跑这一个」是两种不同的
 * 工作节奏。为了重跑一个节点去新建一次运行，代价是把前面的执行事实全丢掉。
 * ------------------------------------------------------------------ */

/**
 * 节点级动作的公共实现。
 *
 * 只回一个布尔：false 同时覆盖「后端拒绝（409，该节点正在执行）」与
 * 「后端没响应」。两者对用户的可执行动作是同一个——等一会儿再点，
 * 所以不在这里分叉；抛异常则会让每个调用点各写一份 try。
 */
async function postNodeAction(
  runId: string,
  nodeId: string,
  action: 'run' | 'stop',
): Promise<boolean> {
  const result = await requestJson<unknown>(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/${action}`,
    { method: 'POST' },
  );
  return action === 'stop' ? (result as { cancelled?: boolean } | null)?.cancelled === true : result !== null;
}

/** 只跑这一个节点，不等整轮编排。 */
export function runNode(runId: string, nodeId: string): Promise<boolean> {
  return postNodeAction(runId, nodeId, 'run');
}

/** 只停这一个节点的 Agent 进程：不动整轮运行的状态。 */
export function stopNode(runId: string, nodeId: string): Promise<boolean> {
  return postNodeAction(runId, nodeId, 'stop');
}

export function fetchNodeResetPreview(runId:string,nodeId:string) {
  return operation<NodeRetryPreview>(`/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/reset-preview`, 'GET');
}

export function confirmResetWithReceipt(runId:string,nodeId:string,previewToken:string,requestId:string) {
  return operation<{ok:boolean;reused:boolean;receipt:NodeRetryReceipt}>(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/reset`, 'POST', {previewToken,requestId});
}

/** 节点产物：diff 原文 + 统计量。统计量由后端按返回的 diff 现算。 */
export type DiffVersion = { baseCommit: string; commit: string };
export type DiffReviewTarget=DiffVersion&{attempt:number;agentId:string};
export type ReviewReworkTicket={id:string;attempt:number;agentId:string;commit:string;commentIds:string[];at:string};
export type CommentReviewInput=DiffVersion&{attempt:number;decision:'verify'|'reopen';evidenceKind:'manual'|'test';evidence:string;expectedReviewId:string|null};
export type CommentReview=Omit<CommentReviewInput,'expectedReviewId'>&{id:string;at:string;reviewer:string;previousId:string|null};
export interface DiffComment extends DiffVersion {
  originAttempt?:number;reviews?:CommentReview[];reviewStatus?:'verified'|'reopened'|'stale';
  id: string; lineIndex: number; text: string; at: string; handedOffAt?: string;
  agentId: string; path: string; oldLine?: number; newLine?: number;
}
const diffCommentsUrl = (runId: string, nodeId: string) =>
  '/api/runs/' + encodeURIComponent(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/diff-comments';
export function fetchDiffComments(runId: string, nodeId: string) {
  return operation<{ comments: DiffComment[]; reviewTarget: DiffReviewTarget|null; reworkTicket: ReviewReworkTicket|null }>(diffCommentsUrl(runId, nodeId), 'GET');
}
export function saveReworkTicket(runId:string,nodeId:string,target:DiffReviewTarget,commentIds:string[]) {
  const {attempt,baseCommit,commit}=target;
  return operation<{ticket:ReviewReworkTicket}>(diffCommentsUrl(runId,nodeId)+'/rework-ticket','POST',{attempt,baseCommit,commit,commentIds});
}
export function addDiffComment(runId: string, nodeId: string, input: DiffVersion & { lineIndex: number; text: string }) {
  return operation<{ comment: DiffComment }>(diffCommentsUrl(runId, nodeId), 'POST', input);
}
export function reviewDiffComment(runId:string,nodeId:string,commentId:string,input:CommentReviewInput) {
  return operation<{comment:DiffComment;reviewTarget:DiffReviewTarget}>(diffCommentsUrl(runId,nodeId)+'/'+encodeURIComponent(commentId)+'/review','POST',input);
}
export function handoffDiffComments(runId: string, nodeId: string, input: DiffVersion & { commentIds: string[] }) {
  return operation<{ ok: true; comments: DiffComment[] }>(diffCommentsUrl(runId, nodeId) + '/handoff', 'POST', input);
}

export interface NodeArtifactView {
  comparison?: { baseCommit: string; commit: string };
  scope?: 'published' | 'rejected-candidate';
  diff: string;
  files: string[];
  bytes: number;
}

/**
 * 取某个节点落盘的产物 diff。
 *
 * 没有产物时后端给 404，这里与网络失败一样返回 null——组件据此显示
 * 「该节点没有产出变更」这条降级文案，而不是弹错误。
 */
export function fetchNodeArtifact(
  runId: string,
  nodeId: string,
): Promise<NodeArtifactView | null> {
  return requestJson<NodeArtifactView>(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/artifact`,
  );
}

/**
 * 当前节点正文随运行详情更新。重置前记录只读生命周期和重叠 ID。
 */
type PriorNodeState = Pick<WorkflowEvent, 'id' | 'at'> & {
  lifecycle: 'node.started' | 'node.completed' | 'node.failed' | 'node.interrupted';
};

export async function fetchPriorNodeStates(runId: string, nodeId: string) {
  const result = await requestJson<{ states: PriorNodeState[]; overlap: string[] }>(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/events?scope=before-reset`,
  );
  // 旧服务端忽略 scope 时会返回当前事件数组，不能拿它冒充旧记录。
  return result && Array.isArray(result.states) && Array.isArray(result.overlap) ? result : null;
}

export function fetchNodeEvents(
  runId: string,
  nodeId: string,
): Promise<WorkflowEvent[] | null> {
  return requestJson<WorkflowEvent[]>(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/events`,
  );
}

/* ------------------------------------------------------------------ *
 * 编排器对话
 * ------------------------------------------------------------------ */

export interface AmendmentInput {
  text: string;
  nodeId?: string;
  draftRevision?: string;
  expectedGraphVersion?: number;
  /** 省略时后端按请求头里的身份记账 */
  actor?: string;
}

/**
 * 一次对话的结果。
 *
 * `applied` / `rejected` 都由后端算出，界面只负责铺开——「实际改了什么」
 * 不能让前端猜，也不该让模型复述：唯一权威的答案就是真正落地的那几条。
 */
export interface AmendmentResult {
  reply: string;
  applied: DagAmendment[];
  rejected: AmendmentRejection[];
  /**
   * 后端随响应带回落库之后的完整会话。
   *
   * 面板本身以重新拉取的 `run.conversation` 为唯一来源（见 OrchestratorPanel
   * 的注释：两份对话状态迟早会分叉），这个字段留给「只要会话、不关心图」的
   * 调用方，也用来核对这条回复确实已经落进事实。
   */
  conversation?: ConversationEntry[];
  /**
   * 指令没有落成改动时的错误码（`instruction_rejected` / `planner_failed` /
   * `run_not_found`…）。此时 `reply` 里是后端给的可读原因。
   *
   * 单独留一个字段而不是只靠 `reply` 的文案，是为了界面能把「拒绝」和
   * 「改了 0 处」这两种结局区分开：前者要说清为什么，后者是正常结论。
   */
  failure?: string;
  /** 后端给出的校验问题（只有 422 会带） */
  issues?: unknown[];
}

/**
 * 给编排器下一句指令。
 *
 * 不走通用 `requestJson`：指令被拒时后端在 422 里给了原因与校验问题，
 * 那是用户唯一能知道「为什么没改成」的信息，不能在失败分支上丢掉。
 * 返回 null 只代表网络层失败（后端没起、断网），与「指令被拒」不是一回事。
 */
export async function sendOrchestratorMessage(
  runId: string,
  input: AmendmentInput,
): Promise<AmendmentResult | null> {
  try {
    const response = await fetch(
      `${API_BASE}/api/runs/${encodeURIComponent(runId)}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          // 与其余写接口同一约定：头里只放编码后的名字
          'X-Actor': encodeURIComponent(getActor()),
        },
        body: JSON.stringify(input),
      },
    );

    const payload = (await response.json().catch(() => undefined)) as
      | (AmendmentResult & { error?: string; message?: string })
      | undefined;

    if (!response.ok || !payload) {
      return {
        reply:
          payload?.message ?? '指令没有生效：后端拒绝了这次请求。',
        applied: [],
        rejected: [],
        failure: payload?.error ?? `http_${response.status}`,
        issues: payload?.issues,
        // 失败路径也会带会话：用户那句话与编排器的解释都已经落库了
        conversation: payload?.conversation,
      };
    }

    return {
      reply: payload.reply,
      applied: payload.applied ?? [],
      rejected: payload.rejected ?? [],
      conversation: payload.conversation,
    };
  } catch {
    return null;
  }
}

/** SSE 负载：raw 只作路由通知；可展示内容取 event 或对应该运行的查询。 */
export interface RunEventPayload {
  runId: string;
  event?: WorkflowEvent;
  raw?: { type?: string; scope?: RunRole; roleControl?: true };
  rolePreview?: { scope: RunRole; turnId: string; text: string };
  reconnected?: true;
  reset?: boolean;
  checkpoint?: boolean;
}

const runEventListeners = new Set<(payload: RunEventPayload) => void>();
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let runEventSource: EventSource | undefined;
export type RunEventConnection = 'idle' | 'connecting' | 'syncing' | 'live' | 'reconnecting' | 'unavailable';
let runEventConnection: RunEventConnection = 'idle';
const connectionWatchers = new Set<() => void>();

export function watchRunEventConnection(listener: () => void): () => void {
  connectionWatchers.add(listener);
  return () => { connectionWatchers.delete(listener); };
}
export const getRunEventConnection = () => runEventConnection;

function setRunEventConnection(next: RunEventConnection) {
  if (runEventConnection === next) return;
  runEventConnection = next;
  for (const listener of [...connectionWatchers]) {
    try { listener(); } catch { /* A disconnected view must not affect the transport. */ }
  }
}

/**
 * 订阅事件流。`onEvent` 可能被高频调用，调用方自己决定要不要防抖。
 * 返回取消订阅函数。
 */
export function subscribeRunEvents(
  onEvent: (payload: RunEventPayload) => void,
): () => void {
  if (typeof EventSource === 'undefined') {
    return () => {};
  }

  // All panels read the same server stream; parse each message only once.
  runEventListeners.add(onEvent);
  function connect(attempt = 0) {
    const source = new EventSource(`${API_BASE}/events`);
    runEventSource = source;
    setRunEventConnection('connecting');
    const notify = (payload: RunEventPayload) => {
      for (const listener of [...runEventListeners]) {
        try { listener(payload); }
        catch { /* One panel must not interrupt delivery to the others. */ }
      }
    };
    let opened = attempt > 0;
    source.onopen = () => {
      if (runEventSource !== source) return;
      attempt = 0;
      setRunEventConnection('syncing');
      if (opened) notify({ runId: '', reconnected: true });
      opened = true;
    };
    source.onerror = () => {
      if (runEventSource !== source) return;
      setRunEventConnection(source.readyState === 2 ? 'unavailable' : 'reconnecting');
      // CONNECTING is retried by the browser. CLOSED needs a fresh stream.
      if (source.readyState !== 2 || reconnectTimer !== undefined || !runEventListeners.size) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        if (runEventSource === source && runEventListeners.size) connect(attempt + 1);
      }, Math.min(30000, 1000 * 2 ** attempt));
    };
    source.onmessage = (message) => {
      if (runEventSource !== source) return;
      let payload: RunEventPayload;
      try { payload = JSON.parse(message.data) as RunEventPayload; }
      catch { return; }
      if (!payload || typeof payload.runId !== 'string') return;
      // A role-preview checkpoint is not a transport checkpoint. The latter
      // means missed retained frames have already been sent, not that the
      // durable run snapshot or provider is confirmed healthy.
      if (payload.runId === '' && payload.checkpoint === true) setRunEventConnection('live');
      notify(payload);
    };
  }
  if (!runEventSource) connect();
  return () => {
    runEventListeners.delete(onEvent);
    if (!runEventListeners.size) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      const closed = runEventSource;
      runEventSource = undefined;
      closed?.close();
      setRunEventConnection('idle');
    }
  };
}
