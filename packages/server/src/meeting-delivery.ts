import { z } from 'zod';
import type { ChairReceiptNote } from '../../core/src/meeting-reading-visual.js';
import type { EvidenceReference } from './meeting-review.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const items = (max: number, length = 750) => z.array(text(length)).max(max);
const ids = items(40, 140);

// Some clients return definite design requirements as assertions rather than questions.
// Carry their exact acceptance text forward; this does not verify, close, or waive the item.
const independentFinding = z.object({
  title: text(100), question: z.string().trim().max(1000).nullish(), impact: z.enum(['blocking', 'material', 'minor']),
  kind: z.enum(['design', 'fact', 'human']), criterion: text(1000), evidenceIds: ids,
}).transform((item, ctx): {title:string;question:string;impact:typeof item.impact;kind:typeof item.kind;criterion:string;evidenceIds:string[];questionSource?:'criterion'} => {
  if (item.question) return { ...item, question: item.question };
  if (item.kind === 'design') return { ...item, question: item.criterion, questionSource: 'criterion' as const };
  ctx.addIssue({ code: 'custom', path: ['question'], message: '事实或人工裁决项必须写明具体待确认的问题。' });
  return z.NEVER;
});
export const independentReview = z.object({
  approach: text(3500), findings: z.array(independentFinding).max(8),
});

type Review = z.infer<typeof independentReview>;
export type Finding = Omit<Review['findings'][number], 'questionSource'> & { questionSource?: 'criterion'; id: string; author: string };
export const triageResponse = z.object({
  groups: z.array(z.object({ sourceIds: ids.min(1), title: text(100), question: text(1000),
    checker: text(60).nullish(), recommendation: text(1000).nullish() })).max(48),
});

export interface DecisionIssue {
  id: string;
  title: string;
  question: string;
  kind: Finding['kind'];
  impact: Finding['impact'];
  sources: Finding[];
  checker?: string;
  recommendation?: string;
  input?: string;
}

export const investigationResponse = z.object({
  findings: z.array(z.object({ issueId: text(64), analysis: text(2000), revision: text(1400), evidenceIds: ids })).max(8),
});
export const verificationResponse = z.object({
  checks: z.array(z.object({
    issueId: text(64), verdict: z.enum(['addressed', 'open']), taskIds: ids,
    explanation: text(1400),
  })).max(8),
});

const checkSchema = z.object({ procedure: text(1100), expected: text(1100) });
const taskIssueIds = z.union([ids, text(140)]).nullish()
  .transform((value) => typeof value === 'string' ? [value] : value ?? []);
const taskSchema = z.object({
  id: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
  title: text(130), stage: text(100), owner: text(100),
  objective: text(1600), steps: items(12, 1300).min(1),
  dependsOn: ids, artifacts: items(10, 500).min(1),
  acceptance: z.array(checkSchema).min(1).max(8),
  issueIds: taskIssueIds, state: z.enum(['ready', 'conditional']).default('ready'),
});
export const deliveryPlan = z.object({
  summary: text(5500),
  scope: items(20, 1200).min(1), exclusions: items(15, 1200),
  userFlows: items(20, 1700).min(1), architecture: items(20, 1900).min(1),
  rollout: items(15, 1200).min(1), tasks: z.array(taskSchema).min(1).max(36),
}).superRefine(({ summary, scope, architecture, userFlows, tasks }, context) => {
  const prose = [summary, ...scope, ...architecture, ...userFlows, ...tasks.flatMap((task) => [
    task.objective, ...task.steps, ...task.acceptance.flatMap(({ procedure, expected }) => [procedure, expected]),
  ])];
  if (prose.some((line) => /(?:沿用|参照|详见|参考|参见|以)\s*(?:原方案|上(?:一|个|一个)?版|[Vv](?:ersion\s*)?\d+(?![.\d]))/.test(line))) {
    context.addIssue({ code: 'custom', path: ['plan'], message: '请在计划书中展开旧版本所指的实际内容。' });
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  if (byId.size !== tasks.length) context.addIssue({ code: 'custom', path: ['tasks'], message: '任务编号必须唯一。' });
  const walking = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string): boolean {
    if (walking.has(id)) return false;
    if (visited.has(id)) return true;
    walking.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dependency) || !visit(dependency)) return false;
    }
    walking.delete(id);
    visited.add(id);
    return true;
  }
  if (!tasks.every(({ id }) => visit(id))) context.addIssue({ code: 'custom', path: ['tasks', 'dependsOn'], message: '请核对不存在的任务依赖或循环。' });
});

