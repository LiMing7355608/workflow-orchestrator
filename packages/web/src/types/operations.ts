import type { MeetingReadingVisual, ChairReceiptNote } from '../../../core/src/meeting-reading-visual';
import type { TaskDeliverable } from './workflow';

interface InterviewQuestion {
  title: string;
  question: string;
  recommendation: string;
}

export interface InterviewView {
  id: string;
  workspaceRoot: string;
  idea: string;
  agentId: string;
  model?: string;
  lastReasoning?: ReasoningReceipt;
  /** Evidence for the last dispatched interview prompt; not a claim of tool success. */
  lastSkillReceipt?: {
    id: string;
    version: string;
    stage: string;
    sha256: string;
    revision: number;
    mode: 'bundled-instructions';
    dispatchedAt: string;
    dispatchCount: number;
    nativeSkillToolEvents: number;
  };
  revision: number;
  status: 'thinking' | 'question' | 'ready' | 'error';
  rounds: Array<{ questions: InterviewQuestion[]; answer?: string }>;
  spec?: string;
  meetings?: Array<{ id: string; title: string; report: string; at: string; roles?: Pick<MeetingRole, 'name' | 'positioning' | 'responsibility'>[] }>;
  error?: string;
}

export interface InterviewSummary {
  id: string;
  title: string;
  agentId: string;
  model?: string;
  status: InterviewView['status'];
  updatedAt: string;
  roundCount: number;
}

export interface BlackboardView {
  directory: string | null;
  nodeDirectories?: Record<string, { task?: string; recovery?: string }>;
  deliveryDirectory?: string | null;
  resultDirectory?: string | null;
  hasOutput: boolean;
  outputRevision?: string;
  archiveStatus?: 'ready' | 'held' | 'unavailable' | 'not-integrated';
  releaseGate?: {
    status: 'disabled' | 'pending' | 'blocked' | 'failed' | 'stale' | 'passed';
    eligible: boolean; message: string;
    binding?: { commit: string; revision: string; zipSha256: string };
    checkedAt?: string; browserSnapshotSha256?: string; checks?: string[];
  };
  entries: Array<{
    id: string;
    at: string;
    author: string;
    source: 'human' | 'agent' | 'system';
    text: string;
    nodeId?: string;
  }>;
}

export interface ReasoningReceipt {
  level?: string;
  label: string;
  mode: 'default' | 'automatic' | 'fixed' | 'raised';
  previous?: string;
  reason?: string;
}

export interface AgentInterval {
  id: string;
  runId: string;
  runTitle: string;
  nodeId?: string;
  agentId: string;
  agentLabel: string;
  agentLogo?: string;
  role: 'spec' | 'plan' | 'check' | 'amend' | 'implement' | 'review' | 'meeting' | 'dialogue';
  roleScope?: RunRole;
  lane?: string;
  round?: number;
  speakerKind?: 'host' | 'member';
  /** Live scheduler overlay only; a queued turn has not started a provider call yet. */
  queue?: { queuedAt: string; reason: 'model' | 'total' };
  model?: string;
  reasoning?: ReasoningReceipt;
  error?: string;
  diagnostic?: { kind: 'format' | 'connection' | 'http' | 'truncated' | 'timeout' | 'response'; requestId?: string; status?: number };
  attempts?: number;
  canRetry?: boolean;
  skipped?: boolean;
  progress?: string;
  observedAt?: string;
  title: string;
  description: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted';
}

export type RunRole = 'product' | 'engineering' | 'review';
export type MeetingTurnDecision = 'retry' | 'skip';

export interface SessionControlsView {
  mode: 'dialogue' | 'notes-only' | 'unavailable';
  progress: 'activity' | 'none';
  replyDelivery: 'final' | 'stream';
  executionStream: boolean;
  executionResume: 'none' | 'attempt' | 'handshake';
  nextExecutionNote: boolean;
  canStop: boolean;
  stopTurnId?: string;
  stopping: boolean;
  canSteer: false;
}

export interface RoleDialogueView {
  capabilities?: SessionControlsView;
  agent?: { id: string; label: string; model?: string };
  available: boolean;
  pending: boolean;
  preview?: { turnId: string; text: string };
  messages: Array<{
    id: string; at: string; role: 'user' | 'agent' | 'system'; author: string; text: string; model?: string;
    turnId?: string; interrupted?: boolean; savedPartial?: string;
  }>;
}

