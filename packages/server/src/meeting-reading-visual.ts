import { z } from 'zod';
import type { ChairReceiptNote, MeetingReadingVisual } from '../../core/src/meeting-reading-visual.js';
import type { DeliveryPlan, FocusedReview } from './meeting-delivery.js';
import type { ChairDraft } from './meeting-human-brief.js';

const oneLine = (max: number) => z.string().trim().min(1).max(max)
  .refine((s) => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>]/u.test(s));
const noteSchema = z.object({ suggestion: oneLine(100), reason: oneLine(120).optional(), question: oneLine(120).optional() });
// All references are one-based, which is less error-prone for the writing model. Bad hints never reject a technical plan.
export const flowHint = z.object({ source: z.number().int().min(1).max(20), steps: z.array(oneLine(60)).min(2).max(5) });
export const exampleHints = z.array(z.object({ taskId: oneLine(40), artifact: z.number().int().min(1).max(10),
  check: z.number().int().min(1).max(8) })).max(3);

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
  .replace(/\s+/gu, ' ').replace(/</gu, '‹').replace(/>/gu, '›').trim();
const key = (s: string) => clean(s).normalize('NFKC').replace(/[\s\p{P}\p{Z}]/gu, '').toLowerCase();
const compact = (s: string, cap = 160) => {
  const chars = Array.from(clean(s));
  return chars.length > cap ? chars.slice(0, cap - 5).join('') + '…（节选）' : chars.join('');
};
const distinct = (s: string[]) => [...new Set(s.map((v) => clean(v)).filter(Boolean))];
const line = (s: string) => clean(s).replace(/^\s*(?:[-*]+\s+|\d+[.)、]\s*)/u,'').replace(/[。！？.!?]+$/u,'').trim();

// The short card must quote a complete sentence in the actual return, never a substring with its "not" removed.
export function receiptNote(raw: unknown, approach: string, questions: string[]): ChairReceiptNote | undefined {
  const parsed = noteSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const quoted = new Set([approach, ...approach.split(/[\n。！？；]+/u)].map(line));
  const discussed = new Set([...quoted, ...questions.map(line)]);
  const { suggestion, reason, question } = parsed.data;
  if (!quoted.has(line(suggestion)) || /[?？]$/u.test(suggestion)) return undefined;
  return { suggestion, ...(reason && quoted.has(line(reason)) ? {reason} : {}),
    ...(question && discussed.has(line(question)) && /[?？]$/u.test(question) ? {question} : {}) };
}

function sequence(source: string | undefined): string[] | undefined {
  if (!source) return undefined;
  const s = source.trim();
  const arrows = /(?:→|⇒|⟶|->)/u;
  // Older human plans also spell out order in prose. Accept only explicit, ordered transitions
  // within ONE scenario, never comma slicing or joining an array of unrelated workflows.
  const steps = arrows.test(s) ? s.split(arrows).map((v) => v.trim()) :
    /^(?:先|首先|第一步)/u.test(s) ? s.split(/[，,；;。]\s*(?=随后|然后|接着|最后|再(?!次))/u).map((v) => v.trim()) : [];

  // Never turn choice/parallel/conditional branches or alternative scenarios into a mandatory linear flow.
  if (steps.length < 2 || steps.length > 5 || steps.some((s) => !s || Array.from(s).length > 60 ||
    /(?:如果|若|否则|或|任选|二选一|可选|并行|同时|分支|分别|也可以|失败时|失败后|\b(?:if|else|either|or|parallel|optional|alternatively)\b|[|→↔<>\n])/u.test(s))) return undefined;
  return steps;
}
export function selectedSteps(plan: DeliveryPlan, hint?: z.infer<typeof flowHint>): string[] | undefined {
  if (hint) {
    const actual = sequence(plan.userFlows[hint.source - 1]);
    // Require the entire sentence sequence, including negation and qualifications, in source order.
    if (actual?.length === hint.steps.length && actual.every((s,i) => s === hint.steps[i])) return actual;
    return undefined;
  }
  return plan.userFlows.length === 1 ? sequence(plan.userFlows[0]) : undefined;
}
export function validSample(plan: DeliveryPlan, h: z.infer<typeof exampleHints>[number]) {
  const task = plan.tasks.find((t) => t.id === h.taskId);
  const artifact = task?.artifacts[h.artifact - 1], check = task?.acceptance[h.check - 1];
  if (!task || !artifact || !check) return false;
  const operation = clean(check.procedure + ' ' + check.expected).toLowerCase();
  const mentions = task.artifacts.filter((v) => operation.includes(clean(v).toLowerCase()));
  // A host-provided index cannot override a clause that is explicitly about a different artifact.
  return mentions.length === 0 || mentions.includes(artifact);
}

