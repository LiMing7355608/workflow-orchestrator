import { suggestsApplication } from '../../../core/src/application-intent';
import { AcceptanceCaseEditor, parseAcceptanceCases, type AcceptanceCaseDraft } from '../components/run/AcceptanceCaseEditor';
import { RoundedSelect } from '../components/ui/RoundedSelect';
import './entry-surfaces.css';
import './new-run-intake.css';
import { composeRunGoal, readRunSpec } from '../lib/run-spec';
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  Bot,
  FileText,
  FolderOpen,
  Info,
  Paperclip,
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
import { ReasoningBadge, ReasoningStrength } from '../components/agents/ReasoningBadge';
import { Notice, PageHeading } from '../components/ui/Workspace';
import { RecentInterviews } from '../components/run/RecentInterviews';
import { currentProbe, probeHints, updateProbes, workspaceKey } from '../lib/workspace-probes';
import { WorkspaceReadinessPanel } from '../components/run/WorkspaceReadinessPanel';
import { MeetingTeam } from '../components/run/MeetingTeam';
import { intakeTeam } from '../lib/meeting-team';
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
import { hasReaderPin, validReaderQuery, matchesReaderPin, documentReportHash } from '../lib/document-handoff';
import { reportLink } from '../lib/meeting-document';
import { cn } from '../lib/cn';
import { formatFileSize } from '../lib/format';
import { useApiResource } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';
import { useNewRunAgentStore } from '../lib/new-run-agent-store';
import type { AgentProfile, ModelGrants } from '../types/agent';
import { ModelGrantEditor } from '../components/run/ModelGrantEditor';
import { grantReadiness } from '../lib/model-grants';
import type { InterviewView, MeetingView } from '../types/operations';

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