export interface TokenUsageView {
  /** Meeting ledgers may not cover historical calls or unfinished measurements. */
  historyIncomplete?: boolean;
  measurementIncomplete?: boolean;
  calls?: Record<"completed" | "failed" | "interrupted" | "pending", number>;
  tracked: number;
  reported: number;
  fields?: Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning', { reported: number; subtotal?: number }>>;
  totalsReported: number;
  total?: number;
  rows: Array<{
    id: string; agentId: string; agentLabel?: string; nodeId?: string; title: string; attempt?: number;
    outputBinding?: 'admission-v1';
    requestedModel?: string; reportedModel?: string; startedAt: string; finishedAt?: string;
    status: 'pending' | 'completed' | 'failed' | 'interrupted';
    source?: 'opencode' | 'codebuddy' | 'gemini' | 'dsh-sdk' | 'claude-sdk' | 'http';
    tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number; total?: number };
  }>;
}

export interface TokenUsagePage extends TokenUsageView {
  matched: number;
  start: number;
  end: number;
  next?: string;
  agents: { id: string; label: string }[];
  nodes: { id: string; title: string }[];
}

export interface ModelPoolView {
  total: number; perModel: number; busy: number; queued: number;
  waiting: {runId:string; nodeId:string; agentId:string; model:string; queuedAt:string; reason:'total'|'model'}[];
}
export interface ActivityView {
  pool?: ModelPoolView;
  tokenUsage?: TokenUsageView;
  mode: string;
  active: number;
  intervals: AgentInterval[];
}

export interface PlanDraftView {
  meetingTeam?: import('./workflow').MeetingTeamRole[];
  modelGrants?: import('./agent').ModelGrants;
  retrying?: boolean;
  workspaceRoot?: string;
  preflight?: {firstDispatch?: import('./workflow').DispatchPreview;issues:{code:string;severity:'block'|'warning';nodeIds:string[];title:string;detail:string}[];additionalOverlaps:number};
  revision: string;
  attempts: number;
  dag: {
    title: string;
    summary: string;
    nodes: Array<{
      id: string;
      type: 'implement' | 'review' | 'approval' | 'route';
      title: string;
      description: string;
      dependsOn: string[];
      files: string[];
      deliverables?: TaskDeliverable[];
      acceptance?: string[];
      agentId?: string;
      modelSlot?: string;
      meetingRoleId?: string;
      action?: 'merge';
    }>;
  };
  verification: {
    agentId: string;
    model?: string;
    status: 'checked' | 'partial' | 'unavailable' | 'manual';
    coverage?: { includedNodeIds: string[]; omittedNodeIds: string[]; excerpt: boolean; inputSha256: string };
    summary: string;
    findings: Array<{ severity: 'required' | 'suggestion'; text: string; nodeIds: string[] }>;
  };
}

