/* ===========================================================================
 * Smart Library OS V2 · 馆员工作台复用模块（workbench.mjs）
 * ---------------------------------------------------------------------------
 * 面向六页复用的无构建 ES Module（无外部依赖，全部本地）。
 * 对外导出（供 v2/ui/dashboard.mjs、circulation.mjs 及后续管理页复用）：
 *   1. createFilterForm   —— 统一筛选提交（Enter/按钮）、清除、状态回显
 *   2. createNotice       —— 统一状态提示（成功/失败/信息，稳定错误码与 requestId）
 *   3. createDialogManager —— 对话框焦点圈闭、Esc 关闭、焦点返回触发处
 *   4. renderDataStates   —— 加载/空/失败三态与表格交互的统一渲染
 *   5. createLineChart / createBarChart —— 键盘可导航的 SVG 图表（等价数据表入口）
 *   6. createHeatmapGrid / createRankingList / createRatioList —— 原生按钮化图表
 *   7. createTransport    —— 同源 API 传输（超时预算、Idempotency-Key、错误归一）
 *   8. createBaselineEngine —— 内置“基线模拟库”（样稿预览零后端可运行）
 *   9. STATE_COPY / COMPONENT_STATES —— 三态统一文案与组件态登记（推广管理页用）
 * 冻结约束：不读取机器时钟推断业务状态；不引入网络资源；不改已冻结验收条件。
 * =========================================================================== */

/* ───────────────────────── 0. 通用工具 ───────────────────────── */

export function el(tag, attrs = {}, ...rest) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue; // preserve empty value
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'html') node.innerHTML = v; // 仅用于静态模板，不接受外部数据
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, String(v));
  }
  const children = rest.flat(Infinity);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function fmtInt(value) {
  if (value === null || value === undefined) return '—';
  return Number(value).toLocaleString('zh-CN');
}

export function fmtRatio(value, { percent = true } = {}) {
  if (value === null || value === undefined) return '—（分母为 0）';
  return percent ? `${(value * 100).toFixed(2)}%` : String(value);
}

export function fmtCardValue(card) {
  if (!card || card.status === 'FILTER_NOT_APPLICABLE') return '不适用';
  if (card.value === null || card.value === undefined) return '—';
  if (card.unit === '比率') return `${(card.value * 100).toFixed(2)}%`;
  if (Math.abs(card.value - Math.round(card.value)) > 1e-9) return String(card.value);
  return Number(card.value).toLocaleString('zh-CN');
}

const DAY_MS = 86400000;

