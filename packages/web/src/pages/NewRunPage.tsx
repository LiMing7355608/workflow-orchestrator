import { suggestsApplication } from '../../../core/src/application-intent';
import { AcceptanceCaseEditor, parseAcceptanceCases, type AcceptanceCaseDraft } from '../components/run/AcceptanceCaseEditor';
import { RoundedSelect } from '../components/ui/RoundedSelect';
import './entry-surfaces.css';
import './new-run-intake.css';
import { composeRunGoal, readRunSpec } from '../lib/run-spec';
import {
  ArrowRight,
  ChevronRight,
  Circle,
  CircleCheck,
  Bot,
  FileText,
  FolderOpen,
  FilePlus,
  Info,
  Paperclip,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useReducer,
  useState,
  type DragEvent,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AgentModelField, canSelectModel } from '../components/agents/AgentModelField';
import { AgentAvatar } from '../components/agents/AgentIdentity';
import { ReasoningBadge } from '../components/agents/ReasoningBadge';
import { Notice, PageHeading } from '../components/ui/Workspace';
import { RecentInterviews } from '../components/run/RecentInterviews';
import { currentProbe, probeHints, updateProbes, workspaceKey } from '../lib/workspace-probes';
import { WorkspaceReadinessPanel } from '../components/run/WorkspaceReadinessPanel';
import { SpecMeetings } from '../components/run/SpecMeetings';
import { SpecInterviewPanel } from '../components/run/SpecInterviewPanel';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { MarkdownText } from '../components/ui/MarkdownDocument';
import { Segmented } from '../components/ui/Segmented';
import { TemplatePreview, useTemplatePreview } from '../components/run/TemplatePreview';
import { isApple } from '../lib/platform';
import { createRun, fetchWorkspaceReadiness, fetchAgents, fetchMeeting, fetchInterview, fetchRuntime, fetchWorkflowTemplates, pickDirectory, startInterview, submitInterviewAnswer } from '../lib/api';
import { cn } from '../lib/cn';
import { formatFileSize } from '../lib/format';
import { useApiResource } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';
import { useNewRunAgentStore } from '../lib/new-run-agent-store';
import type { AgentProfile, ModelGrants } from '../types/agent';
import { ModelGrantEditor } from '../components/run/ModelGrantEditor';
import { grantReadiness } from '../lib/model-grants';
import type { AgentPreferenceRole, InterviewView, MeetingView } from '../types/operations';

type Granularity = 'coarse' | 'medium' | 'fine';
/**
 * 并行度：这次运行允许同时跑几个节点。
 *
 * 上限 32 与服务端 schema 对齐。这不再是「给 Planner 的建议」——它真的会被
 * 落进运行事实，并决定调度器一次派发几个节点。
 */
type Parallelism = '1' | '2' | '4' | '8' | '16' | '32';
type ReviewRounds = '1' | '2' | '3';

interface Attachment {
  id: string;
  file: File;
  content: string;
}

const MAX_FILES = 6;
const MAX_FILE_SIZE = 96 * 1024;

const granularityOptions: Array<{ value: Granularity; label: string }> = [
  { value: 'coarse', label: '合并' },
  { value: 'medium', label: '均衡' },
  { value: 'fine', label: '细分' },
];

const parallelismOptions: Array<{ value: Parallelism; label: string }> = [
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '4', label: '4' },
  { value: '8', label: '8' },
  { value: '16', label: '16' },
  { value: '32', label: '32' },
];

const reviewOptions: Array<{ value: ReviewRounds; label: string }> = [
  { value: '1', label: '1 轮' },
  { value: '2', label: '2 轮' },
  { value: '3', label: '3 轮' },
];

function createId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

/**
 * 判一个路径是不是绝对路径。
 *
 * 三种写法都要认：Windows 盘符（`C:\` 或 `C:/`）、UNC（`\\server\share`）、
 * POSIX 的 `/`。这里只是提交前的基本校验——真正的判据在后端（目录存在吗、
 * 是 git 仓库吗），前端拦的是明显填错的那种：相对路径、空格、空串。
 * 之所以要拦，是因为「目录不对」在后端是 400，等提交完再报太晚了。
 */
function isAbsolutePath(value: string): boolean {
  return (
    /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
  );
}

function AttachmentCard({
  item,
  onRemove,
}: {
  item: Attachment;
  onRemove: (id: string) => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-subtle/40 p-2">
      <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-line bg-surface text-muted">
        <FileText className="h-4 w-4" strokeWidth={1.8} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate text-[11px] font-medium text-ink" title={item.file.name}>
          {item.file.name}
        </p>
        <p className="text-[10px] text-passive">
          {formatFileSize(item.file.size)}
        </p>
      </div>

      <button
        type="button"
        aria-label={`移除 ${item.file.name}`}
        onClick={() => onRemove(item.id)}
        className="grid h-7 w-7 place-items-center rounded-md text-passive transition-colors hover:bg-surface hover:text-ink"
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.8} />
      </button>
    </div>
  );
}

function IntakeSummary({ title, hint }: { title: string; hint?: string }) {
  return <summary>
    <span>{title}{hint && <small>{hint}</small>}</span>
    <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
  </summary>;
}

function AgentSelect({
  label,
  hint,
  value,
  onChange,
  agents,
  model,
  onModelChange,
  workspaceRoot,
  useClientDepth,
  reasoning,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  agents: AgentProfile[];
  model: string;
  onModelChange: (value: string) => void;
  workspaceRoot: string;
  useClientDepth?: boolean;
  reasoning?: { value?: string; onChange: (value?: string) => void };
}) {
  const agent = agents.find((entry) => entry.id === value);
  return (
    <div className="space-y-2 rounded-lg border border-line p-2.5">
    <Field label={label} hint={hint}>
      <RoundedSelect
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        className="h-8 w-full rounded-lg border border-line bg-surface px-2.5 text-[11px] text-ink transition-colors focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/20"
      >
        {agents.length === 0 ? <option value="">没有可用的 Agent</option> : null}
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.label}
            {agent.availability === 'ready' ? '' : '（已安装）'}
          </option>
        ))}
      </RoundedSelect>
    </Field>
    {canSelectModel(agent) && <AgentModelField agent={agent} value={model} onChange={onModelChange}
      label={label + '模型'} workspaceRoot={workspaceRoot} reasoning={reasoning} useClientDepth={useClientDepth} />}
    </div>
  );
}

