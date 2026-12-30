import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { cliProcessStatusText, type AgentProfile, type AgentRunner, type AgentRunRequest, type AgentRunResult } from '@orchestrator/core';
import { ModelPool } from './model-pool.js';
import { MeetingCallReceipts, meetingUsageView, newMeetingUsage, type MeetingUsageLedger, type MeetingUsageRow } from './meeting-token-usage.js';
import { publicTurnActivity } from './turn-activity.js';
import { z } from 'zod';
import { PROJECT_DATA, ownedPath, readOptional, writeAtomic } from './project-files.js';
import type { DiscussionBudget, DiscussionRound, EvidenceReference } from './meeting-review.js';
import { deliveryMarkdown, technicalReview, type FocusedReview } from './meeting-delivery.js';
import { makeHumanBrief, reportDigest, type ChairDraft, type HumanBrief, type ReadingCheckpoint, type ReadingOrigin } from './meeting-human-brief.js';
import { publishedMeetingReport } from '../../core/src/meeting-report-bytes.js';
import type { MeetingArchivePublication,MeetingArchiveView } from '../../core/src/meeting-archive.js';
import { makeArchiveCandidate,type ArchiveCandidate } from './meeting-archive-content.js';
import { meetingArchiveView,publishMeetingArchive } from './meeting-archive-store.js';
import { sealHumanBrief } from './meeting-brief-file.js';
import { runFocusedMeeting } from './meeting-convergence.js';
import { chooseReasoning, offerReasoning, raiseReasoning, reasoningIdSchema, reasoningRequest, type ReasoningReceipt, type ResolveReasoning } from './reasoning.js';
import { InvalidTurnOutput, modelIdSchema, readTurnJson, runTextTurn, supportsModel, TextTurnFailure } from './text-turn.js';
import { adjudicationSchema, prepareAdjudication, prepareIssueAdjudication, type Adjudication, type adjudicationReplySchema } from './meeting-adjudication.js';
import { publicMeetingChat, type ChairExchange, type PublicMessage, type PublicKind } from './meeting-public-chat.js';
import { contributionSchema, readChairAnswer, readContribution } from './meeting-reply.js';

// Bind retries to a provider-issued ID only. IDs are opaque, never parsed out of model prose.
const validNativeId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id);
function meetingSessionProfile(profile: AgentProfile): AgentProfile {
  return profile.id === 'workbuddy' && profile.cliModelCatalog === 'codebuddy'
    ? { ...profile, session: { derive: 'hooked', resumeArgs: ['--resume','{session}'] } } : profile;
}
function canResumeTurn(profile: AgentProfile): boolean {
  return profile.session.derive !== 'none' && (['acp','codex-app-server','claude-sdk','dsh-sdk'].includes(profile.transport ?? '')
    || profile.session.resumeArgs.some(arg => arg.includes('{session}')));
}

const idSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const actorSchema = z.object({ agentId: idSchema, model: modelIdSchema.optional(), reasoning: reasoningIdSchema.optional() });
const roleSchema = actorSchema.extend({
  name: z.string().trim().min(1).max(60),
  positioning: z.string().trim().min(1).max(180).optional(),
  responsibility: z.string().trim().min(1).max(240),
  prompt: z.string().trim().max(4000),
});
const settingsSchema = z.object({
  title: z.string().trim().min(1).max(100),
  agenda: z.string().trim().min(1).max(8000),
  mode: z.enum(['manual', 'auto']),
  host: actorSchema,
  roles: z.array(roleSchema).max(8),
});
export const createMeetingSchema = settingsSchema.extend({ workspaceRoot: z.string().trim().refine(isAbsolute), sourceSpecId: idSchema.optional() });
export const updateMeetingSchema = settingsSchema.extend({ revision: z.number().int().nonnegative() });
export const meetingNoteSchema = z.object({ text: z.string().trim().min(1).max(4000) });
export const meetingInviteSchema = meetingNoteSchema.extend({ role: z.string().trim().min(1).max(60) });

const rosterRoleSchema = roleSchema.omit({ agentId: true, model: true, reasoning: true }).required({ positioning: true })
  .extend({ prompt: z.string().trim().min(1).max(4000) });
const rosterSchema = z.object({ roles: z.array(rosterRoleSchema).min(2).max(6) });

type Settings = z.infer<typeof settingsSchema>;
type Actor = z.infer<typeof actorSchema>;
type Status = 'draft' | 'organizing' | 'running' | 'paused' | 'failed' | 'complete';
type MeetingAction = 'organize' | 'discuss' | 'summarize' | 'clarify' | 'invite';
type Invitation = z.infer<typeof meetingInviteSchema> & { actor: string };
type TurnDecision = 'retry' | 'skip';

export interface MeetingTurn {
  id: string;
  runId: string;
  runTitle: string;
  agentId: string;
  model?: string;
  sessionId?: string;
  /** For strict native continuations, anchor to the ORIGINAL session cwd, not this chat request. */
  sessionRootTurn?: string;
  error?: string;
  diagnostic?: AgentRunResult['diagnostic'] | { kind: 'format' };
  attempts?: number;
  retryPending?: boolean;
  canRetry?: boolean;
  skipped?: boolean;
  reasoning?: ReasoningReceipt;
  role: 'meeting';
  lane: string;
  round?: number;
  speakerKind?: 'host' | 'member';
  title: string;
  description: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted';
  progress?: string;
  observedAt?: string;
}

interface Message {
  id: string;
  at: string;
  kind: 'human' | 'agent' | 'host';
  author: string;
  text: string;
  round?: number;
  agentId?: string;
  model?: string;
}

interface Meeting extends Settings {
  id: string;
  workspaceRoot: string;
  sourceSpecId?: string;
  revision: number;
  status: Status;
  round: number;
  messages: Message[];
  /** UI discussion only: never promotes a casual question or chair's conversational answer to a project requirement. */
  chairExchanges?: ChairExchange[];
  chairNotices?: PublicMessage[];
  turns: MeetingTurn[];
  /** Host-only admitted-call ledger; deliberately omitted from the ordinary meeting projection. */
  tokenUsage?: MeetingUsageLedger;
  updatedAt: string;
  rosterNeedsReview?: boolean;
  discussionBudget?: DiscussionBudget;
  focused?: FocusedReview;
  focusedHistory?: FocusedReview[];
  reviewRounds?: DiscussionRound[];
  adjudications?: Adjudication[];
  reportOutcome?: 'converged' | 'unresolved';
  report?: string;
  humanBrief?: HumanBrief;
  // Older records and the initial unfocused archive may contain demonstration inputs.
  // Once a focused round exists, only its checkpoint determines whether those inputs were reused.
  readerReplay?: boolean;
  readingSource?: ReadingCheckpoint;
  // Keep unfinished chair copy out of published reports and machine handoff snapshots.
  pendingReaderDraft?: { round: number; revision: number; copy: ChairDraft };
  reportStale?: boolean;
  error?: string;
}

function legacyUsageHistory(room: Meeting): boolean {
  return Boolean(room.turns?.length || room.messages?.some(message => message.kind !== 'human') || room.round || room.report);
}

function readingOrigin(room: Meeting, review: FocusedReview | undefined): ReadingOrigin {
  const checkpoint = room.readingSource;
  if (review && checkpoint?.round === review.number && checkpoint.revision === review.revision) return checkpoint.origin;
  return room.readerReplay ? 'replay' : 'legacy';
}

function latestHuman(room: Meeting) {
  return room.messages.filter((message) => message.kind === 'human').at(-1)?.id;
}

function pendingAdjudication(room: Meeting) {
  return room.adjudications?.slice().reverse().find((batch) => !batch.reply);
}

function unresolvedQuestion(room: Meeting) {
  const humanNoteId = latestHuman(room);
  return room.reviewRounds?.slice().reverse().find((round) => round.humanNoteId === humanNoteId && round.decision?.outcome === 'needs_human' &&
    round.decision.moderation?.action === 'ask_human');
}

function runHandoffFor(room: Meeting): 'confirmed' | 'trial' | undefined {
  if (!room.report || room.reportStale || room.status !== 'complete' || !room.focused?.plan ||
      room.focused.phase !== 'delivered') return undefined;
  return room.focused.outcome === 'converged' && !pendingAdjudication(room) && !unresolvedQuestion(room)
    ? 'confirmed' : 'trial';
}