/** 纯历法日加减，不构造 Date 读机器时钟（G-11 / V-15）。 */
export function addDays(day, n) {
  const total = Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS) + n;
  const z = total + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const yy = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const dd = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mm = mp + (mp < 10 ? 3 : -9);
  return `${String(yy + (mm <= 2 ? 1 : 0)).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function nextMonthStart(day) {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

export function isoWeekday(day) {
  const epochDays = Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS);
  return (((epochDays + 3) % 7) + 7) % 7 + 1; // 1970-01-01 为周四
}

export function isValidIsoTimestamp(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

export function makeIdempotencyKey(prefix = 'ui') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/* ───────────────────────── 1. 统一三态文案与组件态登记 ───────────────────────── */

/** 六页统一三态文案（V2 计划 §5：统一三态文案）。 */
export const STATE_COPY = {
  loading: (name) => `正在加载「${name}」…`,
  empty: (name, extra = '') =>
    `「${name}」当前筛选条件下无数据（服务端返回空集 / total = 0）${extra}。可点击“清除筛选”或调整阅览区、分类、读者类型后重试。`,
  error: (name) => `「${name}」加载失败，本次不显示旧数据。请核对下方稳定错误码与 requestId 后重试。`,
  retry: '重试',
  naItem: (params) => `服务端判定该条目不适用（FILTER_NOT_APPLICABLE），不适用参数：${params || '—'}；按契约不伪造为 0。`,
};

/** 组件状态登记：推广到管理页（书目/馆藏册/读者/库存）所需的最小状态集。 */
export const COMPONENT_STATES = [
  { component: '按钮 .btn', states: ['default', 'hover', 'active', 'focus-visible', 'disabled', 'primary/danger-plain/warn-plain/ghost/link 变体', 'sm 尺寸'] },
  { component: '输入与下拉 .input/.select', states: ['default', 'hover', 'focus', 'invalid（内联错误文案）', 'disabled'] },
  { component: '筛选卡 .filter-card', states: ['编辑中', '提交中（busy，双按钮禁用）', '已应用（状态行 + 生效筛选 chips）', '恢复默认', '非法日期内联错误'] },
  { component: '指标卡 .kpi-card', states: ['ready（数值+口径标签+统计时点）', '可下钻（hover/focus 提示）', '不适用 FILTER_NOT_APPLICABLE', '加载骨架', '失败（重试）'] },
  { component: '图表区块 .chart-block', states: ['ready', 'loading 骨架', 'empty 空集', 'error（稳定错误码+requestId+重试）', '等价数据表展开/收起', '键盘漫游焦点点', '热力单元格 selected'] },
  { component: '表格 .sl-table', states: ['ready（斑马/hover/行内操作）', 'loading', 'empty', 'error+重试', '横向滚动包裹（窄视口）'] },
  { component: '提示 .notice', states: ['success', 'error（错误码+HTTP+requestId+幂等键）', 'info', '可关闭', 'aria-live 语义'] },
  { component: '对话框 .sl-dialog', states: ['open（焦点入标题）', 'Tab 圈闭', 'Esc 关闭', '焦点返回触发处', '内部加载/空/失败三态'] },
  { component: '导航 .sl-nav', states: ['当前页 aria-current', 'hover', '未改版占位（disabled + 说明）'] },
];

/* ───────────────────────── 2. 状态提示（notice）───────────────────────── */

export function createNotice(container, { assertiveError = true } = {}) {
  function show(model = {}) {
    container.textContent = '';
    const type = model.type || 'info';
    const role = type === 'error' && assertiveError ? 'alert' : 'status';
    const head = el('div', { class: 'notice-head' });
    const title = el('span', { class: 'notice-title', tabindex: '-1', text: model.title || '' });
    head.append(title);
    if (model.code) head.append(el('span', { class: 'tag tag--lost', text: model.code }));
    if (model.conflict) head.append(el('span', { class: 'tag tag--damaged', text: 'HTTP 409 · 数据未变更' }));
    if (model.replayed) head.append(el('span', { class: 'tag tag--ok', text: 'Idempotent-Replayed: true' }));
    if (model.mock) head.append(el('span', { class: 'tag tag--withdrawn', text: '样稿回执 · 未写入真实服务' }));
    head.append(el('button', {
      class: 'notice-close', type: 'button', 'aria-label': '关闭提示', text: '×',
      onclick: () => clear(),
    }));
    const box = el('div', { class: `notice notice--${type}`, role, 'data-testid': model.testid || (type === 'error' ? 'error-notice' : 'success-notice') });
    box.append(head);
    if (model.detail) box.append(el('p', { class: 'notice-text', text: model.detail }));
    if (model.errorText) box.append(el('p', { class: 'notice-text', text: model.errorText }));
    if (model.lines && model.lines.length) {
      box.append(el('ul', { class: 'notice-lines' }, model.lines.map((line) => el('li', { text: line }))));
    }
    if (model.meta && model.meta.length) {
      box.append(el('div', { class: 'notice-meta' }, model.meta.map((m) => el('span', { text: m }))));
    }
    container.append(box);
    title.focus({ preventScroll: false });
    return box;
  }
  function clear() { container.textContent = ''; }
  return { show, clear, get el() { return container; } };
}

/** 稳定错误码 → 中文解释（与签收版 api.ts explainError 同口径，供六页复用）。 */
export function explainErrorCode(err) {
  const code = err && err.code;
  const status = err && err.status;
  switch (code) {
    case 'FILTER_NOT_APPLICABLE': {
      const d = err.details || {};
      const params = (d.notApplicableParameters || []).join('、') || d.parameter || '部分参数';
      const mid = d.metricId ? `（指标 ${d.metricId}）` : '';
      return `服务端判定参数「${params}」对当前端点或指标${mid}不适用（FILTER_NOT_APPLICABLE）。按契约“不适用不等于忽略”，服务端整体返回 422 而不静默丢弃参数。请调整不适用维度。`;
    }
    case 'METRIC_NOT_DRILLABLE':
      return '该指标按契约不提供明细下钻（METRIC_NOT_DRILLABLE），服务端返回 422。请改下钻其分子或分母指标。';
    case 'COPY_NOT_AVAILABLE':
      return '该馆藏册当前不在可借状态（可能已被借出、遗失、损坏或注销）。请刷新馆藏册列表后重试。';
    case 'READER_RESTRICTED':
      return '该读者处于馆员设置的受限状态。逾期不会自动限制读者；可在“读者档案”中解除受限后重试。';
    case 'READER_LIMIT_REACHED':
      return '读者当前在借数量已达到可借上限。请先归还部分图书或调整读者可借上限档案。';
    case 'LOAN_ALREADY_RETURNED':
      return '该借阅单已经归还，重复归还被拒绝且业务数据未发生变化。';
    case 'ILLEGAL_TRANSITION':
      return '当前册件状态不允许执行此操作，数据未改变。';
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return '同一幂等键已用于不同请求体，已按冲突拒绝；请使用新幂等键提交新业务。';
    case 'IDEMPOTENCY_IN_PROGRESS':
      return '相同幂等键的请求仍在处理中，本次并发请求被拒绝，未产生重复记录。';
    case 'BUSINESS_TIME_OUT_OF_RANGE':
      return '业务时间晚于数据集截止时刻 2026-11-30T23:59:59+08:00，已被拒绝且未写入。';
    case 'BUSINESS_TIME_OUT_OF_ORDER':
      return '归还业务时间早于该借阅的借出时间（或早于册件最近一次状态事件），状态台账将不可回放，已被拒绝且未写入。';
    case 'SNAPSHOT_RANGE_EXCEEDED':
      return '筛选终点晚于允许的快照区间（endDate 最大为 2026-12-01）。';
    case 'VALIDATION_ERROR':
      return '参数校验未通过（422 VALIDATION_ERROR）。请核对参数名、格式与契约版本。';
    case 'NOT_FOUND':
      return '请求的资源不存在（404 NOT_FOUND），请核对 ID。';
    case 'REQUEST_TIMEOUT':
      return `客户端超时（未收到服务端任何 HTTP 状态码，绝非 HTTP 5xx 响应）：已等待超过超时预算 ${err.timeoutMs || 3000} ms 后由浏览器中止连接。仅凭客户端超时无法判定是后端性能问题还是挂起故障，请对照服务端日志确认。`;
    case 'NETWORK_UNREACHABLE':
      return '连接层失败（未收到 HTTP 响应，区别于后端 5xx 响应和客户端超时）：本机 API 服务未启动、已停止或连接被重置。';
    default:
      if (status >= 500) {
        return `已收到后端返回的 HTTP ${status} 错误响应（服务端明确报告失败，非客户端超时）：请凭 requestId（${err.requestId || '—'}）核查服务端日志；恢复后点击“重试”即可清除本错误态。`;
      }
      return (err && err.message) || '请求失败';
  }
}

export function errorCategory(err) {
  if (!err) return 'other';
  if (err.code === 'FILTER_NOT_APPLICABLE') return 'filter-na';
  if (err.code === 'METRIC_NOT_DRILLABLE') return 'not-drillable';
  if (err.kind === 'timeout' || err.code === 'REQUEST_TIMEOUT') return 'client-timeout';
  if (err.kind === 'network' || err.code === 'NETWORK_UNREACHABLE') return 'network-unreachable';
  if (err.status >= 500) return 'server-5xx';
  if (err.status === 409) return 'conflict-409';
  if (err.status === 422) return 'validation-422';
  if (err.status === 404) return 'not-found-404';
  return 'other';
}

export function errorCategoryLabel(err) {
  const map = {
    'server-5xx': '后端 5xx 错误响应（已收到 HTTP 响应）',
    'client-timeout': '客户端超时超预算（未收到 HTTP 响应，疑似性能不足或挂起）',
    'network-unreachable': '网络/连接不可达（服务未启动或连接被重置）',
    'filter-na': '服务端不支持该筛选/下钻维度（FILTER_NOT_APPLICABLE）',
    'not-drillable': '该指标不支持明细下钻（METRIC_NOT_DRILLABLE）',
    'conflict-409': '业务状态冲突（HTTP 409，数据未变更）',
    'validation-422': '请求参数校验错误（HTTP 422）',
    'not-found-404': '资源不存在（HTTP 404）',
    other: '请求失败',
  };
  return map[errorCategory(err)] || map.other;
}

export function toApiError(err) {
  if (err && err.name === 'SlApiError') return err;
  const e = new Error(String((err && err.message) || err || '未知错误'));
  e.name = 'SlApiError';
  e.status = 0;
  e.code = 'UNKNOWN_ERROR';
  e.requestId = 'unknown';
  e.details = null;
  return e;
}

/* ───────────────────────── 3. 统一筛选提交 ───────────────────────── */

/**
 * 统一筛选表单：Enter 或“应用筛选”提交一次；“清除筛选”恢复默认并重新加载。
 * 状态行（aria-live）回显已提交筛选；提交期间双按钮禁用（可预期）。
 */
export function createFilterForm(form, { statusEl, defaults = {}, maxEndDate = '2026-12-01', onApply, onClear }) {
  const inputs = {};
  for (const name of ['startDate', 'endDate', 'zoneId', 'categoryId', 'readerType']) {
    inputs[name] = form.querySelector(`[name="${name}"]`);
  }
  const submitBtn = form.querySelector('button[type="submit"]');
  const clearBtn = form.querySelector('[data-role="clear-filters"]');
  const applyLabel = () => (submitBtn ? submitBtn.textContent.trim() : '应用筛选');

  function readValues() {
    const v = {};
    for (const [k, input] of Object.entries(inputs)) v[k] = input ? input.value.trim() : '';
    return v;
  }

  function writeValues(values) {
    for (const [k, input] of Object.entries(inputs)) if (input) input.value = values[k] || '';
  }

  function setStatus(message, { ok = false, chips = [] } = {}) {
    if (!statusEl) return;
    statusEl.textContent = '';
    if (message) statusEl.append(el('span', { class: ok ? 'ok-tag' : '', text: message }));
    if (chips.length) {
      statusEl.append(el('span', { class: 'filter-chips' }, chips.map((c) => el('span', { class: 'filter-chip', text: c }))));
    }
  }

  function setBusy(busy) {
    if (submitBtn) { submitBtn.disabled = busy; submitBtn.setAttribute('aria-busy', busy ? 'true' : 'false'); }
    if (clearBtn) clearBtn.disabled = busy;
  }

  function validate(values) {
    const errors = [];
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    for (const key of ['startDate', 'endDate']) {
      const raw = values[key];
      if (raw && (!dateRe.test(raw) || Number.isNaN(Date.parse(raw+'T00:00:00Z')) || new Date(raw+'T00:00:00Z').toISOString().slice(0,10)!==raw)) errors.push(`${key === 'startDate' ? '开始日期' : '结束日期'}格式应为 YYYY-MM-DD（当前：${raw}）`);
    }
    if (values.startDate && values.endDate && values.startDate >= values.endDate) {
      errors.push('结束日期（不含）应晚于开始日期（左闭右开区间）');
    }
    if (values.endDate && values.endDate > maxEndDate) {
      errors.push(`结束日期超出契约上限 ${maxEndDate}（服务端将返回 422 SNAPSHOT_RANGE_EXCEEDED）`);
    }
    return errors;
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = readValues();
    const errors = validate(values);
    if (errors.length) {
      setStatus(`筛选未提交：${errors.join('；')}`);
      return;
    }
    setBusy(true);
    setStatus('正在按当前筛选刷新全部分区…');
    Promise.resolve(onApply(values))
      .then(() => {
        const chips = [
          `区间 [${values.startDate || '不限'}, ${values.endDate || '默认 2026-12-01'}）`,
          `阅览区：${values.zoneId || '全部'}`,
          `分类：${values.categoryId || '全部'}`,
          `读者类型：${values.readerType || '全部'}`,
        ];
        setStatus('筛选已更新', { ok: true, chips });
      })
      .catch((err) => {
        const e = toApiError(err);
        setStatus(`筛选提交失败：${e.code || 'UNKNOWN_ERROR'}；${explainErrorCode(e)} · 请求号 ${e.requestId || 'unknown'}`);
      })
      .finally(() => setBusy(false));
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      const values = { ...defaults };
      writeValues(values);
      setBusy(true);
      setStatus('已恢复默认筛选，正在刷新…');
      Promise.resolve(onClear ? onClear(values) : onApply(values))
        .then(() => setStatus('已恢复默认筛选（区间 [2026-11-01, 2026-12-01），全部维度）。', { ok: true }))
        .catch((err) => {
          const e = toApiError(err);
          setStatus(`恢复默认失败：${e.code || 'UNKNOWN_ERROR'}；${explainErrorCode(e)} · 请求号 ${e.requestId || 'unknown'}`);
        })
        .finally(() => setBusy(false));
    });
  }

  return {
    readValues,
    writeValues,
    setBusy,
    setStatus,
    applyNow: () => form.requestSubmit ? form.requestSubmit() : submitBtn && submitBtn.click(),
  };
}

/* ───────────────────────── 4. 对话框与焦点返回 ───────────────────────── */

export function createDialogManager(root) {
  let active = null;
  let lastTrigger = null;

  function focusables(container) {
    return [...container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((n) => n.offsetParent !== null || n === document.activeElement);
  }

  function onKeydown(event) {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const list = focusables(active.dialog);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!active.dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function open({ kicker = '', title = '', build, source = null, width }) {
    close(true);
    lastTrigger = source && source.focus ? source : document.activeElement;
    const backdrop = el('div', { class: 'sl-dialog-backdrop' });
    const dialog = el('div', {
      class: 'sl-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sl-dialog-title',
      ...(width ? { style: `width:min(${width},100%)` } : {}),
    });
    const titleId = 'sl-dialog-title';
    const head = el('div', { class: 'sl-dialog-head' });
    const headText = el('div', {});
    if (kicker) headText.append(el('div', { class: 'sl-dialog-kicker', text: kicker }));
    const titleNode = el('h2', { class: 'sl-dialog-title', id: titleId, tabindex: '-1', text: title });
    headText.append(titleNode);
    head.append(headText);
    const actions = el('div', { class: 'sl-dialog-actions' });
    actions.append(el('button', { class: 'btn btn--sm', type: 'button', text: '关闭 (Esc)', onclick: () => close() }));
    head.append(actions);
    const body = el('div', { class: 'sl-dialog-body' });
    const foot = el('div', { class: 'sl-dialog-foot' });
    dialog.append(head, body, foot);
    backdrop.append(dialog);
    root.append(backdrop);
    active = { backdrop, dialog, body, foot };
    document.addEventListener('keydown', onKeydown, true);
    document.body.style.overflow = 'hidden';
    let focusTarget = titleNode;
    if (typeof build === 'function') {
      const result = build(body, { setFoot: (nodes) => { foot.textContent = ''; foot.append(...[].concat(nodes)); } });
      if (result && result.focus) focusTarget = result.focus;
    }
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) e.stopPropagation(); });
    requestAnimationFrame(() => focusTarget.focus({ preventScroll: false }));
    return { close, dialog, body, foot, title: titleNode };
  }

  function close(silent = false) {
    if (!active) return;
    document.removeEventListener('keydown', onKeydown, true);
    document.body.style.overflow = '';
    const { backdrop } = active;
    active = null;
    backdrop.remove();
    if (!silent && lastTrigger && document.contains(lastTrigger)) {
      lastTrigger.focus({ preventScroll: false });
    }
    lastTrigger = null;
  }

  return { open, close, get isOpen() { return Boolean(active); } };
}

/* ───────────────────────── 5. 三态渲染与表格 ───────────────────────── */

/**
 * 统一数据区块三态渲染：loading / empty / error / ready。
 * ready 时由调用方填充内容（content() 返回节点）。
 */
export function renderDataStates(container, opts) {
  const {
    name, status, error = null, skeleton = 'chart',
    emptyExtra = '', onRetry = null, content = null,
    testid = null,
  } = opts;
  container.textContent = '';
  const attrs = testid ? { 'data-testid': testid } : {};
  if (status === 'loading') {
    const lines = skeleton === 'kpi'
      ? ['w-40 h-kpi', 'w-60', 'w-80']
      : skeleton === 'table' ? ['w-80', 'w-60', 'w-80', 'w-40'] : ['w-60', 'w-80', 'w-40'];
    container.append(el('div', { class: 'state-block', 'aria-live': 'polite', ...attrs },
      el('div', { class: 'state-title', text: STATE_COPY.loading(name) }),
      el('div', { class: 'skeleton' }, lines.map((c) => el('div', { class: `skeleton-line ${c}` }))),
    ));
    return;
  }
  if (status === 'error') {
    const e = toApiError(error);
    const block = el('div', { class: 'state-block state-block--error', role: 'alert', ...attrs });
    block.append(el('span', { class: 'state-title', text: `${STATE_COPY.error(name)}` }));
    block.append(el('span', { class: 'state-desc', text: explainErrorCode(e) }));
    block.append(el('span', { class: 'state-meta', text: `code: ${e.code || '—'} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'} · ${errorCategoryLabel(e)}` }));
    if (onRetry) {
      const actions = el('div', { class: 'state-actions' });
      actions.append(el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: STATE_COPY.retry, onclick: onRetry }));
      block.append(actions);
    }
    container.append(block);
    return;
  }
  if (status === 'empty') {
    container.append(el('div', { class: 'state-block state-block--empty', 'aria-live': 'polite', ...attrs },
      el('span', { class: 'state-title', text: '空数据（非错误）' }),
      el('span', { class: 'state-desc', text: STATE_COPY.empty(name, emptyExtra) }),
    ));
    return;
  }
  if (typeof content === 'function') {
    const wrap = el('div', attrs);
    wrap.append(content());
    container.append(wrap);
    return;
  }
  container.append(content());
}