export type DeliveryPlan = z.infer<typeof deliveryPlan>;
export type Investigation = z.infer<typeof investigationResponse>['findings'][number] & { by: string };
export type IssueVerification = z.infer<typeof verificationResponse>['checks'][number] & { by: string };
export type Phase = 'independent' | 'issues' | 'revision' | 'verification' | 'delivered';

export interface FocusedReview {
  revision: number;
  number: number;
  phase: Phase;
  humanNoteId?: string;
  evidence: EvidenceReference[];
  reviewers: string[];
  reviews: Array<{ author: string; approach?: string; findings: Finding[]; note?: ChairReceiptNote }>;
  issues?: DecisionIssue[];
  investigationTarget?: string[];
  investigated: string[];
  investigations: Investigation[];
  verified: string[];
  checks: IssueVerification[];
  plan?: DeliveryPlan;
  warnings: string[];
  outcome?: 'converged' | 'unresolved';
  openIssueIds?: string[];
}

/** Presentation-only receipts never change the downloadable executable handoff. */
export function technicalReview(review: FocusedReview): FocusedReview {
  if (!Array.isArray(review.reviews) || !review.reviews.some((r) => r?.note)) return review;
  return { ...review, reviews:review.reviews.map((r) => {
    if (!r?.note) return r;
    const {note: _note,...raw} = r;
    return raw;
  }) };
}

type DraftGroup = z.infer<typeof triageResponse>['groups'][number];

export function groupIssues(findings: Finding[], draft: DraftGroup[], known: ReadonlyMap<string, string>): DecisionIssue[] {
  const rank = { minor: 0, material: 1, blocking: 2 };
  const kindRank = { design: 0, fact: 1, human: 2 };
  const byId = new Map(findings.map((item) => [item.id, item]));
  const occupied = new Set<string>();
  const groups = [...draft];
  const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
  const remainder = new Map<string, string[]>();
  for (const finding of findings) {
    const key = normalized(finding.title) + '|' + normalized(finding.question);
    const list = remainder.get(key) ?? [];
    list.push(finding.id);
    remainder.set(key, list);
  }
  for (const sourceIds of remainder.values()) {
    const first = byId.get(sourceIds[0]!)!;
    groups.push({ sourceIds, title: first.title, question: first.question });
  }
  return groups.flatMap((group) => {
    const sources = [...new Set(group.sourceIds)].flatMap((id) => {
      const found = byId.get(id);
      if (!found || occupied.has(id)) return [];
      occupied.add(id);
      return [found];
    });
    if (!sources.length) return [];
    const impact = sources.reduce((top, source) => rank[source.impact] > rank[top] ? source.impact : top, sources[0]!.impact);
    const kind = sources.reduce((top, source) => kindRank[source.kind] > kindRank[top] ? source.kind : top, sources[0]!.kind);
    const human = sources.filter((source) => source.kind === 'human');
    const input = human.length && human.every(({ id }) => known.has(id))
      ? [...new Set(human.map(({ id }) => known.get(id)!))].join('\n\n') : undefined;
    return [{ id: 'I-' + sources.map(({ id }) => id).sort()[0], title: group.title, question: group.question,
      kind, impact, sources, checker: group.checker ?? undefined, recommendation: group.recommendation ?? undefined, input }];
  }).sort((a, b) => rank[b.impact] - rank[a.impact] || a.id.localeCompare(b.id));
}

export function decisionFor(review: FocusedReview) {
  const tasks = review.plan?.tasks ?? [];
  const open = (review.issues ?? []).filter((issue) => {
    if (issue.kind === 'human' && !issue.input || issue.kind === 'fact') return true;
    const check = review.checks.find((item) => item.issueId === issue.id && item.verdict === 'addressed');
    return !check?.taskIds.length || !check.taskIds.every((id) =>
      tasks.some((task) => task.id === id && task.issueIds.includes(issue.id) && task.state === 'ready'));
  });
  const ready = Boolean(review.plan && !review.warnings.length && review.reviewers.length > 0 &&
    review.reviews.length === review.reviewers.length && review.reviews.every((item) => item.approach) &&
    !open.some((issue) => issue.impact !== 'minor') && !tasks.some(({ state }) => state === 'conditional'));
  return { outcome: ready ? 'converged' as const : 'unresolved' as const, openIssueIds: open.map(({ id }) => id) };
}

const list = (values: string[]) => values.length ? values.map((value) => '- ' + value).join('\n') : '当前材料未列出该项。';
const grade = { blocking: '阻断', material: '重要', minor: '一般' };

