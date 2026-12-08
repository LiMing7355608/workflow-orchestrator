import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { AgentProfile, AgentRunner, AgentRunResult } from '@orchestrator/core';
import { z } from 'zod';
import { PROJECT_DATA, ownedPath, readOptional, writeAtomic } from './project-files.js';
import { applyModeration, decideRound, decisionMarkdown, defaultMeetingBudget, moderatorSchema, proposalSchema, reviewSchema,
  type DiscussionBudget, type DiscussionRound, type EvidenceReference, type Moderation, type Objection } from './meeting-review.js';
import { chooseReasoning, offerReasoning, raiseReasoning, reasoningIdSchema, reasoningRequest, type ReasoningReceipt, type ResolveReasoning } from './reasoning.js';
import { InvalidTurnOutput, modelIdSchema, readTurnJson, runTextTurn, supportsModel, TextTurnFailure } from './text-turn.js';
import { adjudicationSchema, prepareAdjudication, type Adjudication, type adjudicationReplySchema } from './meeting-adjudication.js';
import { contributionSchema, readContribution } from './meeting-reply.js';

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
  rounds: z.number().int().min(1).max(4).default(2),
  roundControl: z.enum(['manual', 'host']).default('manual'),
  budget: z.object({ maxCalls: z.number().int().min(19).max(120), maxMinutes: z.number().int().min(1).max(60) }).optional(),
});
export const createMeetingSchema = settingsSchema.extend({ workspaceRoot: z.string().trim().refine(isAbsolute), sourceSpecId: idSchema.optional() });
export const updateMeetingSchema = settingsSchema.extend({ revision: z.number().int().nonnegative() });
export const meetingNoteSchema = z.object({ text: z.string().trim().min(1).max(4000) });
export const meetingInviteSchema = meetingNoteSchema.extend({ role: z.string().trim().min(1).max(60) });

const rosterRoleSchema = roleSchema.omit({ agentId: true, model: true, reasoning: true }).required({ positioning: true })
  .extend({ prompt: z.string().trim().min(1).max(4000) });
const rosterSchema = z.object({ roles: z.array(rosterRoleSchema).min(2).max(6) });
const reportSchema = z.object({ markdown: z.string().trim().min(32).max(20_000) });

type Settings = z.infer<typeof settingsSchema>;
type Actor = z.infer<typeof actorSchema>;
type Status = 'draft' | 'organizing' | 'running' | 'paused' | 'failed' | 'complete';
type MeetingAction = 'organize' | 'discuss' | 'summarize' | 'clarify' | 'invite';
type Invitation = z.infer<typeof meetingInviteSchema> & { actor: string };

export interface MeetingTurn {
  id: string;
  runId: string;
  runTitle: string;
  agentId: string;
  model?: string;
  sessionId?: string;
  error?: string;
  diagnostic?: AgentRunResult['diagnostic'] | { kind: 'format' };
  attempts?: number;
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
  turns: MeetingTurn[];
  updatedAt: string;
  rosterNeedsReview?: boolean;
  discussionBudget?: DiscussionBudget;
  reviewRounds?: DiscussionRound[];
  adjudications?: Adjudication[];
  reportOutcome?: 'converged' | 'unresolved';
  report?: string;
  reportStale?: boolean;
  error?: string;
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
  private readonly tasks = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly writes = new Map<string, Promise<Meeting>>();
  private readonly removing = new Set<string>();
  private readonly progress = new Map<string, string>();