export function NewRunPage() {
  usePageTitle('新建运行');
  const intakeRef = useRef<HTMLDivElement>(null);
  const submitErrorRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  useEffect(() => { if (submitError) submitErrorRef.current?.focus(); }, [submitError]);
  const [interviewNotice, setInterviewNotice] = useState('');
  const [inputMode, setMode] = useState<'interview' | 'direct'>('interview');
  const [meetingLoad, setMeetingLoad] = useState<{ id: string; room: MeetingView | null; hash?:string }>();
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
  const pinned=hasReaderPin(params), malformed=pinned && !validReaderQuery(params);
  const interviewId = pinned ? null : params.get('spec');
  const interviewRoot = params.get('project');
  const navigate = useNavigate();
  const fromMeeting = malformed ? null : params.get('meeting');
  const templateId = !pinned && !fromMeeting && !interviewId ? params.get('template') : null;
  const mode = fromMeeting || templateId ? 'direct' : inputMode;
  const { data: templates, loading: templatesLoading } = useApiResource(fetchWorkflowTemplates, []);
  const { preview: templatePreview, reload: reloadTemplatePreview } = useTemplatePreview(templateId);
  const template = templatePreview ?? templates.find((item) => item.id === templateId);
  const loadedMeeting = meetingLoad?.id === fromMeeting ? meetingLoad?.room : undefined;
  const invalidReaderPin = malformed || pinned && (!fromMeeting || Boolean(loadedMeeting && !matchesReaderPin(params,loadedMeeting,meetingLoad?.hash)));
  const meeting = !invalidReaderPin && loadedMeeting?.id === fromMeeting && loadedMeeting?.runHandoff && loadedMeeting.report ? loadedMeeting : undefined;
  const trial = meeting?.runHandoff === 'trial';
  const [granularity, setGranularity] = useState<Granularity>('medium');
  const [parallelism, setParallelism] = useState<Parallelism>('2');
  const [reviewRounds, setReviewRounds] = useState<ReviewRounds>('2');
  const [grants, setGrants] = useState<ModelGrants>({ implement: [], review: [] });
  const [artifactGate, setArtifactGate] = useState(false);
  const [applicationChoice, setApplicationChoice] = useState<boolean>();
  const [caseDrafts,setCaseDrafts]=useState<AcceptanceCaseDraft[]>([]);
  const nextCase=useRef(0);
  const caseInput=parseAcceptanceCases(caseDrafts);
  const caseEnabled=caseDrafts.length>0;
  const advancedParallel=Number(parallelism)>8;
  const [reasoningChoices, setReasoningChoices] = useState<Record<string, string | undefined>>({});

  function effort(role: 'design' | 'plan', agent: string, model: string) {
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
    void fetchMeeting(fromMeeting, controller.signal).then(async (room) => {
      const hash=pinned ? await documentReportHash(room?.report) : undefined;
      if (controller.signal.aborted) return;
      setMeetingLoad({ id: fromMeeting, room, hash });
      setSubmitError(null);
      if (room?.runHandoff && room.report) {
        setText('');
        setWorkspaceRoot(room.workspaceRoot);
      }
    });
    return () => controller.abort();
  }, [fromMeeting,pinned]);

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

  const { data: agents, loading: loadingAgents, reload: reloadAgents } = useApiResource(fetchAgents, []);
  const { data: runtime, loading: loadingRuntime, reload: reloadRuntime } = useApiResource(fetchRuntime, null);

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
  // An unavailable saved PM must be replaced explicitly, not by the next client in the list.
  const planner = usableAgents.find(agent => agent.id === (preferences.plan?.agentId || primary));
  const plannerAgentId = planner?.id ?? '';
  const designer = usableAgents.find(agent => agent.id === preferences.design?.agentId)
    ?? usableAgents.find(agent => agent.id === primary);
  const designerId = designer?.id ?? '';
  const designModel = canSelectModel(designer) ? preferences.design?.models[designerId] ?? '' : '';
  const plannerModel = canSelectModel(planner) ? preferences.plan?.models[plannerAgentId] ?? '' : '';
  const plannerEffort = effort('plan', plannerAgentId, plannerModel);
  const plannerLabel = planner?.label ?? (loadingAgents ? '读取中…' : '未配置');
  const plannerModelLabel = plannerModel || planner?.defaultModel || '客户端默认模型';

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
  const intake = intakeTeam(meeting, finalSpec ? interview?.meetings : undefined);
  const directGoal = composeRunGoal(text, attachments);
  const specification = templateId ? templatePreview?.name : fromMeeting ? meeting?.report : mode === 'direct' ? directGoal : finalSpec;
  const suggestedApp = !trial && suggestsApplication([text, specification].filter(Boolean).join('\n'));
  const requireApplication = runtime?.workspace === 'git' && (applicationChoice ?? suggestedApp);
  const grantError = !planner
    ? '请选择可用的 PM 编排器。'
    : templateId && (grants.implement.length > 1 || grants.review.length > 1)
      ? '复用模板时，实现和审查各保留一组模型。'
      : grantReadiness(grants, usableAgents);
  const rolesReady = !grantError;
  const canSubmit = Boolean(!invalidReaderPin && !caseInput.error && !readingFiles && specification && runtime && rolesReady);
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
      ? '请选择项目目录。'
      : !isAbsolutePath(trimmedWorkspaceRoot)
        ? '需要绝对路径，例如 ' + (isApple ? '/Users/yourname/Projects/calculator' : 'D:\\projects\\calculator')
        : null;

  const readyItems = [
    { label: '规格', ready: Boolean(specification && !readingFiles), hint: readingFiles ? '附件正在读取。' : templateId ? '请选择可用的工作流模板。' : fromMeeting ? '需要一份可用的会议方案。' : mode === 'interview' ? '请先确认访谈规格。' : '填写目标，或添加规格文件。' },
    { label: '目录', ready: !workspaceRootError && probe.phase === 'observed',
      hint: workspaceRootError ?? (probe.blocked && probe.phase === 'unavailable'
        ? '复查不可用，目录仍受阻。请稍后重新检查。' : probeHints[probe.phase]) },
    { label: '角色', ready: rolesReady, hint: grantError },
    { label: '服务', ready: Boolean(runtime), hint: '等待本地编排服务连接。' },
    ...(caseEnabled?[{label:'验收用例',ready:!caseInput.error,hint:caseInput.error}]:[]),
  ];
  // 可选的预检提示不遮住缺少角色、规格等实际阻塞原因。
  const firstUnready = readyItems.find(item => !item.ready && (item.label !== '目录' || workspaceRootError || preflightBlocked))
    ?? readyItems.find(item => !item.ready);

  // A blocked action must point to a real, keyboard-focusable input, even inside a disclosure.
  function focusRequirement() {
    const page = intakeRef.current;
    if (!page || !firstUnready) return;
    const overLimitRole = templateId
      ? grants.implement.length > 1 ? 'implement' : grants.review.length > 1 ? 'review' : undefined
      : undefined;
    const role = overLimitRole ?? (grantError?.startsWith('审查') || grantError?.startsWith('请为审查') ? 'review' : 'implement');
    const group = '[data-grant-role="' + role + '"]';
    const by = (sel: string) => page.querySelector<HTMLElement>(sel);
    let target: HTMLElement | null;
    switch (firstUnready.label) {
      case '目录': target = by('[data-new-run-destination]'); break;
      case '规格': target = by(templateId ? '[data-new-run-templates] select' : fromMeeting ? '[data-new-run-goal] a' : '[data-new-run-goal] textarea'); break;
      case '验收用例': {
        const caseNumber = Number(caseInput.error?.match(/^用例 (\d+)/)?.[1] ?? 1);
        const row = page.querySelectorAll('[data-acceptance-case]')[caseNumber - 1];
        const inputs = Array.from(row?.querySelectorAll<HTMLInputElement>('input:not([type=checkbox])') ?? []);
        target = inputs.find(input => !input.value.trim()) ?? inputs[0] ?? by('[data-new-run-cases] summary'); break;
      }
      case '服务': target = by('[data-reload-agents]'); break;
      default: target = !runtime || !usableAgents.length ? by('[data-reload-agents]') : !planner ? by('[data-new-run-models] select')
        : overLimitRole ? by(group + ' [data-grant-slot="' + (role === 'implement' ? 'I2' : 'R2') + '"] button[aria-label^="移除"]')
          ?? by(group + ' h4')
        : by(group + ' select') ?? by(group + ' [data-grant-edit]:not(:disabled)') ?? by(group + ' [data-grant-add]') ?? by(group + ' h4')
          ?? by('[data-new-run-grants] summary');
    }
    if (!target) return;
    for (let parent = target.parentElement; parent && parent !== page; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    target.focus();
  }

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
      sourceMeetingRevision: meeting?.revision,
      sourceMeetingUpdatedAt: pinned ? meeting?.updatedAt : undefined,
      sourceMeetingReportSha256: pinned ? meetingLoad?.hash : undefined,
      sourceMeetingRound: meeting?.focused?.number,
      sourceMeetingTrial: trial || undefined,
      reviewPlan: true,
      supervisorEnabled: true,
      requireApplication,
      requireDeliverables: template ? undefined : true,
      artifactGate: artifactGate || caseEnabled ? 'nonempty-files-v1' : undefined,
      acceptanceCases: caseEnabled ? caseInput.cases : undefined,
      specSettings: template ? undefined : { granularity, reviewRounds: Number(reviewRounds) },
      // 并行度是这次运行的属性，不是服务的属性
      concurrency: Number(parallelism),
      plannerAgentId,
      modelGrants: grants,
      roleModels: { plan: plannerModel || undefined },
      roleReasoning: { plan: plannerEffort.value },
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

  if(invalidReaderPin)return <div className="studio-page"><PageHeading title="新建运行"/><Notice tone="warning">计划书版本或交付条件已变化，未带入其他规格。<Link className="underline" to={fromMeeting?reportLink(fromMeeting):'/documents'}>重新查看计划书</Link></Notice></div>;

  return (
    <div ref={intakeRef} data-new-run-intake="" className="studio-page max-w-[1120px]">
      <PageHeading title="新建运行" />
      {interview?.lastReasoning && <div className="mb-2"><ReasoningBadge value={interview.lastReasoning} /></div>}

      {interviewNotice && <p role="status" className="mt-3 text-xs text-muted">{interviewNotice}</p>}
      <div className="new-run-grid mt-4">
        <div className="min-w-0 space-y-3">
        <Card className={cn('new-run-goal overflow-hidden', dragging && 'new-run-drop-active')} data-new-run-goal=""
          onDragOver={event => {
            if (fromMeeting || interviewId || interviewBusy || !event.dataTransfer.types.includes('Files')) return;
            event.preventDefault(); setDragging(true);
          }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={event => { if (event.dataTransfer.types.includes('Files')) handleDrop(event); }}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
            <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Sparkles aria-hidden="true" className="size-4 shrink-0 text-accent" strokeWidth={1.8} />
              {fromMeeting ? '会议设计规格' : '本次目标'}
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

          <div className="px-5 pt-4 pb-2">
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
              placeholder={template ? '可补充与模板不同的目标。' : fromMeeting ? '例如只验证离线录入和数据保存。' : mode === 'interview' ? '例如：我想做一个让室友记账的小工具。' : '粘贴已确认的功能、约束和验收条件。'}
              aria-label={fromMeeting ? '实验补充要求' : '产品设计规格'}
              className={cn('w-full resize-y border-0 bg-transparent p-0 text-[13px] leading-6 text-ink placeholder:text-passive focus:outline-none',
                fromMeeting ? 'min-h-[72px]' : mode === 'interview' ? 'min-h-[84px]' : 'min-h-[128px]')}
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

            </>}
            {error ? (
              <p role="alert" className="mt-2 text-[11px] text-danger">{error}</p>
            ) : null}

            {submitError ? (
              <div ref={submitErrorRef} tabIndex={-1} role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[11px] leading-5 text-danger">
                <Info
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.8}
                />
                <span>{submitError}</span>
              </div>
            ) : null}
          </div>

          {!fromMeeting && !interviewId && <div className="new-run-filebar">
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
              <Button type="button" variant="ghost" size="sm" disabled={readingFiles || interviewBusy}
                onClick={() => fileInputRef.current?.click()} title="添加或拖入 UTF-8 .md / .txt 文件；最多 6 个，每个 96 KiB">
                <Paperclip className="size-3.5" aria-hidden="true" />添加规格文件
              </Button>
              <span role="status" data-spec-read-status="" className="text-xs text-muted">{readingFiles ? '读取中…'
                : mode === 'interview' && attachments.length ? '附件仅用于直接规格，不会发送到访谈。'
                : dragging ? '松开以导入规格' : '拖入或选取 .md / .txt'}</span>
            </div>}
        </Card>
          <Card className="new-run-path p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <label htmlFor={workspaceInput} className="inline-flex items-center gap-2 text-[13px] font-semibold text-ink">
                  <FolderOpen className="size-4 text-accent" aria-hidden="true" />项目目录
                </label>
                <span className="text-[11px] text-muted">必填 · 绝对路径</span>
              </div>
              <div className="mt-2 flex gap-1.5">
                  <input
                    value={workspaceRoot}
                    readOnly={mode === 'interview' && Boolean(interviewId)}
                    onChange={event => { setWorkspaceRoot(event.target.value); setSubmitError(null); }}
                    placeholder={isApple ? '/Users/yourname/Projects/inspection' : 'D:\\projects\\inspection'}
                    id={workspaceInput} required data-new-run-destination=""
                    aria-invalid={Boolean(trimmedWorkspaceRoot && workspaceRootError)}
                    aria-describedby={workspaceInput + '-hint'} spellCheck={false} autoComplete="off"
                    className="studio-control min-w-0 flex-1 font-mono text-xs"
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
              <p id={workspaceInput + '-hint'} className={cn('mt-1.5 text-xs leading-5', trimmedWorkspaceRoot && workspaceRootError ? 'text-danger' : 'text-muted')}>
                {workspaceRootError || <>交付存入 <code>workflow-output</code>，新目录会初始化 Git。</>}
              </p>
              <WorkspaceReadinessPanel probe={probe} disabled={Boolean(workspaceRootError) || submitting || interviewBusy}
                onInspect={() => void inspectWorkspace()} />
          </Card>

        {mode === 'interview' && (
          <SpecInterviewPanel
            key={interviewId ?? 'new'}
            session={interview?.id === interviewId ? interview : null}
            locating={Boolean(interviewId)}
            busy={interviewBusy}
            canStart={Boolean(!readingFiles && text.trim() && designerId && !workspaceRootError && !preflightBlocked)}
            startHint={!text.trim() ? '先写下本次目标' : workspaceRootError || (preflightBlocked ? '先处理目录预检' : !designerId ? '暂无可用的访谈 Agent' : undefined)}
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
        {(mode === 'direct' || finalSpec) && <section className="new-run-next" aria-label="启动前核对">
          <div id={workspaceInput + '-readiness'} role="status">
            {firstUnready ? <>{firstUnready.hint} {(!canSubmit || workspaceRootError || preflightBlocked) &&
              <button type="button" className="new-run-locate" onClick={focusRequirement}>去处理</button>}</> : '可以开始拆解。'}
          </div>
          <Button
              aria-describedby={`${workspaceInput}-readiness`}
              className="shrink-0"
              disabled={!canSubmit || submitting || interviewBusy || preflightBlocked || Boolean(workspaceRootError)}
              onClick={() => void handleSubmit()}
            >
              {submitting ? '正在创建…' : template ? '创建模板草案' : trial ? '开始试运行任务拆解' : (finalSpec || meeting) ? '确认规格并开始拆解' : '开始拆解'}
              <ArrowRight className="h-4 w-4" strokeWidth={1.8} />
            </Button></section>}
        </div>

        <div className="space-y-3">
          <MeetingTeam {...intake} />
          <Card className="min-w-0 p-4" data-pm-selection="">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                <Bot aria-hidden="true" className="size-4 text-accent" strokeWidth={1.8} />
                执行配置
              </h2>
              <span className="text-xs font-medium text-accent">PM 选模</span>
            </header>
            <p className="mt-1.5 text-xs leading-5 text-muted">
              {templateId
                ? '沿用模板任务图，不重新拆解。PM 全程监督，开工及最终交付由你确认。'
                : 'PM 全程监督；开工及最终交付由你确认。'}
            </p>
            <details className="new-run-disclosure new-run-planner" data-new-run-models=""
              open={!loadingAgents && runtime && usableAgents.length > 0 && !planner ? true : undefined}>
              <summary title="调整 PM 编排器" data-run-assignment="编排器">
                <AgentAvatar agentId={planner?.id} src={planner?.logo} label={plannerLabel} className="new-run-avatar" />
                <span className="new-run-planner-copy">
                  <span className="new-run-planner-name"><span>编排器</span><strong>{plannerLabel}</strong></span>
                  {planner && <span className="new-run-planner-meta">
                    <span title={plannerModelLabel}>{plannerModelLabel}</span>
                    {plannerEffort.value && <span className="inline-flex items-center gap-1" title="思考深度">
                      <ReasoningStrength level={plannerEffort.value} />{plannerEffort.value}
                    </span>}
                  </span>}
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
              </summary>
              <div className="space-y-3 border-t border-line pt-3">
                <label className="block space-y-1.5 text-xs font-medium text-muted">
                  <span>PM 编排器</span>
                  <RoundedSelect aria-label="编排器" value={plannerAgentId} disabled={!usableAgents.length || submitting}
                    className="studio-control w-full text-xs text-ink"
                    onChange={event => { choose('plan', event.target.value); setSubmitError(null); }}>
                    {!planner && <option value="" disabled>{usableAgents.length ? '请重新选择编排器' : '暂无可用 Agent'}</option>}
                    {usableAgents.map(agent => <option key={agent.id} value={agent.id}>
                      {agent.label}{agent.availability !== 'ready' && '（已安装）'}
                    </option>)}
                  </RoundedSelect>
                </label>
                {planner && <AgentModelField agent={planner} label="编排器模型" value={plannerModel} disabled={submitting}
                  onChange={model => { choose('plan', plannerAgentId, model); setSubmitError(null); }}
                  reasoning={plannerEffort} useClientDepth workspaceRoot={trimmedWorkspaceRoot} />}
              </div>
            </details>
            {preferenceError && <p role="status" className="mt-2 text-xs text-warning">{preferenceError}</p>}
            {loadingAgents || loadingRuntime ? (
              <p role="status" className="mt-2 text-xs leading-5 text-muted">正在读取本机的 Agent…</p>
            ) : !runtime || !usableAgents.length ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <p role="status">{!runtime ? '未连接本地服务。' : '暂无可用 Agent，请先启用客户端。'}</p>
                <Button data-reload-agents="" size="sm" variant="secondary" onClick={() => { void reloadRuntime(); void reloadAgents(); }}>
                  重新读取
                </Button>
              </div>
            ) : (
              <fieldset className="mt-2 min-w-0" disabled={submitting}>
                {!planner && <p role="status" className="mb-2 text-xs text-warning">上次使用的编排器不可用，请重新选择。</p>}
                {runtime.runner === 'mock' && <p role="status" className="mb-2 text-xs text-muted">回放模式仅演示分配，不调用真实 Agent。</p>}
                <details className="new-run-disclosure" data-new-run-grants="">
                  <IntakeSummary title="模型授权" hint={grants.implement.length || grants.review.length
                    ? '实现 ' + grants.implement.length + ' · 审查 ' + grants.review.length : '拆解前必选'} />
                  <ModelGrantEditor agents={usableAgents} grants={grants} workspaceRoot={trimmedWorkspaceRoot}
                  template={Boolean(templateId)} replay={runtime.runner === 'mock'}
                  onChange={next => { setGrants(next); setSubmitError(null); }} />
                </details>
              </fieldset>
            )}
          </Card>

          <div className="new-run-options">
{!fromMeeting && !interviewId && <details className="new-run-disclosure" data-new-run-templates="" open={templateId ? true : undefined}><IntakeSummary title="复用工作流模板" hint={template?.name ?? '可选'} /><div className="pt-3">
        <label className="block text-sm font-semibold text-ink">
          工作流模板
          <RoundedSelect value={templateId ?? ''} disabled={submitting} onChange={(event) => chooseTemplate(event.target.value)}
            className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal text-ink">
            <option value="">不使用模板</option>
            {templateId && !templates.some(item=>item.id===templateId) && <option value={templateId}>
              {templatePreview?.name ?? (templatesLoading ? '正在读取…' : '模板不可用')}
            </option>}
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.nodeCount} 个节点</option>)}
          </RoundedSelect>
        </label>
        {!templateId && <p className="mt-2 text-xs text-muted">可从已完成的运行详情另存模板。</p>}
        {templateId && <TemplatePreview preview={templatePreview} reload={reloadTemplatePreview} />}
      </div></details>}
            <details className="new-run-disclosure" data-new-run-settings=""><IntakeSummary title="运行设置"
              hint={(templateId ? '沿用模板' : (granularityOptions.find(option=>option.value===granularity)?.label ?? '均衡') + '拆解')
                + ' · ' + (parallelism === '1' ? '串行' : '最多 ' + parallelism + ' 个并行')} /><div className="mt-3 space-y-4">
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

            <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted">
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
              派发前确认任务草案、模型和档位。
            </p>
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
            <details className="new-run-disclosure" data-new-run-cases="">
              <IntakeSummary title="验收用例" hint={caseInput.error ? '需修正' : caseDrafts.length ? caseDrafts.length + ' 项' : '可选'} />
              <AcceptanceCaseEditor drafts={caseDrafts} onChange={setCaseDrafts} error={caseInput.error}
                onAdd={()=>{const id=++nextCase.current; setCaseDrafts(rows=>rows.length>=8?rows:[...rows,{id,scenario:'',path:'',field:'',expected:'',blocking:true}]);}} />
            </details>
          </div>
        </div>
      </div>
      {!interviewId && <div className="mt-4 empty:hidden"><RecentInterviews limit={4} /></div>}

    </div>
  );
}