/** 表格构建器：列定义 + 行数据 → table.sl-table（原生表格，键盘/读屏友好）。 */
export function buildTable({ columns, rows, caption = '', emptyText = '无数据' }) {
  if (!rows.length) {
    return el('div', { class: 'state-block state-block--empty' },
      el('span', { class: 'state-title', text: emptyText }));
  }
  const table = el('table', { class: 'sl-table' });
  if (caption) table.append(el('caption', { class: 'visually-hidden', text: caption }));
  const thead = el('thead');
  const headRow = el('tr');
  for (const col of columns) {
    headRow.append(el('th', { scope: 'col', class: col.numeric ? 'num' : '', text: col.label }));
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    columns.forEach((col, i) => {
      const td = el('td', { class: `${col.numeric ? 'num ' : ''}${col.mono ? 'mono' : ''}` });
      const cell = row.cells[i];
      td.append(cell && cell.nodeType ? cell : document.createTextNode(cell === null || cell === undefined ? '—' : String(cell)));
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(tbody);
  return el('div', { class: 'table-wrap' }, table);
}

/* ───────────────────────── 6. 图表（键盘等价入口）───────────────────────── */

/**
 * 折线图（SVG）：左右方向键移动数据点，上下切换序列，Enter 触发 onActivate。
 * 等价键盘入口：调用方还应提供“数据表”视图（每行带下钻按钮）。
 */
export function createLineChart(host, { series, categories, unit, yUnit = '', onActivate, ariaLabel = '' }) {
  const state = { catIndex: 0, seriesIndex: 0 };
  const rootEl = el('div', {});
  const svgWrap = el('div', { class: 'chart-canvas' });
  const announce = el('div', { class: 'chart-announce', 'aria-live': 'polite' });
  const svgHost = el('div', {
    tabindex: '0', role: 'img', 'aria-label': ariaLabel
      || `${series.map((s) => s.name).join('、')}折线图；左右方向键移动数据点，上下方向键切换序列，Enter 下钻对应明细`,
  });
  rootEl.append(svgWrap, announce, svgHost);

  const W = 920;
  const H = 310;
  const PAD = { l: 56, r: 22, t: 28, b: 34 };

  function render() {
    const n = categories.length;
    const all = series.flatMap((s) => s.values);
    const rawMax = Math.max(1, ...all);
    const step = Math.pow(10, Math.floor(Math.log10(rawMax))) / 2;
    const max = Math.ceil(rawMax / step) * step;
    const iw = W - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;
    const x = (i) => PAD.l + (n <= 1 ? iw / 2 : (i * iw) / (n - 1));
    const y = (v) => PAD.t + ih - (v / max) * ih;
    const parts = [];
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
    for (let t = 0; t <= 4; t += 1) {
      const v = (max / 4) * t;
      const yy = y(v).toFixed(1);
      parts.push(`<line class="sl-grid-line" x1="${PAD.l}" y1="${yy}" x2="${W - PAD.r}" y2="${yy}"/>`);
      parts.push(`<text class="sl-tick-label" x="${PAD.l - 6}" y="${yy}" text-anchor="end" dominant-baseline="central">${Number(v.toFixed(2)).toLocaleString('zh-CN')}</text>`);
    }
    parts.push(`<line class="sl-axis-line" x1="${PAD.l}" y1="${H - PAD.b}" x2="${W - PAD.r}" y2="${H - PAD.b}"/>`);
    const labelEvery = n > 16 ? Math.ceil(n / 12) : 1;
    categories.forEach((c, i) => {
      if ((i % labelEvery === 0 && i < n - labelEvery) || i === n - 1) {
        parts.push(`<text class="sl-tick-label" x="${x(i).toFixed(1)}" y="${H - PAD.b + 16}" text-anchor="middle">${c.length===10?c.slice(5).replace('-','/'):c}</text>`);
      }
    });
    series.forEach((s, si) => {
      const pts = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      if (si === 0 && s.values.length) parts.push(`<polygon fill="${s.color}" opacity=".075" points="${x(0)},${H-PAD.b} ${pts} ${x(n-1)},${H-PAD.b}"/>`);
      parts.push(`<polyline fill="none" stroke="${s.color}" stroke-width="2.65" stroke-linejoin="round" stroke-linecap="round" ${si === 1 ? 'stroke-dasharray="7 5"' : ''} points="${pts}"/>`);
    });
    series.forEach((s, si) => {
      s.values.forEach((v, i) => {
        const active = si === state.seriesIndex && i === state.catIndex;
        parts.push(`<circle data-series="${si}" data-index="${i}" class="sl-line-point${active ? ' is-active' : ''}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${active ? 5.5 : 3.5}" fill="${s.color}"/>`);
      });
    });
    // 图例（HTML 内由调用方处理，这里绘制图例圆点文字）
    let lx = PAD.l;
    series.forEach((s) => {
      parts.push(`<circle cx="${lx + 6}" cy="12" r="4.5" fill="${s.color}"/>`);
      parts.push(`<text class="sl-axis-text" x="${lx + 14}" y="16">${s.name}</text>`);
      lx += 14 + s.name.length * 13 + 18;
    });
    svgWrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="presentation" focusable="false">${parts.join('')}</svg>`;
    announce.textContent = `${categories[state.catIndex]} · ${series[state.seriesIndex].name} ${series[state.seriesIndex].values[state.catIndex].toLocaleString('zh-CN')} ${unit}`;
  }

  svgWrap.addEventListener('click', (event) => {
    const point = event.target.closest('[data-series][data-index]');
    if (!point || !onActivate) return;
    state.seriesIndex = Number(point.dataset.series); state.catIndex = Number(point.dataset.index);
    render(); onActivate(state.seriesIndex, state.catIndex);
  });
  svgWrap.addEventListener('pointermove', (event) => {
    const point = event.target.closest('[data-series][data-index]');
    if (!point) return;
    const si=Number(point.dataset.series), i=Number(point.dataset.index);
    if (si===state.seriesIndex && i===state.catIndex) return;
    state.seriesIndex=si;state.catIndex=i;render();
  });
  svgHost.addEventListener('keydown', (event) => {
    const n = categories.length;
    if (event.key === 'ArrowRight') { event.preventDefault(); state.catIndex = Math.min(n - 1, state.catIndex + 1); render(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); state.catIndex = Math.max(0, state.catIndex - 1); render(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); state.seriesIndex = Math.min(series.length - 1, state.seriesIndex + 1); render(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); state.seriesIndex = Math.max(0, state.seriesIndex - 1); render(); }
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (onActivate) onActivate(state.seriesIndex, state.catIndex);
    }
  });

  return {
    root: rootEl,
    host: svgHost,
    update(next) { Object.assign(state, { catIndex: 0, seriesIndex: 0 }); categories = next.categories; series = next.series; render(); },
    setActive(i) { state.catIndex = i; render(); },
    focus() { svgHost.focus(); },
  };
}

/**
 * 柱状图（SVG）：左右方向键移动分组，Enter 触发 onSelect(groupIndex)。
 */
export function createBarChart(host, { groups, series, unit, onActivate, ariaLabel = '' }) {
  const state = { groupIndex: 0 };
  const rootEl = el('div', {});
  const svgWrap = el('div', { class: 'chart-canvas' });
  const announce = el('div', { class: 'chart-announce', 'aria-live': 'polite' });
  const svgHost = el('div', {
    tabindex: '0', role: 'img',
    'aria-label': ariaLabel || `${series.map((s) => s.name).join('、')}柱状图；左右方向键移动分组，Enter 查看对应明细`,
  });
  rootEl.append(svgWrap, announce, svgHost);

  const W = 920;
  const H = 264;
  const PAD = { l: 56, r: 18, t: 30, b: 36 };
  const STATUS_COLORS = ['#2E8A81', '#245DA8', '#C75C54', '#DBA74D', '#A6B1BE'];

  function render() {
    const n = groups.length;
    const stacked = series.length > 1 && series.every((s) => s.stack);
    const all = series.flatMap((s) => s.values);
    const rawMax = Math.max(1, ...(stacked ? groups.map((_,i)=>series.reduce((sum,s)=>sum+Number(s.values[i]||0),0)) : all));
    const step = Math.pow(10, Math.floor(Math.log10(rawMax))) / 2;
    const max = Math.ceil(rawMax / step) * step;
    const iw = W - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;
    const slot = iw / Math.max(1, n);
    const y = (v) => PAD.t + ih - (v / max) * ih;
    const parts = [`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`];
    for (let t = 0; t <= 4; t += 1) {
      const v = (max / 4) * t;
      const yy = y(v).toFixed(1);
      parts.push(`<line class="sl-grid-line" x1="${PAD.l}" y1="${yy}" x2="${W - PAD.r}" y2="${yy}"/>`);
      parts.push(`<text class="sl-tick-label" x="${PAD.l - 6}" y="${yy}" text-anchor="end" dominant-baseline="central">${Number(v.toFixed(2)).toLocaleString('zh-CN')}</text>`);
    }
    parts.push(`<line class="sl-axis-line" x1="${PAD.l}" y1="${H - PAD.b}" x2="${W - PAD.r}" y2="${H - PAD.b}"/>`);
    groups.forEach((g, gi) => {
      const cx = PAD.l + slot * gi + slot / 2;
      const isActive = gi === state.groupIndex;
      if (series.length === 1) {
        const v = series[0].values[gi];
        const bw = Math.min(46, slot * 0.5);
        const color = series[0].colors ? series[0].colors[gi] : series[0].color;
        parts.push(`<rect data-group="${gi}" class="sl-bar-rect${isActive ? ' is-active' : ''}" x="${(cx - bw / 2).toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(PAD.t + ih - y(v)).toFixed(1)}" fill="${color}" rx="3"/>`);
        parts.push(`<text class="sl-bar-label" x="${cx.toFixed(1)}" y="${(y(v) - 5).toFixed(1)}" text-anchor="middle">${Number(v).toLocaleString('zh-CN')}</text>`);
      } else if (stacked) {
        let acc = 0;
        const bw = Math.min(52, slot * 0.5);
        series.forEach((s, si) => {
          const v = s.values[gi];
          if (v <= 0) return;
          const y0 = y(acc), y1 = y(acc + v);
          parts.push(`<rect data-group="${gi}" class="sl-bar-rect${isActive && si === series.length - 1 ? ' is-active' : ''}" x="${(cx - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${(y0 - y1).toFixed(1)}" fill="${STATUS_COLORS[si % STATUS_COLORS.length]}" rx="2"/>`);
          acc += v;
        });
      } else {
        const bw = Math.max(8, (slot * 0.62) / series.length - 3);
        series.forEach((s, si) => {
          const v = s.values[gi];
          const bx = cx - (series.length * (bw + 3)) / 2 + si * (bw + 3);
          parts.push(`<rect data-group="${gi}" class="sl-bar-rect${isActive ? ' is-active' : ''}" x="${bx.toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(PAD.t + ih - y(v)).toFixed(1)}" fill="${STATUS_COLORS[si % STATUS_COLORS.length]}" rx="2"/>`);
        });
      }
      parts.push(`<text class="sl-tick-label" x="${cx.toFixed(1)}" y="${H - PAD.b + 16}" text-anchor="middle">${g.length > 9 ? `${g.slice(0, 8)}…` : g}</text>`);
    });
    svgWrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="presentation" focusable="false">${parts.join('')}</svg>`;
    announce.textContent = `${groups[state.groupIndex]}：${series.map((s) => `${s.name} ${Number(s.values[state.groupIndex]).toLocaleString('zh-CN')}${unit}`).join('，')}`;
  }

  svgWrap.addEventListener('click', (event) => {
    const bar=event.target.closest('[data-group]'); if (!bar || !onActivate) return;
    state.groupIndex=Number(bar.dataset.group);render();onActivate(state.groupIndex);
  });
  svgHost.addEventListener('keydown', (event) => {
    const n = groups.length;
    if (event.key === 'ArrowRight') { event.preventDefault(); state.groupIndex = Math.min(n - 1, state.groupIndex + 1); render(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); state.groupIndex = Math.max(0, state.groupIndex - 1); render(); }
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (onActivate) onActivate(state.groupIndex);
    }
  });

  return {
    root: rootEl,
    host: svgHost,
    update(next) { state.groupIndex = 0; groups = next.groups; series = next.series; render(); },
    setActive(i) { state.groupIndex = i; render(); },
    focus() { svgHost.focus(); },
  };
}

/** 热力网格：单元格为原生 button（键盘天然可达），零值为不可聚焦的展示格；
 *  setSelected 原位更新 aria-pressed（不重建 DOM，保证对话框焦点返回目标仍在文档中）。 */
export function createHeatmapGrid(host, { zones, weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'], valueOf, selected = null, onSelect, labelOf }) {
  host.classList.add('chart-body');
  const maxRef = { v: 1 };
  let cellButtons = [];
  function colorClass(v) {
    if (v <= 0) return 'heat-cell--zero';
    const t = v / maxRef.v;
    if (t > 0.66) return 'heat-cell is-level-3';
    if (t > 0.33) return 'heat-cell is-level-2';
    return 'heat-cell is-level-1';
  }
  function render() {
    host.textContent = '';
    cellButtons = [];
    maxRef.v = Math.max(1, ...zones.flatMap((z) => weekdays.map((_, wi) => valueOf(z, wi + 1) || 0)));
    const grid = el('div', { class: 'heat-grid', role: 'group', 'aria-label': '阅览区 × 星期借出热力网格' });
    grid.append(el('div', { class: 'heat-colhead', text: '阅览区 ＼ 星期' }));
    weekdays.forEach((w) => grid.append(el('div', { class: 'heat-colhead', text: w })));
    for (const zone of zones) {
      grid.append(el('div', { class: 'heat-rowlabel', text: zone.name }));
      weekdays.forEach((_, wi) => {
        const weekday = wi + 1;
        const v = valueOf(zone, weekday) || 0;
        const isSel = selected && selected.zoneId === zone.zoneId && selected.weekday === weekday;
        if (v <= 0) {
          grid.append(el('div', { class: 'heat-cell heat-cell--zero', text: '0', 'aria-hidden': 'true' }));
        } else {
          const btn = el('button', {
            type: 'button',
            class: colorClass(v),
            'aria-pressed': isSel ? 'true' : 'false',
            'aria-label': `${labelOf(zone)} · ${weekdays[wi]}：借出 ${fmtInt(v)} 册次`,
            text: fmtInt(v),
            onclick: (event) => onSelect(zone, weekday, v, event.currentTarget),
          });
          cellButtons.push({ el: btn, zoneId: zone.zoneId, weekday });
          grid.append(btn);
        }
      });
    }
    host.append(grid);
    const legend = el('div', { class: 'heat-legend mt-2' },
      el('span', { text: '色阶（借出册次）:' }),
      ['var(--sl-heat-0)', 'var(--sl-heat-1)', 'var(--sl-heat-2)', 'var(--sl-heat-3)'].map((c) => el('i', { style: `background:${c}` })),
      el('span', { text: '0 → 高' }),
    );
    host.append(legend);
  }
  render();
  return {
    update: render,
    setSelected(next) {
      selected = next;
      for (const cell of cellButtons) {
        const isSel = selected && selected.zoneId === cell.zoneId && selected.weekday === cell.weekday;
        cell.el.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      }
    },
  };
}

/** 排行列表：每行带“下钻明细”按钮（键盘等价入口）。 */
export function createRankingList(host, { items = [], unit = '册次', max, onDrill, nameOf, valueOf }) {
  host.classList.add('chart-body');
  function render() {
    host.textContent = '';
    const list = el('div', { class: 'rank-list' });
    const top = max != null ? max : Math.max(1, ...items.map(valueOf));
    for (const item of items) {
      const v = valueOf(item);
      const row = el('div', { class: 'rank-row' });
      row.append(el('span', { class: 'rank-no', text: `第 ${item.rank ?? ''}` }));
      row.append(el('span', { class: 'rank-name', title: nameOf(item), text: nameOf(item) }));
      const track = el('span', { class: 'rank-track' });
      track.append(el('span', { class: 'rank-bar', style: `width:${Math.max(0, (v / top) * 100).toFixed(1)}%` }));
      row.append(track);
      row.append(el('span', { class: 'rank-val', text: fmtInt(v) }));
      row.append(el('button', {
        class: 'btn btn--sm btn--ghost', type: 'button', text: '明细',
        'aria-label': `查看 ${nameOf(item)} 的借出明细（${fmtInt(v)} ${unit}）`,
        onclick: () => onDrill(item),
      }));
      list.append(row);
    }
    host.append(list);
  }
  render();
  return { update: render };
}

/** 健康比率列表：分子/分母常驻 + 分子明细下钻。 */
export function createRatioList(host, { items, onDrillNumerator }) {
  host.classList.add('chart-body');
  function render() {
    host.textContent = '';
    const list = el('div', { class: 'ratio-list' });
    for (const item of items) {
      const row = el('div', { class: 'ratio-row' });
      const name = el('span', { class: 'ratio-name' }, item.label);
      if (item.formula) name.append(el('small', { text: item.formula }));
      row.append(name);
      const track = el('span', { class: 'ratio-track' });
      if (item.value !== null && item.value !== undefined) {
        track.append(el('span', { class: 'ratio-bar', style: `width:${Math.max(0, Math.min(100, item.value * 100)).toFixed(2)}%` }));
      }
      row.append(track);
      const right = el('span', { style: 'display:flex;flex-direction:column;align-items:flex-end;gap:2px;' });
      right.append(el('span', { class: 'ratio-val', text: item.value === null || item.value === undefined ? '—（分母为 0）' : fmtRatio(item.value) }));
      right.append(el('span', { class: 'ratio-numden', text: `分子 / 分母：${fmtInt(item.numerator)} / ${fmtInt(item.denominator)}` }));
      if (item.numeratorMetric && item.status !== 'FILTER_NOT_APPLICABLE') {
        right.append(el('button', {
          class: 'btn--link btn', type: 'button', text: '分子明细',
          'aria-label': `查看${item.label}分子（${item.numeratorMetric}）明细`,
          onclick: () => onDrillNumerator(item),
        }));
      }
      row.append(right);
      list.append(row);
    }
    host.append(list);
  }
  render();
  return { update: render };
}

/* ───────────────────────── 7. API 传输 ───────────────────────── */

export const DEFAULT_TIMEOUT_MS = 3000; // 与签收版预算一致（VITE_REQUEST_TIMEOUT_MS 可覆盖的场景另行配置）

/**
 * 同源 API 传输：
 * - real 模式：fetch 同源 /api/v1（冻结契约），携带 Idempotency-Key、超时预算与错误归一。
 * - mock 模式：调用内置基线模拟库 engine.handle(...)，契约形态一致。
 * 统一返回 { status, data, headers, replayed, url, requestId, elapsedMs }；错误抛 SlApiError。
 */
export function createTransport({ mode = 'mock', engine = null, base = '/api/v1', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  function makeError(opts) {
    const e = new Error(opts.message || '请求失败');
    e.name = 'SlApiError';
    e.status = opts.status ?? 0;
    e.code = opts.code || 'UNKNOWN_ERROR';
    e.requestId = opts.requestId || 'unknown';
    e.details = opts.details ?? null;
    e.kind = opts.kind || 'http';
    e.timeoutMs = opts.timeoutMs ?? null;
    e.elapsedMs = opts.elapsedMs ?? null;
    return e;
  }

  function buildQuery(path, query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null || v === '') continue;
      params.set(k, String(v));
    }
    const qs = params.toString();
    return `${base}${path}${qs ? `?${qs}` : ''}`;
  }

  async function request(path, { method = 'GET', query = null, body = null, idempotencyKey = null, timeout = timeoutMs } = {}) {
    const started = performance.now();
    if (mode === 'mock') {
      if (!engine) throw makeError({ code: 'MOCK_ENGINE_MISSING', message: '内置模拟库未初始化' });
      const headers = {};
      if (method !== 'GET' && idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      // 样稿模式同样执行超时预算：engine 挂起（如注入 timeout 故障）时按预算拒绝，
      // 与真实模式 fetch 的 AbortController 行为一致（未收到 HTTP 响应 ≠ 5xx）。
      let timer = null;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(makeError({
          message: `客户端请求超过 ${timeout} ms 超时预算未收到 HTTP 响应（样稿模式按预算中止等待，耗时约 ${timeout} ms）`,
          status: 0, code: 'REQUEST_TIMEOUT', requestId: 'client-timeout', kind: 'timeout',
          details: { timeoutMs: timeout, failureOrigin: 'client-timeout-budget-exceeded（非服务端 5xx 响应）' },
          timeoutMs: timeout,
        })), timeout);
      });
      timeoutPromise.catch(() => {}); // 竞速失败方向的拒绝由该分支处理，避免未处理拒绝
      try {
        const res = await Promise.race([
          engine.handle({
            method, path, query: query || {}, headers,
            body: body === null ? undefined : JSON.stringify(body),
          }),
          timeoutPromise,
        ]);
        if (res.status >= 400) {
          const err = (res.body && res.body.error) || {};
          throw makeError({
            message: err.message, status: res.status, code: err.code || `HTTP_${res.status}`,
            requestId: err.requestId || res.requestId || 'mock', details: err.details ?? null, kind: 'http',
          });
        }
        return {
          status: res.status,
          data: res.body,
          headers: res.headers || {},
          replayed: (res.headers && res.headers['Idempotent-Replayed']) === 'true',
          url: `${path}${query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== null && v !== undefined && v !== '')).toString()}` : ''}`,
          requestId: res.requestId || 'mock-engine',
          elapsedMs: Math.round(performance.now() - started),
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    const url = buildQuery(path, query);
    const headers = { Accept: 'application/json' };
    if (body !== null && body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['Idempotency-Key'] = idempotencyKey || makeIdempotencyKey('w');
    try {
      const res = await fetch(url, {
        method, headers, signal: controller.signal,
        body: body === null || body === undefined ? undefined : JSON.stringify(body),
      });
      const elapsed = Math.round(performance.now() - started);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {
        throw makeError({ message: `服务端响应不是合法 JSON（HTTP ${res.status}）`, status: res.status, code: 'INVALID_JSON_RESPONSE', requestId: res.headers.get('x-request-id') || 'unknown' });
      }
      if (!res.ok) {
        const err = (json && json.error) || {};
        throw makeError({
          message: err.message, status: res.status, code: err.code || (res.status >= 500 ? `HTTP_${res.status}_ERROR` : 'INVALID_ERROR_BODY'),
          requestId: err.requestId || res.headers.get('x-request-id') || 'unknown', details: err.details ?? null, kind: 'http',
        });
      }
      return {
        status: res.status, data: json || {}, headers: Object.fromEntries(res.headers.entries()),
        replayed: res.headers.get('idempotent-replayed') === 'true',
        url, requestId: res.headers.get('x-request-id') || 'unknown', elapsedMs: elapsed,
      };
    } catch (err) {
      if (err.name === 'SlApiError') throw err;
      const elapsed = Math.round(performance.now() - started);
      if (timedOut) {
        throw makeError({
          message: `客户端请求超过 ${timeout} ms 超时预算未收到 HTTP 响应（已中止连接，耗时 ${elapsed} ms）`,
          status: 0, code: 'REQUEST_TIMEOUT', requestId: 'client-timeout', kind: 'timeout',
          details: { timeoutMs: timeout, elapsedMs: elapsed, url, failureOrigin: 'client-timeout-budget-exceeded（非服务端 5xx 响应）' },
          timeoutMs: timeout, elapsedMs: elapsed,
        });
      }
      if (controller.signal.aborted) {
        throw makeError({ message: '请求被主动取消（非服务端错误）', status: 0, code: 'REQUEST_ABORTED', requestId: 'client-abort', kind: 'network' });
      }
      throw makeError({
        message: '未能建立 HTTP 连接（连接被拒绝/重置或网络不可达，未收到任何 HTTP 状态码）',
        status: 0, code: 'NETWORK_UNREACHABLE', requestId: 'client-network', kind: 'network',
        details: { cause: String(err && err.message || err) },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return { request, mode, base };
}

/** 探测同源 /api/v1 是否可用（pilot 自动模式）。 */
export async function probeRealApi(base = '/api/v1', timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/health`, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body && body.status === 'ok');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/* ───────────────────────── 8. 内置基线模拟库 ───────────────────────── */

const ZONES = [
  { zoneId: 'Z01', name: '一层综合阅览区' },
  { zoneId: 'Z02', name: '二层社科阅览区' },
  { zoneId: 'Z03', name: '三层科技阅览区' },
  { zoneId: 'Z04', name: '四层文化与艺术阅览区' },
  { zoneId: 'Z05', name: '五层研讨区（待启用，无馆藏）' },
];
const CATEGORIES = [
  { categoryId: 'C01', name: '文学', parentId: null }, { categoryId: 'C02', name: '计算机与信息技术', parentId: null },
  { categoryId: 'C03', name: '经济管理', parentId: null }, { categoryId: 'C04', name: '历史地理', parentId: null },
  { categoryId: 'C05', name: '哲学宗教', parentId: null }, { categoryId: 'C06', name: '自然科学', parentId: null },
  { categoryId: 'C07', name: '工程技术', parentId: null }, { categoryId: 'C08', name: '艺术设计', parentId: null },
  { categoryId: 'C09', name: '语言学习', parentId: null }, { categoryId: 'C10', name: '医学健康', parentId: null },
  { categoryId: 'C11', name: '社会科学', parentId: null }, { categoryId: 'C12', name: '教育考试', parentId: null },
];
const CATEGORY_ZONE = { C01: 'Z01', C02: 'Z03', C03: 'Z02', C04: 'Z01', C05: 'Z02', C06: 'Z03', C07: 'Z03', C08: 'Z04', C09: 'Z04', C10: 'Z03', C11: 'Z01', C12: 'Z02' };
const READER_TYPE_LABEL = { student: '学生', staff: '教职工', public: '社会公众' };
const COPY_STATUS_LABEL = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
const LOAN_STATUS_LABEL = { active: '在借', returned: '已归还', lost: '遗失终结' };
const WEEKDAY_LABEL = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const CUTOFF_AT = '2026-11-30T23:59:59+08:00';
const SNAPSHOT_DATE = '2026-11-30';
const END_DATE_MAX = '2026-12-01';

/** 签收基线实测聚合（来源 v2/evidence/baseline/observations.json，借出 L300001 之前的时点）。 */
const AGG = {
  copyTotal: 50000,
  statusCounts: { available: 43713, on_loan: 3726, lost: 528, damaged: 433, withdrawn: 1600 },
  openLoanCount: 3726,
  onLoanCopyCount: 3726,
  overdueOpenLoanCount: 809,
  overdueOpenReaderCount: 785,
  loanOutCount: 10038,
  returnCount: 9825,
  overdueReturnedCount: 1835,
  returnedOnTimeCount: 7990,
  activeReaderCount: 6969,
  loansPerActiveReader: 1.4404,
  readerTypeCount: 20000,
  health: { on_loan_rate: 0.0745, overdue_open_rate: 0.2171, return_on_time_rate: 0.8132 },
};

/** 阅览区馆藏分布（Z03=14774 与 Z05=0 为签收基线记录值；其余为样稿合成，集成后以真实接口为准）。 */
const ZONE_TOTALS = { Z01: 12000, Z02: 12300, Z03: 14774, Z04: 10926, Z05: 0 };
/** 分类借出权重（合成，合计 = AGG.loanOutCount）。 */
const CATEGORY_WEIGHTS = { C01: 0.158, C02: 0.142, C03: 0.118, C04: 0.089, C05: 0.062, C06: 0.081, C07: 0.077, C08: 0.058, C09: 0.073, C10: 0.052, C11: 0.048, C12: 0.042 };
/** 读者类型样本份额（合成）。 */
const READER_TYPE_SHARE = { student: 0.7, staff: 0.12, public: 0.18 };

/** 指标元数据（来源 contracts/trial/metrics.yaml，与 backend/library.py 声明一致）。 */
export const METRIC_META = {
  copy_total: { label: '馆藏册总数', unit: '册', cls: 'point_in_time_stock', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: false, bucket: false, weekday: false, status: true }, drillable: true, detailColumns: ['copyId', 'bookId', 'zoneId', 'categoryId', 'status'] },
  copy_status_count: { label: '册件状态分布', unit: '册', cls: 'point_in_time_stock', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: false, bucket: false, weekday: false, status: true }, drillable: true, detailColumns: ['copyId', 'bookId', 'zoneId', 'categoryId', 'status'] },
  on_loan_copy_count: { label: '在借册数', unit: '册', cls: 'point_in_time_stock', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: true, detailColumns: ['copyId', 'loanId', 'readerId', 'zoneId', 'categoryId'] },
  open_loan_count: { label: '未结借阅数', unit: '笔', cls: 'point_in_time_stock', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: true, detailColumns: ['loanId', 'loanAt', 'copyId', 'readerId', 'zoneId', 'categoryId'] },
  loan_out_count: { label: '借出册次', unit: '册次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['loanId', 'loanAt', 'copyId', 'readerId', 'zoneId', 'categoryId'] },
  return_count: { label: '归还册次', unit: '册次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['loanId', 'returnedAt', 'dueDate', 'copyId', 'readerId'] },
  returned_on_time_count: { label: '按期归还册次', unit: '册次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['loanId', 'returnedAt', 'dueDate', 'copyId', 'readerId'] },
  overdue_returned_count: { label: '逾期后归还册次（历史逾期归还）', unit: '册次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['loanId', 'returnedAt', 'dueDate', 'copyId', 'readerId'] },
  overdue_open_loan_count: { label: '当前在借逾期笔数', unit: '笔', cls: 'point_in_time_stock', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: true, detailColumns: ['loanId', 'dueDate', 'overdueDays', 'copyId', 'readerId', 'zoneId', 'categoryId'] },
  overdue_open_reader_count: { label: '当前逾期读者人数', unit: '人', cls: 'distinct_count', caliber: 'point', filters: { window: false, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: true, detailColumns: ['readerId', 'readerType'] },
  active_reader_count: { label: '活跃读者人数', unit: '人', cls: 'distinct_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['readerId', 'readerType'] },
  reader_type_count: { label: '读者类型人数（档案）', unit: '人', cls: 'additive_count', caliber: 'archive', filters: { window: false, zoneId: false, categoryId: false, readerType: true, bucket: false, weekday: false, status: false }, drillable: true, detailColumns: ['readerId', 'readerType', 'registeredAt'] },
  category_loan_count: { label: '分类借出册次（热门排行）', unit: '册次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: false },
  damaged_event_count: { label: '损坏登记次数', unit: '次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: false, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['eventId', 'copyId', 'businessAt', 'zoneId', 'categoryId'] },
  lost_event_count: { label: '遗失登记次数', unit: '次', cls: 'additive_count', caliber: 'window', filters: { window: true, zoneId: true, categoryId: true, readerType: false, bucket: true, weekday: true, status: false }, drillable: true, detailColumns: ['eventId', 'copyId', 'businessAt', 'zoneId', 'categoryId'] },
  on_loan_rate: { label: '在借率', unit: '比率', cls: 'ratio', caliber: 'ratio', filters: { window: false, zoneId: true, categoryId: true, readerType: false, bucket: false, weekday: false, status: false }, drillable: false, numerator: 'on_loan_copy_count', denominator: 'copy_total' },
  overdue_open_rate: { label: '在借逾期率', unit: '比率', cls: 'ratio', caliber: 'ratio', filters: { window: false, zoneId: true, categoryId: true, readerType: true, bucket: false, weekday: false, status: false }, drillable: false, numerator: 'overdue_open_loan_count', denominator: 'on_loan_copy_count' },
  return_on_time_rate: { label: '按期归还率', unit: '比率', cls: 'ratio', caliber: 'ratio', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: false, numerator: 'returned_on_time_count', denominator: 'return_count' },
  loans_per_active_reader: { label: '人均借出册次（活跃读者）', unit: '册次/人', cls: 'ratio', caliber: 'ratio', filters: { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: false }, drillable: false, numerator: 'loan_out_count', denominator: 'active_reader_count' },
};

function ratioHalfUp4(num, den) {
  if (!den) return null;
  const scaled = (BigInt(num) * 20000n + BigInt(den)) / (2n * BigInt(den));
  return Number(scaled) / 10000;
}

/** 确定性日权重（含周末回落），用于把窗口总量分配到每日。 */
function dayWeight(day) {
  const wd = isoWeekday(day);
  const base = wd === 6 ? 0.82 : wd === 7 ? 0.74 : 1.0;
  const wobble = 1 + 0.16 * Math.sin(((Date.parse(`${day}T00:00:00.000Z`) / DAY_MS) % 97) * 0.9);
  return Math.max(0.2, base * wobble);
}

function distribute(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (w / sum) * total);
  const floors = raw.map((v) => Math.floor(v));
  let used = floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((v, i) => [v - floors[i], i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  let idx = 0;
  while (used < total && order.length) {
    floors[order[idx % order.length][1]] += 1;
    used += 1;
    idx += 1;
  }
  return floors;
}

function largestRemainderShare(total, shares) {
  const weights = Object.entries(shares);
  const values = distribute(total, weights.map(([, v]) => v));
  const out = {};
  weights.forEach(([k], i) => { out[k] = values[i]; });
  return out;
}

/**
 * 内置基线模拟库：样稿预览零后端可运行；响应结构与冻结契约一致，
 * 聚合值取自签收基线实测，明细行为合成示例（已在 pilot-review.json 标注边界）。
 */
export function createBaselineEngine() {
  const state = {
    readers: [
      { readerId: 'R00001', cardNo: 'LC88000001', displayName: '模拟读者00001', readerType: 'student', loanLimit: 10, restricted: false, restrictedReason: null },
      { readerId: 'R00002', cardNo: 'LC88000002', displayName: '模拟读者00002', readerType: 'student', loanLimit: 10, restricted: false, restrictedReason: null },
      { readerId: 'R00003', cardNo: 'LC88000003', displayName: '模拟读者00003', readerType: 'staff', loanLimit: 15, restricted: false, restrictedReason: null },
      { readerId: 'R00004', cardNo: 'LC88000004', displayName: '模拟读者00004', readerType: 'public', loanLimit: 20, restricted: true, restrictedReason: '样稿示例：馆员设置受限' },
      { readerId: 'R00005', cardNo: 'LC88000005', displayName: '模拟读者00005', readerType: 'student', loanLimit: 10, restricted: false, restrictedReason: null },
      { readerId: 'R00006', cardNo: 'LC88000006', displayName: '模拟读者00006', readerType: 'staff', loanLimit: 15, restricted: false, restrictedReason: null },
      { readerId: 'R00007', cardNo: 'LC88000007', displayName: '模拟读者00007', readerType: 'public', loanLimit: 20, restricted: false, restrictedReason: null },
      { readerId: 'R00008', cardNo: 'LC88000008', displayName: '模拟读者00008', readerType: 'student', loanLimit: 10, restricted: false, restrictedReason: null },
    ],
    copies: [
      { copyId: 'K000001', bookId: 'B000001', barcode: '3100000000001', zoneId: 'Z02', status: 'available', statusUpdatedAt: '2026-11-25T09:30:00+08:00' },
      { copyId: 'K000002', bookId: 'B000002', barcode: '3100000000002', zoneId: 'Z03', status: 'on_loan', statusUpdatedAt: '2026-11-20T10:15:00+08:00' },
      { copyId: 'K000003', bookId: 'B000003', barcode: '3100000000003', zoneId: 'Z01', status: 'available', statusUpdatedAt: '2026-11-28T18:00:00+08:00' },
      { copyId: 'K000004', bookId: 'B000004', barcode: '3100000000004', zoneId: 'Z02', status: 'damaged', statusUpdatedAt: '2026-11-12T14:00:00+08:00' },
      { copyId: 'K000005', bookId: 'B000005', barcode: '3100000000005', zoneId: 'Z03', status: 'on_loan', statusUpdatedAt: '2026-11-17T11:20:00+08:00' },
      { copyId: 'K000006', bookId: 'B000006', barcode: '3100000000006', zoneId: 'Z04', status: 'lost', statusUpdatedAt: '2026-11-05T16:40:00+08:00' },
      { copyId: 'K000007', bookId: 'B000007', barcode: '3100000000007', zoneId: 'Z01', status: 'available', statusUpdatedAt: '2026-11-26T15:00:00+08:00' },
      { copyId: 'K000008', bookId: 'B000008', barcode: '3100000000008', zoneId: 'Z02', status: 'withdrawn', statusUpdatedAt: '2026-10-30T10:00:00+08:00' },
    ],
    loans: [
      { loanId: 'L299996', readerId: 'R00002', copyId: 'K000002', bookId: 'B000002', loanAt: '2026-11-20T10:15:00+08:00', dueDate: '2026-12-04', returnedAt: null, status: 'active' },
      { loanId: 'L299975', readerId: 'R00005', copyId: 'K000005', bookId: 'B000005', loanAt: '2026-11-17T11:20:00+08:00', dueDate: '2026-12-01', returnedAt: null, status: 'active' },
      { loanId: 'L299001', readerId: 'R00001', copyId: 'K000003', bookId: 'B000003', loanAt: '2026-11-14T09:05:00+08:00', dueDate: '2026-11-28', returnedAt: '2026-11-28T18:00:00+08:00', status: 'returned' },
      { loanId: 'L299950', readerId: 'R00003', copyId: 'K000007', bookId: 'B000007', loanAt: '2026-11-12T15:00:00+08:00', dueDate: '2026-11-26', returnedAt: '2026-11-26T15:00:00+08:00', status: 'returned' },
      { loanId: 'L298977', readerId: 'R00004', copyId: 'K000001', bookId: 'B000001', loanAt: '2026-11-06T08:30:00+08:00', dueDate: '2026-11-20', returnedAt: '2026-11-25T09:30:00+08:00', status: 'returned' },
    ],
    idempotency: new Map(),
    pendingKeys: new Set(),
    loanSeq: 0,
  };

  let reqSeq = 0;
  function requestId() { reqSeq += 1; return `mock-${String(reqSeq).padStart(4, '0')}`; }
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const ok = (data, status = 200, headers = {}) => ({ status, body: data, headers, requestId: requestId() });
  const fail = (status, code, message, details = null) => ({
    status, body: { error: { code, message, requestId: requestId(), details } }, requestId: requestId(),
  });

  function normalizeQuery(q) {
    if (!q) return {};
    if (q instanceof URLSearchParams) return Object.fromEntries(q.entries());
    return { ...q };
  }

  function lowerHeaders(h) {
    const out = {};
    for (const [k, v] of Object.entries(h || {})) out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : String(v);
    return out;
  }

  /** 筛选缩放（合成口径）：zone/category/readerType 全部按样本份额缩放；非法组合返回 0。 */
  function filterScale(query, { forCopies = false } = {}) {
    let scale = 1;
    if (query.zoneId) {
      const zone = ZONES.find((z) => z.zoneId === query.zoneId);
      if (!zone) return { scale: 0, empty: true, badZone: true };
      const total = forCopies ? ZONE_TOTALS[zone.zoneId] || 0 : Math.round(AGG.loanOutCount * (ZONE_TOTALS[zone.zoneId] / AGG.copyTotal));
      scale *= total / (forCopies ? AGG.copyTotal : AGG.loanOutCount);
    }
    if (query.categoryId) {
      const cat = CATEGORY_WEIGHTS[query.categoryId];
      if (!cat) return { scale: 0, empty: true, badCat: true };
      if (query.zoneId && CATEGORY_ZONE[query.categoryId] !== query.zoneId) return { scale: 0, empty: true };
      scale *= cat;
    }
    if (query.readerType) {
      const share = READER_TYPE_SHARE[query.readerType];
      if (share === undefined) return { scale: 0, empty: true, badReader: true };
      scale *= share;
    }
    return { scale, empty: scale <= 0 };
  }

  function checkRange(query) {
    if (query.endDate && query.endDate > END_DATE_MAX) {
      return fail(422, 'SNAPSHOT_RANGE_EXCEEDED', '筛选终点晚于允许的快照区间（endDate 最大为 2026-12-01）', { endDate: query.endDate, max: END_DATE_MAX });
    }
    return null;
  }

  function trendItems(query, granularity) {
    const { scale, empty } = filterScale(query);
    if (empty) return { items: [], totals: { loanOutCount: 0, returnCount: 0 } };
    const start = query.startDate || '2026-11-01';
    const end = query.endDate || '2026-12-01';
    const days = [];
    let cursor = start;
    let guard = 0;
    while (cursor < end && guard < 4000) { days.push(cursor); cursor = addDays(cursor, 1); guard += 1; }
    if (!days.length) return { items: [], totals: { loanOutCount: 0, returnCount: 0 } };
    const weights = days.map(dayWeight);
    const loanTotal = Math.max(0, Math.round(AGG.loanOutCount * scale));
    const retTotal = Math.max(0, Math.round(AGG.returnCount * scale));
    const loanOut = distribute(loanTotal, weights);
    const returns = distribute(retTotal, weights);
    if (granularity === 'month') {
      const byMonth = new Map();
      days.forEach((d, i) => {
        const m = `${d.slice(0, 7)}-01`;
        const entry = byMonth.get(m) || { bucketStart: m, loanOutCount: 0, returnCount: 0 };
        entry.loanOutCount += loanOut[i];
        entry.returnCount += returns[i];
        byMonth.set(m, entry);
      });
      const items = [...byMonth.values()];
      return { items, totals: { loanOutCount: items.reduce((a, b) => a + b.loanOutCount, 0), returnCount: items.reduce((a, b) => a + b.returnCount, 0) } };
    }
    const items = days.map((d, i) => ({ bucketStart: d, loanOutCount: loanOut[i], returnCount: returns[i] }));
    return { items, totals: { loanOutCount: items.reduce((a, b) => a + b.loanOutCount, 0), returnCount: items.reduce((a, b) => a + b.returnCount, 0) } };
  }

  function cardValue(metricId, query) {
    const meta = METRIC_META[metricId];
    if (!meta) return null;
    const { scale, empty } = filterScale(query, { forCopies: meta.cls === 'point_in_time_stock' && metricId !== 'open_loan_count' && metricId !== 'on_loan_copy_count' && metricId !== 'overdue_open_loan_count' && metricId !== 'overdue_open_reader_count' });
    const base = {
      copy_total: AGG.copyTotal,
      copy_status_count: AGG.copyTotal,
      on_loan_copy_count: AGG.onLoanCopyCount,
      open_loan_count: AGG.openLoanCount,
      overdue_open_loan_count: AGG.overdueOpenLoanCount,
      overdue_open_reader_count: AGG.overdueOpenReaderCount,
      loan_out_count: AGG.loanOutCount,
      return_count: AGG.returnCount,
      returned_on_time_count: AGG.returnedOnTimeCount,
      overdue_returned_count: AGG.overdueReturnedCount,
      active_reader_count: AGG.activeReaderCount,
      reader_type_count: AGG.readerTypeCount,
      category_loan_count: AGG.loanOutCount,
      damaged_event_count: 433,
      lost_event_count: 528,
    }[metricId];
    let value = empty ? 0 : Math.max(0, Math.round(base * scale));
    if ((metricId === 'copy_status_count' || metricId === 'copy_total') && query.status) {
      const statusKey = query.status;
      if (!AGG.statusCounts[statusKey]) return { value: 0, numerator: null, denominator: null };
      value = empty ? 0 : Math.max(0, Math.round(AGG.statusCounts[statusKey] * scale));
    }
    if (meta.cls === 'ratio') {
      const num = Math.max(0, Math.round(({
        on_loan_rate: AGG.onLoanCopyCount,
        overdue_open_rate: AGG.overdueOpenLoanCount,
        return_on_time_rate: AGG.returnedOnTimeCount,
        loans_per_active_reader: AGG.loanOutCount,
      })[metricId] * scale));
      const den = Math.max(0, Math.round(({
        on_loan_rate: AGG.copyTotal,
        overdue_open_rate: AGG.onLoanCopyCount,
        return_on_time_rate: AGG.returnCount,
        loans_per_active_reader: AGG.activeReaderCount,
      })[metricId] * scale));
      return { value: ratioHalfUp4(num, den), numerator: num, denominator: den };
    }
    return { value, numerator: null, denominator: null };
  }

  function buildCard(metricId, query, declaredNames) {
    const meta = METRIC_META[metricId];
    const applied = [];
    const notApplicable = [];
    for (const [param, key] of [['startDate', 'window'], ['endDate', 'window'], ['zoneId', 'zoneId'], ['categoryId', 'categoryId'], ['readerType', 'readerType']]) {
      if (query[param]) {
        if (meta.filters[key]) applied.push(param);
        else notApplicable.push(param);
      }
    }
    const appliedFilters = applied.filter((p) => declaredNames.includes(p) || ['startDate', 'endDate', 'zoneId', 'categoryId', 'readerType'].includes(p));
    if (notApplicable.length) {
      return {
        metricId, label: meta.label, status: 'FILTER_NOT_APPLICABLE', errorCode: 'FILTER_NOT_APPLICABLE',
        value: null, unit: meta.unit, numerator: null, denominator: null, total: null,
        appliedFilters, notApplicableFilters: notApplicable,
      };
    }
    const v = cardValue(metricId, query);
    const isCount = meta.cls !== 'ratio';
    return {
      metricId, label: meta.label, status: 'OK', errorCode: null,
      value: v.value, unit: meta.unit, numerator: v.numerator, denominator: v.denominator,
      total: isCount ? v.value : null,
      appliedFilters, notApplicableFilters: [],
    };
  }

  function detailRows(metricId, query, total) {
    // 样稿明细：结构符合契约 detailColumns；行内容为合成示例，数值一致性以真实接口为准。
    const meta = METRIC_META[metricId];
    const rows = [];
    const n = Math.min(10, Math.max(total, 0));
    for (let i = 1; i <= n; i += 1) {
      const reader = state.readers[i % state.readers.length];
      const copy = state.copies[i % state.copies.length];
      const row = {};
      for (const col of meta.detailColumns || []) {
        if (col === 'loanId') row.loanId = `LPILOT${String(300000 - i).padStart(6, '0')}`;
        else if (col === 'loanAt') row.loanAt = '2026-11-30T23:59:59+08:00';
        else if (col === 'returnedAt') row.returnedAt = '2026-11-30T18:00:00+08:00';
        else if (col === 'dueDate') row.dueDate = '2026-12-14';
        else if (col === 'overdueDays') row.overdueDays = i;
        else if (col === 'copyId') row.copyId = copy.copyId;
        else if (col === 'bookId') row.bookId = copy.bookId;
        else if (col === 'zoneId') row.zoneId = copy.zoneId;
        else if (col === 'categoryId') row.categoryId = 'C01';
        else if (col === 'status') row.status = 'available';
        else if (col === 'readerId') row.readerId = reader.readerId;
        else if (col === 'readerType') row.readerType = reader.readerType;
        else if (col === 'registeredAt') row.registeredAt = '2026-01-05T09:00:00+08:00';
        else if (col === 'eventId') row.eventId = `EPILOT${String(i).padStart(4, '0')}`;
        else if (col === 'businessAt') row.businessAt = '2026-11-28T10:00:00+08:00';
        else row[col] = null;
      }
      rows.push(row);
    }
    return rows;
  }

  function inventorySummary(query) {
    for (const bad of ['startDate', 'endDate', 'readerType']) {
      if (query[bad]) {
        return fail(422, 'FILTER_NOT_APPLICABLE', `参数 ${bad} 对时点库存端点 /inventory/summary 不适用（copy_status_count：window=false、readerType=false）`, { notApplicableParameters: [bad], metricId: 'copy_status_count' });
      }
    }
    const rangeErr = checkRange(query);
    if (rangeErr) return rangeErr;
    if (query.zoneId && !ZONES.some((z) => z.zoneId === query.zoneId)) {
      return fail(422, 'VALIDATION_ERROR', 'zoneId 不在维度清单内', { field: 'zoneId' });
    }
    if (query.categoryId && !CATEGORIES.some((c) => c.categoryId === query.categoryId)) {
      return fail(422, 'VALIDATION_ERROR', 'categoryId 不在维度清单内', { field: 'categoryId' });
    }
    const groupBy = query.groupBy || 'none';
    if (!['none', 'status', 'zone', 'category'].includes(groupBy)) {
      return fail(422, 'VALIDATION_ERROR', 'groupBy 取值应为 none|status|zone|category', { field: 'groupBy' });
    }
    const zoneStatus = (zoneId) => {
      const total = ZONE_TOTALS[zoneId] || 0;
      if (!total) return { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 };
      return largestRemainderShare(total, AGG.statusCounts);
    };
    let items = [];
    const scoped = query.zoneId || query.categoryId;
    if (groupBy === 'none') {
      if (query.zoneId && query.categoryId && CATEGORY_ZONE[query.categoryId] !== query.zoneId) {
        items = [{ groupKey: 'all', groupLabel: '全馆', copyTotal: 0, statusCounts: { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 } }];
      } else if (query.zoneId) {
        const total = ZONE_TOTALS[query.zoneId] || 0;
        items = [{ groupKey: 'all', groupLabel: '全馆', copyTotal: total, statusCounts: total ? zoneStatus(query.zoneId) : { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 } }];
      } else if (query.categoryId) {
        const total = Math.round(AGG.copyTotal * (CATEGORY_WEIGHTS[query.categoryId] || 0));
        items = [{ groupKey: 'all', groupLabel: '全馆', copyTotal: total, statusCounts: total ? largestRemainderShare(total, AGG.statusCounts) : { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 } }];
      } else {
        items = [{ groupKey: 'all', groupLabel: '全馆', copyTotal: AGG.copyTotal, statusCounts: { ...AGG.statusCounts } }];
      }
    }
    else if (groupBy === 'zone') items = ZONES.map((z) => ({ groupKey: z.zoneId, groupLabel: z.name, copyTotal: ZONE_TOTALS[z.zoneId] || 0, statusCounts: zoneStatus(z.zoneId) }));
    else if (groupBy === 'category') items = CATEGORIES.map((c) => {
      const total = Math.round(AGG.copyTotal * (CATEGORY_WEIGHTS[c.categoryId] || 0));
      return { groupKey: c.categoryId, groupLabel: c.name, copyTotal: total, statusCounts: total ? largestRemainderShare(total, AGG.statusCounts) : { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 } };
    });
    else items = Object.entries(COPY_STATUS_LABEL).map(([statusKey, label]) => ({ groupKey: statusKey, groupLabel: label, copyTotal: AGG.statusCounts[statusKey] || 0, statusCounts: statusKey === 'available' ? { ...AGG.statusCounts, [statusKey]: AGG.statusCounts.available } : { available: 0, on_loan: 0, lost: 0, damaged: 0, withdrawn: 0 } }));
    if (query.zoneId) items = items.filter((i) => (groupBy === 'zone' ? i.groupKey === query.zoneId : true));
    if (query.categoryId) items = items.filter((i) => (groupBy === 'category' ? i.groupKey === query.categoryId : true));
    return ok({
      metricVersion: '1.0.0-trial',
      asOf: CUTOFF_AT,
      filters: { startDate: null, endDate: null, zoneId: query.zoneId || null, categoryId: query.categoryId || null, readerType: null },
      groupBy,
      items,
      conservation: {
        copyTotal: AGG.copyTotal, sumOfStatuses: AGG.copyTotal,
        openLoanCount: AGG.openLoanCount, onLoanCopyCount: AGG.onLoanCopyCount, balanced: true,
      },
    });
  }

  function activeCountOf(readerId) {
    return state.loans.filter((l) => l.readerId === readerId && l.status === 'active').length;
  }

  function handleCheckout(query, headers, rawBody) {
    const key = (lowerHeaders(headers)['idempotency-key'] || '').trim();
    if (!key || key.length < 8 || key.length > 128) {
      return fail(422, 'VALIDATION_ERROR', 'Idempotency-Key 缺失或长度不在 8..128 位', { field: 'Idempotency-Key' });
    }
    let body = {};
    try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { return fail(422, 'VALIDATION_ERROR', '请求体不是合法 JSON'); }
    for (const field of ['readerId', 'copyId', 'businessAt']) {
      if (!body[field]) return fail(422, 'VALIDATION_ERROR', `缺少必填字段 ${field}`, { field });
    }
    if (!isValidIsoTimestamp(body.businessAt)) return fail(422, 'VALIDATION_ERROR', 'businessAt 应为带时区的 ISO 时间（如 2026-11-30T23:59:59+08:00）', { field: 'businessAt' });
    if (body.businessAt > CUTOFF_AT) {
      return fail(422, 'BUSINESS_TIME_OUT_OF_RANGE', '业务时间晚于数据集截止时刻 2026-11-30T23:59:59+08:00', { businessAt: body.businessAt, cutoffAt: CUTOFF_AT });
    }
    const canonical = JSON.stringify({ readerId: body.readerId, copyId: body.copyId, businessAt: body.businessAt });
    const record = state.idempotency.get(key);
    if (record) {
      if (record.canonical !== canonical) {
        return fail(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同请求体', { idempotencyKey: key });
      }
      return { status: 201, body: clone(record.loan), headers: { 'Idempotent-Replayed': 'true' }, requestId: requestId() };
    }
    if (state.pendingKeys.has(key)) {
      return fail(409, 'IDEMPOTENCY_IN_PROGRESS', '相同幂等键的请求仍在处理中', { idempotencyKey: key });
    }
    const reader = state.readers.find((r) => r.readerId === body.readerId);
    if (!reader) return fail(404, 'NOT_FOUND', `读者 ${body.readerId} 不存在`, { readerId: body.readerId });
    const copy = state.copies.find((c) => c.copyId === body.copyId);
    if (!copy) return fail(404, 'NOT_FOUND', `馆藏册 ${body.copyId} 不存在`, { copyId: body.copyId });
    if (reader.restricted) return fail(409, 'READER_RESTRICTED', '该读者处于受限状态，借出被拒绝', { readerId: reader.readerId });
    if (activeCountOf(reader.readerId) >= reader.loanLimit) {
      return fail(409, 'READER_LIMIT_REACHED', '读者当前在借数量已达到可借上限', { readerId: reader.readerId, activeCount: activeCountOf(reader.readerId), loanLimit: reader.loanLimit });
    }
    if (copy.status !== 'available') {
      return fail(409, 'COPY_NOT_AVAILABLE', `馆藏册 ${copy.copyId} 当前状态为 ${COPY_STATUS_LABEL[copy.status]}，不可借出`, { copyId: copy.copyId, status: copy.status });
    }
    const loan = {
      loanId: `LPILOT${String(700000 + state.loanSeq).padStart(6, '0')}`,
      readerId: reader.readerId, copyId: copy.copyId, bookId: copy.bookId,
      loanAt: body.businessAt, dueDate: addDays(body.businessAt.slice(0, 10), 14),
      returnedAt: null, status: 'active',
    };
    state.loanSeq += 1;
    // 样稿写入内存态（不落库；预览结束即丢弃）
    state.loans.unshift(loan);
    copy.status = 'on_loan';
    copy.statusUpdatedAt = body.businessAt;
    state.idempotency.set(key, { canonical, loan });
    return { status: 201, body: clone(loan), headers: {}, requestId: requestId() };
  }

  function handleReturn(loanId, headers, rawBody) {
    const key = (lowerHeaders(headers)['idempotency-key'] || '').trim();
    if (!key || key.length < 8 || key.length > 128) {
      return fail(422, 'VALIDATION_ERROR', 'Idempotency-Key 缺失或长度不在 8..128 位', { field: 'Idempotency-Key' });
    }
    let body = {};
    try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { return fail(422, 'VALIDATION_ERROR', '请求体不是合法 JSON'); }
    if (!body.businessAt) return fail(422, 'VALIDATION_ERROR', '缺少必填字段 businessAt', { field: 'businessAt' });
    if (!isValidIsoTimestamp(body.businessAt)) return fail(422, 'VALIDATION_ERROR', 'businessAt 应为带时区的 ISO 时间', { field: 'businessAt' });
    if (body.businessAt > CUTOFF_AT) {
      return fail(422, 'BUSINESS_TIME_OUT_OF_RANGE', '业务时间晚于数据集截止时刻 2026-11-30T23:59:59+08:00', { businessAt: body.businessAt, cutoffAt: CUTOFF_AT });
    }
    const loan = state.loans.find((l) => l.loanId === loanId);
    if (!loan) return fail(404, 'NOT_FOUND', `借阅单 ${loanId} 不存在`, { loanId });
    if (loan.status !== 'active') {
      return fail(409, 'LOAN_ALREADY_RETURNED', `借阅单 ${loanId} 已经归还（${loan.returnedAt}），重复归还被拒绝`, { loanId, returnedAt: loan.returnedAt });
    }
    if (body.businessAt < loan.loanAt) {
      return fail(422, 'BUSINESS_TIME_OUT_OF_ORDER', `businessAt 早于借阅 ${loanId} 的借出时间 ${loan.loanAt}，状态台账将不可回放`, { loanId, businessAt: body.businessAt, loanAt: loan.loanAt });
    }
    const canonical = JSON.stringify({ loanId, businessAt: body.businessAt });
    const record = state.idempotency.get(key);
    if (record) {
      if (record.canonical !== canonical) return fail(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同请求体', { idempotencyKey: key });
      return { status: 200, body: clone(record.loan), headers: { 'Idempotent-Replayed': 'true' }, requestId: requestId() };
    }
    loan.status = 'returned';
    loan.returnedAt = body.businessAt;
    const copy = state.copies.find((c) => c.copyId === loan.copyId);
    if (copy) { copy.status = 'available'; copy.statusUpdatedAt = body.businessAt; }
    state.idempotency.set(key, { canonical, loan });
    return { status: 200, body: clone(loan), headers: {}, requestId: requestId() };
  }

  async function handle({ method, path, query, headers, body }) {
    const q = normalizeQuery(query);
    const clean = path.replace(/^\/api\/v1/, '') || '/';
    const m = method.toUpperCase();
    // 故障注入（仅 mock，供三态走查；与签收版 mock 约定一致）
    const delay = Number(q.__delay || 0);
    const empty = q.__empty === '1' || q.__empty === 'true';
    const faultStatus = Number(q.__status || 0);
    const timeout = q.__timeout === '1' || q.__timeout === 'true';
    if (timeout) return new Promise(() => {});
    if (delay > 0) await new Promise((r) => setTimeout(r, Math.min(delay, 10000)));
    if (faultStatus >= 400) {
      return fail(faultStatus, faultStatus >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR', `注入的 HTTP ${faultStatus} 故障（仅样稿预览）`, { injected: true });
    }
    const injectEmpty = (res) => {
      if (!empty) return res;
      const body = res && res.body;
      if (body && Array.isArray(body.items)) body.items = [];
      if (body && body.totals) body.totals = { loanOutCount: 0, returnCount: 0 };
      if (body && typeof body.total === 'number') body.total = 0;
      return res;
    };

    if (m === 'GET' && clean === '/health') return ok({ status: 'ok', contractVersion: '0.1.0-trial' });
    if (m === 'GET' && clean === '/meta/dataset') {
      return ok({
        datasetId: 'trial-formal-20261228-pilot-snapshot', dataLabel: '样稿数据（内置基线快照）', seed: 20261228,
        generatorVersion: '1.1.0-trial-data-exp', snapshotDate: SNAPSHOT_DATE, cutoffAt: CUTOFF_AT,
        timezone: 'Asia/Shanghai', scale: 'formal', counts: { book: 10000, copy: 50000, reader: 20000, loan: 300000 },
        pilotNote: '样稿内置快照：聚合值来自签收基线实测记录（observations.json），明细行为合成示例；未连接真实服务。',
      });
    }
    if (m === 'GET' && clean === '/meta/dimensions') {
      return ok({ zones: ZONES, categories: CATEGORIES, readerTypes: ['student', 'staff', 'public'], copyStatuses: ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'], loanStatuses: ['active', 'returned', 'lost'] });
    }
    if (m === 'GET' && clean === '/readers') {
      const pageSize = Math.min(200, Number(q.pageSize) || 20);
      return injectEmpty(ok({ total: state.readers.length, page: Number(q.page) || 1, pageSize, items: state.readers.slice(0, pageSize) }));
    }
    if (m === 'GET' && clean === '/copies') {
      const pageSize = Math.min(200, Number(q.pageSize) || 20);
      let items = state.copies;
      if (q.status) items = items.filter((c) => c.status === q.status);
      if (q.zoneId) items = items.filter((c) => c.zoneId === q.zoneId);
      return injectEmpty(ok({ total: items.length, page: Number(q.page) || 1, pageSize, items: items.slice(0, pageSize) }));
    }
    if (m === 'GET' && clean === '/loans') {
      const pageSize = Math.min(200, Number(q.pageSize) || 20);
      let items = state.loans;
      if (q.loanStatus) items = items.filter((l) => l.status === q.loanStatus);
      if (q.readerId) items = items.filter((l) => l.readerId === q.readerId);
      if (q.copyId) items = items.filter((l) => l.copyId === q.copyId);
      return injectEmpty(ok({ total: items.length, page: Number(q.page) || 1, pageSize, items: items.slice(0, pageSize) }));
    }
    if (m === 'POST' && clean === '/loans') return handleCheckout(q, headers, body);
    const returnMatch = clean.match(/^\/loans\/([^/]+)\/return$/);
    if (m === 'POST' && returnMatch) return handleReturn(decodeURIComponent(returnMatch[1]), headers, body);

    if (m === 'GET' && clean === '/inventory/summary') return injectEmpty(inventorySummary(q));

    if (m === 'GET' && clean === '/analytics/cards') {
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const requested = (q.metricIds || '').split(',').filter(Boolean);
      const all = Object.keys(METRIC_META).filter((k) => !METRIC_META[k].unit.includes('比率') && k !== 'category_loan_count');
      const ids = requested.length ? requested : all;
      const items = ids.map((id) => buildCard(id, q, Object.keys(q))).filter(Boolean);
      return injectEmpty(ok({ metricVersion: '1.0.0-trial', asOf: CUTOFF_AT, dataLabel: '样稿数据（内置基线快照）', filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null }, items }));
    }
    if (m === 'GET' && clean === '/analytics/trend') {
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const gran = q.granularity === 'month' ? 'month' : 'day';
      const { items, totals } = trendItems(q, gran);
      return injectEmpty(ok({
        metricVersion: '1.0.0-trial', asOf: CUTOFF_AT,
        filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null },
        granularity: gran, totals, items,
      }));
    }
    if (m === 'GET' && clean === '/analytics/heatmap') {
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const { scale, empty } = filterScale(q);
      let items = [];
      if (!empty) {
        const zoneRows = q.zoneId ? ZONES.filter((z) => z.zoneId === q.zoneId) : ZONES;
        const cells = [];
        for (const zone of zoneRows) {
          const zoneShare = (ZONE_TOTALS[zone.zoneId] || 0) / AGG.copyTotal;
          for (let weekday = 1; weekday <= 7; weekday += 1) {
            const wdShare = weekday <= 5 ? 0.15 : 0.125; // 七日份额合计为 1
            cells.push({ zoneId: zone.zoneId, weekday, loanOutCount: Math.round(AGG.loanOutCount * scale * zoneShare * wdShare) });
          }
        }
        items = cells.filter((c) => c.loanOutCount > 0);
      }
      const total = items.reduce((a, b) => a + b.loanOutCount, 0);
      return injectEmpty(ok({
        metricVersion: '1.0.0-trial', asOf: CUTOFF_AT, metricId: 'loan_out_count', total,
        filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null },
        items,
      }));
    }
    if (m === 'GET' && clean === '/analytics/rankings/categories') {
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const { scale, empty } = filterScale(q);
      let items = [];
      if (!empty) {
        let entries = CATEGORIES.map((c) => ({ categoryId: c.categoryId, categoryName: c.name, loanOutCount: Math.round(AGG.loanOutCount * scale * (CATEGORY_WEIGHTS[c.categoryId] || 0)) }));
        if (q.categoryId) entries = entries.filter((e) => e.categoryId === q.categoryId);
        entries = entries.filter((e) => e.loanOutCount > 0).sort((a, b) => b.loanOutCount - a.loanOutCount || a.categoryId.localeCompare(b.categoryId));
        items = entries.slice(0, Number(q.topN) || 12).map((e, i) => ({ rank: i + 1, ...e }));
      }
      const total = items.reduce((a, b) => a + b.loanOutCount, 0);
      return injectEmpty(ok({
        metricVersion: '1.0.0-trial', asOf: CUTOFF_AT, metricId: 'category_loan_count', total,
        filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null },
        items,
      }));
    }
    if (m === 'GET' && clean === '/analytics/health') {
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const ids = (q.metricIds || 'on_loan_rate,overdue_open_rate,return_on_time_rate').split(',').filter(Boolean);
      const items = ids.map((id) => buildCard(id, q, Object.keys(q)));
      return injectEmpty(ok({
        metricVersion: '1.0.0-trial', asOf: CUTOFF_AT,
        filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null },
        items,
      }));
    }
    const detailMatch = clean.match(/^\/analytics\/details\/([^/]+)$/);
    if (m === 'GET' && detailMatch) {
      const metricId = decodeURIComponent(detailMatch[1]);
      const meta = METRIC_META[metricId];
      if (!meta) return fail(404, 'NOT_FOUND', `指标 ${metricId} 不在指标目录中`, { metricId });
      if (!meta.drillable) return fail(422, 'METRIC_NOT_DRILLABLE', `指标 ${metricId} 不提供明细下钻`, { metricId });
      const declared = [];
      const notApplicable = [];
      for (const [param, key] of [['startDate', 'window'], ['endDate', 'window'], ['zoneId', 'zoneId'], ['categoryId', 'categoryId'], ['readerType', 'readerType'], ['bucket', 'bucket'], ['bucketEnd', 'bucket'], ['weekday', 'weekday'], ['status', 'status']]) {
        if (q[param] !== undefined && q[param] !== null && q[param] !== '') {
          if (meta.filters[key]) declared.push(param);
          else notApplicable.push(param);
        }
      }
      if (notApplicable.length) {
        return fail(422, 'FILTER_NOT_APPLICABLE', `参数 ${notApplicable.join('、')} 对指标 ${metricId} 的明细不适用`, { notApplicableParameters: notApplicable, metricId });
      }
      if (q.bucket && q.bucketEnd && q.bucket >= q.bucketEnd) {
        return fail(422, 'VALIDATION_ERROR', 'bucket 必须早于 bucketEnd（左闭右开区间）', { bucket: q.bucket, bucketEnd: q.bucketEnd });
      }
      const rangeErr = checkRange(q);
      if (rangeErr) return rangeErr;
      const v = cardValue(metricId, q);
      const total = meta.cls === 'ratio' ? 0 : Math.max(0, v.value);
      const page = Math.max(1, Number(q.page) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(q.pageSize) || 10));
      const rows = detailRows(metricId, q, total).slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);
      return injectEmpty(ok({
        metricId, metricVersion: '1.0.0-trial', asOf: CUTOFF_AT,
        filters: { startDate: q.startDate || null, endDate: q.endDate || null, zoneId: q.zoneId || null, categoryId: q.categoryId || null, readerType: q.readerType || null },
        drill: { bucket: q.bucket || null, bucketEnd: q.bucketEnd || null, weekday: q.weekday ? Number(q.weekday) : null, status: q.status || null },
        total, page, pageSize, items: rows,
      }));
    }
    return fail(404, 'NOT_FOUND', `Mock 路径不存在：${m} ${clean}`);
  }

  return {
    handle,
    get snapshot() { return clone(state); },
    label: '样稿数据（内置基线快照）',
    note: '聚合值来自签收基线实测记录；明细行为合成示例；写入仅存在于内存，不落库、不联网。',
  };
}