export function earlyExecutionSpec(room: Meeting): string {
  const review = room.focused?.revision === room.revision ? room.focused : undefined;
  const notes = room.messages.filter(({ kind }) => kind === 'human').slice(-12);
  const replies = room.messages.filter(({ kind, round }) => kind !== 'human' &&
    (round === undefined || round === room.round)).slice(-8);
  const unresolved = review?.issues?.filter((issue) =>
    review.openIssueIds?.includes(issue.id) ?? issue.impact !== 'minor') ?? [];
  const sources = new Set(unresolved.flatMap((issue) => issue.sources.map(({ id }) => id)));
  const questions = pendingAdjudication(room)?.questions ?? [];
  const plan = review?.plan;
  return [
    room.agenda,
    '## 会议提前交接',
    '按已明确的需求开始执行。以下模型发言、方案草稿和未决事项供参考；遇到未确认的选择，记录假设，并优先完成与该选择无关的任务。',
    ...(notes.length ? ['## 人工补充', ...notes.map(({ text }) => text)] : []),
    ...(replies.length ? ['## 已返回的讨论意见', ...replies.map(({ author, text }) => '**' + author + '**\n\n' + text.slice(0, 3000))] : []),
    ...(plan ? ['## 计划草稿', plan.summary, ...plan.tasks.map(({ id, title, objective }) => '- ' + id + ' ' + title + '：' + objective)] : []),
    ...(unresolved.length || questions.length ? ['## 待确认事项', ...unresolved.map(({ id, question, input }) =>
      '- ' + id + ' ' + question + (input ? '（已有补充：' + input + '）' : '')),
    ...questions.filter(({ sourceIds }) => !sourceIds?.some((id) => sources.has(id)))
      .map(({ question }) => '- ' + question)] : []),
  ].join('\n\n');
}

function finishBudget(room: Meeting, stopReason?: string) {
  const budget = room.discussionBudget;
  if (budget && !budget.finishedAt) {
    budget.finishedAt = room.updatedAt;
    budget.stopReason = stopReason;
  }
}

function validateRoleNames(roles: Array<{ name: string }>) {
  const names = roles.map(({ name }) => name.toLocaleLowerCase());
  if (new Set(names).size !== names.length) throw new MeetingError('会议角色名称需要互不重复。', 422);
}

export class MeetingError extends Error {
  constructor(message: string, readonly code = 409) { super(message); }
}

export class Meetings {
  private readonly meetings = new Map<string, Meeting>();
  private readonly renderedBriefs = new WeakMap<Meeting, HumanBrief | null>();
  private readonly chairJobs = new Map<string, {controller:AbortController;done:Promise<unknown>;requestId:string;author:string;text:string;saved:Promise<Meeting>}>();
  private readonly tasks = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly writes = new Map<string, Promise<Meeting>>();
  private readonly archiveWrites = new Map<string,Promise<void>>();
  private readonly archiveErrors = new Map<string,string>();
  private readonly removing = new Set<string>();
  private readonly executionHandoffs = new Set<string>();
  private readonly progress = new Map<string, { progress: string; observedAt: string }>();
  private readonly turnDecisions = new Map<string, { meetingId: string; decide: (decision: TurnDecision) => void }>();
  private readonly lostUsage = new Set<string>();

  constructor(
    private readonly dataRoot: string,
    private readonly runner: AgentRunner,
    private readonly catalog: () => AgentProfile[],
    private readonly notify: (id: string) => void,
    private readonly resolveReasoning: ResolveReasoning = async () => undefined,
    private readonly replay = false,
  ) {}

  async load(): Promise<void> {
    const index = await ownedPath(this.dataRoot, 'meetings');
    await mkdir(index, { recursive: true });
    const files = await readdir(index, { withFileTypes: true });
    await Promise.all(files.filter((file) => file.isFile() && /^meeting-[a-f0-9-]+\.json$/.test(file.name)).map(async (file) => {
      try {
        const pointer = JSON.parse(await readOptional(await ownedPath(index, file.name)) ?? '{}');
        if (typeof pointer.root !== 'string' || !isAbsolute(pointer.root)) return;
        const id = file.name.slice(0, -5);
        const raw = await readOptional(await this.path(pointer.root, id, 'meeting.json'));
        if (!raw) return;
        const room = JSON.parse(raw) as Meeting;
        if (room.id !== id || room.workspaceRoot !== pointer.root) return;
        this.meetings.set(id, room);
        const interruptedMeeting=room.status==='running'||room.status==='organizing';
        if (interruptedMeeting || room.tokenUsage?.rows.some(row => row.status === 'pending') ||
            room.chairExchanges?.some(x => x.status === 'queued' || x.status === 'answering')) {
          await this.update(id, (draft) => {
            if (draft.status === 'running' || draft.status === 'organizing') {
              draft.status = 'paused';
              draft.error = '上一次讨论被应用重启中断。继续讨论可恢复未完成的评审，已返回的成员无需重跑。';
              finishBudget(draft);
              for (const turn of draft.turns) {
                if (turn.status === 'running') {
                  turn.status = 'interrupted';
                  turn.finishedAt = draft.updatedAt;
                }
              }
            }
            for (const x of draft.chairExchanges ?? []) if (x.status==='queued' || x.status==='answering') {
              x.status='interrupted'; const turn=draft.turns.find(t=>t.id===x.turnId);
              if (turn?.status==='running') {turn.status='interrupted';turn.finishedAt=draft.updatedAt;}
            }
            for (const row of draft.tokenUsage?.rows ?? []) {
              if (row.status === 'pending') {
                row.status = 'interrupted';
                row.finishedAt = draft.updatedAt;
                row.incomplete = true;
              }
            }
          }, !interruptedMeeting);
        }
        await this.archiveCurrent(id);
      } catch (error) {
        console.warn('会议索引读取失败', error);
      }
    }));
  }