export function conditionalTasks(review: FocusedReview): Set<string> {
  const plan = review.plan!;
  const open = new Set(review.openIssueIds ?? []);
  const gates = new Set((review.issues ?? []).filter((i) => i.impact !== 'minor' && (open.has(i.id) ||
    i.kind === 'human' && !i.input || i.kind === 'fact' || review.checks.some((c) => c.issueId === i.id && c.verdict === 'open'))).map((i) => i.id));
  const pending = new Set(plan.tasks.filter((t) => t.state === 'conditional' || t.issueIds.some((id) => gates.has(id))).map((t) => t.id));
  for (let n = pending.size; ; n = pending.size) {
    for (const t of plan.tasks) if (t.dependsOn.some((id) => pending.has(id))) pending.add(t.id);
    if (pending.size === n) return pending;
  }
}
// A reading aid must not invent a budget, schedule, objective percentage, or test measurement.
const quantities = (s: string) => s.normalize('NFKC').match(/(?:[¥$￥]\s*)?\d+(?:[.,]\d+)?\s*(?:%|元|万元|天|周|个月|小时|分钟|秒|毫秒|人日|人时|GB|MB|FPS|ms)(?![a-z])/giu) ?? [];
export function supportedCopy(copy: ChairDraft, plan: DeliveryPlan): boolean {
  const source = quantities(JSON.stringify(plan)).map((q) => q.replace(/\s+/gu, '').toLowerCase());
  const narrative = [copy.goal, ...copy.scope, ...copy.excluded, ...copy.journey, ...copy.experience,
    ...copy.milestones.flatMap((m) => [m.label,m.outcome]), ...copy.delivery];
  const omitted = new Set(plan.exclusions.map(key));
  const positive = [copy.goal, ...copy.scope, ...copy.journey, ...copy.experience, ...copy.delivery,
    ...copy.milestones.flatMap((m) => [m.label,m.outcome])];
  return !positive.some((s) => omitted.has(key(s))) &&
    narrative.flatMap(quantities).every((q) => source.includes(q.replace(/\s+/gu,'').toLowerCase()));
}

// Raw filenames and machine paths are not examples a customer should have to decode.
// Prefer another named artifact rather than inventing a friendly title for an unknown file.
function readableArtifact(value: string): boolean {
  const text = value.trim();
  return !!text && !/(?:[\\/]|\x60|<[^>]+>|^\.[\w-]+|^[\w.-]+\.[a-z0-9]{1,8}$|\.(?:json|tsx?|jsx?|ya?ml|toml|log|lock|html?|txt)$)/iu.test(text);
}

const meanings: Array<[string,string]> = [
  ['RTO','服务出故障后，希望在多长时间内恢复。'],['RPO','出故障时，允许最多丢失多长时间内新增的数据。'],
  ['CDN','把文件放在多个位置，让用户能从较近的地方下载。'],['OCSP','一种向签发方查询数字证书是否已被撤销的方法。'],
  ['HA','高可用：即使一部分设备或服务出故障，也尽量让其他部分继续工作。'],
  ['API','软件之间请求或交换数据的接口。'],['CLI','通过输入命令来操作程序的方式。'],
  ['UI','用户看得见、点得到的操作界面。'],['CSV','常用来交换表格数据的纯文本格式。'],
  ['JSON','按固定格式记录名称、数值或列表等信息的一种文本格式。'],
  ['CPU','电脑中执行通用计算指令的处理器。'],['GPU','适合同时处理许多相似计算的图形处理器。'],
];
function glossary(v: MeetingReadingVisual) {
  const visible = [v.overview,...v.flow.items.map((s) => s.title),...v.decisions.flatMap((d) => [d.topic,d.detail]),
    ...v.milestones.flatMap((m) => [m.label,m.outcome]),...v.examples.flatMap((e) => [e.title,e.action,e.result]),...(v.deliverables ?? [])].join(' ');
  const context:Record<string,RegExp> = {
    RTO:/故障|灾备|容灾|恢复|停机|服务中断|recovery|outage/iu,
    RPO:/故障|备份|灾备|容灾|恢复|丢失数据|recovery|backup/iu,
    HA:/高可用|主备|冗余|故障|单节点|多节点|集群|可用性|服务器|failover|redundancy/iu,
    API:/接口|程序|服务|应用|软件|系统|调用|请求|集成|endpoint|application/iu,
    CLI:/命令|终端|程序|软件|客户端|控制台|command|terminal/iu,
    UI:/界面|页面|按钮|交互|软件|应用|用户|interface|screen/iu,
  };
  return meanings.filter(([abbr]) => {
    const re = new RegExp('(?:^|[^A-Za-z0-9_])' + abbr + '(?=$|[^A-Za-z0-9_])','gu');
    for (const hit of visible.matchAll(re)) {
      const at=hit.index ?? 0;
      if (!context[abbr] || context[abbr]!.test(visible.slice(Math.max(0,at-48),at+abbr.length+48))) return true;
    }
    return false; // An ambiguous abbreviation is not a reason to guess the customer's industry.
  }).slice(0,6).map(([abbr,meaning]) => ({abbr,meaning}));
}