export interface MeetingActor { agentId: string; model?: string; reasoning?: string }
export interface MeetingRole extends MeetingActor { name: string; positioning?: string; responsibility: string; prompt: string }
export interface MeetingBudgetLimits { maxCalls: number; maxMinutes: number }
export interface MeetingBudget extends MeetingBudgetLimits {
  calls: number;
  startedAt: string;
  finishedAt?: string;
  stopReason?: string;
}
export interface MeetingSettings {
  title: string;
  agenda: string;
  mode: 'manual' | 'auto';
  host: MeetingActor;
  roles: MeetingRole[];
}
export interface MeetingSummary {
  id: string;
  title: string;
  status: 'draft' | 'organizing' | 'running' | 'paused' | 'failed' | 'complete';
  updatedAt: string;
  round: number;
  reportOutcome?: 'converged' | 'unresolved';
  reportStale?: boolean;
  hasProposal?: boolean;
  needsAdjudication?: boolean;
  canHandoff?: boolean;
  runHandoff?: 'confirmed' | 'trial';
}
export interface MeetingEvidence {
  id: string;
  kind: 'agenda' | 'human' | 'agent' | 'host';
  label: string;
  excerpt: string;
}
export interface AdjudicationAnswer {
  questionId: string;
  text: string;
}
export interface MeetingAdjudication {
  id: string;
  round: number;
  createdAt: string;
  reason: string;
  questions: Array<{ id: string; title: string; question: string; context?: string; recommendation?: string; evidenceIds: string[]; sourceIds?: string[] }>;
  reply?: { actor: string; at: string; answers: AdjudicationAnswer[] };
}
export interface MeetingReviewRound {
  number: number;
  revision: number;
  humanNoteId?: string;
  phase: 'opinions' | 'proposal' | 'review' | 'moderating' | 'decided';
  members: string[];
  evidence: MeetingEvidence[];
  proposal?: { id: string; text: string; evidenceIds: string[]; question?: string };
  votes: Array<{
    role: string; proposalId: string; stance: 'support' | 'object' | 'abstain';
    reasoning: string; evidenceIds: string[]; blockers: string[]; gaps: string[]; resolvedIds: string[];
  }>;
  decision?: {
    outcome: 'converged' | 'continue' | 'needs_human' | 'unresolved';
    reason: string; support: number; required: number; missing: string[]; gaps: string[];
    objections: Array<{ id: string; role: string; text: string }>;
    moderation?: { action: 'converge' | 'iterate' | 'ask_human' | 'stop_budget'; reason: string; nextFocus?: string };
    nextFocus?: string;
  };
}
export interface MeetingView extends MeetingSettings, MeetingSummary {
  workspaceRoot: string;
  rosterNeedsReview?: boolean;
  discussionBudget?: MeetingBudget;
  focused?: FocusedMeetingReview;
  focusedHistory?: FocusedMeetingReview[];
  sourceSpecId?: string;
  linkedRunId?: string;
  decisionRunId?: string;
  earlyExecutionRunId?: string;
  revision: number;
  turns: Omit<AgentInterval, 'agentLabel'>[];
  chairFeed?: MeetingView['messages'];
  chairChat?: {available:boolean;pending:boolean};
  messages: Array<{
    id: string;
    at: string;
    kind: 'human' | 'agent' | 'host';
    publicKind?: '组织回执'|'争议回执'|'方案答复'|'本轮回执'|'待裁决'|'主持人答复';
    turnId?:string; agentId?:string; delivery?:string; replyTo?:string;
    author: string;
    text: string;
    round?: number;
    model?: string;
  }>;
  report?: string;
  /** Reader copy only; report and verified handoffs remain the inputs to execution. */
  humanBrief?: { version: 1; meetingId: string; revision: number; round: number; mode: 'chair' | 'derived'; reportSha256: string; markdown: string; fileState?: 'sealed' | 'embedded';
    visual?: MeetingReadingVisual; receipts?: { to: 'chair'; members: Array<{ role: string; independent: 'returned' | 'missing'; investigations: string[]; verifications: string[]; note?: ChairReceiptNote }> } };
  reportStale?: boolean;
  reviewRounds?: MeetingReviewRound[];
  adjudications?: MeetingAdjudication[];
  reportOutcome?: 'converged' | 'unresolved';
  error?: string;
}

export interface MeetingTask {
  id: string;
  title: string;
  stage: string;
  owner: string;
  objective: string;
  steps: string[];
  dependsOn: string[];
  artifacts: string[];
  acceptance: Array<{ procedure: string; expected: string }>;
  issueIds: string[];
  state: 'ready' | 'conditional';
}

export interface FocusedMeetingReview {
  number: number;
  phase: 'independent' | 'issues' | 'revision' | 'verification' | 'delivered';
  reviewers: string[];
  reviews: Array<{ author: string; approach?: string; note?: ChairReceiptNote }>;
  evidence: MeetingEvidence[];
  issues?: Array<{ id: string; title: string; question: string; impact: 'blocking' | 'material' | 'minor'; kind: 'design' | 'fact' | 'human';
    input?: string; sources: Array<{ id?: string; author: string; question?: string; criterion: string; evidenceIds?: string[] }>;
  }>;
  investigations: Array<{ issueId: string; by: string; analysis: string; revision: string; evidenceIds?: string[] }>;
  checks: Array<{ issueId: string; by: string; verdict: 'addressed' | 'open'; explanation: string; taskIds: string[] }>;
  plan?: { summary: string; tasks: MeetingTask[] };
  warnings: string[];
  outcome?: 'converged' | 'unresolved';
  openIssueIds?: string[];
}
export type AgentPreferenceRole = 'design' | 'plan' | 'implement' | 'review';

export type AgentPreferences = Partial<Record<AgentPreferenceRole, { agentId: string; models: Record<string, string> }>>;

export interface SessionCleanup {
  deleted: number;
  archived: number;
  unmanaged: number;
}