  list(specId?: string) {
    return [...this.meetings.values()].filter((room) => !specId || room.sourceSpecId === specId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((room) => {
        const { id, title, status, updatedAt, round, reportOutcome, reportStale } = room;
        const runHandoff = runHandoffFor(room);
        return { id, title, status, updatedAt, round, reportOutcome, reportStale,
          hasProposal: Boolean(room.focused || room.reviewRounds?.some((item) => item.proposal)),
          needsAdjudication: Boolean(pendingAdjudication(room) || unresolvedQuestion(room)),
          runHandoff, canHandoff: runHandoff === 'confirmed' };
      });
  }

  get(id: string): Meeting & { needsAdjudication: boolean; canHandoff: boolean; runHandoff?: 'confirmed' | 'trial' } {
    const room = this.meetings.get(id);
    if (!room) throw new MeetingError('未找到该会议。', 404);
    const runHandoff = runHandoffFor(room);
    // Machine consumers freeze and compare this projection (including early handoffs and trace).
    // Never mix optional editorial notes into their immutable acceptance snapshot.
    const { tokenUsage: _ledger, chairExchanges: _chat, chairNotices: _notices, ...publicRoom } = room;
    return { ...publicRoom, focused:room.focused && technicalReview(room.focused), runHandoff, canHandoff: runHandoff === 'confirmed', needsAdjudication: Boolean(pendingAdjudication(room) || unresolvedQuestion(room)),
      turns: room.turns.filter(turn=>turn.title!=='答复群聊提问').map((turn) => ({ ...turn, ...this.progress.get(turn.id),
        canRetry: turn.status === 'failed' && this.turnDecisions.has(turn.id) })) };
  }

  /** Chat-only calls stay outside machine handoff snapshots but remain visible as real activity in the public room. */
  publicTurns(id:string) {
    const room=this.meetings.get(id); if(!room)throw new MeetingError('未找到该会议。',404);
    return room.turns.map(({sessionId:_session,sessionRootTurn:_anchor,...turn})=>({...turn,...this.progress.get(turn.id),
      canRetry:turn.status==='failed' && this.turnDecisions.has(turn.id)}));
  }

  /** Read-only, meeting-scoped projection. No run usage or native session information. */
  usage(id: string) {
    const room = this.meetings.get(id);
    if (!room) throw new MeetingError('未找到该会议。', 404);
    return meetingUsageView(room.tokenUsage ?? newMeetingUsage(legacyUsageHistory(room)), this.lostUsage.has(id));
  }

  /** The public meeting discussion and the chair alone can also see editorial receipts. */
  readingReview(id: string): FocusedReview | undefined {
    return this.meetings.get(id)?.focused;
  }

  /** Read-time view, never a migration; historical reports with no exact source remain verbatim. */
  readableBrief(id: string): HumanBrief | undefined {
    const room = this.meetings.get(id);
    if (!room?.report) return undefined;
    if (this.renderedBriefs.has(room)) return this.renderedBriefs.get(room) ?? undefined;
    const stored = room.humanBrief;
    let result: HumanBrief | undefined;
    if (stored?.version === 1 && stored.meetingId === id && stored.reportSha256 === reportDigest(room.report)) {
      result = stored;
      // A sealed pre-chart brief stays byte-for-byte intact. Backfill a read-only view only when the
      // complete technical record, revision and round are a strict match; never "upgrade" its files.
      if ((!stored.visual || !stored.visual.work || !stored.visual.enterprise) && !room.reportStale && room.status === 'complete' && room.focused?.phase === 'delivered' &&
          room.focused.number === room.round && room.focused.revision === room.revision &&
          stored.revision === room.revision && stored.round === room.round && room.focused.outcome === room.reportOutcome) {
        try {
          if (deliveryMarkdown(room.title, room.agenda, room.focused).trimEnd() === room.report) {
            const derived = makeHumanBrief(id,room.title,room.focused,room.report,undefined,readingOrigin(room,room.focused));
            if (derived?.visual) {
              if (!stored.visual) result = { ...stored, visual:derived.visual };
              else if (derived.visual.work) result = { ...stored, visual:{...stored.visual,work:stored.visual.work??derived.visual.work,enterprise:stored.visual.enterprise??derived.visual.enterprise} };
            }
          }
        } catch { /* Leave older partial records exactly as they were. */ }
      }
    } else if (!stored && !room.reportStale && room.status === 'complete' && room.focused?.phase === 'delivered' &&
        room.focused.number === room.round && room.focused.revision === room.revision && room.focused.outcome === room.reportOutcome) {
      try {
        if (deliveryMarkdown(room.title, room.agenda, room.focused).trimEnd() === room.report) {
          result = makeHumanBrief(id, room.title, room.focused, room.report, undefined, readingOrigin(room, room.focused));
        }
      } catch { /* Unstructured old records remain readable as their archived original. */ }
    }
    this.renderedBriefs.set(room, result ?? null);
    return result;
  }

  private archivePin(room:Meeting|undefined):MeetingArchivePublication|undefined {
    if(!room?.report||!room.focused||!room.focused.plan||room.focused.revision!==room.revision||room.focused.number!==room.round||room.focused.outcome!==room.reportOutcome)return;
    const mode=runHandoffFor(room);if(!mode)return;
    try{if(deliveryMarkdown(room.title,room.agenda,room.focused).trimEnd()!==room.report)return;}catch{return;}
    return {revision:room.revision,round:room.round,outcome:mode==='confirmed'?'formal':'conditional',reportSha256:reportDigest(room.report),publishedAt:room.updatedAt};
  }

  private async archiveCandidate(room:Meeting|undefined):Promise<ArchiveCandidate|undefined>{
    const pin=this.archivePin(room);if(!room||!pin||!room.focused||!room.report)return;
    const brief=this.readableBrief(room.id);if(!brief||brief.reportSha256!==pin.reportSha256||brief.revision!==pin.revision||brief.round!==pin.round)return;
    // Old history needs actual published artifacts, not merely a reconstructed report.
    const spec=await readOptional(await this.path(room.workspaceRoot,room.id,'solution.md'));
    const handoff=await readOptional(await this.path(room.workspaceRoot,room.id,'handoff.json'));
    if(spec!==publishedMeetingReport(room.report)||handoff!==JSON.stringify(technicalReview(room.focused),null,2)+'\n')return;
    return makeArchiveCandidate({meetingId:room.id,title:room.title,revision:pin.revision,round:pin.round,outcome:pin.outcome,report:room.report,reading:brief.markdown,review:room.focused});
  }

  private archiveCurrent(id:string):Promise<void> {
    const previous=this.archiveWrites.get(id)??Promise.resolve();
    const work=previous.catch(()=>{}).then(async()=>{
      const room=this.meetings.get(id);if(!room)return;
      try{
        const candidate=await this.archiveCandidate(room);
        const stillCurrent=()=>{const actual=this.archivePin(this.meetings.get(id));return candidate?!!actual&&actual.reportSha256===candidate.publication.reportSha256&&actual.revision===candidate.publication.revision&&actual.round===candidate.publication.round&&actual.outcome===candidate.publication.outcome:!actual;};
        await publishMeetingArchive(await this.path(room.workspaceRoot,id),id,candidate,stillCurrent);
        this.archiveErrors.delete(id);
      }catch(error){
        this.archiveErrors.set(id,(error as Error)?.message?.slice(0,240)||'本地归档写入失败。');
      }
      this.notify(id);
    });
    this.archiveWrites.set(id,work);
    void work.finally(()=>{if(this.archiveWrites.get(id)===work)this.archiveWrites.delete(id);}).catch(()=>{});
    return work;
  }

  async archive(id:string):Promise<MeetingArchiveView>{
    const room=this.meetings.get(id);if(!room)throw new MeetingError('未找到该会议。',404);
    try{const view=await meetingArchiveView(await this.path(room.workspaceRoot,id),id,this.archivePin(room),this.archiveErrors.get(id));return this.archiveWrites.has(id)&&view.status==='error'&&!this.archiveErrors.has(id)?{...view,status:'pending',message:'正在自动保存本轮出版件。'}:view;}
    catch{return {status:'error' as const,files:[],message:'项目归档目录不可安全访问。'};}
  }

  nativeSessionIds(): string[] {
    return [...this.meetings.values()].flatMap((room) => room.turns.flatMap(({ sessionId }) => sessionId ? [sessionId] : []));
  }

  get activity(): MeetingTurn[] {
    const turns = [...this.meetings.values()].flatMap((room) => room.turns);
    const recent = turns.filter((turn) => turn.status !== 'running').sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 200);
    return [...turns.filter((turn) => turn.status === 'running'), ...recent]
      .map(({ sessionId: _session, sessionRootTurn: _anchor, ...turn }) => ({ ...turn, ...this.progress.get(turn.id) }));
  }

  async create(input: z.infer<typeof createMeetingSchema>): Promise<Meeting> {
    const { workspaceRoot, ...settings } = input;
    this.validate(settings);
    let root: string;
    try {
      root = await realpath(workspaceRoot);
      if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new MeetingError('请选择现有的会议产物目录。', 400);
    }
    const id = 'meeting-' + randomUUID();
    const room: Meeting = {
      ...settings, id, workspaceRoot: root, revision: 0, status: 'draft',
      round: 0, messages: [], turns: [], tokenUsage: newMeetingUsage(), updatedAt: new Date().toISOString(),
    };
    await this.persist(room);
    await writeAtomic(await ownedPath(this.dataRoot, 'meetings', id + '.json'), JSON.stringify({ root }) + '\n');
    this.meetings.set(id, room);
    this.notify(id);
    return room;
  }

  private priorChair(room: Meeting) {
    if (this.replay) return; // A demonstration room cannot promise a native host continuation.
    // Never adopt a neighbouring member or an older session when the latest host call failed or changed model.
    const latest = room.turns.slice().reverse().find(t=>t.speakerKind==='host' && t.lane==='主持人' && t.title!=='答复群聊提问');
    if (!latest || latest.status!=='completed' || latest.skipped || latest.agentId!==room.host.agentId ||
        (room.host.model && latest.model!==room.host.model) || !validNativeId(latest.sessionId)) return;
    try { const profile=meetingSessionProfile(this.agent(room.host));if(profile.transport==='http-model'||!canResumeTurn(profile))return; }
    catch { return; }
    return latest;
  }

  publicChat(id:string) {
    const room=this.meetings.get(id); if (!room) throw new MeetingError('未找到该会议。',404);
    const source=new Map(room.messages.map(m=>[m.id,m]));
    // Keep the original messages contract for machine/API consumers. Transmit just the chat-specific delta.
    return {chairFeed:publicMeetingChat(room).filter(m=>source.get(m.id)!==m), chairChat:{ available:Boolean(this.priorChair(room)), pending:this.chairJobs.has(id) }};
  }