function promisedArtifacts(plan: DeliveryPlan, copy: ChairDraft | undefined, excluded: Set<string>) {
  const candidates = distinct(plan.tasks.flatMap((t) => t.artifacts).filter((s) => readableArtifact(s) && !excluded.has(key(s))));
  const scope = distinct(plan.scope.filter((s) => !excluded.has(key(s)) && readableArtifact(s)));
  // A chair can select the artifacts, not attach new properties to them. For example, "云同步的查书页面"
  // only establishes that the chair means the real "查书页面"; do not promise cloud sync from that wording.
  const selected = (copy?.delivery ?? []).flatMap((s) => {
    const k = key(s);
    if (excluded.has(k)) return [];
    const exact = candidates.find((c) => key(c) === k);
    if (exact) return [exact];
    const matching = candidates.filter((c) => key(c).length >= 3 && k.includes(key(c)));
    if (matching.length) return matching;
    const scoped = scope.find((c) => key(c) === k);
    return scoped ? [scoped] : [];
  });
  return distinct([...selected,...candidates]).slice(0,5).map((s) => compact(s));
}

export function readingVisual(review: FocusedReview, copy?: ChairDraft): MeetingReadingVisual {
  const plan = review.plan!;
  const inherited = conditionalTasks(review);
  const open = new Set(review.openIssueIds ?? []);
  const included = new Set(plan.scope.map(key));
  const excluded = new Set(plan.exclusions.map(key));
  const rows: MeetingReadingVisual['decisions'] = [];
  for (const i of review.issues ?? []) {
    if (review.outcome === 'converged' && i.impact === 'minor' && open.has(i.id)) continue;
    const lastOpen = review.checks.find((c) => c.issueId === i.id && c.verdict === 'open');
    const unresolved = open.has(i.id) || !!lastOpen || i.kind === 'fact';
    const chosen = i.kind === 'human' && !!i.input?.trim();
    if (i.kind === 'human' && !chosen) rows.push({ topic: compact(i.title,70), detail: compact(i.question), status:'pending' });
    else if (unresolved) rows.push({ topic: compact(i.title,70), detail: compact((chosen ? '你选择：' + i.input + '。' : '') +
      (lastOpen ? '仍需核实：' + lastOpen.explanation : i.question)), status:'verify' });
    else if (chosen) rows.push({ topic:compact(i.title,70), detail:compact(i.input!), status:'confirmed' });
    else if (i.kind === 'design') {
      const accepted = review.checks.find((c) => c.issueId === i.id && c.verdict === 'addressed' && c.taskIds.length &&
        c.taskIds.every((id) => plan.tasks.some((t) => t.id === id && t.issueIds.includes(i.id) && t.state === 'ready')));
      if (accepted) rows.push({topic:compact(i.title,70), detail:compact(accepted.explanation), status:'planned'});
    }
  }
  // Keep the scope visible even when the audit trail is long.
  const priority = {pending:3,verify:3,confirmed:1,planned:2,excluded:2};
  const decisions = rows.sort((a,b) => priority[a.status] - priority[b.status]).slice(0,22);
  const scope = distinct(plan.scope), exclusions = distinct(plan.exclusions).filter((v) => !included.has(key(v)));
  const moreDecisions = Math.max(0,rows.length - 22) + Math.max(0,scope.length - 5) + Math.max(0,exclusions.length - 3);
  const scopeRow = (value:string,status:'planned'|'excluded') => {
    const pair=/^([^：:]{2,26})[：:]\s*(\S[\s\S]*)$/u.exec(value);
    return { topic:pair ? compact(pair[1]!,40) : status === 'planned' ? '这次会做' : '这次不做',
      detail:compact(pair?.[2] ?? value),status };
  };
  for (const value of scope.slice(0,5)) decisions.push(excluded.has(key(value))
    ? { topic:'范围有冲突', detail:compact(value), status:'verify' }
    : scopeRow(value,'planned'));
  for (const value of exclusions.slice(0,3))
    decisions.push(scopeRow(value,'excluded'));

  const steps = selectedSteps(plan, copy?.flow);
  const flow: MeetingReadingVisual['flow'] = steps
    ? { kind:'sequence', items:steps.map((title) => ({ title:clean(title) })) }
    : { kind:'scenarios', items:distinct(plan.userFlows).slice(0,5).map((title) => ({ title:compact(title) })) };
  const milestones = copy ? copy.milestones.map((m) => ({ label:compact(m.label,70), outcome:compact(m.outcome),
    conditional:m.taskIds.some((id) => inherited.has(id)) })) : distinct(plan.tasks.map((t) => t.stage)).slice(0,5).map((label) => {
      const group = plan.tasks.filter((t) => clean(t.stage) === label);
      return { label:compact(label,70), outcome:compact(group[0]!.objective), conditional:group.some((t) => inherited.has(t.id)) };
    });
  const hints = copy?.examples?.length ? copy.examples : plan.tasks.flatMap((t) => {
    const named = t.artifacts.map((value,i) => ({value,i})).filter(({value}) => readableArtifact(value));
    return named.flatMap(({value,i}) => {
      // Index zero is not necessarily the matching check for every file. Use an unambiguous single
      // pair or an explicit mention in the acceptance clause; otherwise omit the example.
      const check = t.artifacts.length === 1 && t.acceptance.length === 1 ? 0 :
        t.acceptance.findIndex((c) => (c.procedure + ' ' + c.expected).includes(value));
      return check < 0 ? [] : [{taskId:t.id, artifact:i + 1, check:check + 1}];
    });
  });
  const examples: MeetingReadingVisual['examples'] = [];
  for (const h of hints) {
    if (!validSample(plan,h)) continue;
    const t = plan.tasks.find((task) => task.id === h.taskId)!;
    const artifact = t.artifacts[h.artifact - 1]!;
    const test = t.acceptance[h.check - 1]!;
    // A file path, terminal command, source code or raw protocol is not an end-user example.
    if (excluded.has(key(artifact)) || !readableArtifact(artifact) ||
        [artifact,test.procedure,test.expected].some((s) => /(?:^[{[]|\x60{3}|<[a-z][^>]*>|\b(?:pnpm|npm|curl|pytest|vitest|tsc)\s|[A-Za-z]:\\|^[/\\]|\.\.?[/\\])/iu.test(s))) continue;
    const item = { title:compact(artifact,75), action:compact(test.procedure,135), result:compact(test.expected,135),
      ...(inherited.has(t.id) ? {conditional:true}: {}) };
    if (!examples.some((v) => v.title === item.title && v.action === item.action && v.result === item.result)) examples.push(item);
    if (examples.length >= 3) break;
  }
  const visual:MeetingReadingVisual = { version:1, origin:copy ? 'chair':'spec', overview:compact(copy?.goal ?? plan.summary,220),
    decisions, ...(moreDecisions ? {moreDecisions} : {}), flow, milestones, examples, deliverables:promisedArtifacts(plan,copy,excluded) };
  const terms = glossary(visual);
  if (terms.length) visual.terms = terms;
  return visual;
}

/** Plain-text Markdown tables are portable offline, including readers without script/HTML/diagram support. */
const cell = (s: string) => clean(s).replace(/([\\|\x60*_\[\]~])/gu, '\\$1');
export const statusNames = { planned:'计划内', excluded:'不在首期', confirmed:'你已选择', pending:'等你决定', verify:'还要核实' } as const;
export function readingTable(head: string[], rows: string[][]): string[] {
  if (!rows.length) return [];
  const row = (values: string[]) => '| ' + values.map(cell).join(' | ') + ' |';
  return [row(head), row(head.map(() => '---')), ...rows.map(row)];
}
