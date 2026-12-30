import { z } from 'zod';
import { receiptNote } from './meeting-reading-visual.js';
import { validChairDraft, type ChairDraft } from './meeting-human-brief.js';
import {
  decisionFor, deliveryPlan, groupIssues, independentReview, investigationResponse, triageResponse, verificationResponse,
  type DecisionIssue, type FocusedReview,
} from './meeting-delivery.js';
import type { EvidenceReference } from './meeting-review.js';

type Participant = { name: string; responsibility: string; prompt: string; agentId: string; model?: string };
type DisplayNote = { author: Participant | 'host'; text: string };
interface FocusedMeeting<T extends Participant> {
  agenda: string;
  roles: T[];
  evidence: EvidenceReference[];
  known: ReadonlyMap<string, string>;
  archive?: Array<{ label: string; text: string }>;
  previous?: FocusedReview;
  signal: AbortSignal;
  get(): FocusedReview;
  save(mutate: (review: FocusedReview) => void, note?: DisplayNote, chairDraft?: ChairDraft): Promise<void>;
  call<O>(speaker: T | 'host', title: string, description: string, prompt: string, schema: z.ZodType<O, z.ZodTypeDef, unknown>, cold?: boolean): Promise<O>;
}

const keyIssues = 4;
// A missing/ill-formed reading copy must never invalidate a valid executable plan or cause a paid retry.
const independentReceipt = independentReview.and(z.object({ note: z.unknown().optional() }));
const chairDelivery = deliveryPlan.and(z.object({ reader: z.unknown().optional(),
  rulings: z.array(z.object({
    issueId: z.string(), taskIds: z.array(z.string()).min(1), decision: z.string().trim().min(1).max(1400),
  })).max(48).catch([]) }));