  constructor(
    private readonly dataRoot: string,
    private readonly runner: AgentRunner,
    private readonly catalog: () => AgentProfile[],
    private readonly notify: (id: string) => void,
    private readonly resolveReasoning: ResolveReasoning = async () => undefined,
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
        if (room.status === 'running' || room.status === 'organizing') {
          await this.update(id, (draft) => {
            draft.status = 'paused';
            draft.error = '上一次讨论被应用重启中断。可以继续新一轮。';
            finishBudget(draft);
            for (const turn of draft.turns) {
              if (turn.status === 'running') {
                turn.status = 'interrupted';
                turn.finishedAt = draft.updatedAt;
              }
            }
          });
        }
      } catch (error) {
        console.warn('会议索引读取失败', error);
      }
    }));
  }

  list(specId?: string) {
    return [...this.meetings.values()].filter((room) => !specId || room.sourceSpecId === specId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((room) => {
        const { id, title, status, updatedAt, round, reportOutcome, reportStale } = room;
        return { id, title, status, updatedAt, round, reportOutcome, reportStale,
          hasProposal: Boolean(room.reviewRounds?.some((item) => item.proposal)),
          needsAdjudication: Boolean(pendingAdjudication(room) || unresolvedQuestion(room)) };
      });
  }

  get(id: string): Meeting & { needsAdjudication: boolean } {
    const room = this.meetings.get(id);
    if (!room) throw new MeetingError('未找到该会议。', 404);
    return { ...room, needsAdjudication: Boolean(pendingAdjudication(room) || unresolvedQuestion(room)),
      turns: room.turns.map((turn) => ({ ...turn, progress: this.progress.get(turn.id) })) };
  }

  get activity(): MeetingTurn[] {
    const turns = [...this.meetings.values()].flatMap((room) => room.turns);
    const recent = turns.filter((turn) => turn.status !== 'running').sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 200);
    return [...turns.filter((turn) => turn.status === 'running'), ...recent]
      .map((turn) => ({ ...turn, progress: this.progress.get(turn.id) }));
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
      round: 0, messages: [], turns: [], updatedAt: new Date().toISOString(),
    };
    await this.persist(room);
    await writeAtomic(await ownedPath(this.dataRoot, 'meetings', id + '.json'), JSON.stringify({ root }) + '\n');
    this.meetings.set(id, room);
    this.notify(id);
    return room;
  }

  async configure(id: string, input: z.infer<typeof updateMeetingSchema>): Promise<Meeting> {
    this.assertWritable(id);
    const { revision, ...settings } = input;
    this.validate(settings);
    return this.update(id, (room) => {
      if (this.tasks.has(id)) throw new MeetingError('当前轮进行中，暂停后可调整角色。');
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
    if (this.tasks.has(id)) throw new MeetingError('当前会议已经在运行。');
    if (action === 'discuss' && current.needsAdjudication) throw new MeetingError('请先提交待处理的人工裁决。');
    if (action === 'clarify' && !current.reviewRounds?.some((item) => item.proposal)) throw new MeetingError('有提案后可以请主持人整理裁决问题。');
    if (action === 'invite') {
      const role = current.roles.find((member) => member.name === invitation?.role);
      if (!role || current.rosterNeedsReview) throw new MeetingError('请先确认受邀成员与模型。');
      this.agent(role);
    }
    if (action === 'discuss' && current.rosterNeedsReview) throw new MeetingError('请先为每个角色选择客户端和模型，然后确认成员配置。');
    if (action === 'discuss') this.validate(current);
    else if (action !== 'invite' && action !== 'clarify') this.agent(current.host);
    if (action === 'organize' && current.mode !== 'auto') throw new MeetingError('请先保存为托管模式。');
    if (action === 'discuss' && current.roles.length === 0) throw new MeetingError('请先添加或自动分配至少一位成员。');
    if (action === 'summarize' && !current.messages.some((message) => message.kind === 'agent')) {
      throw new MeetingError('至少需要一条成员发言才可汇总。');
    }
    const task = { controller: new AbortController(), done: Promise.resolve() };
    this.tasks.set(id, task);
    const initialized = this.update(id, (draft) => {
      if (draft.revision !== current.revision) throw new MeetingError('会议设置已更新，请重试。');
      draft.status = action === 'organize' ? 'organizing' : 'running';
      draft.error = undefined;
      if (action === 'discuss' && draft.roundControl === 'host') draft.discussionBudget = {
        ...(draft.budget ?? defaultMeetingBudget), calls: 0, startedAt: draft.updatedAt,
      };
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

  async pause(id: string): Promise<Meeting> {
    const task = this.tasks.get(id);
    if (!task) return this.get(id);
    task.controller.abort();
    await this.runner.cancel?.({ runId: id }).catch(() => 0);
    await task.done;
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    this.assertWritable(id);
    const room = this.get(id);
    this.removing.add(id);
    try {
      const directory = await this.path(room.workspaceRoot, id);
      const index = await ownedPath(this.dataRoot, 'meetings', id + '.json');
      if (this.tasks.has(id)) await this.pause(id);
      await this.writes.get(id)?.catch(() => {});
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
      // The index is a pointer. Loading skips it when meeting.json is gone.
      await rm(index, { force: true }).catch((error: unknown) => console.warn('会议索引未能移除', error));
      this.meetings.delete(id);
      this.notify(id);
    } catch (error) {
      console.warn('删除会议未完成', error);
      throw new MeetingError('无法删除会议。请检查产物目录是否可写后重试。');
    } finally {
      this.removing.delete(id);
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.tasks.keys()].map((id) => this.pause(id)));
  }

  private validate(settings: Settings): void {
    validateRoleNames(settings.roles);
    for (const actor of [settings.host, ...settings.roles]) this.agent(actor);
  }

  private assertWritable(id: string): void {
    if (this.removing.has(id)) throw new MeetingError('会议正在删除。');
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

  private update(id: string, mutate: (room: Meeting) => void | Promise<void>): Promise<Meeting> {
    const previous = this.writes.get(id);
    const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const stored = this.meetings.get(id);
      if (!stored) throw new MeetingError('未找到该会议。', 404);
      const room = structuredClone(stored);
      room.updatedAt = new Date().toISOString();
      await mutate(room);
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
    const budget = action === 'discuss' && room.roundControl === 'host' ? room.discussionBudget : undefined;
    const deadline = budget && AbortSignal.timeout(Math.max(0, Date.parse(budget.startedAt) + budget.maxMinutes * 60_000 - Date.now()));
    const signal = deadline ? AbortSignal.any([userSignal, deadline]) : userSignal;
    const stopAtDeadline = () => {
      // CLI runners also need a process cancellation request when the signal aborts.
      if (!userSignal.aborted) void this.runner.cancel?.({ runId: room.id }).catch((error: unknown) => console.warn('会议到期取消失败', error));
    };
    deadline?.addEventListener('abort', stopAtDeadline, { once: true });
    try {
      if (action === 'organize') { await this.organize(room, signal); return; }
      if (action === 'clarify') { await this.clarify(room, signal); return; }
      if (action === 'invite' && invitation) { await this.invite(room, invitation, signal); return; }
      if (action === 'discuss' && !await this.discuss(room, signal)) return;
      await this.summarize(room.id, signal);
    } catch (error) {
      await this.update(room.id, (draft) => {
        draft.status = signal.aborted || action === 'clarify' || action === 'invite' ? 'paused' : 'failed';
        draft.error = signal.aborted ? undefined : (error as Error).message.slice(0, 1200);
        finishBudget(draft, deadline?.aborted && !userSignal.aborted ? '本次讨论已用完时间预算。可以继续讨论或生成待确认方案。' : undefined);
      }).catch((failure: unknown) => console.warn('无法保存会议状态', failure));
    } finally {
      deadline?.removeEventListener('abort', stopAtDeadline);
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

  private evidence(room: Meeting, round: number): EvidenceReference[] {
    return [
      { id: 'agenda', kind: 'agenda', label: '会议议题', excerpt: room.agenda.slice(0, 1600) },
      ...room.messages.filter((entry) => entry.kind === 'human').slice(-5)
        .map(({ id, kind, author, text }) => ({ id, kind, label: '人工 · ' + author, excerpt: text.slice(0, 450) })),
      ...room.messages.filter((entry) => entry.kind === 'agent' && entry.round === round).slice(-8)
        .map(({ id, kind, author, text }) => ({ id, kind, label: '意见 · ' + author, excerpt: text.slice(0, 650) })),
    ];
  }

  private async discuss(room: Meeting, signal: AbortSignal): Promise<boolean> {
    const automatic = room.roundControl === 'host';
    for (let index = 0; automatic || index < room.rounds; index += 1) {
      signal.throwIfAborted();
      const current = await this.update(room.id, (draft) => {
        draft.round += 1;
        (draft.reviewRounds ??= []).push({
          number: draft.round, revision: draft.revision, humanNoteId: latestHuman(draft),
          phase: 'opinions', members: draft.roles.map((role) => role.name), evidence: [], votes: [],
        });
      });
      const previous = current.reviewRounds?.slice(0, -1).reverse().find((item) => item.decision);
      const carried = previous?.decision?.objections ?? [];
      const nextFocus = previous?.decision?.nextFocus;
      const brief = this.context(current);
      const outcomes = await Promise.allSettled(current.roles.map(async (role) => {
        const prompt = [
          'WORKFLOW_MEETING_CONTRIBUTION_JSON',
          '你是独立研讨成员。只讨论方案。按用户语言提供建议、依据、风险和可验证的验收条件。',
          '指出待验证假设，回应上一轮未解决的异议。不要把其他角色的判断当作已经核实的事实。',
          '有 nextFocus 时，优先提供该项可核对的新依据或修改建议。',
          '只返回 JSON {"text":"中文 Markdown 正文"}。正文使用短段落，按需用 ### 建议、### 核对依据、### 风险与验收 分节。列表每项换行，避免把若干不同观点挤成一段。',
          JSON.stringify({ agenda: current.agenda, round: current.round, role, unresolved: carried, nextFocus, ...brief }),
        ].join('\n');
        const response = await this.turn(current, role, role.name, '第 ' + current.round + ' 轮 · ' + role.name,
          role.responsibility, prompt, contributionSchema, signal, readContribution);
        await this.update(room.id, (draft) => {
          signal.throwIfAborted();
          draft.messages.push({
            id: randomUUID(), at: draft.updatedAt, kind: 'agent', author: role.name, text: response.text,
            agentId: role.agentId, model: role.model, round: current.round,
          });
        });
      }));
      signal.throwIfAborted();
      const missingOpinions = current.roles.filter((_, i) => outcomes[i]?.status === 'rejected').map((role) => role.name);
      if (missingOpinions.length === current.roles.length) {
        throw new Error('本轮成员调用全部失败。' + (outcomes.find((result) => result.status === 'rejected')?.reason as Error | undefined)?.message);
      }

      const result = await this.reviewProposal(current, previous, missingOpinions, !automatic && index + 1 === room.rounds, signal);
      if (result.outcome === 'needs_human') return false;
      if (automatic && result.outcome === 'converged') break;
    }
    return true;
  }

  private async reviewProposal(current: Meeting, previous: DiscussionRound | undefined, missingOpinions: string[],
    limit: boolean, signal: AbortSignal) {
    const carried = previous?.decision?.objections ?? [];
    const withEvidence = await this.update(current.id, (draft) => {
      signal.throwIfAborted();
      const round = draft.reviewRounds!.at(-1)!;
      round.phase = 'proposal';
      round.evidence = this.evidence(draft, round.number);
    });
    const round = withEvidence.reviewRounds!.at(-1)!;
    const choice = await this.turn(withEvidence, withEvidence.host, '主持人', '拟定待复核提案', '合并独立意见与已知依据', [
      'WORKFLOW_MEETING_PROPOSAL_JSON',
      '为当前议题拟定一份具体可验收的提案，明确实施范围、方案和待核对假设。只引用材料表中的 ID。提案正文尽量控制在 3000 字以内。',
      '正文使用 Markdown 标题、短段落和列表。引用会议议题或人工约束作为依据。没有证据的断言写为待验证假设。保留上一轮阻断异议。',
      '有 nextFocus 时，明确相对上一版落实了哪些修改、还有哪些验证待完成。',
      '只有必须由用户拍板时才填写 question。只返回 JSON {"text":"提案","evidenceIds":["agenda"],"question":"可选待决问题"}。',
      JSON.stringify({ agenda: withEvidence.agenda, round: round.number, evidence: round.evidence, unresolved: carried,
        nextFocus: previous?.decision?.nextFocus, previousProposal: previous?.proposal?.text, ...this.context(withEvidence) }),
    ].join('\n'), proposalSchema, signal);
    const proposal = { ...choice, id: randomUUID() };
    const prepared = await this.update(current.id, (draft) => {
      signal.throwIfAborted();
      const target = draft.reviewRounds!.at(-1)!;
      target.proposal = proposal;
      target.phase = 'review';
    });

    await Promise.allSettled(prepared.roles.map(async (role) => {
      const vote = await this.turn(prepared, role, role.name, '复核 · ' + role.name, '独立质询当前提案和引用材料', [
        'WORKFLOW_MEETING_REVIEW_JSON',
        '独立复核这一版提案。对照提供的材料，指出可验证的依据、阻断异议和决定性证据缺口。',
        '现有成员意见是建议材料。无法确认的外部事实列入 gaps，并且不能凭语气计为证实。',
        '只填写当前 proposal.id。若确认你在上一轮提出的阻断异议已处理，才在 resolvedIds 填入其 ID。',
        '只输出 JSON {"proposalId":"提案 ID","stance":"support|object|abstain","reasoning":"Markdown 复核依据（按结论、依据和影响分段）","evidenceIds":[],"blockers":[],"gaps":[],"resolvedIds":[]}。',
        JSON.stringify({ proposal, role, evidence: round.evidence, unresolved: carried, agenda: prepared.agenda,
          instructions: this.context(prepared).instructions }),
      ].join('\n'), reviewSchema.refine((entry) => entry.proposalId === proposal.id, { path: ['proposalId'] }), signal);
      await this.update(current.id, (draft) => {
        signal.throwIfAborted();
        draft.reviewRounds!.at(-1)!.votes.push({ ...vote, role: role.name });
      });
    }));
    signal.throwIfAborted();

    const nextRoundCalls = current.roles.length * 2 + 2;
    const moderation = current.roundControl === 'host'
      ? await this.moderateRound(current.id, previous, carried, missingOpinions, nextRoundCalls, signal)
      : undefined;
    const decided = await this.update(current.id, (draft) => {
      signal.throwIfAborted();
      const target = draft.reviewRounds!.at(-1)!;
      const humanChanged = latestHuman(draft) !== target.humanNoteId;
      const assessment = decideRound(target, carried, { limit, missingOpinions, humanChanged });
      const budget = draft.discussionBudget;
      const decision = current.roundControl === 'host' && budget ? applyModeration(assessment, moderation, {
        // Leave one call available for the final report after the next review.
        nextRoundAffordable: budget.maxCalls - budget.calls >= nextRoundCalls + 1,
        humanChanged,
      }) : target.proposal?.question && !humanChanged ? { ...assessment, outcome: 'needs_human' as const } : assessment;
      target.phase = 'decided';
      target.decision = decision;
      draft.messages.push({
        id: randomUUID(), at: draft.updatedAt, kind: 'host', author: '主持人',
        text: decision.reason, round: target.number, agentId: draft.host.agentId, model: draft.host.model,
      });
      if (decision.outcome === 'needs_human') {
        draft.status = 'paused';
        finishBudget(draft, decision.reason);
        if (moderation?.action === 'ask_human' || target.proposal?.question && !humanChanged) {
          (draft.adjudications ??= []).push(prepareAdjudication(target, draft.updatedAt, moderation?.questions));
        }
      }
    });
    return decided.reviewRounds!.at(-1)!.decision!;
  }

  private async moderateRound(id: string, previous: DiscussionRound | undefined, carried: Objection[], missingOpinions: string[],
    nextRoundCalls: number, signal: AbortSignal): Promise<Moderation | undefined> {
    const current = await this.update(id, (draft) => {
      signal.throwIfAborted();
      draft.reviewRounds!.at(-1)!.phase = 'moderating';
    });
    const round = current.reviewRounds!.at(-1)!;
    const assessment = decideRound(round, carried, { missingOpinions, limit: false, humanChanged: latestHuman(current) !== round.humanNoteId });
    const budget = current.discussionBudget!;
    const prompt = [
      'WORKFLOW_MEETING_MODERATE_JSON',
      '你是会议主持。根据提案、独立复核与人工约束，判断共识是否足以交付，以及再讨论一轮的收益是否值得用掉预算。',
      '选择 converge 表示当前方案可交付，允许首轮收敛。只有 assessment.outcome 为 converged 才可选择。',
      '选择 iterate 时必须给出具体 nextFocus，说明下一轮要修改或验证什么。比较上一轮结果，避免重复讨论同一观点。',
      'reason 用短段落和 Markdown 小标题交代判断与预算。选择 ask_human 时将具体问题放进 questions，每题独立成项。先核对提供的材料，只向用户询问无法自行确定的决策或事实。对依赖未答问题的事项留到以后，不猜测答案。',
      '每个问题提供简明标题、问题、为什么需要用户确认、可编辑的推荐回复。推荐只能基于已知约束；未知业务事实保留为空。收益不足、调用或时间预算紧张时选择 stop_budget。',
      '相同 CLI 和模型所扮演的是不同角色，不能视为不同模型之间的交叉验证。预算使用调用次数和实际时间。',
      '只返回 JSON {"action":"converge|iterate|ask_human|stop_budget","reason":"依据和预算判断","nextFocus":"迭代时必填","questions":[{"title":"待决事项","question":"具体问题","context":"背景和影响","recommendation":"建议回复或 null","evidenceIds":["agenda"]}]}。仅人工裁决时提供 questions。',
      JSON.stringify({ agenda: current.agenda, round: round.number, proposal: round.proposal,
        votes: round.votes.map(({ role, stance, reasoning, evidenceIds }) => ({ role, stance, reasoning: reasoning.slice(0, 900), evidenceIds })),
        evidence: round.evidence, assessment, instructions: this.context(current).instructions,
        members: current.roles.map(({ name, agentId, model }) => ({ name, agentId, model })),
        previous: previous && { proposal: previous.proposal?.text, decision: previous.decision }, budget: {
          callsIncludingThisDecision: budget.calls + 1, maxCalls: budget.maxCalls,
          remainingCallsAfterDecision: budget.maxCalls - budget.calls - 1, nextRoundCalls, reportCalls: 1,
          secondsRemaining: Math.max(0, Math.floor((Date.parse(budget.startedAt) + budget.maxMinutes * 60_000 - Date.now()) / 1000)),
        } }),
    ].join('\n');
    try {
      return await this.turn(current, current.host, '主持人', '主持判断与预算评估', '判断收敛、迭代收益与待人工决策', prompt, moderatorSchema, signal);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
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

  private async summarize(id: string, signal: AbortSignal): Promise<void> {
    // A human contribution arriving during synthesis stays in order. Refresh
    // once automatically, then allow the user to request another synthesis.
    const budget = this.get(id).discussionBudget;
    const automatic = Boolean(budget && !budget.finishedAt);
    for (let attempt = 0; attempt < (automatic ? 1 : 2); attempt += 1) {
      const current = this.get(id);
      const lastHuman = latestHuman(current);
      const round = current.reviewRounds?.at(-1);
      const outcome = !current.needsAdjudication && round?.decision?.outcome === 'converged' && round.humanNoteId === lastHuman && round.revision === current.revision
        ? 'converged' : 'unresolved';
      const prompt = [
        'WORKFLOW_MEETING_REPORT_JSON',
        '把研讨意见汇成一份可以交付的中文 Markdown 方案，包含决策、依据、备选方案、分歧、风险与下一步责任。',
        '准确标出发言者和待决事项，纳入最新人类补充。控制在约 1200 个字以内。只返回 JSON {"markdown":"完整方案"}。',
        '围绕已复核提案整理方案。若结果是 unresolved，写成阶段方案，逐项保留未解决事项。',
        JSON.stringify({ agenda: current.agenda, roles: current.roles.map(({ name, responsibility }) => ({ name, responsibility })),
          outcome, proposal: round?.proposal, decision: round?.decision,
          missing: current.turns.filter((turn) => turn.status === 'failed').slice(-8).map(({ lane, title }) => ({ lane, title })), ...this.context(current) }),
      ].join('\n');
      const result = await this.turn(current, current.host, '主持人', '汇总会议方案', '汇总共识、分歧、风险和负责人', prompt, reportSchema, signal);
      const saved = await this.update(id, async (draft) => {
        signal.throwIfAborted();
        if (latestHuman(draft) !== lastHuman) return;
        const record = round ? decisionMarkdown(round, outcome) : '';
        const markdown = record + result.markdown;
        await writeAtomic(await this.path(draft.workspaceRoot, draft.id, 'solution.md'), markdown + '\n');
        draft.report = markdown;
        draft.reportOutcome = outcome;
        draft.reportStale = false;
        draft.status = 'complete';
        finishBudget(draft);
      });
      if (saved.status === 'complete') return;
    }
    if (automatic) {
      await this.update(id, (draft) => {
        draft.status = 'paused';
        finishBudget(draft, '汇总期间收到新的人工约束。可以继续讨论或生成待确认方案。');
      });
      return;
    }
    throw new Error('总结期间收到了新的补充，可以继续讨论并重新汇总。');
  }

  private async turn<T>(room: Meeting, actor: Actor, lane: string, title: string, description: string, prompt: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>, signal: AbortSignal,
    read?: (responses: string[], diagnostic: string) => T): Promise<T> {
    signal.throwIfAborted();
    const id = 'turn-' + randomUUID();
    const profile = this.agent(actor);
    const speakerKind = 'name' in actor ? 'member' : 'host';
    const sharedSession = profile.cliModelCatalog === 'opencode';
    const model = await this.resolveReasoning(profile, actor.model ?? profile.defaultModel, room.workspaceRoot);
    const selectedModel = actor.model ?? model?.id ?? profile.defaultModel;
    const sessionScope = [speakerKind, lane, actor.agentId, actor.model];
    const sessionLane = createHash('sha256').update(JSON.stringify(sessionScope)).digest('hex').slice(0, 24);
    const previous = sharedSession ? this.get(room.id).turns.slice().reverse().find((entry) => entry.sessionId &&
      entry.speakerKind === speakerKind && entry.lane === lane && entry.agentId === actor.agentId &&
      (entry.model === selectedModel || entry.model === actor.model)) : undefined;
    let sessionId = previous?.sessionId;
    let error: string | undefined;
    let diagnostic: MeetingTurn['diagnostic'];
    let attempts = 1;
    const depth = chooseReasoning(model, actor.reasoning, title.startsWith('第 ') || title === '组织会议角色');
    let reasoning = depth.receipt;
    await this.update(room.id, (draft) => {
      signal.throwIfAborted();
      const budget = draft.discussionBudget;
      if (budget && !budget.finishedAt) {
        if (budget.calls >= budget.maxCalls) throw new Error('已用完本次讨论的模型调用预算。');
        budget.calls += 1;
      }
      draft.turns.push({
        id, runId: room.id, runTitle: room.title, agentId: actor.agentId, model: selectedModel,
        role: 'meeting', lane, round: room.round || undefined, speakerKind,
        title, description, reasoning, startedAt: draft.updatedAt, status: 'running',
      });
    });
    let status: MeetingTurn['status'] = 'failed';
    let lastUpdate = 0;
    try {
      const cwd = sharedSession
        ? await this.path(room.workspaceRoot, room.id, 'agents', sessionLane)
        : await this.path(room.workspaceRoot, room.id, 'turns', id);
      await mkdir(cwd, { recursive: true });
      const request = (text: string) => runTextTurn(this.runner, profile, {
        runId: room.id, nodeId: id, prompt: text, model: selectedModel, reasoningEffort: reasoning.level, cwd, signal, sessionId,
        sessionTitle: room.title + ' · ' + lane,
        onEvents: (events) => {
          if (!sharedSession) return;
          for (const event of events) if (event.kind === 'session' && event.sessionId) sessionId = event.sessionId;
        },
        onText: (text) => {
          if (Date.now() - lastUpdate < 550) return;
          this.progress.set(id, text.slice(-300));
          lastUpdate = Date.now();
          this.notify(room.id);
        },
      });
      const parse = (responses: string[]) => {
        const message = responses.length ? '模型已回复，会议结果的格式无法读取。' : '客户端未返回可读的会议回复。';
        return read ? read(responses, message) : readTurnJson(responses, schema, message);
      };
      const first = await request(depth.next ? offerReasoning(prompt, depth.next) : prompt);
      let result: T;
      try {
        result = parse(first);
      } catch (failure) {
        const upgrade = depth.next && reasoningRequest(first);
        const repair = failure instanceof InvalidTurnOutput && first.some((entry) => entry.trim());
        if ((!upgrade && !repair) || !await this.reserveFollowUp(room.id, id, signal)) throw failure;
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
        result = parse(await request(followUp));
      }
      status = 'completed';
      return result;
    } catch (failure) {
      error = (failure as Error).message.slice(0, 900);
      diagnostic = failure instanceof InvalidTurnOutput ? { kind: 'format' } :
        failure instanceof TextTurnFailure ? failure.diagnostic : undefined;
      throw failure;
    } finally {
      this.progress.delete(id);
      await this.update(room.id, (draft) => {
        const entry = draft.turns.find((item) => item.id === id)!;
        entry.status = signal.aborted ? 'interrupted' : status;
        entry.sessionId = sessionId;
        entry.error = signal.aborted ? undefined : error;
        entry.diagnostic = signal.aborted ? undefined : diagnostic;
        entry.attempts = attempts > 1 ? attempts : undefined;
        entry.finishedAt = draft.updatedAt;
      });
    }
  }

  private async reserveFollowUp(id: string, turnId: string, signal: AbortSignal): Promise<boolean> {
    let reserved = false;
    await this.update(id, (draft) => {
      signal.throwIfAborted();
      const budget = draft.discussionBudget;
      if (!budget || budget.finishedAt) { reserved = true; return; }
      const turn = draft.turns.find((entry) => entry.id === turnId)!;
      const started = draft.turns.filter((entry) => entry.round === turn.round && entry.startedAt >= budget.startedAt).length;
      const required = Math.max(0, draft.roles.length * 2 + 3 - started);
      if (budget.maxCalls - budget.calls <= required) return;
      budget.calls += 1;
      reserved = true;
    });
    return reserved;
  }
}