export function NewRunPage() {
  usePageTitle('新建运行');
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [interviewNotice, setInterviewNotice] = useState('');
  const [inputMode, setMode] = useState<'interview' | 'direct'>('interview');
  const [meetingLoad, setMeetingLoad] = useState<{ id: string; room: MeetingView | null }>();
  const [interview, setInterview] = useState<InterviewView | null>(null);
  const [interviewBusy, setInterviewBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { values: preferences, error: preferenceError, choose, load } = useNewRunAgentStore();
  useEffect(() => { void load(); }, [load]);
  const [params, setParams] = useSearchParams();
  const interviewId = params.get('spec');
  const interviewRoot = params.get('project');
  const navigate = useNavigate();
  const fromMeeting = params.get('meeting');
  const templateId = !fromMeeting && !interviewId ? params.get('template') : null;
  const mode = fromMeeting || templateId ? 'direct' : inputMode;
  const { data: templates, loading: templatesLoading } = useApiResource(fetchWorkflowTemplates, []);
  const { preview: templatePreview, reload: reloadTemplatePreview } = useTemplatePreview(templateId);
  const template = templatePreview ?? templates.find((item) => item.id === templateId);
  const loadedMeeting = meetingLoad?.id === fromMeeting ? meetingLoad?.room : undefined;
  const meeting = loadedMeeting?.runHandoff && loadedMeeting.report ? loadedMeeting : undefined;
  const trial = meeting?.runHandoff === 'trial';
  const [granularity, setGranularity] = useState<Granularity>('medium');
  const [parallelism, setParallelism] = useState<Parallelism>('2');
  const [reviewRounds, setReviewRounds] = useState<ReviewRounds>('2');
  const [reviewPlan, setReviewPlan] = useState(true);
  const [assignment, setAssignment] = useState<'fixed' | 'planner'>('fixed');
  const [grants, setGrants] = useState<ModelGrants>({ implement: [], review: [] });
  const delegated = assignment === 'planner' && !templateId;
  const [artifactGate, setArtifactGate] = useState(false);
  const [applicationChoice, setApplicationChoice] = useState<boolean>();
  const [caseDrafts,setCaseDrafts]=useState<AcceptanceCaseDraft[]>([]);
  const nextCase=useRef(0);
  const caseInput=parseAcceptanceCases(caseDrafts);
  const caseEnabled=caseDrafts.length>0;
  const advancedParallel=Number(parallelism)>8;
  const [reasoningChoices, setReasoningChoices] = useState<Record<string, string | undefined>>({});

  function effort(role: 'design' | 'plan' | 'implement' | 'review', agent: string, model: string) {
    const key = JSON.stringify([role, agent, model]);
    return { value: reasoningChoices[key], onChange: (value?: string) => setReasoningChoices((current) => ({ ...current, [key]: value })) };
  }

  /**
   * 目标目录：Agent 干活的地方，成果会落在这里。
   *
   * 初始为空，等 /api/runtime 给了默认值再填。不在前端猜默认值——它取决于
   * 服务进程的启动目录与 AGENT_TARGET_DIR，前端一概不知道。
   */
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const workspaceInput = useId();
  /** 原生目录选择框正在弹（它会阻塞到用户点确定或取消） */
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    if (!fromMeeting) return;
    const controller = new AbortController();
    void fetchMeeting(fromMeeting, controller.signal).then((room) => {
      if (controller.signal.aborted) return;
      setMeetingLoad({ id: fromMeeting, room });
      setSubmitError(null);
      if (room?.runHandoff && room.report) {
        setText('');
        setWorkspaceRoot(room.workspaceRoot);
      }
    });
    return () => controller.abort();
  }, [fromMeeting]);

  useEffect(() => {
    if (interviewId) { setMode('interview'); setSubmitError(null); }
  }, [interviewId]);

  const watchInterview = Boolean(interviewId && (
    interview?.id !== interviewId || interview.status === 'thinking'
  ));
  useEffect(() => {
    if (!watchInterview || !interviewId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let misses = 0;
    const poll = async () => {
      const next = await fetchInterview(interviewId, interviewRoot, controller.signal);
      if (controller.signal.aborted) return;
      if (next) {
        misses = 0;
        setInterview(next);
        setWorkspaceRoot(next.workspaceRoot);
        setText(next.idea);
        setSubmitError(null);
      } else if (++misses >= 4) {
        setSubmitError('暂时无法读取访谈，系统会继续尝试恢复。');
      }
      if (!next || next.status === 'thinking') timer = window.setTimeout(() => void poll(), misses >= 4 ? 3000 : 850);
    };
    void poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [interviewId, interviewRoot, watchInterview]);

  const { data: agents, loading: loadingAgents } = useApiResource(fetchAgents, []);
  const { data: runtime } = useApiResource(fetchRuntime, null);

  useEffect(() => {
    // 服务级配了默认目录才预填（运维用 AGENT_TARGET_DIR 指定）。
    // 没配就是 null——此时输入框保持空，让「选目录」这件事无法被跳过：
    // 猜一个目录会让成果落在用户没打算动的地方。
    if (!templateId && runtime?.defaultWorkspaceRoot) {
      setWorkspaceRoot((prev) => prev || runtime.defaultWorkspaceRoot || '');
    }
  }, [runtime, templateId]);
  useEffect(() => { if (templateId) setWorkspaceRoot(''); }, [templateId]);

  const usableAgents = useMemo(() => {
    const rank = (agent: AgentProfile): number =>
      agent.availability === 'ready' ? 2 : 1;
    return agents
      .filter((agent) => agent.enabled && agent.availability !== 'missing')
      .slice()
      .sort((left, right) => rank(right) - rank(left));
  }, [agents]);

  const primary = usableAgents.find((agent) => agent.capabilities.structured)?.id
    ?? usableAgents[0]?.id;
  const selectedAgent = (chosen: string, fallback?: string) =>
    usableAgents.some((agent) => agent.id === chosen) ? chosen : fallback ?? '';
  const plannerAgentId = selectedAgent(preferences.plan?.agentId ?? '', primary);
  const designerId = selectedAgent(preferences.design?.agentId ?? '', primary);
  const designer = usableAgents.find((agent) => agent.id === designerId);
  const implementers = usableAgents.filter((agent) => agent.capabilities.tools);
  const chosenImplementer = preferences.implement?.agentId ?? '';
  const implementAgentId = implementers.some((agent) => agent.id === chosenImplementer)
    ? chosenImplementer : (implementers.find((agent) => agent.capabilities.structured) ?? implementers[0])?.id ?? '';
  const reviewerDefault = usableAgents.find((agent) => agent.id !== implementAgentId)?.id
    ?? implementAgentId;
  const reviewAgentId = selectedAgent(preferences.review?.agentId ?? '', reviewerDefault);
  const chosenModel = (role: AgentPreferenceRole, agentId: string) =>
    canSelectModel(usableAgents.find((entry) => entry.id === agentId)) ? preferences[role]?.models[agentId] ?? '' : '';
  const designModel = chosenModel('design', designerId);
  const plannerModel = chosenModel('plan', plannerAgentId);
  const implementModel = chosenModel('implement', implementAgentId);
  const reviewModel = chosenModel('review', reviewAgentId);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadingFiles = useRef(false);
  const [readingFiles, setReadingFiles] = useState(false);
  async function addFiles(fileList: FileList | null) {
    if (loadingFiles.current) { setSubmitError('正在读取上一批规格，请稍后再添加'); return; }
    if (interviewBusy || fromMeeting || interviewId) return;
    if (!fileList || fileList.length === 0) {
      return;
    }

    setSubmitError(null);

    loadingFiles.current = true;
    setReadingFiles(true);
    const incoming = Array.from(fileList);
    const accepted: Attachment[] = [];
    let nextError: string | null = null;

    for (const file of incoming) {
      if (attachments.length + accepted.length >= MAX_FILES) {
        nextError = `最多添加 ${MAX_FILES} 个附件`;
        break;
      }
      if (file.size > MAX_FILE_SIZE) {
        nextError = `「${file.name}」超过 96 KiB`;
        continue;
      }

      let content: string;
      try { content = await readRunSpec(file); }
      catch (error) {
        nextError = file.name + '：' + (error instanceof Error ? error.message : '读取失败');
        continue;
      }
      accepted.push({ content, id: createId(), file });
    }

    loadingFiles.current = false;
    if (!mounted.current) return;
    if (accepted.length > 0) {
      setMode('direct');
      setAttachments((prev) => [...prev, ...accepted]);
    }
    setReadingFiles(false);
    setError(nextError);
  }

  function removeAttachment(id: string) {
    setSubmitError(null);
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer.files);
  }

  const finalSpec = mode === 'interview' && interview?.id === interviewId && interview.status === 'ready' ? interview.spec : undefined;
  const directGoal = composeRunGoal(text, attachments);
  const specification = templateId ? templatePreview?.name : fromMeeting ? meeting?.report : mode === 'direct' ? directGoal : finalSpec;
  const suggestedApp = !trial && suggestsApplication([text, specification].filter(Boolean).join('\n'));
  const requireApplication = runtime?.workspace === 'git' && (applicationChoice ?? suggestedApp);
  const grantError = delegated ? grantReadiness(grants, usableAgents) : '';
  const rolesReady = Boolean((templateId || plannerAgentId) && (delegated ? !grantError : implementAgentId && reviewAgentId));
  const canSubmit = Boolean(!caseInput.error && !readingFiles && specification && runtime && rolesReady);
  function chooseTemplate(id: string) {
    const next = new URLSearchParams(params);
    if (id) next.set('template', id);
    else next.delete('template');
    setParams(next, { replace: true });
    setSubmitError(null);
  }

  /**
   * 目标目录的就地校验结果。
   *
   * 空串单独说一句：这是必填项，不是可选项。留空提交等于让后端猜一个目录跑，
   * 而用户以为自己指定了地方——成果落在错的地方，他很久之后才会发现。
   */
  const trimmedWorkspaceRoot = workspaceRoot.trim();
  const [probes, dispatchProbe] = useReducer(updateProbes, new Map());
  const probeSequence = useRef(0);
  const probe = currentProbe(probes, trimmedWorkspaceRoot);
  const preflightBlocked = probe.blocked || probe.phase === 'checking';
  async function inspectWorkspace() {
    const key = workspaceKey(trimmedWorkspaceRoot);
    const request = ++probeSequence.current;
    dispatchProbe({ type: 'begin', key, request });
    const result = await fetchWorkspaceReadiness(trimmedWorkspaceRoot).catch(() => null);
    dispatchProbe({ type: 'finish', key, request, result });
  }
  const workspaceRootError =
    trimmedWorkspaceRoot.length === 0
      ? '请选择目标目录：这是 Agent 干活的地方，成果会落在这里'
      : !isAbsolutePath(trimmedWorkspaceRoot)
        ? '需要绝对路径，例如 ' + (isApple ? '/Users/yourname/Projects/calculator' : 'D:\\projects\\calculator')
        : null;

  const readyItems = [
    { label: '规格', ready: Boolean(specification && !readingFiles), hint: readingFiles ? '附件正在读取。' : templateId ? '请选择可用的工作流模板。' : fromMeeting ? '需要一份可用的会议方案。' : mode === 'interview' ? '完成访谈并确认设计规格。' : '填写目标，或添加包含规格的文档。' },
    { label: '目录', ready: !workspaceRootError && probe.phase === 'observed',
      hint: workspaceRootError ?? (probe.blocked && probe.phase === 'unavailable'
        ? '复查不可用，目录仍受阻。请稍后重新检查。' : probeHints[probe.phase]) },
    { label: '角色', ready: rolesReady, hint: grantError || '在执行 Agent 中补齐本次需要的角色。' },
    { label: '服务', ready: Boolean(runtime), hint: '等待本地编排服务连接。' },
    ...(caseEnabled?[{label:'验收用例',ready:!caseInput.error,hint:caseInput.error}]:[]),
  ];
  // 可选的预检提示不遮住缺少角色、规格等实际阻塞原因。
  const firstUnready = readyItems.find(item => !item.ready && (item.label !== '目录' || workspaceRootError || preflightBlocked))
    ?? readyItems.find(item => !item.ready);

  function resetInterview() {
    setParams({}, { replace: true });
    setInterview(null);
    setText('');
    setSubmitError(null);
  }

  async function beginInterview() {
    if (loadingFiles.current || interviewBusy || !designerId || workspaceRootError || preflightBlocked || !text.trim()) return;
    setInterviewBusy(true);
    setSubmitError(null);
    try {
      const session = await startInterview(text.trim(), trimmedWorkspaceRoot, designerId, designModel.trim() || undefined,
        effort('design', designerId, designModel).value);
      if (!mounted.current) return;
      setInterview(session);
      setWorkspaceRoot(session.workspaceRoot);
      setParams({ spec: session.id }, { replace: true });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '启动访谈失败。');
    } finally {
      setInterviewBusy(false);
    }
  }

  async function answerInterview(answer?: string): Promise<boolean> {
    if (!interview || interviewBusy) return false;
    setInterviewBusy(true);
    setSubmitError(null);
    try {
      setInterview(await submitInterviewAnswer(interview, answer));
      return true;
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '访谈未能继续。');
      return false;
    } finally {
      setInterviewBusy(false);
    }
  }

  async function handleSubmit() {
    if (!canSubmit || submitting || workspaceRootError || preflightBlocked) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);

    const chosenTemplate = templateId ? templatePreview : undefined;
    const goal = chosenTemplate ? directGoal || `按「${chosenTemplate.name}」模板在新工程执行，先核对任务与验收。` : fromMeeting ? text.trim() || meeting?.report || '' : mode === 'direct' ? directGoal : text.trim() || finalSpec || '';
    const title = chosenTemplate ? `${chosenTemplate.name} · 新运行` : meeting ? meeting.title + (trial ? ' · 试运行' : '') :
      (finalSpec || text.trim() || attachments[0]?.file.name || '').trim().split('\n')[0]?.replace(/^#+\s+/, '').slice(0, 48) || '未命名运行';

    const outcome = await createRun({
      title,
      goal,
      // 目录必须随创建请求带走：运行一旦建好，目标仓库就是它的事实了
      workspaceRoot: finalSpec ? interview!.workspaceRoot : trimmedWorkspaceRoot,
      specId: finalSpec ? interview!.id : undefined,
      templateId: templatePreview?.id,
      templateRevision: templatePreview?.revision,
      sourceMeetingId: meeting?.id,
      sourceMeetingRound: meeting?.focused?.number,
      sourceMeetingTrial: trial || undefined,
      reviewPlan: Boolean(template) || trial || reviewPlan || requireApplication || delegated,
      requireApplication,
      requireDeliverables: template ? undefined : true,
      artifactGate: artifactGate || caseEnabled ? 'nonempty-files-v1' : undefined,
      acceptanceCases: caseEnabled ? caseInput.cases : undefined,
      specSettings: template ? undefined : { granularity, reviewRounds: Number(reviewRounds) },
      // 并行度是这次运行的属性，不是服务的属性
      concurrency: Number(parallelism),
      plannerAgentId: plannerAgentId || undefined,
      ...(delegated ? {
        modelGrants: grants,
        roleModels: { plan: plannerModel || undefined },
        roleReasoning: { plan: effort('plan', plannerAgentId, plannerModel).value },
      } : {
        implementAgentId: implementAgentId || undefined,
        reviewAgentId: reviewAgentId || undefined,
        roleModels: { plan: plannerModel || undefined, implement: implementModel || undefined, review: reviewModel || undefined },
        roleReasoning: { plan: effort('plan', plannerAgentId, plannerModel).value,
          implement: effort('implement', implementAgentId, implementModel).value, review: effort('review', reviewAgentId, reviewModel).value },
      }),
    });
    if (!mounted.current) return;
    setSubmitting(false);

    if (!outcome.ok) {
      const { failure } = outcome;
      if (failure.error === 'template_preview_changed') reloadTemplatePreview();
      // plan_rejected / planner_failed 只可能来自旧后端：拆解挪到后台之后，
      // 创建请求本身只会因为 body 不合法（400）失败，那两种情况的下场是
      // 详情页里的 failed 状态，不是这里的一句话。
      //
      // workspace_not_found / workspace_not_git 是这次新增的两个 400：后端把
      // 具体路径与原因写在 message 里，原样显示即可，不要在界面上改成一句
      // 笼统的「创建失败」——用户需要知道自己填的哪个路径不能用。
      const detail =
        failure.error === 'plan_rejected'
          ? `规划没通过校验：${failure.message ?? '未知原因'}`
          : failure.error === 'planner_failed'
            ? `规划 Agent 执行失败：${failure.message ?? '未知原因'}`
            : (failure.message ?? failure.error);
      setSubmitError(detail);
      return;
    }

    // 拿到 id 就跳转，不等拆解完成：后端已经把「这次创建」落成事实，
    // 任务图由它在后台生成，详情页通过事件流收到后自己长出来。留在这里等
    // 的唯一结果是用户对着按钮转圈几十秒——之前那版正是这么做的。
    navigate(`/runs/${outcome.run.id}`);
  }

  return (
    <div data-new-run-intake="" className="studio-page max-w-[1120px]">
      <PageHeading title="新建运行" detail="从产品想法开始访谈，或把现有规格交给 PM Agent。" />
      {interview?.lastReasoning && <div className="mb-2"><ReasoningBadge value={interview.lastReasoning} /></div>}

      {interviewNotice && <p role="status" className="mt-3 text-xs text-muted">{interviewNotice}</p>}
      <div className="new-run-grid mt-6">
        <div className="min-w-0 space-y-3">
        <Card className="overflow-hidden" data-new-run-goal="">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
            <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Sparkles aria-hidden="true" className="size-4 shrink-0 text-accent" strokeWidth={1.8} />
              {fromMeeting ? '会议设计规格' : '描述你的产品与本期目标'}
            </span>
            <div className="empty:hidden">
              {fromMeeting ? <Link className="text-xs text-accent hover:underline" to={'/meetings/' + encodeURIComponent(fromMeeting) + '?tab=review'}>返回会议方案</Link> : templateId ? null : <Segmented
                ariaLabel="规格输入方式"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'interview', label: '需求访谈' },
                  { value: 'direct', label: '直接使用规格' },
                ]}
              />}
            </div>
          </div>

          <div className="p-5">
            {fromMeeting && <div className="mb-4 space-y-3">
              {loadedMeeting === undefined ? <Notice tone="loading">正在读取会议规格…</Notice> :
                meeting?.report ? <>
                  <p className="text-sm font-semibold text-ink">{meeting.title}</p>
                  {trial && <Notice tone="warning">当前计划含待确认条件。PM 会先拆解可验证的实验，确认任务草案后再派发。</Notice>}
                  <div className="workspace-scroll max-h-[min(52dvh,420px)] overflow-auto rounded-lg border border-line p-3"
                    role="region" aria-label="已带入的会议规格" tabIndex={0}>
                    <MarkdownText text={meeting.report} />
                  </div>
                  <p className="text-xs text-muted">可补充本次实验的范围和验收要求。</p>
                </> : <Notice tone="warning">暂时无法使用会议规格。请返回会议查看最新的完整计划书。</Notice>}
            </div>}
            <textarea
              value={text}
              readOnly={mode === 'interview' && Boolean(interviewId) || Boolean(fromMeeting && !meeting)}
              onChange={(event) => {
                setText(event.target.value);
                setSubmitError(null);
              }}
              placeholder={template ? '可补充本次目标或差异。模板的任务与验收可以在草案中核对。' : fromMeeting ? '例如只验证离线录入和数据保存。' : mode === 'interview' ? '例如：我想做一个让室友记账的小工具。' : '粘贴已确认的功能、约束和验收条件。'}
              aria-label={fromMeeting ? '实验补充要求' : '产品设计规格'}
              className={cn('w-full resize-y border-0 bg-transparent p-0 text-[13px] leading-6 text-ink placeholder:text-passive focus:outline-none',
                fromMeeting ? 'min-h-[80px]' : mode === 'interview' ? 'min-h-[110px]' : 'min-h-[230px]')}
            />

            {!fromMeeting && !interviewId && !interviewBusy && <>
            {attachments.length > 0 ? (
              <div className="new-run-attachments mt-3 grid gap-2">
                {attachments.map((item) => (
                  <AttachmentCard
                    key={item.id}
                    item={item}
                    onRemove={removeAttachment}
                  />
                ))}
              </div>
            ) : null}

            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={cn(
                'mt-4 rounded-lg border border-dashed px-4 py-3 transition-colors duration-150',
                dragging
                  ? 'border-accent bg-accent-soft'
                  : 'border-line bg-subtle/30',
              )}
            >
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <FilePlus
                  className="h-4 w-4 text-passive"
                  strokeWidth={1.8}
                />
                <span role="status" data-spec-read-status="">{readingFiles
                  ? '正在读取规格文件…'
                  : mode === 'interview' && attachments.length > 0
                    ? '已添加的文件用于「直接使用规格」，不会发送到访谈。'
                    : '拖入规格文件即可切换为「直接使用规格」'}</span>
                <span className="text-passive">
                  UTF-8 .md / .txt · 最多 6 个，每个不超过 96 KiB
                </span>
              </div>
            </div>

            </>}
            {error ? (
              <p role="alert" className="mt-2 text-[11px] text-danger">{error}</p>
            ) : null}

            {submitError ? (
              <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[11px] leading-5 text-danger">
                <Info
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.8}
                />
                <span>{submitError}</span>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".md,.txt"
                className="hidden"
                onChange={(event) => {
                  addFiles(event.target.files);
                  event.target.value = '';
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={readingFiles || Boolean(fromMeeting || interviewId) || interviewBusy} onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip className="h-3.5 w-3.5" strokeWidth={1.8} />
                添加规格文件
              </Button>
            </div>
            <span className="text-[10px] tabular-nums text-passive">
              {text.length} 字符
            </span>
          </div>
        </Card>
          <Card className="p-4">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <FolderOpen className="h-4 w-4 text-muted" strokeWidth={1.8} />
              目标目录 <small className="text-muted">必填</small>
            </div>
            <p className="mt-1 text-[10px] leading-4 text-passive">
              工作区、过程记录、协作记忆和交付产物会保存在这个项目目录内。
              新目录会自动准备 Git 基线。
            </p>

            <div className="mt-3">
              <Field label="目标目录" hint="绝对路径" htmlFor={workspaceInput}>
                <div className="flex gap-1.5">
                  <input
                    value={workspaceRoot}
                    readOnly={mode === 'interview' && Boolean(interviewId)}
                    onChange={(event) => {
                      setWorkspaceRoot(event.target.value);
                      setSubmitError(null);
                    }}
                    placeholder={isApple ? '/Users/yourname/Projects/inspection' : 'D:\\projects\\inspection'}
                    id={workspaceInput} required data-new-run-destination=""
                    aria-invalid={Boolean(trimmedWorkspaceRoot && workspaceRootError)}
                    aria-describedby={`${workspaceInput}-hint`}
                    spellCheck={false}
                    autoComplete="off"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 font-mono text-[11px] text-ink transition-colors placeholder:text-passive focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/20"
                  />
                  {/*
                    原生选择框由桌面端或本地服务弹出：浏览器的 showDirectoryPicker()
                    拿不到绝对路径，而编排器要的正是能交给 git 的路径。
                  */}
                  {runtime?.canPickDirectory ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={picking || (mode === 'interview' && Boolean(interviewId))}
                      onClick={() => {
                        setPicking(true);
                        setSubmitError(null);
                        void pickDirectory()
                          .then((result) => {
                            // picked 由后端给，成功时一定有绝对路径
                            if (result?.picked && result.path) {
                              setWorkspaceRoot(result.path);
                              return;
                            }
                            // 取消是用户的正常操作，不要弹提示；
                            // 其它失败（平台不支持、弹窗起不来）要说清原因，
                            // 否则用户只知道「点了没反应」
                            if (result?.reason && result.reason !== 'cancelled') {
                              setSubmitError(
                                result.message ?? '目录选择框没有打开，请直接粘贴路径',
                              );
                            }
                          })
                          .finally(() => setPicking(false));
                      }}
                    >
                      {picking ? '选择中…' : '浏览…'}
                    </Button>
                  ) : null}
                </div>
              </Field>
              {workspaceRootError ? (
                <p id={`${workspaceInput}-hint`} className={cn("mt-1.5 text-[11px] leading-4", trimmedWorkspaceRoot ? "text-danger" : "text-muted")}>
                  {workspaceRootError}
                </p>
              ) : (
                <p id={`${workspaceInput}-hint`} className="mt-1.5 text-[11px] leading-4 text-muted">
                  规格保存在 .workflow-orchestrator，交付文件自动保存到 workflow-output。
                </p>
              )}
              <WorkspaceReadinessPanel probe={probe} disabled={Boolean(workspaceRootError) || submitting || interviewBusy}
                onInspect={() => void inspectWorkspace()} />
            </div>
          </Card>

        {mode === 'interview' && (
          <SpecInterviewPanel
            key={interviewId ?? 'new'}
            session={interview?.id === interviewId ? interview : null}
            locating={Boolean(interviewId)}
            busy={interviewBusy}
            canStart={Boolean(!readingFiles && text.trim() && designerId && !workspaceRootError && !preflightBlocked)}
            settings={<details className="new-run-disclosure"><IntakeSummary title="访谈模型" hint={designer?.label ?? '未配置'} /><div className="new-run-designer mt-3 grid gap-3">
              <label className="space-y-1.5 text-[12px] font-medium text-muted">
                <span>设计 Agent</span>
                <RoundedSelect value={designerId} onChange={(event) => choose('design', event.target.value)}
                  disabled={interviewBusy} className="block h-9 w-full rounded-lg border border-line bg-surface px-2.5 text-ink">
                  {!designerId && <option value="">暂无可用 Agent</option>}
                  {usableAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.label}</option>)}
                </RoundedSelect>
              </label>
              <AgentModelField agent={designer} value={designModel} onChange={(model) => choose('design', designerId, model)}
                reasoning={effort('design', designerId, designModel)}
                disabled={interviewBusy} label="规格模型" workspaceRoot={trimmedWorkspaceRoot} />
            </div></details>}
            onStart={() => void beginInterview()}
            onAnswer={answerInterview}
            onReset={resetInterview}
            onDeleted={(notice) => { resetInterview(); setInterviewNotice(notice || '访谈已删除。'); }}
            related={interview?.id === interviewId && interview && <SpecMeetings session={interview} onAdopt={setInterview} />}
          />
        )}
        <AcceptanceCaseEditor drafts={caseDrafts} onChange={setCaseDrafts} error={caseInput.error}
          onAdd={()=>{const id=++nextCase.current; setCaseDrafts(rows=>rows.length>=8?rows:[...rows,{id,scenario:'',path:'',field:'',expected:'',blocking:true}]);}} />
        </div>

        <div className="space-y-3">
      {!fromMeeting && !interviewId && <details className="new-run-disclosure" data-new-run-templates="" open={templateId ? true : undefined}><IntakeSummary title="复用工作流模板" hint={template?.name ?? '可选'} /><div className="pt-3">
        <label className="block text-sm font-semibold text-ink">
          工作流模板
          <RoundedSelect value={templateId ?? ''} disabled={delegated} onChange={(event) => chooseTemplate(event.target.value)}
            className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal text-ink">
            <option value="">不使用模板</option>
            {templateId && !templates.some(item=>item.id===templateId) && <option value={templateId}>
              {templatePreview?.name ?? (templatesLoading ? '正在读取…' : '模板不可用')}
            </option>}
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.nodeCount} 个节点</option>)}
          </RoundedSelect>
        </label>
        {!templateId && <p className="mt-2 text-xs text-muted">{delegated ? '模板沿用任务图。如需使用，请先切回固定分配。' : '可从已完成的运行详情另存模板。'}</p>}
        {templateId && <TemplatePreview preview={templatePreview} reload={reloadTemplatePreview} />}
      </div></details>}

          <Card className="p-4">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <Bot className="h-4 w-4 text-muted" strokeWidth={1.8} />
              执行 Agent
            </div>
            <p className="mt-1 text-[10px] leading-4 text-passive">
              {!runtime || loadingAgents
                ? '等待本地后端和 Agent 列表。'
                : runtime.runner === 'mock'
                  ? '当前是回放模式，不会真的调用 Agent。'
                  : usableAgents.length === 0
                    ? '后端未检测到受支持的本地 CLI。请安装并登录 Agent 后重新打开此页。'
                    : runtime.workspace === 'git'
                      ? '角色各司其职，执行任务在独立的 Git 工作区中运行。'
                      : '角色各司其职，当前运行使用本地隔离工作区。'}
            </p>

            {!templateId ? <Segmented ariaLabel="模型分配方式" fill className="mt-3" value={assignment}
              options={[{ value: 'fixed', label: '固定分配' }, { value: 'planner', label: 'PM 选模' }]}
              onChange={mode => { setAssignment(mode); setSubmitError(null); }} />
              : <p className="mt-2 text-xs text-muted">模板沿用既定任务图，使用固定分配。</p>}
            <ul className="new-run-assignments" aria-label="当前角色分配">
              {([['编排器',plannerAgentId,plannerModel],['实现',implementAgentId,implementModel],['审查',reviewAgentId,reviewModel]] as const).map(([role,id,model])=>{
                if (delegated && role !== '编排器') return null;
                const reuse=role==='编排器' && Boolean(template);
                const agent=reuse?undefined:usableAgents.find(a=>a.id===id);
                const label=reuse?'沿用模板任务图':agent?.label??'未配置';
                return <li key={role} data-run-assignment={role}>
                  <AgentAvatar agentId={agent?.id} src={agent?.logo} label={label} className="new-run-avatar" />
                  <div className="new-run-assignment-copy">
                    <div className="new-run-assignment-title"><span>{role}</span><strong>{label}</strong></div>
                    {agent&&<small title={model||agent.defaultModel||undefined}>{model||agent.defaultModel||'客户端默认模型'}
                      {role === '编排器' && effort('plan', id, model).value && ' · ' + effort('plan', id, model).value}</small>}
                  </div>
                </li>;
              })}
            </ul>
            <details className="new-run-disclosure" data-new-run-models=""><IntakeSummary title={delegated ? '调整 PM 编排器' : '调整角色与模型'} /><div className="mt-3 space-y-3">
              <AgentSelect
                label="编排器"
                hint="拆解任务图"
                useClientDepth={delegated}
                value={plannerAgentId}
                onChange={(agentId) => choose('plan', agentId)}
                model={plannerModel}
                reasoning={effort('plan', plannerAgentId, plannerModel)}
                onModelChange={(model) => choose('plan', plannerAgentId, model)}
                agents={usableAgents}
                workspaceRoot={trimmedWorkspaceRoot}
              />
              {!delegated && <>
              <AgentSelect
                label="实现"
                hint="写代码"
                value={implementAgentId}
                onChange={(agentId) => choose('implement', agentId)}
                model={implementModel}
                reasoning={effort('implement', implementAgentId, implementModel)}
                onModelChange={(model) => choose('implement', implementAgentId, model)}
                agents={implementers}
                workspaceRoot={trimmedWorkspaceRoot}
              />
              <AgentSelect
                label="审查"
                hint="独立核对"
                value={reviewAgentId}
                onChange={(agentId) => choose('review', agentId)}
                model={reviewModel}
                reasoning={effort('review', reviewAgentId, reviewModel)}
                onModelChange={(model) => choose('review', reviewAgentId, model)}
                agents={usableAgents}
                workspaceRoot={trimmedWorkspaceRoot}
              />
              </>}
              {preferenceError && <p role="status" className="text-[11px] text-warning">{preferenceError}</p>}
            </div></details>
            {delegated && <div className="mt-4">
              <ModelGrantEditor agents={usableAgents} grants={grants} workspaceRoot={trimmedWorkspaceRoot}
                replay={runtime?.runner === 'mock'} onChange={next => { setGrants(next); setSubmitError(null); }} />
            </div>}
          </Card>

          <Card className="p-4">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <SlidersHorizontal
                className="h-4 w-4 text-muted"
                strokeWidth={1.8}
              />
              {templateId ? '运行设置' : '分解设置'}
            </div>

            <ul className="new-run-settings-summary" aria-label="当前设置">
              <li>{templateId?'模板拆解':(granularityOptions.find(option=>option.value===granularity)?.label??'均衡')+'拆解'}</li>
              <li>{parallelism==='1'?'串行':'最多 '+parallelism+' 个并行'}</li>
              <li>{template || trial || reviewPlan || caseEnabled || requireApplication || delegated?'派发前确认':'不经人工确认'}</li>
              {requireApplication && <li>核对应用源码</li>}
              {caseEnabled&&<li>{caseDrafts.length} 项验收用例</li>}
            </ul>
            <details className="new-run-disclosure" data-new-run-settings=""><IntakeSummary title="调整拆解、并行与验收" /><div className="mt-4 space-y-4">
              {!templateId && <Field label="分解粒度" hint="规划偏好，不固定任务数量">
                <Segmented
                  options={granularityOptions}
                  value={granularity}
                  onChange={setGranularity}
                  ariaLabel="分解粒度"
                  fill
                />
              </Field>}

              <Field label="并行上限" hint="依赖和写入范围仍会限制并发">
                <Segmented
                  options={parallelismOptions.filter(option=>Number(option.value)<=8)}
                  value={parallelism}
                  onChange={setParallelism}
                  ariaLabel="并行上限"
                  fill
                />
              </Field>

              <details className="new-run-parallel-advanced" data-new-run-parallel-advanced>
                <IntakeSummary title="高并行选项" hint={advancedParallel ? '已选 ' + parallelism : undefined} />
                <div className="mt-2">
                  <Segmented options={parallelismOptions.filter(option=>Number(option.value)>8)} value={parallelism}
                    onChange={setParallelism} ariaLabel="高并行上限" fill />
                  <p className="mt-1 text-[11px] text-muted">仅在本机、CLI 配额和文件分工都允许时提高。16 或 32 不代表会同时跑满。</p>
                </div>
              </details>

              {!templateId && <Field label="审查轮次建议" hint="供编排器参考，不是强制上限">
                <Segmented
                  options={reviewOptions}
                  value={reviewRounds}
                  onChange={setReviewRounds}
                  ariaLabel="审查轮次建议"
                  fill
                />
              </Field>}
            </div>

            <label className="flex items-start gap-2 rounded-lg border border-line bg-surface mt-3 px-3 py-2.5 text-[12px] text-ink">
              <input className="mt-0.5 size-3.5 accent-accent" type="checkbox" checked={Boolean(template) || trial || reviewPlan || caseEnabled || requireApplication || delegated} disabled={Boolean(template) || trial || caseEnabled || requireApplication || delegated} onChange={(event) => setReviewPlan(event.target.checked)} />
              <span><strong className="font-medium">先核对任务草案</strong><span className="mt-0.5 block text-[10px] text-muted">{template ? '确认新草案之前，不调用执行 Agent。' : delegated ? '先预览每个任务的 CLI、模型和档位，由你确认后再执行。' : '交叉核对后，由你确认是否派发。'}</span></span>
            </label>
            <label className="mt-2 flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs text-ink">
              <input className="mt-0.5 size-3.5 accent-accent" type="checkbox" checked={requireApplication}
                disabled={runtime?.workspace !== 'git'} onChange={(event) => setApplicationChoice(event.target.checked)} />
              <span><strong className="font-medium">要求应用源码</strong>
                {runtime?.runner === 'mock' && requireApplication && <span className="mt-1 block text-muted">回放模式仅生成固定彩排清单，不会按实际需求开发，请使用空目录。</span>}
                {applicationChoice === undefined && requireApplication && <span className="ml-1 text-accent">按目标建议</span>}
                <span className="mt-1 block leading-5 text-muted">{runtime?.workspace !== 'git' ? '需要 Git 工作区。' :
                  '草案须声明入口，集成时核对实际源码。仅文档不放行，启动结果请到「运行与预览」查看。'}</span>
              </span>
            </label>
            <label className="mt-2 flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs text-ink">
              <input className="mt-0.5 size-3.5 accent-accent" type="checkbox" checked={artifactGate || caseEnabled} disabled={caseEnabled}
                onChange={(event) => setArtifactGate(event.target.checked)} />
              <span><strong className="font-medium">检查实现节点的交付文件</strong>
                <span className="mt-1 block leading-5 text-muted">放行前核对声明的文件已保存且非空，要求删除的文件已删除。缺少证据不放行；此项不验证业务逻辑。</span>
              </span>
            </label>
            </details>
            <section className="entry-readiness" aria-label="启动前核对">
              <div className="entry-ready-heading"><strong>启动前核对</strong><span>{readyItems.filter(item => item.ready).length} / {readyItems.length} 项就绪</span></div>
              <ul>{readyItems.map(({ label, ready }) => <li key={label} data-ready={ready}>
                {ready ? <CircleCheck aria-hidden="true" /> : <Circle aria-hidden="true" />}
                {label}<span className="sr-only">{ready ? '已就绪' : '未就绪'}</span>
              </li>)}</ul>
              <p id={`${workspaceInput}-readiness`} role="status">{firstUnready?.hint ?? '配置已就绪，可以创建本次运行。'}</p>
            </section>
            {(mode === 'direct' || finalSpec) && <Button
              aria-describedby={`${workspaceInput}-readiness`}
              className="mt-2 w-full"
              disabled={!canSubmit || submitting || interviewBusy || preflightBlocked || Boolean(workspaceRootError)}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '正在创建…' : template ? '创建模板草案' : trial ? '开始试运行任务拆解' : (finalSpec || meeting) ? '确认规格并开始拆解' : '开始拆解'}
              <ArrowRight className="h-4 w-4" strokeWidth={1.8} />
            </Button>}

            <p className="mt-2 text-[10px] leading-4 text-passive">
              {mode === 'interview' && !finalSpec
                ? '访谈使用所选设计 Agent 和规格模型。确认规格后进入 PM 分解。'
                : '开始拆解后，任务图和执行进度会显示在运行详情。'}
            </p>
          </Card>

          <Card className="p-4">
            <div className="flex items-center gap-2 text-[11px] font-medium text-muted">
              <FileText
                className="h-3.5 w-3.5 text-passive"
                strokeWidth={1.8}
              />
              输入建议
            </div>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-5 text-muted">
              <li>写清楚目标用户、核心场景和本期不做什么。</li>
              <li>把设计稿或需求文档中的关键信息写进文本框。</li>
              <li>约束越具体，任务拆分和依赖越稳定。</li>
            </ul>
          </Card>
        </div>
      </div>
      {!interviewId && <div className="mt-4 empty:hidden"><RecentInterviews limit={4} /></div>}
      <ol className="intake-route" aria-label="从规格到交付的流程">
        <li><span>01</span><div><strong>明确规格</strong><small>{template ? '选择模板和本次目标' : fromMeeting ? '沿用会议方案' : mode === 'direct' ? '粘贴文本或拖入规格' : '访谈确认目标与约束'}</small></div></li>
        <li><span>02</span><div><strong>{template ? '核对任务草案' : '拆成任务'}</strong><small>核对交付、依赖和验收</small></div></li>
        <li><span>03</span><div><strong>执行与交付</strong><small>跟进节点、审查与审批</small></div></li>
      </ol>

    </div>
  );
}