export function deliveryMarkdown(title: string, agenda: string, review: FocusedReview): string {
  const plan = review.plan;
  const titles = new Map(plan?.tasks.map(({ id, title: label }) => [id, label]) ?? []);
  const usedEvidence = new Map(review.evidence.map((item) => [item.id, item.label]));
  const issues = review.issues ?? [];
  const unresolved = new Set(review.openIssueIds);
  const gates = new Set(issues.filter((issue) => issue.impact !== 'minor' && unresolved.has(issue.id)).map(({ id }) => id));
  const checks = new Map(review.checks.map((item) => [item.issueId, item]));
  const sourceLabel = (source: Finding) => source.evidenceIds.map((id) => usedEvidence.get(id)).filter(Boolean).join('、');
  return [
    '# ' + title.replace(/[\r\n]+/g, ' ') + ' · 开发计划书',
    '', '> 交付判定 · ' + (review.outcome === 'converged' ? '方案已具备交接条件，开发验收待执行。'
      : '有条件交付。请先阅读待确认事项和各任务的开始条件。'),
    '', '## 1. 目标与已知约束', '', agenda, '', plan?.summary ?? '已汇集本次能够取得的独立意见。主持环节暂未形成可交接的开发任务包。',
    '', '## 2. 产品范围与用户流程', '',
    ...(plan ? ['### 首期范围', '', list(plan.scope), '', '### 范围边界', '', list(plan.exclusions),
      '', '### 用户流程', '', list(plan.userFlows)] : ['待根据现有议题、独立意见及待确认问题补齐。']),
    '', '## 3. 实现结构与发布方式', '',
    ...(plan ? [list(plan.architecture), '', '### 发布与回退', '', list(plan.rollout)] : ['待审核设计及发布范围。']),
    '', '## 4. 开发任务与依赖', '',
    ...(plan?.tasks.flatMap((task) => [
      '### ' + task.id + ' · ' + task.title, '',
      '- 阶段与负责人：' + task.stage + ' · ' + task.owner,
      '- 上游：' + (task.dependsOn.map((id) => id + ' ' + titles.get(id)).join('、') || '可独立开始'),
      '- 开始条件：' + (task.state === 'conditional' || task.issueIds.some((id) => gates.has(id))
        ? '先确认本任务关联的关键争议。'
        : '上游完成后可执行。' + (task.issueIds.some((id) => unresolved.has(id)) ? ' 一般事项随验收核对。' : '')),
      '', task.objective, '', '**实现步骤**', '', list(task.steps), '', '**计划产物**', '', list(task.artifacts), '',
      '**验收步骤与预期结果**', '',
      ...task.acceptance.map((check, index) => (index + 1) + '. 操作：' + check.procedure + ' 预期：' + check.expected),
      '',
    ]) ?? ['依据尚不足以生成可执行任务包。当前可先处理下列待确认事项。', '']),
    '## 5. 关键争议、修订与验证', '',
    ...(!issues.length ? ['本次独立评审未提出结构化争议。', ''] : issues.flatMap((issue) => {
      const check = checks.get(issue.id);
      const investigation = review.investigations.find(({ issueId }) => issueId === issue.id);
      return [
        '### ' + issue.id + ' · ' + issue.title + '（' + grade[issue.impact] + '）', '',
        (issue.sources.some((s) => s.questionSource === 'criterion' && s.question === issue.question) ? '- 核对条件：' : '- 问题：') + issue.question,
        '- 判定：' + (unresolved.has(issue.id) ? '待确认或验证' : '在方案中已核对'),
        ...issue.sources.map((source) => '- ' + source.author + '：' + source.question + '。验收口径：' + source.criterion +
          (sourceLabel(source) ? '。依据：' + sourceLabel(source) : '')),
        ...(issue.input ? ['- 人工裁决：' + issue.input] : []),
        ...(issue.recommendation && unresolved.has(issue.id) ? ['- 推荐：' + issue.recommendation] : []),
        ...(investigation ? ['- ' + investigation.by + ' 核对：' + investigation.analysis, '- 建议修订：' + investigation.revision] : []),
        ...(check ? ['- ' + check.by + ' 差异复验：' + check.explanation,
          ...(check.taskIds.length ? ['- 相关任务：' + check.taskIds.map((id) => id + (titles.has(id) ? ' ' + titles.get(id) : '')).join('、')] : [])]
          : ['- 复验条件：' + issue.sources.map(({ criterion }) => criterion).join('；')]),
        '',
      ];
    })),
    '## 6. 独立评审记录与输入依据', '',
    ...review.reviews.flatMap((item) => ['### ' + item.author, '', item.approach ?? '此角色未返回有效评审。', '']),
    ...review.evidence.filter(({ kind }) => kind === 'human').flatMap((item) => ['### ' + item.label, '', item.excerpt, '']),
    ...(review.warnings.length ? ['### 交付限制', '', list(review.warnings), ''] : []),
  ].join('\n').trim() + '\n';
}