  /** Only an explicit, idempotent group-chat request schedules ONE same-session answer. Loading a meeting never does. */
  async askChair(id:string,actor:string,text:string,requestId:string):Promise<Meeting> {
    this.assertWritable(id);
    const room=this.meetings.get(id); if(!room)throw new MeetingError('未找到该会议。',404);
    const earlier=room.chairExchanges?.find(x=>x.id===requestId);
    if(earlier) {
      if(earlier.question!==text || earlier.author!==actor)throw new MeetingError('此消息标识已被另一条提问使用。');
      return room;
    }
    const inflight=this.chairJobs.get(id); if(inflight){
      if(inflight.requestId===requestId && inflight.author===actor && inflight.text===text)return inflight.saved;
      throw new MeetingError('主持人已有一条待答提问，请等回执后再发送。');}
    const pin=this.priorChair(room);
    if(!pin)throw new MeetingError('尚无可核验的主持人原会话。可以先留言；不会另开会话。');
    const running=this.tasks.get(id)?.done;
    const controller=new AbortController(), turnId='turn-'+randomUUID();
    const saved=this.update(id,(draft,now)=>{
      (draft.chairExchanges??=[]).push({id:requestId,author:actor,question:text,at:now,round:draft.round||undefined,status:'queued',turnId});
    },true);
    const job={controller,done:Promise.resolve() as Promise<unknown>,requestId,author:actor,text,saved};
    this.chairJobs.set(id,job);
    job.done=saved.then(async()=>{
      try{
        if(running)await running;
        controller.signal.throwIfAborted();
        const current=this.meetings.get(id)!; const bind=this.priorChair(current);
        if(!bind||bind.agentId!==pin.agentId||bind.model!==pin.model||bind.sessionId!==pin.sessionId)
          throw new MeetingError('主持人原会话已变化，未调用其他会话。');
        await this.update(id,d=>{d.chairExchanges!.find(x=>x.id===requestId)!.status='answering';},true);
        const prompt=['WORKFLOW_MEETING_CHAT_REPLY','这是用户明确发给会议主持人的群聊提问。用简短、清晰的中文直接回复，可用 Markdown 或 {"text":"答复"}。只返回对全体成员可见的最终答复。不要展示推理过程、原始事件、凭据或重写计划。没有依据就明确说明。不要调用其他工具。',
          JSON.stringify({topic:current.agenda,plan:current.focused?.plan?.summary,question:text})].join('\n');
        const reply=await this.attemptTurn(current,current.host,{id:turnId,lane:'主持人',title:'答复群聊提问',description:'回应群聊提问',speakerKind:'host'},
          prompt,contributionSchema,controller.signal,readChairAnswer,false,bind);
        await this.update(id,(d,now)=>{controller.signal.throwIfAborted();const x=d.chairExchanges!.find(x=>x.id===requestId)!;x.reply=reply.text;x.finishedAt=now;x.status='answered';},true);
      }catch{ await this.update(id,(d,now)=>{const x=d.chairExchanges!.find(x=>x.id===requestId)!;x.status=controller.signal.aborted?'interrupted':'failed';x.finishedAt=now;},true); }
    }).finally(()=>{if(this.chairJobs.get(id)===job)this.chairJobs.delete(id);this.notify(id);});
    void job.done.catch(()=>{});
    return saved;
  }

  private addChairNotice(draft:Meeting,title:string,kind:PublicKind,text:string) {
    const turn=draft.turns.slice().reverse().find(t=>t.speakerKind==='host' && t.lane==='主持人' && t.title===title && t.status==='completed' && t.finishedAt);
    if(!turn?.finishedAt||draft.chairNotices?.some(m=>m.turnId===turn.id))return;
    (draft.chairNotices??=[]).push({id:'chair:'+turn.id,at:turn.finishedAt,kind:'host',author:'主持人',text,publicKind:kind,turnId:turn.id,
      agentId:turn.agentId,model:turn.model,round:turn.round});
  }

  async configure(id: string, input: z.infer<typeof updateMeetingSchema>): Promise<Meeting> {
    this.assertWritable(id);
    const { revision, ...settings } = input;
    this.validate(settings);
    return this.update(id, (room) => {
      if (this.tasks.has(id)||this.chairJobs.has(id)) throw new MeetingError('当前会议或主持人答复进行中，结束后可调整角色。');
      if (room.revision !== revision) throw new MeetingError('会议设置已更新，请刷新后再保存。');
      Object.assign(room, settings);
      room.revision += 1;
      room.rosterNeedsReview = false;
      room.reportStale = Boolean(room.report);
    });
  }

  note(id: string, actor: string, text: string): Promise<Meeting> {
    this.assertWritable(id);
    return this.update(id, (room) => {
      const legacy = !pendingAdjudication(room) && unresolvedQuestion(room);
      if (legacy) (room.adjudications ??= []).push(prepareAdjudication(legacy, room.updatedAt));
      room.messages.push({ id: randomUUID(), at: room.updatedAt, kind: 'human', author: actor, text });
      room.reportStale = Boolean(room.report);
    });
  }

  adjudicate(id: string, actor: string, input: z.infer<typeof adjudicationReplySchema>): Promise<Meeting> {
    this.assertWritable(id);
    return this.update(id, (room) => {
      if (this.tasks.has(id)) throw new MeetingError('请等主持人完成当前步骤后提交裁决。');
      const batch = pendingAdjudication(room);
      if (!batch || batch.id !== input.batchId) throw new MeetingError('裁决问题已更新或已提交，请刷新会议。');
      const answers = new Map(input.answers.map((answer) => [answer.questionId, answer.text]));
      if (answers.size !== input.answers.length || answers.size !== batch.questions.length ||
          batch.questions.some(({ id: questionId }) => !answers.has(questionId))) {
        throw new MeetingError('请逐项填写当前裁决问题。', 422);
      }
      batch.reply = { actor, at: room.updatedAt, answers: input.answers };
      room.messages.push({ id: randomUUID(), at: room.updatedAt, kind: 'human', author: actor, round: batch.round,
        text: '### 人工裁决\n\n' + batch.questions.map((item) => `**${item.title}**\n\n${answers.get(item.id)}`).join('\n\n') });
      room.reportStale = Boolean(room.report);
      room.status = 'paused';
      room.error = undefined;
    });
  }

  async start(id: string, action: MeetingAction, invitation?: Invitation): Promise<Meeting> {
    this.assertWritable(id);
    const current = this.get(id);
    if (this.tasks.has(id)||this.chairJobs.has(id)) throw new MeetingError('当前会议或主持人答复已经在运行。');
    if (action === 'discuss' && current.needsAdjudication) throw new MeetingError('请先提交待处理的人工裁决。');
    if (action === 'clarify' && !current.reviewRounds?.some((item) => item.proposal)) throw new MeetingError('有提案后可以请主持人整理裁决问题。');
    if (action === 'invite') {
      const role = current.roles.find((member) => member.name === invitation?.role);
      if (!role || current.rosterNeedsReview) throw new MeetingError('请先确认受邀成员与模型。');
      this.agent(role);
    }
    if (action === 'discuss' && current.rosterNeedsReview) throw new MeetingError('请先为每个角色选择客户端和模型，然后确认成员配置。');
    if (action === 'discuss' || action === 'summarize') this.validate(current);
    else if (action !== 'invite' && action !== 'clarify') this.agent(current.host);
    if (action === 'organize' && current.mode !== 'auto') throw new MeetingError('请先保存为托管模式。');
    if (action === 'discuss' && current.roles.length === 0) throw new MeetingError('请先添加或自动分配至少一位成员。');
    if (action === 'summarize' && !current.report && !current.messages.some((message) => message.kind === 'agent')) {
      throw new MeetingError('至少需要一条成员发言才可汇总。');
    }
    const task = { controller: new AbortController(), done: Promise.resolve() };
    this.tasks.set(id, task);
    const initialized = this.update(id, (draft) => {
      if (draft.revision !== current.revision) throw new MeetingError('会议设置已更新，请重试。');
      draft.status = action === 'organize' ? 'organizing' : 'running';
      if (this.replay && !draft.focused) draft.readerReplay = true;
      draft.error = undefined;
      if (action === 'discuss' || action === 'summarize') finishBudget(draft);
      if (action === 'discuss' || action === 'summarize') draft.reportStale = Boolean(draft.report);
      if (invitation) {
        const legacy = !pendingAdjudication(draft) && unresolvedQuestion(draft);
        if (legacy) (draft.adjudications ??= []).push(prepareAdjudication(legacy, draft.updatedAt));
        draft.messages.push({ id: randomUUID(), at: draft.updatedAt, kind: 'human', author: invitation.actor,
          text: '**请 ' + invitation.role + ' 回应**\n\n' + invitation.text });
        draft.reportStale = Boolean(draft.report);
      }
    });
    task.done = initialized.then((room) => this.execute(room, action, task.controller.signal, invitation), () => {}).finally(() => this.tasks.delete(id));
    return initialized;
  }

  async pause(id: string) {
    const task = this.tasks.get(id);
    if (!task) return this.get(id);
    task.controller.abort();
    await this.runner.cancel?.({ runId: id }).catch(() => 0);
    await task.done;
    return this.get(id);
  }

