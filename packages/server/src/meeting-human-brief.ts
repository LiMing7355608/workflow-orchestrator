import { publishedMeetingReport } from '../../core/src/meeting-report-bytes.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ChairReceiptNote, MeetingReadingVisual } from '../../core/src/meeting-reading-visual.js';
import { flowHint, exampleHints, validSample, selectedSteps, supportedCopy, readingVisual, readingTable, statusNames } from './meeting-reading-visual.js';
import type { DeliveryPlan, FocusedReview } from './meeting-delivery.js';

// The chair writes this alongside the technical plan in its existing revision turn.
// It is editorial copy only: nothing here is an approval, a task or a run input.
const sentence = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]+$/);
const lines = (max: number, length = 160) => z.array(sentence(length)).max(max);
export const chairDraftSchema = z.object({
  goal: sentence(220),
  scope: lines(5).min(1),
  excluded: lines(3).default([]),
  journey: lines(5).min(1),
  experience: lines(3).default([]),
  milestones: z.array(z.object({ label: sentence(48), outcome: sentence(150),
    taskIds: z.array(sentence(40)).min(1).max(36) })).min(1).max(5),
  delivery: lines(5).min(1),
  flow: flowHint.optional().catch(undefined),
  examples: exampleHints.optional().catch(undefined),
});
export type ChairDraft = z.infer<typeof chairDraftSchema>;
export type ReadingOrigin = 'meeting' | 'replay' | 'legacy';
export interface ReadingCheckpoint { round: number; revision: number; origin: ReadingOrigin }
export interface HumanBrief {
  version: 1; meetingId: string; revision: number; round: number; mode: 'chair' | 'derived';
  reportSha256: string; markdown: string;
  visual?: MeetingReadingVisual;
  fileState?: 'sealed' | 'embedded';
  receipts: { to: 'chair'; members: Array<{ role: string; independent: 'returned' | 'missing'; investigations: string[]; verifications: string[]; note?: ChairReceiptNote }> };
}
export function reportDigest(report: string): string {
  // Hash exactly the downloaded solution.md bytes; the stored room field omits its last LF.
  return createHash('sha256').update(publishedMeetingReport(report)).digest('hex');
}
const plain = (s: string) => s.replace(/\s+/gu, ' ').trim()
  .replace(/[\\`*_\[\]<>]/gu, '\\$&').replace(/^([#>+\-])/u, '\\$1');
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
// Prefer complete sentences in the old technical record. Only show a visible excerpt when
// the source is one long sentence; never silently promote a fragment to a full commitment.
function shortQuote(input: string): string {
  const text = input.replace(/\s+/gu, ' ').trim();
  if (text.length <= 200) return text;
  const window = [...text].slice(0, 192).join('');
  const end = [...window.matchAll(/[。！？；.!?](?=\s|[^\x00-\x7F]|$)/gu)].at(-1);
  if (end && end.index !== undefined && end.index > 10) return window.slice(0, end.index + 1) + '（节选）';
  const clause = [...window.matchAll(/[，,、]/gu)].at(-1);
  const length = clause?.index && clause.index > 32 ? clause.index : window.length;
  return window.slice(0, length) + '…（节选）';
}
function excerpts(values: string[], cap: number): string[] {
  const items = unique(values);
  return [...items.slice(0, cap).map((s) => '- ' + plain(s)),
    ...(items.length > cap ? ['- 其余 ' + (items.length - cap) + ' 项详见原规格。'] : [])];
}
export function validChairDraft(input: unknown, plan: DeliveryPlan): ChairDraft | undefined {
  const parsed = chairDraftSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const ids = new Set(plan.tasks.map(({ id }) => id));
  const draft = parsed.data;
  if (!draft.milestones.every((m) => m.taskIds.every((id) => ids.has(id))) || !supportedCopy(draft,plan)) return undefined;
  if (draft.flow && !selectedSteps(plan,draft.flow)) delete draft.flow;
  if (draft.examples) draft.examples = draft.examples.filter((sample) => validSample(plan,sample));
  return draft;
}

export function makeHumanBrief(id: string, title: string, review: FocusedReview, report: string, candidate?: ChairDraft,
  origin: ReadingOrigin = 'meeting'): HumanBrief | undefined {
  const plan = review.plan;
  if (!plan || review.phase !== 'delivered' || !review.outcome || !report.trim() ||
      !Number.isSafeInteger(review.number) || !Number.isSafeInteger(review.revision)) return undefined;
  const copy = candidate && validChairDraft(candidate, plan);
  const openIds = new Set(review.openIssueIds ?? []);
  const issues = review.issues ?? [];
  const late = review.warnings.length > 0;
  const open = issues.filter((issue) => openIds.has(issue.id) && issue.impact !== 'minor');
  const visual = readingVisual(review,copy);

  const parts: string[] = ['# ' + plain(title) + ' · 项目计划书'];
  const section = (name: string, content: string[]) => { if (content.length) parts.push(name, content.join('\n')); };
  if (origin === 'replay') parts.push('> 示例回放：本轮包含演示材料，可能与其他意见混合，不能作为真实模型交付或项目验收。');
  if (origin === 'legacy') parts.push(copy
    ? '> 本轮沿用了旧版会议材料；其生成方式未记录，不作为实际验证的证据。'
    : '> 历史规格的只读摘要。旧版未记录主持人阅读稿或生成方式；原件未改动。');
  const unsettled = visual.decisions.some((d) => d.status === 'pending' || d.status === 'verify');
  parts.push(review.outcome === 'converged'
    ? (unsettled ? '> 会议记录标为可交接，但仍有待核实事项。请先看下方范围和条件；这不是成品验收。'
      : '> 方案可以交接。这是计划，不代表项目已经完成或通过验收。')
    : '> 部分条件尚未满足。这份计划可供讨论，未决部分不能当作已经批准。');
  section('## 要解决什么问题', [plain(visual.overview)]);
  // One table shows scope and decisions; individual conditions and any additional issues remain below.
  section('## 范围与决定', readingTable(['事项','内容','当前说法'],visual.decisions.filter(row => row.status !== 'verify' && row.status !== 'pending').map((row) =>
    [row.topic,row.detail,statusNames[row.status]])));
  if (visual.moreDecisions) parts.push('另有 ' + visual.moreDecisions + ' 条事项，请在原规格的范围和关键争议章节查看。');
  section('## 使用时是什么样', visual.flow.kind === 'sequence'
    ? ['使用流程：' + visual.flow.items.map((step) => plain(step.title)).join(' → ')]
    : ['以下是使用场景，不代表必须依次操作。', ...visual.flow.items.map((item) => '- ' + plain(item.title))]);
  section('### 界面与体验', excerpts(copy?.experience ?? [], 3));

  section('## 分几步交付', readingTable(['阶段','计划看到的结果'],visual.milestones.map((m) =>
    [m.label,m.outcome + (m.conditional ? '（有前置条件）' : '')])));
  section('## 成品会怎么用', visual.examples.length ? ['以下取自计划中的验收步骤，只是使用示例，不是实机截图或已完成的成果。','',
    ...readingTable(['计划成品','你可以怎么试','预期看到什么'],visual.examples.map((e) =>
      [e.title + (e.conditional ? '（有前置条件）' : ''),e.action,e.result]))] :
    ['本轮没有足够材料展示使用样例，暂不补写。']);
  section('### 你会拿到什么', excerpts(visual.deliverables ?? [], 5));

  if (visual.terms?.length) section('## 文中用到的词', readingTable(['写法','通俗解释'],visual.terms.map((t) => [t.abbr,t.meaning])));

  const answered = issues.filter((issue) => issue.kind === 'human' && issue.input);
  section('## 你已确认的选择', excerpts(answered.map((issue) => issue.title + '：' + issue.input), 4));
  const undecided = open.filter((issue) => issue.kind === 'human' && !issue.input);
  section('## 需要你决定', excerpts(undecided.map((issue) => shortQuote(issue.question)), 5));
  const verify = open.filter((issue) => !undecided.includes(issue));
  section('## 执行前提', excerpts(verify.map((issue) => {
    const returned = review.checks.find((check) => check.issueId === issue.id && check.verdict === 'open');
    return shortQuote(issue.question) + (returned ? ' 前置条件：' + shortQuote(returned.explanation) : '');
  }), 4));
  if (late) section('## 交付限制', excerpts(review.warnings, 3));
  if (review.outcome === 'unresolved' && !open.length && !late)
    parts.push('本轮尚不具备完整交接条件。具体前置条件保留在原规格中。');

  // These are references to actual submissions, including verification AFTER the chair's writing turn.
  // A skipped/failed reviewer remains 'missing' rather than being counted as consent.
  const receipts: HumanBrief['receipts'] = { to: 'chair', members: review.reviewers.map((role) => {
    const submission = review.reviews.find((r) => r.author === role && r.approach);
    return { role, independent: submission ? 'returned' : 'missing', ...(submission?.note ? {note:submission.note} : {}),
      investigations: unique(review.investigations.filter((r) => r.by === role).map((r) => r.issueId)),
      verifications: unique(review.checks.filter((r) => r.by === role).map((r) => r.issueId)) };
  }) };
  const returned = receipts.members.filter((member) => member.independent === 'returned').length;
  const checked = new Set(review.checks.filter(c=>c.by!=='主持人').map((r) => r.issueId)).size;
  section('## 这份计划依据什么', [
    copy ? '主持人根据成员有效意见和争议核查撰写正文；交付时另按实际复验回执标注条件。'
      : '这是从主持人已交付的执行规格提取的阅读摘要，不是新的主持人发言。',
    '第 ' + review.number + ' 轮 · 依据 ' + returned + '/' + review.reviewers.length + ' 份有效独立意见' +
      (checked ? '，' + checked + ' 项争议有可追溯的复验回执。' : '；暂无差异复验回执。') + ' 记录可能包含经核对后沿用的前轮材料。',
    '完整任务、原始意见与验收依据保留在原规格中。',
  ]);
  return { version: 1, meetingId: id, revision: review.revision, round: review.number,
    mode: copy ? 'chair' : 'derived', visual, receipts, reportSha256: reportDigest(report), markdown: parts.join('\n\n') + '\n' };
}