async function finishCalls(calls: Promise<void>[]) {
  const results = await Promise.allSettled(calls);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

function chooseReviewer<T extends Participant>(issue: DecisionIssue, roles: T[], previous?: string) {
  const origins = new Set(issue.sources.map(({ author }) => author));
  const independent = roles.filter(({ name }) => !origins.has(name));
  const pool = independent.length ? independent : roles.length > 1 ? roles : [];
  return pool.find(({ name }) => name !== previous && name === issue.checker) ??
    pool.find(({ name }) => name !== previous) ?? pool[0];
}

function partition<T extends Participant>(roles: T[], issues: DecisionIssue[], review: FocusedReview, verify: boolean): Map<T, DecisionIssue[]> {
  const batches = new Map<T, DecisionIssue[]>();
  const done = verify ? review.verified : review.investigated;
  for (const issue of issues) {
    if (done.includes(issue.id)) continue;
    const investigated = review.investigations.find(({ issueId }) => issueId === issue.id);
    const role = chooseReviewer(issue, roles, verify ? investigated?.by : undefined);
    if (!role) continue;
    const selected = batches.get(role) ?? [];
    selected.push(issue);
    batches.set(role, selected);
  }
  return batches;
}

export async function runFocusedMeeting<T extends Participant>(io: FocusedMeeting<T>) {
  const { agenda, roles, evidence, signal } = io;
  const evidenceIds = new Set(evidence.map(({ id }) => id));
  const material = { agenda, evidence };
  async function tryCall<O>(speaker: T | 'host', title: string, desc: string, lines: string[], context: object,
    schema: z.ZodType<O, z.ZodTypeDef, unknown>, cold = false) {
    try {
      return await io.call(speaker, title, desc, [...lines, JSON.stringify(context)].join('\n'), schema, cold);
    } catch {
      signal.throwIfAborted();
      // The calling port records diagnostics. A missing answer stays visible in the decision.
      return undefined;
    }
  }

  if (io.get().phase === 'independent') {
    const completed = new Set(io.get().reviews.map(({ author }) => author));
    await finishCalls(roles.filter(({ name }) => !completed.has(name)).map(async (role) => {
      const result = await tryCall(role, '独立评审 · ' + role.name, role.responsibility, [
        'WORKFLOW_MEETING_INDEPENDENT_JSON',
        '独立设计和评审给定议题。你只看到用户材料。用简短 Markdown 给出首选方案和验收方向。你的回执交给主持人，不直接向客户发言。',
        '对可逆的技术选型直接给出默认方案和验收办法，交主持人决定；不要把设计偏好、尚未实施的验收写成人工审批或外部事实。列出真正改变架构、范围或验收的发现。建议最多六条发现。设计项如有疑问在 question 写一个问题；已确定的设计验收要求可省略 question，必须在 criterion 给出可执行的核对条件。事实项和需人工决定的事项必须在 question 写明待确认的问题。',
        'impact 分 blocking（阻断交付）、material（影响主要设计与验收）、minor（轻微）。',
        'kind 分 design（可通过设计推导核对）、fact（需外部证据）、human（只有用户能确认）。criterion 写明怎样复验。evidenceIds 仅填写实际支持该发现的材料 ID；议题是背景，不是默认依据。无直接材料就留空。',
        '另附 note 短回执：suggestion 一句我建议做什么，reason 一句为什么对使用者有用，question 仅在确需主持人决定时写。请从 approach 或 findings.question 的完整原句中摘取；没有理由或问题不填，不可填无意义的占位语。详细论据仍保留在原字段。不要用只对开发者有意义的缩写。',
        '只输出 JSON {"approach":"完整的独立建议","note":{"suggestion":"完整原句","reason":"完整原句"},"findings":[{"title":"短标题","question":"具体的不确定性","impact":"material","kind":"design","criterion":"可核验的条件","evidenceIds":[]}]}。',
      ], { ...material, role }, independentReceipt, true);
      const position = roles.indexOf(role) + 1;
      const findings = (result?.findings ?? []).map((item, n) => ({ ...item, author: role.name,
        id: 'R' + position + '-' + (n + 1), evidenceIds: item.evidenceIds.filter((id) => evidenceIds.has(id)) }));
      const note = result && receiptNote(result.note,result.approach,findings.filter((f) => !f.questionSource).map((f) => f.question));
      await io.save((review) => {
        review.reviews.push({ author: role.name, approach: result?.approach, findings, ...(note ? {note} : {}) });
      }, result && { author: role, text: result.approach });
    }));
    await io.save((review) => { review.phase = 'issues'; });
  }

  if (io.get().phase === 'issues') {
    if (!io.get().issues) {
      const reviews = io.get().reviews;
      const findings = reviews.flatMap((item) => item.findings);
      const result = findings.length ? await tryCall('host', '归并关键争议', '寻找影响交付的根本不确定性', [
        'WORKFLOW_MEETING_TRIAGE_JSON',
        '把指向同一根本疑问的发现合并。不同问题分开。优先提交会改变实现、约束或验收的争议。',
        '对每组照抄对应 sourceIds；不要凭空增添材料。checker 选最适合且有别于原作者的在场角色；recommendation 仅对待人工选择给推荐，可填 null。',
        '只输出 JSON {"groups":[{"sourceIds":["R1-1"],"title":"争议名称","question":"统一的可核验问题","checker":"角色名或 null","recommendation":"建议回复或 null"}]}。',
      ], { ...material, findings, roles: roles.map(({ name, responsibility }) => ({ name, responsibility })) }, triageResponse) : undefined;
      await io.save((review) => {
        review.issues = groupIssues(findings, result?.groups ?? [], io.known);
        if (findings.length && !result) review.warnings.push('主持未返回争议归并，按照独立评审原始问题保留。');
      });
    }
    if (!io.get().investigationTarget) {
      await io.save((review) => {
        review.investigationTarget = (review.issues ?? []).filter((issue) => issue.impact !== 'minor' &&
          (issue.kind !== 'human' || issue.input) && !review.investigated.includes(issue.id)).slice(0, keyIssues).map(({ id }) => id);
      });
    }
    const review = io.get();
    const target = (review.issues ?? []).filter((issue) => review.investigationTarget?.includes(issue.id));
    await finishCalls([...partition(roles, target, review, false)].map(async ([role, issues]) => {
      const result = await tryCall(role, '关键争议核查 · ' + role.name, '只核对分配给本角色的争议', [
        'WORKFLOW_MEETING_INVESTIGATE_JSON',
        '逐项核对指定议题，使用真实材料，给出可证伪的判断、信息缺口和应如何修改。外部事实缺材料时明确写出缺口。只引用直接支撑判断的材料；无直接材料时 evidenceIds 留空。',
        '只输出 JSON {"findings":[{"issueId":"给出的争议 ID","analysis":"证据和局限","revision":"可操作的修改","evidenceIds":[]}]}。',
      ], { ...material, role, issues }, investigationResponse);
      const verified = (result?.findings ?? []).filter(({ issueId }) => issues.some(({ id }) => id === issueId));
      await io.save((state) => {
        state.investigated.push(...issues.map(({ id }) => id));
        state.investigations.push(...verified.map((item) => ({ ...item, by: role.name, evidenceIds: item.evidenceIds.filter((id) => evidenceIds.has(id)) })));
      }, verified.length ? { author: role, text: verified.map((item) => '### ' + item.issueId + ' · ' +
        issues.find(({ id }) => id === item.issueId)!.title + '\n\n' + item.analysis + '\n\n**建议修订** ' + item.revision).join('\n\n') } : undefined);
    }));
    await io.save((checkpoint) => { checkpoint.phase = 'revision'; });
  }

  if (io.get().phase === 'revision') {
    const review = io.get();
    const result = await tryCall('host', '修订完整开发计划', '汇集成员回执，分别撰写用户计划与执行规格', [
      'WORKFLOW_MEETING_DELIVERY_JSON',
      '根据议题、独立意见和争议核查，写出可单独阅读、按步骤执行和验收的完整开发计划。展开全部关键设计内容，把版本缩写、短代号和“沿用上版”改为实际内容。',
      '说明首期范围、明确移出的功能、角色及主流程、数据和接口边界、异常处理、发布与回退。计划摘要用短段落讲背景、问题及目标；一事一句、避免重复。scope 每项写使用角色、具体能力，建议一行短句；复杂限制另列。userFlows 写正常、异常与交接的实际动作及结果，各场景独立，不复述 scope。architecture 每个模块用一句说明边界；rollout 试点、验收、交接、回退、风险责任各用具体动作说明，避免一段塞入三四项操作。将实现拆为约 4–12 个可调度任务，简单项目可以更少。',
      '每个任务给出真实目标、上游任务ID、可操作实现步骤、计划文件或验收证据、可复验操作与预期。任务 ID 唯一，依赖必须存在且无环。',
      '涉及仍待确认事实或裁决的任务标 conditional。每项任务用 issueIds 数组关联它处理、核对或依赖的争议。引用本次提供的真实 ID，无关联则填空数组。事实、设计方案和实测待验项要写清楚。有人裁决后保留未受影响任务的 ID 和条款。',
      '你是向用户交付的会议主持人。客户阅读版先给目标与要确认的决定，再给范围、阶段成果、少量可操作验收例子，最后是交接安排。不要重复把同一项任务写成里程碑、概述、方案叙述和清单。技术步骤放到规格与可展开的附录，不把客户阅读版写成执行日志或已完成的事实。',
      '客户需要项目专属完整规划目录，不只写“范围/实施/验收”。业务项目请用 scope 明确真实用户身份与权限、每个业务功能；userFlows 给正常和异常；architecture 把有依据的前端界面、后端业务规则、数据、接口与集成分别写成“模块名：具体要求”。没有某一层的项目不硬套网站架构。reader 可增加 outline:[{kind:"user|frontend|backend|data|integration|domain|operations|qa",title:"原规格已出现的具体模块或角色名",refs:[{field:"scope|scenarios|architecture|experience|rollout",index:从1起的对应原数组项号}],taskIds:["已有任务ID"]}]。scenarios 对应 userFlows。每项标题必须能在所引原文或工作包中逐字找到，不发明页面、接口、角色或功能。工作包只归入一个主模块；未完成内容明确待确认。reader 用自然中文，goal 建议一到两句且不超过 80 个汉字；scope/excluded 每条建议 20–45 个字、一件业务；journey 每步只写用户动作和所见结果；experience 只写有依据且尚未在主流程说明的交互，不重复。milestones 的 label 用短语、outcome 用一句可观察结果（建议 20–50 字），taskIds 关联实际任务。delivery 只列具名实际交付件，不再加宣传段落；未确定数据宁可列为待确认。',
      '对照议题、人工补充、独立意见、已接受的裁决和核查，不把孤立建议写成共识。reader 格式：{"goal":"项目要解决的问题","scope":[],"excluded":[],"journey":[],"experience":[],"milestones":[{"label":"阶段名称","outcome":"可看到的结果","taskIds":["T1"]}],"delivery":[]}。最多 5 个范围、5 个用户步骤、3 条体验、5 个阶段与 5 件成品；数组成员是短句。',
      '先看成员回执和用户决定。用初次接触项目的人能懂的词，优先写影响用户判断的事实；同义表述不重复。表格每格为短句，术语首次解释。验收例子挑不同的关键路径或风险，不要把所有开发步骤搬进正文；完整要求仍留执行规格。建议、演示数据、等待复验的内容不能写成已确认事实。',
      'scope 和 exclusions 各写一件让客户能理解的事；建议写成“想做什么：解决什么麻烦”。执行规格的技术细节放在任务里。若确有一条严格先后关系的用户路径，在 userFlows 某项写“用户动作 → 页面或服务回应 → 用户看到的结果”（2–5 个短句，每步不超过 60 字）；分支、互不相关的场景分开叙述，不要硬接箭头。不足以判断先后顺序时不画流程图。',
      '可在 reader 里补 activities:[{taskId:"已有任务ID",steps:[从 1 起的步骤序号]}]，只选择愿意对客户公开、具有人能理解的工作动作；不要选密码、命令、内部技术步骤。未标明的步骤留在技术规格。可补 flow:{source:从 1 起的 userFlows 项号,steps:[逐字照录该项中箭头之间的全部短句]}；examples:[{taskId:"已有任务ID",artifact:从 1 起的 artifacts 项号,check:从 1 起的 acceptance 项号}]（最多 3 件）。验收步骤写用户怎么试、会看到什么。使用示例只说明计划成品的用法，不声称真的存在截图或已通过测试。没有依据的内容留空，不填造数。日期、预算、比例等没有确定就不写，缺口写成普通人能回答的问题。',
      '你是本次方案最终决策人。对设计争议直接选定一种实现，对用户已答的问题按原决定落实，不要求成员重复表决。把决定写入任务步骤和验收条款，rulings 逐项列出实际覆盖该争议的全部任务 ID 和具体决定。缺少外部事实、授权、存在硬性冲突时保留条件，禁止代替用户授权。',
      '参照正式项目立项书、工作计划、风险决策记录与验收清单：给委托方的规划书要包含摘要、业务背景、目标范围、方案模块与真实使用路径、实施里程碑和负责人、交付件与验收操作/预期、上线回退以及需要客户决定的条件。不要把工程命令作为面向客户的活动描述：任务 objective 用自然语言写结果，steps 尽量写具体可观察的工作内容、技术命令另写独立条目。不能据任务数编造工期，资金或负责人未落实时写明待确认事项。负责人用明确角色；依赖仅写真正必须先完成的工作，并行任务不要串成一条链。交付物与验收分别写成能看懂的实物、动作和结果；有待决前提保留在技术规格，不把工期预算或预期写成实绩。范围每行一件事，分歧保留在会议记录。',
      '输出包含 reader 及以下执行字段的单个 JSON：{"rulings":[{"issueId":"争议 ID","taskIds":["T1"],"decision":"选定的做法及对应验收"}],"summary":"取舍和目标","scope":["具体范围"],"exclusions":[],"userFlows":["流程及异常"],"architecture":["模块或接口及实现方法"],"rollout":["发布、回退、风险"],"tasks":[{"id":"T1","title":"具体任务","stage":"里程碑","owner":"角色","objective":"目标","steps":["细化步骤"],"dependsOn":[],"artifacts":["可检查的计划产物"],"acceptance":[{"procedure":"如何复验","expected":"观察到什么"}],"issueIds":[],"state":"ready|conditional"}]}。',
    ], { ...material, independent: review.reviews, issues: review.issues, investigations: review.investigations,
      pastProposals: io.archive, priorPlan: io.previous?.plan }, chairDelivery);
    const executable = result && deliveryPlan.parse(result); // strip reader before persisting the technical handoff
    const chairDraft = result && validChairDraft(result.reader, result);
    await io.save((checkpoint) => {
      const validIds = new Set(checkpoint.issues?.map(({ id }) => id));
      checkpoint.plan = executable && { ...executable, tasks: executable.tasks.map((item) => ({
        ...item, issueIds: item.issueIds.filter((id) => validIds.has(id)),
      })) };
      if (checkpoint.plan && io.previous?.plan) {
        const oldTasks = new Map(io.previous.plan.tasks.map((task) => [task.id, task]));
        const currentTasks = new Map(checkpoint.plan.tasks.map((task) => [task.id, task]));
        const currentIssues = new Map(checkpoint.issues?.map((issue) => [issue.id, issue.input]));
        const oldIssues = new Map(io.previous.issues?.map((issue) => [issue.id, issue.input]));
        for (const check of io.previous.checks) {
          if (check.verdict !== 'addressed' || !currentIssues.has(check.issueId) || currentIssues.get(check.issueId) !== oldIssues.get(check.issueId) ||
            !check.taskIds.length || !check.taskIds.every((id) => currentTasks.has(id) &&
              JSON.stringify(currentTasks.get(id)) === JSON.stringify(oldTasks.get(id)))) continue;
          checkpoint.verified.push(check.issueId);
          checkpoint.checks.push(check);
        }
      }
      // Only settle explicit, fully mapped design choices. Missing evidence and
      // unanswered user decisions cannot be closed by a chair declaration.
      for (const ruling of result?.rulings ?? []) {
        const issue = checkpoint.issues?.find(i => i.id === ruling.issueId);
        if (!issue || checkpoint.verified.includes(issue.id) || issue.kind === 'fact' ||
            (issue.kind === 'human' && !issue.input?.trim()) || issue.impact === 'blocking') continue;
        const mapped = checkpoint.plan?.tasks.filter(t => t.issueIds.includes(issue.id)) ?? [];
        if (!mapped.length || mapped.some(t => t.state !== 'ready' || !ruling.taskIds.includes(t.id)) ||
            ruling.taskIds.some(id => !mapped.some(t => t.id === id))) continue;
        checkpoint.checks.push({by:'主持人', issueId:issue.id, verdict:'addressed',
          taskIds:mapped.map(t => t.id), explanation:ruling.decision});
        checkpoint.verified.push(issue.id);
      }
      checkpoint.phase = 'verification';
      if (!result) checkpoint.warnings.push('主持未返回通过任务依赖与验收校验的完整计划，已保存本次材料和待办。');
    }, undefined, chairDraft);
  }

  const candidate = io.get();
  const affected = (candidate.issues ?? []).filter((issue) => issue.impact !== 'minor' &&
    (issue.kind === 'design' || issue.kind === 'human' && issue.input) && candidate.investigations.some(({ issueId }) => issueId === issue.id));
  const tasks = candidate.plan?.tasks ?? [];
  if (tasks.length) await finishCalls([...partition(roles, affected, candidate, true)].map(async ([role, issues]) => {
    const allowed = new Set(issues.map(({ id }) => id));
    const revised = tasks.filter((task) => task.issueIds.some((id) => allowed.has(id)));
    if (!revised.length) {
      await io.save((state) => { state.verified.push(...allowed); });
      return;
    }
    const result = await tryCall(role, '差异复验 · ' + role.name, '只检查修改过的任务与验收条款', [
      'WORKFLOW_MEETING_VERIFY_JSON',
      '对用户已有明确选择的事项只检查计划是否落实，不再要求用户重选或提供上线后的实测结果。逐项检查当前修改是否满足争议的验收口径。只核对提供的任务和证据。能按明确步骤验证才标 addressed；仍有疑问标 open 并说明原因。',
      '这里检查方案是否覆盖，不要声称实现已完成或试验已通过。',
      '只输出 JSON {"checks":[{"issueId":"争议 ID","verdict":"addressed|open","taskIds":["任务 ID"],"explanation":"依据与复验方式"}]}。',
    ], { ...material, role, issues, revised }, verificationResponse);
    const checks = (result?.checks ?? []).filter(({ issueId }) => allowed.has(issueId));
    await io.save((state) => {
      state.verified.push(...allowed);
      state.checks.push(...checks.map((item) => ({ ...item, by: role.name })));
    });
  }));
  return decisionFor(io.get());
}