  async handoffToExecution<T>(id: string, handoff: (room: ReturnType<Meetings['get']>) => Promise<T>): Promise<T> {
    this.assertWritable(id);
    this.get(id);
    if(this.chairJobs.has(id))throw new MeetingError('请先等主持人答复结束后再交接。');
    this.executionHandoffs.add(id);
    try {
      await this.writes.get(id)?.catch(() => {});
      return await handoff(this.get(id));
    } finally {
      this.executionHandoffs.delete(id);
      this.notify(id);
    }
  }

  decideTurn(id: string, turnId: string, decision: TurnDecision): { ok: true } {
    this.assertWritable(id);
    if (!this.get(id).turns.some((turn) => turn.id === turnId)) throw new MeetingError('未找到该会议调用。', 404);
    const waiting = this.turnDecisions.get(turnId);
    if (!waiting || waiting.meetingId !== id) throw new MeetingError('该调用已处理，请刷新会议。');
    waiting.decide(decision);
    return { ok: true };
  }

  async remove(id: string): Promise<void> {
    this.assertWritable(id);
    const room = this.get(id);
    this.removing.add(id);
    try {
      const directory = await this.path(room.workspaceRoot, id);
      const index = await ownedPath(this.dataRoot, 'meetings', id + '.json');
      this.chairJobs.get(id)?.controller.abort();
      if (this.tasks.has(id)) await this.pause(id);
      await this.chairJobs.get(id)?.done.catch(()=>{});
      await this.writes.get(id)?.catch(() => {});
      await this.archiveWrites.get(id)?.catch(()=>{});
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
      // The index is a pointer. Loading skips it when meeting.json is gone.
      await rm(index, { force: true }).catch((error: unknown) => console.warn('会议索引未能移除', error));
      this.meetings.delete(id);
      this.lostUsage.delete(id);
      this.archiveErrors.delete(id);
      this.notify(id);
    } catch (error) {
      console.warn('删除会议未完成', error);
      throw new MeetingError('无法删除会议。请检查产物目录是否可写后重试。');
    } finally {
      this.removing.delete(id);
    }
  }

  async close(): Promise<void> {
    for (const job of this.chairJobs.values()) job.controller.abort();
    await Promise.allSettled([...this.tasks.keys()].map((id) => this.pause(id)));
    await Promise.allSettled([...this.chairJobs.values()].map(job=>job.done));
    await Promise.allSettled([...this.archiveWrites.values()]);
  }

  private validate(settings: Settings): void {
    validateRoleNames(settings.roles);
    for (const actor of [settings.host, ...settings.roles]) this.agent(actor);
  }

  private assertWritable(id: string): void {
    if (this.removing.has(id)) throw new MeetingError('会议正在删除。');
    if (this.executionHandoffs.has(id)) throw new MeetingError('会议正在转入执行，请稍候。');
  }

  private agent(actor: Actor): AgentProfile {
    const agent = this.catalog().find(({ id }) => id === actor.agentId);
    if (!agent?.enabled || agent.availability === 'missing') throw new MeetingError('所选 Agent 不可用：' + actor.agentId, 422);
    if (actor.model && !supportsModel(agent)) throw new MeetingError(agent.label + '使用客户端默认模型。', 422);
    return agent;
  }

  private path(root: string, id: string, ...parts: string[]) {
    return ownedPath(root, PROJECT_DATA, 'meetings', id, ...parts);
  }

  private async persist(room: Meeting): Promise<void> {
    await writeAtomic(await this.path(room.workspaceRoot, room.id, 'meeting.json'), JSON.stringify(room, null, 2) + '\n');
  }

  private update(id: string, mutate: (room: Meeting, now:string) => void | Promise<void>, keepTechnicalStamp = false): Promise<Meeting> {
    const previous = this.writes.get(id);
    const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const stored = this.meetings.get(id);
      if (!stored) throw new MeetingError('未找到该会议。', 404);
      const room = structuredClone(stored);
      const now=new Date().toISOString(); if (!keepTechnicalStamp) room.updatedAt = now;
      await mutate(room,now);
      await this.persist(room);
      this.meetings.set(id, room);
      this.notify(id);
      return room;
    });
    this.writes.set(id, next);
    void next.finally(() => { if (this.writes.get(id) === next) this.writes.delete(id); }).catch(() => {});
    return next;
  }

  private async execute(room: Meeting, action: MeetingAction, userSignal: AbortSignal, invitation?: Invitation): Promise<void> {
    const signal = userSignal;
    try {
      if (action === 'organize') { await this.organize(room, signal); return; }
      if (action === 'clarify') { await this.clarify(room, signal); return; }
      if (action === 'invite' && invitation) { await this.invite(room, invitation, signal); return; }
      await this.focus(room, signal);
    } catch (error) {
      await this.update(room.id, (draft) => {
        draft.status = signal.aborted || action === 'clarify' || action === 'invite' ? 'paused' : 'failed';
        draft.error = signal.aborted ? undefined : (error as Error).message.slice(0, 1200);
        finishBudget(draft);
      }).catch((failure: unknown) => console.warn('无法保存会议状态', failure));
    }
  }

  private async organize(room: Meeting, signal: AbortSignal): Promise<void> {
    const prompt = [
      'WORKFLOW_MEETING_ROSTER_JSON',
      '根据议题组织 2 到 6 位职责不同的讨论成员。为每位成员给出角色定位、负责事项和人格提示词。',
      '提示词需体现角色观察视角、分析方式、工作边界及复核标准。成员之间要能互补和质询。',
      '客户端与模型由用户配置。只输出 JSON：{"roles":[{"name":"角色名称","positioning":"角色定位","responsibility":"负责事项","prompt":"人格提示词"}]}。',
      JSON.stringify({ topic: room.agenda, previousRoles: room.roles.map(({ name, responsibility }) => ({ name, responsibility })), input: this.context(room) }),
    ].join('\n');
    const roster = await this.turn(room, room.host, '主持人', '组织会议角色', '按议题分配讨论成员和职责', prompt, rosterSchema, signal);
    validateRoleNames(roster.roles);
    await this.update(room.id, (draft) => {
      signal.throwIfAborted();
      this.addChairNotice(draft,'组织会议角色','组织回执','本次分工：\n\n'+roster.roles.map(r=>'- '+r.name+'：'+r.responsibility).join('\n'));
      draft.roles = roster.roles.map((role) => ({ ...role, agentId: '' }));
      draft.revision += 1;
      draft.rosterNeedsReview = true;
      draft.status = 'draft';
      draft.reportStale = Boolean(draft.report);
    });
  }

  private context(room: Meeting) {
    return {
      instructions: room.messages.filter((entry) => entry.kind === 'human').slice(-12)
        .map(({ id, author, text }) => ({ id, author, text })),
      discussion: room.messages.filter((entry) => entry.kind !== 'human').slice(-20)
        .map(({ id, author, text, round }) => ({ id, author, text: text.slice(0, 2600), round })),
    };
  }

  private async focus(room: Meeting, signal: AbortSignal): Promise<void> {
    const before = this.readingReview(room.id);
    const noteId = latestHuman(room);
    const delivered = before?.phase === 'delivered';
    const resume = before && !delivered && before.revision === room.revision && before.humanNoteId === noteId;
    const accepted = new Map<string, string>();
    for (const batch of room.adjudications ?? []) {
      if (!batch.reply || batch.round !== before?.number) continue;
      for (const question of batch.questions) {
        const answer = batch.reply.answers.find(({ questionId }) => questionId === question.id);
        if (answer) for (const source of question.sourceIds ?? []) accepted.set(source, answer.text);
      }
    }
    const remaining = before?.plan && room.roles.length > 1 && before.issues?.some((issue) =>
      issue.impact !== 'minor' && (issue.kind === 'design' || issue.kind === 'human' && issue.input) &&
      !before.investigated.includes(issue.id));
    const resumeDelivery = before?.issues && !before.plan && before.reviews.length > 0 &&
      before.reviews.every(({ approach }) => Boolean(approach));
    const reuse = delivered && before?.revision === room.revision &&
      (accepted.size > 0 || Boolean((remaining || resumeDelivery) && before.humanNoteId === noteId));
    const archive = !before ? [
      ...(room.reviewRounds ?? []).flatMap((item) => item.proposal ? [{ label: '历史提案 ' + item.number, text: item.proposal.text }] : []).slice(-4),
      ...(room.report ? [{ label: '早期会议报告', text: room.report }] : []),
      ...room.messages.filter((item) => item.kind !== 'human').slice(-8).map((item) => ({ label: item.author, text: item.text })),
    ] : undefined;
    // Only preserve the replay/unknown flag when reusing those materials.
    // Switching an independently reevaluated round back to a live runner must not poison the whole room.
    const origin: ReadingOrigin = this.replay ? 'replay'
      : resume || reuse || archive?.length ? readingOrigin(room, before) : 'meeting';
    const prepared = await this.update(room.id, (draft) => {
      signal.throwIfAborted();
      if (resume) {
        draft.readingSource = { round: before.number, revision: before.revision, origin };
        return;
      }
      if (delivered && before) (draft.focusedHistory ??= []).push(before);
      delete draft.pendingReaderDraft;
      draft.round += 1;
      draft.readingSource = { round: draft.round, revision: draft.revision, origin };
      draft.focused = {
        number: draft.round, revision: draft.revision, humanNoteId: noteId,
        phase: reuse ? 'issues' : 'independent', evidence: this.evidence(draft),
        reviewers: draft.roles.map(({ name }) => name),
        reviews: reuse ? before!.reviews : [], investigated: [], investigations: [], verified: [], checks: [], warnings: [],
      };
      if (reuse) {
        draft.focused.issues = before!.issues?.map((issue) => {
          const sources = issue.sources.filter((source) => source.kind === 'human');
          const values = sources.map(({ id }) => accepted.get(id));
          return values.length && values.every(Boolean) ? { ...issue, input: [...new Set(values)].join('\n\n') } : issue;
        });
        const unaffected = new Set(draft.focused.issues?.filter((issue) =>
          !issue.sources.some(({ id }) => accepted.has(id))).map(({ id }) => id));
        draft.focused.investigated = before!.investigated.filter((id) => unaffected.has(id));
        draft.focused.investigations = before!.investigations.filter(({ issueId }) => unaffected.has(issueId));
      }
    });
    const checkpoint = prepared.focused!;
    const decision = await runFocusedMeeting({
      agenda: prepared.agenda, roles: prepared.roles, evidence: checkpoint.evidence, known: accepted, signal,
      archive,
      previous: reuse ? before : undefined,
      get: () => this.readingReview(room.id)!,
      save: async (mutate, note, chairDraft) => {
        await this.update(room.id, (draft) => {
          signal.throwIfAborted();
          mutate(draft.focused!);
          if (chairDraft) draft.pendingReaderDraft = { round: checkpoint.number, revision: checkpoint.revision, copy: chairDraft };
          if (note) {
            const actor = note.author === 'host' ? draft.host : note.author;
            draft.messages.push({ id: randomUUID(), at: draft.updatedAt, kind: note.author === 'host' ? 'host' : 'agent',
              author: note.author === 'host' ? '主持人' : note.author.name, agentId: actor.agentId,
              model: actor.model, text: note.text, round: checkpoint.number });
          }
        });
      },
      call: (speaker, title, description, prompt, schema, cold) => this.turn(prepared,
        speaker === 'host' ? prepared.host : speaker, speaker === 'host' ? '主持人' : speaker.name,
        title, description, prompt, schema, signal, undefined, cold, true),
    });
    await this.update(room.id, async (draft) => {
      signal.throwIfAborted();
      const review = draft.focused!;
      Object.assign(review, decision, { phase: 'delivered' });
      const newerInput = latestHuman(draft) !== review.humanNoteId;
      if (newerInput) {
        review.outcome = 'unresolved';
        review.warnings.push('本次研判期间收到新的人工输入。下一次处理会采用新约束。');
      }
      if (!pendingAdjudication(draft) && !unresolvedQuestion(draft)) {
        const batch = prepareIssueAdjudication(review, draft.updatedAt);
        if (batch) (draft.adjudications ??= []).push(batch);
      }
      const report = deliveryMarkdown(draft.title, draft.agenda, review);
      const copy = draft.pendingReaderDraft;
      draft.humanBrief = makeHumanBrief(draft.id, draft.title, review, report,
        copy?.round === review.number && copy.revision === review.revision ? copy.copy : undefined,
        readingOrigin(draft, review));
      if (draft.humanBrief) {
        const markdown = draft.humanBrief.markdown;
        draft.humanBrief.fileState = await this.path(draft.workspaceRoot, draft.id,
          'project-plan-v' + review.revision + '-r' + review.number + '.md')
          .then((path) => sealHumanBrief(path, markdown), () => 'embedded' as const);
      }
      await writeAtomic(await this.path(draft.workspaceRoot, draft.id, 'solution.md'), report);
      // Reading cards and illustrations never become machine instructions. Keep raw findings and decisions untouched.
      await writeAtomic(await this.path(draft.workspaceRoot, draft.id, 'handoff.json'), JSON.stringify(technicalReview(review), null, 2) + '\n');
      delete draft.pendingReaderDraft;
      draft.report = report.trimEnd();
      draft.reportOutcome = review.outcome;
      draft.reportStale = newerInput;
      draft.status = 'complete';
      draft.messages.push({ id: randomUUID(), at: draft.updatedAt, kind: 'host', author: '主持人',
        text: !review.plan ? '本轮未形成有效的主持人计划。已保留评审材料和待办，不能据此正式开工。'
          : review.outcome === 'converged' ? '主持人已汇集本轮回执。项目计划书介绍范围、使用流程和交付步骤；执行规格另存。'
          : '主持人已汇集本轮回执，计划书列出了尚未确认的条件。未决部分不作已批准处理。',
        agentId: draft.host.agentId, model: draft.host.model, round: review.number });
    });
    // A successful persisted delivered state, not a draft, reaches the archive writer.
    await this.archiveCurrent(room.id);
  }

  private evidence(room: Meeting): EvidenceReference[] {
    return [
      { id: 'agenda', kind: 'agenda', label: '会议议题', excerpt: room.agenda },
      ...room.messages.filter((entry) => entry.kind === 'human').slice(-12)
        .map(({ id, kind, author, text }) => ({ id, kind, label: '人工 · ' + author, excerpt: text })),
    ];
  }

  private async clarify(room: Meeting, signal: AbortSignal) {
    const pending = pendingAdjudication(room);
    const round = room.reviewRounds?.find((item) => item.number === pending?.round) ?? unresolvedQuestion(room) ??
      room.reviewRounds?.slice().reverse().find((item) => item.proposal);
    if (!round) throw new MeetingError('当前会议还没有可供裁决的提案。');
    let drafted: z.infer<typeof adjudicationSchema> | undefined;
    try {
      drafted = await this.turn({ ...room, round: round.number }, room.host, '主持人', '整理人工裁决', '核对材料、拆分需用户拍板的问题', [
        'WORKFLOW_MEETING_ADJUDICATE_JSON',
        '阅读会议材料，按依赖顺序整理本次能独立回答的待裁决问题。可核对的材料先自行归纳。已有人工答案不重复询问。',
        '每题写出一个明确的问题、一段决策背景和一条可编辑的推荐。只有材料支持时才给出推荐。不要替用户断定事实。',
        '只返回 JSON {"questions":[{"title":"关键分歧","question":"需要确认什么？","context":"影响或取舍","recommendation":"建议回复或 null","evidenceIds":["agenda"]}]}，所有引用必须来自材料表。',
        JSON.stringify({ agenda: room.agenda, round, ...this.context(room) }),
      ].join('\n'), adjudicationSchema, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!pending && !unresolvedQuestion(room)) throw error;
    }
    await this.update(room.id, (draft) => {
      signal.throwIfAborted();
      const batches = draft.adjudications ??= [];
      const latest = pendingAdjudication(draft);
      if (drafted || !latest) {
        const batch = prepareAdjudication(round, draft.updatedAt, drafted?.questions);
        if (latest) batches.splice(batches.indexOf(latest), 1, batch);
        else batches.push(batch);
      }
      if(drafted?.questions.length)this.addChairNotice(draft,'整理人工裁决','待裁决',drafted.questions.map((q,i)=>(i+1)+'. '+q.question).join('\n\n'));
      if (!drafted) draft.error = '主持人暂时无法整理新问题。可以查看原主持判断并直接提交裁决。';
      draft.status = 'paused';
    });
  }

  private async invite(room: Meeting, invitation: Invitation, signal: AbortSignal) {
    const role = room.roles.find((member) => member.name === invitation.role)!;
    const reply = await this.turn(room, role, role.name, '定向发言 · ' + role.name, '回应人工提问', [
      'WORKFLOW_MEETING_CONTRIBUTION_JSON',
      '你是会议中的独立成员。请具体回答人工发给你的问题，列出依据与限制。只返回 JSON {"text":"用短段落组织的 Markdown 答复"}。',
      JSON.stringify({ role, agenda: room.agenda, question: invitation.text, ...this.context(room) }),
    ].join('\n'), contributionSchema, signal, readContribution);
    await this.update(room.id, (draft) => {
      signal.throwIfAborted();
      draft.messages.push({ id: randomUUID(), at: draft.updatedAt, kind: 'agent', author: role.name,
        text: reply.text, agentId: role.agentId, model: role.model, round: room.round || undefined });
      draft.status = 'paused';
    });
  }

  private waitForTurnDecision(meetingId: string, turnId: string, signal: AbortSignal): Promise<TurnDecision> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const clean = () => {
        this.turnDecisions.delete(turnId);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        clean();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.turnDecisions.set(turnId, { meetingId, decide: (decision) => { clean(); resolve(decision); } });
      this.notify(meetingId);
    });
  }

  private async turn<T>(room: Meeting, actor: Actor, lane: string, title: string, description: string, prompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>, signal: AbortSignal,
    read?: (responses: string[], diagnostic: string) => T, cold = false, resume = false): Promise<T> {
    const speakerKind = 'name' in actor ? 'member' : 'host';
    const pending = resume ? this.get(room.id).turns.slice().reverse().find((entry) => (entry.retryPending || entry.skipped || entry.status === 'interrupted') &&
      entry.round === room.round && entry.title === title && entry.lane === lane && entry.speakerKind === speakerKind) : undefined;
    if (pending?.skipped) throw new MeetingError(pending.error ?? '已跳过会议调用。');
    const id = pending?.id ?? 'turn-' + randomUUID();
    let failure = pending?.retryPending ? new MeetingError(pending.error ?? '会议调用失败。') : undefined;
    for (;;) {
      if (failure) {
        if (await this.waitForTurnDecision(room.id, id, signal) === 'skip') {
          await this.update(room.id, (draft) => {
            const entry = draft.turns.find((turn) => turn.id === id)!;
            entry.retryPending = undefined;
            entry.skipped = true;
          });
          throw failure;
        }
      }
      try {
        return await this.attemptTurn(room, actor, { id, lane, title, description, speakerKind }, prompt, schema, signal, read, cold);
      } catch (error) {
        signal.throwIfAborted();
        if (!this.get(room.id).turns.find((turn) => turn.id === id)?.retryPending) throw error;
        failure = new MeetingError((error as Error).message);
      }
    }
  }

  /** Collect only at the real model-pool admission boundary. Queue cancellation has no call.
   * Every repair, reasoning escalation or manual retry is a separate admitted invocation. */
  private usageRunner(meetingId: string, title: string, attempt: number): AgentRunner {
    // Mock replay is not a real provider call; never invent billing/usage for it.
    if (this.replay) return this.runner;
    return { run: (input, chunk) => {
      const admitted = async (transport: AgentRunner): Promise<AgentRunResult> => {
        const cancelled: AgentRunResult = { ok: false, output: '', exitCode: null, cancelled: true };
        if (input.signal?.aborted) return cancelled;
        const id = randomUUID();
        const row: MeetingUsageRow = {
          id, agentId: input.agentId, nodeId: input.nodeId, title, attempt,
          requestedModel: input.model, startedAt: new Date().toISOString(), status: 'pending',
        };
        const write = (entry: MeetingUsageRow | undefined) => this.update(meetingId, draft => {
          const ledger = draft.tokenUsage ??= newMeetingUsage(legacyUsageHistory(draft));
          const index = ledger.rows.findIndex(record => record.id === id);
          if (entry) {
            if (index === -1) ledger.rows.push(entry);
            else ledger.rows[index] = entry;
          } else if (index !== -1) ledger.rows.splice(index, 1);
        }, true);
        await write(row);
        // A pause may occur while persisting admission. No provider invocation happened yet.
        if (input.signal?.aborted) { await write(undefined); return cancelled; }
        const receipts = new MeetingCallReceipts();
        let accepting = true;
        let dirty = false;
        let pending: Promise<void> | undefined;
        let status: MeetingUsageRow['status'] = 'failed';
        const flush = () => {
          if (pending || !accepting) return;
          // Coalesce synchronous receipt bursts and serialize snapshots with ordinary meeting writes.
          pending = Promise.resolve().then(async () => {
            while (dirty && accepting) {
              dirty = false;
              await write({ ...row, ...receipts.view() }).catch(() => { /* Final settlement retries the full snapshot. */ });
            }
          }).finally(() => {
            pending = undefined;
            if (dirty && accepting) flush();
          });
        };
        const monitored: AgentRunRequest = { ...input, onUsage: report => {
          if (!accepting || !receipts.add(report)) return;
          dirty = true;
          flush();
        } };
        try {
          const result = await transport.run(monitored, chunk);
          status = result.cancelled || input.signal?.aborted ? 'interrupted' : result.ok ? 'completed' : 'failed';
          return result;
        } finally {
          accepting = false;
          if (input.signal?.aborted) status = 'interrupted';
          await pending;
          try {
            await write({ ...row, ...receipts.view(), finishedAt: new Date().toISOString(), status });
          } catch {
            // Accounting must never cause a successful provider reply to be retried.
            // An un-settled persisted row is interrupted on restart, not silently lost.
            this.lostUsage.add(meetingId);
            this.notify(meetingId);
          }
        }
      };
      return this.runner instanceof ModelPool ? this.runner.withSlot(input, admitted) : admitted(this.runner);
    } };
  }

  private async attemptTurn<T>(room: Meeting, actor: Actor, call: Pick<MeetingTurn, 'id' | 'lane' | 'title' | 'description' | 'speakerKind'>,
    prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, signal: AbortSignal,
    read: ((responses: string[], diagnostic: string) => T) | undefined, cold: boolean, continuation?:MeetingTurn): Promise<T> {
    const { id, lane, title, speakerKind } = call;
    // Snapshot the exact logical turn BEFORE replacing its status. A cold independent
    // review is a new session only on the FIRST attempt, never on recovery.
    const prior = this.meetings.get(room.id)?.turns.find((entry) => entry.id === id);
    let sessionId: string | undefined = validNativeId(prior?.sessionId) ? prior.sessionId : continuation?.sessionId;
    let sessionWrite: Promise<void> | undefined;
    let sessionWriteFailed = false;
    let error: string | undefined;
    let diagnostic: MeetingTurn['diagnostic'];
    let attempts = 1;
    await this.update(room.id, (draft,now) => {
      signal.throwIfAborted();
      // Initialize a legacy ledger before this new logical turn is added. Never estimate
      // the number or tokens of historical calls from their logical turn records.
      draft.tokenUsage ??= newMeetingUsage(legacyUsageHistory(draft));
      const existing = draft.turns.find((turn) => turn.id === id);
      if (existing) attempts += existing.attempts ?? 1;
      const started: MeetingTurn = {
        ...call, runId: room.id, runTitle: room.title, agentId: prior?.agentId ?? actor.agentId,
        role: 'meeting', round: room.round || undefined, startedAt: now, status: 'running',
        sessionId, sessionRootTurn:continuation ? continuation.sessionRootTurn??continuation.id : prior?.sessionRootTurn, model: prior?.model ?? actor.model, attempts: attempts > 1 ? attempts : undefined,
      };
      if (existing) draft.turns[draft.turns.indexOf(existing)] = started;
      else draft.turns.push(started);
    },Boolean(continuation));
    let status: MeetingTurn['status'] = 'failed';
    let lastUpdate = 0;
    try {
      const profile = meetingSessionProfile(this.agent(actor));
      const native = profile.transport !== 'http-model' && !this.replay;
      const resumable = canResumeTurn(profile);
      const sharedSession = profile.cliModelCatalog === 'opencode';
      const model = await this.resolveReasoning(profile, actor.model ?? profile.defaultModel, room.workspaceRoot);
      const selectedModel = actor.model ?? model?.id ?? profile.defaultModel;
      if (prior && native && (prior.agentId !== actor.agentId || prior.model !== selectedModel || prior.speakerKind !== speakerKind || prior.lane !== lane)) {
        throw new MeetingError('模型或成员与原会话不一致，未另开会话。可跳过本次调用。');
      }
      const requireBinding = () => {
        if (native && (!resumable || !validNativeId(sessionId))) throw new MeetingError(
          '无法确认此客户端的原会话 ID 或续聊能力，未新建会话、未再次发送。请在原客户端核对，或跳过本次调用。');
      };
      // Before (re)submitting anything, check the actual turn, not the nearest similar seat.
      if (prior || continuation) requireBinding();
      if (continuation && (!validNativeId(sessionId)||!resumable||continuation.agentId!==actor.agentId||continuation.model!==selectedModel))
        throw new MeetingError('未能核验原主持人的模型与会话，未新建会话。');
      const depth = chooseReasoning(model, actor.reasoning, cold || title === '组织会议角色');
      let reasoning = depth.receipt;
      await this.update(room.id, (draft) => {
        signal.throwIfAborted();
        const entry = draft.turns.find((turn) => turn.id === id)!;
        entry.model = selectedModel;
        entry.reasoning = reasoning;
      },Boolean(continuation));
      const sessionScope = [speakerKind, lane, actor.agentId, actor.model, ...(cold ? ['independent', room.round] : [])];
      const sessionLane = createHash('sha256').update(JSON.stringify(sessionScope)).digest('hex').slice(0, 24);
      const previous = !prior && sharedSession && !cold ? this.get(room.id).turns.slice().reverse().find((entry) => entry.id !== id &&
        entry.sessionId && !entry.title.startsWith('独立评审 · ') && entry.speakerKind === speakerKind &&
        entry.lane === lane && entry.agentId === actor.agentId && (entry.model === selectedModel || entry.model === actor.model)) : undefined;
      if (!prior && !continuation && validNativeId(previous?.sessionId)) sessionId = previous.sessionId;
      const cwd = sharedSession
        ? await this.path(room.workspaceRoot, room.id, 'agents', sessionLane)
        : await this.path(room.workspaceRoot, room.id, 'turns', continuation?.sessionRootTurn ?? continuation?.id ?? prior?.sessionRootTurn ?? id);
      await mkdir(cwd, { recursive: true });
      const observed = (progress: string) => {
        if (signal.aborted) return;
        const now = Date.now();
        const changed = this.progress.get(id)?.progress !== progress;
        this.progress.set(id, { progress, observedAt: new Date(now).toISOString() });
        if (changed || now - lastUpdate >= 750) { lastUpdate = now; this.notify(room.id); }
      };
      let publicReply = '';
      const recordBadReply = async () => {
        // Never write raw stdout, user/system echoes, tool payloads, stderr, or reasoning.
        if (!publicReply || signal.aborted) return;
        const file = await this.path(room.workspaceRoot, room.id, 'turns', id, 'public-reply-' + attempts + '.json');
        const filtered = publicReply.replace(/(Bearer\s+|(?:api[_-]?key|access[_-]?token|password)["'\s:=]+)[^\s"'，,}]+/gi, '$1[redacted]')
          .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{18,})\b/g,'[redacted]');
        await writeAtomic(file, JSON.stringify({version:1, kind:'invalid-public-reply', attempt:attempts, text:filtered}));
      };
      const request = async (text: string) => {
        const transportAbort = new AbortController();
        let disagreement = false, confirmedContinuation = false;
        publicReply = '';
        const answers = await runTextTurn(this.usageRunner(room.id, title, attempts), profile, {
        runId: room.id, nodeId: id, prompt: text, model: selectedModel, reasoningEffort: reasoning.level, cwd, signal: AbortSignal.any([signal, transportAbort.signal]), sessionId, requireSameSession: Boolean(sessionId), longTurn: true, capturePublicAnswer: true, ...(continuation && {publicAnswersOnly:true,timeoutMs:300_000}),
        sessionTitle: room.title + ' · ' + lane,
        onProcessStatus: (phase) => observed(cliProcessStatusText[phase]),
        onEvents: (events) => {
          for (const event of events) {
            if (resumable && event.kind === 'session' && validNativeId(event.sessionId)) {
              if (sessionId && sessionId !== event.sessionId) {
                disagreement = true; transportAbort.abort(new MeetingError('客户端回报了不同的会话，已停止且未接纳其结果。'));
                return;
              }
              if (sessionId===event.sessionId) confirmedContinuation=true;
              if (!sessionId) {
                sessionId = event.sessionId;
                const captured = sessionId;
                sessionWrite = this.update(room.id, draft => {
                  const turn = draft.turns.find(item => item.id === id)!;
                  if (turn.agentId === actor.agentId && turn.status === 'running') turn.sessionId = captured;
                }, true).then(() => {}, () => { sessionWriteFailed = true; });
              }
            }
            if (event.kind === 'result' && event.text) publicReply = event.text.slice(0,48_000);
            else if (event.kind === 'text' && event.publicText && event.text && publicReply.length < 48_000) publicReply += event.text.slice(0,48_000-publicReply.length);
            const http = profile.transport === 'http-model';
            if (event.kind === 'text' && (event.publicText || http) && event.text?.trim()) {
              if(continuation){observed('主持人正在答复群聊提问');continue;}
              // Preserve streamed public replies; do not reuse a raw log or a thinking event.
              let preview = event.text.trim();
              try {
                const parsed = JSON.parse(preview) as { text?: unknown } | null;
                if (typeof parsed?.text === 'string') preview = parsed.text;
              } catch { /* A public stream fragment is often not a whole JSON object. */ }
              observed('公开回复 · ' + preview.replace(/\s+/g, ' ').trim().slice(-240));
              continue;
            }
            const label = publicTurnActivity(event, http);
            if (label) observed(label);
          }
        },
        });
        await sessionWrite;
        if (disagreement || sessionWriteFailed) throw new MeetingError('原会话记录无法确认，已停止发送。');
        if (continuation && !confirmedContinuation) throw new MeetingError('未能核验主持人原会话，未接纳答复、未自动重发。');
        return answers;
      };
      const parse = (responses: string[]) => {
        const message = responses.length ? '模型已回复，会议结果的格式无法读取。' : '客户端未返回可读的会议回复。';
        return read ? read(responses, message) : readTurnJson(responses, schema, message);
      };
      const first = await request(depth.next && !continuation ? offerReasoning(prompt, depth.next) : prompt);
      let result: T;
      try {
        result = parse(first);
      } catch (failure) {
        if(continuation)throw failure; // A group-chat question is one call, never a repair cascade.
        const upgrade = depth.next && reasoningRequest(first);
        const repair = failure instanceof InvalidTurnOutput && first.some((entry) => entry.trim());
        if (repair) await recordBadReply().catch(() => {});
        if (!upgrade && !repair) throw failure;
        if (native && (!resumable || !sessionId)) {
          const reason = repair ? (failure as Error).message + ' ' : '';
          throw new InvalidTurnOutput(reason + '缺少可续聊的原会话，未另开会话重发。');
        }
        signal.throwIfAborted();
        attempts += 1;
        if (upgrade && depth.next) {
          reasoning = raiseReasoning(reasoning, depth.next, upgrade.reason);
          await this.update(room.id, (draft) => { draft.turns.find((entry) => entry.id === id)!.reasoning = reasoning; });
        }
        const original = sharedSession && sessionId ? '' :
          '\n上一条答复作为待整理的数据使用 ' + JSON.stringify(first[0]?.slice(0, 12_000));
        const instruction = upgrade ? '升档申请已通过。完成当前任务后，返回该阶段要求的 JSON。' :
          `上一条回复已收到。校验发现 ${(failure as Error).message}。按本轮字段要求整理同一份结果，仅返回一个完整 JSON 对象。${original}`;
        const split = prompt.indexOf('\n');
        const followUp = prompt.slice(0, split + 1) + instruction + '\n' + prompt.slice(split + 1);
        const second = await request(followUp);
        try { result = parse(second); }
        catch (failure) { if (failure instanceof InvalidTurnOutput) await recordBadReply().catch(() => {}); throw failure; }
      }
      status = 'completed';
      return result;
    } catch (failure) {
      error = (failure as Error).message.slice(0, 900);
      diagnostic = failure instanceof InvalidTurnOutput ? { kind: 'format' } :
        failure instanceof TextTurnFailure ? failure.diagnostic : undefined;
      throw failure;
    } finally {
      await sessionWrite;
      this.progress.delete(id);
      await this.update(room.id, (draft,now) => {
        const entry = draft.turns.find((item) => item.id === id)!;
        entry.status = signal.aborted ? 'interrupted' : status;
        entry.sessionId = sessionId;
        entry.error = signal.aborted ? undefined : error;
        entry.diagnostic = signal.aborted ? undefined : diagnostic;
        entry.retryPending = entry.status === 'failed' && !continuation ? true : undefined;
        entry.attempts = attempts > 1 ? attempts : undefined;
        entry.finishedAt = now;
      },Boolean(continuation));
    }
  }
}
