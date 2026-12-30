/* ===========================================================================
 * Smart Library OS V2 · 运营驾驶舱应用模块（dashboard.mjs）
 * ---------------------------------------------------------------------------
 * 首屏信息层级（V2 优化计划 §1/§5）：
 *   馆员第一眼知道 —— 当前在哪里（页头+导航 aria-current）、
 *   能办理什么（页头“去办理借还”入口）、看到的数字对应什么（口径标签+统计时点+来源）。
 * 关键口径约束（metrics.yaml / 冻结验收）：
 *   - 页面数值只来自 API 响应；本模块不做业务指标推导或分桶求和。
 *   - 区分“数据集截止时间（cutoffAt）”与“指标实际统计时点（响应 asOf）”，两处均有清晰标签。
 *   - 时点分区调用不传时间窗；窗口分区传同一窗口；读者类型不适用馆藏册时点指标。
 *   - 不适用条目显示“不适用 + 不适用参数”，不显示为 0，不静默丢弃。
 *   - 明细下钻只发契约声明且对该指标适用的参数（含 bucket+bucketEnd 子区间）。
 * =========================================================================== */

import {
  el, fmtInt, fmtRatio, fmtCardValue,
  addDays, nextMonthStart,
  createFilterForm, renderDataStates, buildTable, createTransport,
  createLineChart, createBarChart, createHeatmapGrid, createRankingList, createRatioList,
  toApiError, explainErrorCode, errorCategoryLabel,
  STATE_COPY, METRIC_META,
} from './workbench.mjs';

export { METRIC_META };

export const CARD_GROUPS = {
  stock: {
    key: 'stock', title: '时点指标（库存与当前逾期）',
    note: '截至统计时点 asOf 的状态快照；调用 /analytics/cards 时不传时间窗（窗口参数对该组不适用）',
    metrics: ['copy_total', 'on_loan_copy_count', 'open_loan_count', 'overdue_open_loan_count', 'overdue_open_reader_count', 'reader_type_count'],
    query: (f) => {
      const q = { metricIds: 'copy_total,on_loan_copy_count,open_loan_count,overdue_open_loan_count,overdue_open_reader_count,reader_type_count' };
      if (f.zoneId) q.zoneId = f.zoneId;
      if (f.categoryId) q.categoryId = f.categoryId;
      if (f.readerType) q.readerType = f.readerType;
      return q;
    },
    windowFilters: false,
  },
  flow: {
    key: 'flow', title: '窗口指标（借还与活跃读者）',
    note: '窗口指标使用同一左闭右开区间 [startDate, endDate)',
    metrics: ['loan_out_count', 'return_count', 'overdue_returned_count', 'returned_on_time_count', 'active_reader_count', 'loans_per_active_reader'],
    query: (f) => {
      const q = { metricIds: 'loan_out_count,return_count,overdue_returned_count,returned_on_time_count,active_reader_count,loans_per_active_reader' };
      if (f.startDate) q.startDate = f.startDate;
      if (f.endDate) q.endDate = f.endDate;
      if (f.zoneId) q.zoneId = f.zoneId;
      if (f.categoryId) q.categoryId = f.categoryId;
      if (f.readerType) q.readerType = f.readerType;
      return q;
    },
    windowFilters: true,
  },
};

/** 指标口径脚注（按指标类别区分，修正签收版 VP-08“统一去重脚注”的误标问题）。 */
export function caliberFootText(metricId) {
  const meta = METRIC_META[metricId];
  if (!meta) return '';
  switch (meta.cls) {
    case 'point_in_time_stock': return '时点口径 · 截至 asOf · 可跨互斥阅览区/分类求和';
    case 'additive_count': return meta.caliber === 'archive' ? '档案口径 · 截至 asOf · 仅读者类型适用' : '窗口口径 · 可加计数';
    case 'distinct_count': return '去重人数 · 分桶之和 ≥ 整体 · 禁止跨桶求和';
    case 'ratio': return '比率 · 分子/分母需同筛选复算 · 不可分桶平均';
    default: return '';
  }
}

export function caliberTagOf(metricId) {
  const meta = METRIC_META[metricId];
  if (!meta) return { cls: '', text: '' };
  if (meta.cls === 'ratio') return { cls: 'caliber--ratio', text: '比率' };
  if (meta.caliber === 'point') return { cls: 'caliber--point', text: '时点' };
  if (meta.caliber === 'archive') return { cls: 'caliber--archive', text: '档案' };
  return { cls: 'caliber--window', text: '窗口' };
}

/** 明细分页请求：只包含契约声明且对该指标适用的参数（F∩D 交集；不静默丢参）。 */
export function buildDetailQuery(metricId, filters, drill, { page = 1, pageSize = 10 } = {}) {
  const meta = METRIC_META[metricId];
  const q = { page, pageSize };
  if (!meta) return q;
  const f = meta.filters;
  if (f.window) {
    if (filters.startDate) q.startDate = filters.startDate;
    if (filters.endDate) q.endDate = filters.endDate;
  }
  if (f.zoneId) {
    const zone = drill.zoneId || filters.zoneId;
    if (zone) q.zoneId = zone;
  }
  if (f.categoryId) {
    const cat = drill.categoryId || filters.categoryId;
    if (cat) q.categoryId = cat;
  }
  if (f.readerType && filters.readerType) q.readerType = filters.readerType;
  if (f.bucket && drill.bucket) {
    q.bucket = drill.bucket;
    // 契约规定 bucket 为子区间起点、bucketEnd 为终点（不含）；两者成对发送（签收版按日仅传
    // bucket 属已登记的待复验项 VP-03/I-R2-5，本样稿按契约语义补齐 bucketEnd，集成后复验）。
    if (drill.bucketEnd) q.bucketEnd = drill.bucketEnd;
  }
  if (f.weekday && drill.weekday) q.weekday = drill.weekday;
  if (f.status && drill.status) q.status = drill.status;
  return q;
}

const DETAIL_COLUMN_LABELS = {
  loanId: '借阅单', loanAt: '借出时间', returnedAt: '归还时间', dueDate: '到期日', overdueDays: '逾期天数',
  copyId: '册件', readerId: '读者', zoneId: '阅览区', categoryId: '分类', bookId: '书目',
  status: '册件状态', readerType: '读者类型', registeredAt: '登记时间', eventId: '事件号', businessAt: '业务时间',
};
const READER_TYPE_TEXT = { student: '学生', staff: '教职工', public: '社会公众' };
const COPY_STATUS_TEXT = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
const WEEKDAY_TEXT = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function echoText(filtersObj, names) {
  const parts = [];
  for (const [k, label] of names) {
    const v = filtersObj ? filtersObj[k] : null;
    parts.push(`${label}=${v === null || v === undefined || v === '' ? 'null' : v}`);
  }
  return parts.join(' · ');
}

/** 组装明细分页表格列（metrics.yaml detailColumns）。 */
function detailColumnsOf(metricId) {
  const meta = METRIC_META[metricId];
  const cols = (meta && meta.detailColumns) || [];
  return cols.map((c) => ({
    key: c,
    label: DETAIL_COLUMN_LABELS[c] || c,
    numeric: c === 'overdueDays',
    mono: ['loanId', 'copyId', 'readerId', 'bookId', 'eventId'].includes(c),
  }));
}

function detailCellText(col, row) {
  const v = row[col.key];
  if (v === null || v === undefined) return '—';
  if (col.key === 'status') return COPY_STATUS_TEXT[v] || v;
  if (col.key === 'readerType') return READER_TYPE_TEXT[v] || v;
  if (col.key === 'zoneId') return v;
  return v;
}

/**
 * 驾驶舱页面模块。挂载即渲染；数据加载按分区独立三态与重试。
 */
export function createDashboardPage({ root, transport, meta, dims, dialogs }) {
  const blockSeq = new Map(); // 每分区加载序号，防竞态
  const filterDefaults = { startDate: '2026-11-01', endDate: '2026-12-01', zoneId: '', categoryId: '', readerType: '' };
  const state = {
    filters: { ...filterDefaults },
    granularity: 'day',
    groupBy: 'none',
    hl: null, // { zoneId, weekday }
  };
  const refs = {};
  const zoneName = (id) => (dims && dims.zones ? (dims.zones.find((z) => z.zoneId === id) || {}).name || id : id);
  const catName = (id) => (dims && dims.categories ? (dims.categories.find((c) => c.categoryId === id) || {}).name || id : id);
  const readerTypeText = (t) => READER_TYPE_TEXT[t] || t || '全部';
  const scopeNote = meta && meta.pilotNote ? meta.pilotNote : '';
  const emptyPreset = meta?.scale === "formal" ? {zoneId:"Z04",categoryId:"C01",readerType:"student"} : {zoneId:"Z02",categoryId:"C01",readerType:"staff"};

  /* ── 静态骨架 ─────────────────────────────────────────────── */
  root.textContent = '';
  root.append(el('div', { class: 'page-head' },
    el('div', {},
      el('h1', { id: 'page-heading', tabindex: '-1', text: '运营驾驶舱' }),
      el('p', { class: 'page-purpose', text: '业务概览 · 以馆藏、借还与读者数据洞察日常运营' }),
      el('p', { class: 'small muted', 'data-testid': 'dataset-time-note' },
        el('span', { text: '数据集截止：' }),
        el('strong', { text: (meta && meta.cutoffAt) || '加载中…' }),
        el('span', { text: ' · 指标按各自统计口径' }),
      ),
    ),
    el('div', { class: 'page-cta' },
      el('a', { class: 'btn btn--primary', href: '?page=circulation', 'data-testid': 'go-circulation', text: '去办理借还 →' }),
      el('button', { class: 'btn', type: 'button', 'data-testid': 'reload-dashboard', text: '刷新驾驶舱' }),
    ),
  ));

  // 样稿边界横幅（收起诊断信息，常驻可展开）
  const scopeBanner = el('details', { class: 'scope-banner', 'data-testid': 'pilot-scope-banner' },
    el('summary', { text: scopeNote ? '样稿边界与待办（点击展开）' : '试运行边界与待决争议台账（点击展开，不作为已裁决结论）' }),
    el('div', { class: 'scope-body' },
      el('p', { text: scopeNote || '本原型仅用于验证契约、借还守恒、筛选下钻与三态走查；业务数值均为模拟数据；未决条件未满足前不做正式验收结论。' }),
      el('p', { text: '本样稿覆盖驾驶舱与借还两页；图书书目、馆藏册、读者档案、库存分析四页将在管理页推广阶段复用同一套样式与模块（见 pilot-review.json 组件态登记）。' }),
      el('p', { text: '排除范围不变：读者自助、预约、续借、罚金赔偿、支付、跨馆、登录入口不提供路由、菜单或按钮。' }),
    ),
  );


  // 筛选卡
  const filterCard = el('section', { class: 'sl-panel filter-card', 'aria-labelledby': 'filter-heading', 'data-testid': 'filter-card' },
    el('div', { class: 'panel-head', style: 'margin-bottom:12px' },
      el('h2', { id: 'filter-heading', text: '数据范围' }),
      el('span', { class: 'panel-sub', text: '筛选本机 API 的运营数据' }),
    ),
  );
  const filterForm = el('form', { class: 'filter-grid', novalidate: true, 'data-testid': 'filter-form' });
  const mkField = (labelText, keyName, keyText, control) => el('label', { class: 'field' },
    el('span', { class: 'field-label', text: `${labelText} ` }, el('span', { class: 'field-key', text: `（${keyText}）` })),
    control,
  );
  const inputStart = el('input', { class: 'input', type: 'text', name: 'startDate', value: filterDefaults.startDate, placeholder: 'YYYY-MM-DD（含）', 'data-testid': 'filter-start' });
  const inputEnd = el('input', { class: 'input', type: 'text', name: 'endDate', value: filterDefaults.endDate, placeholder: 'YYYY-MM-DD（不含，上限 2026-12-01）', 'data-testid': 'filter-end' });
  const selectZone = el('select', { class: 'select', name: 'zoneId', 'data-testid': 'filter-zone' }, el('option', { value: '', text: '全部阅览区' }));
  const selectCat = el('select', { class: 'select', name: 'categoryId', 'data-testid': 'filter-category' }, el('option', { value: '', text: '全部分类' }));
  const selectReader = el('select', { class: 'select', name: 'readerType', 'data-testid': 'filter-reader' },
    el('option', { value: '', text: '全部读者类型' }),
    el('option', { value: 'student', text: 'student · 学生' }),
    el('option', { value: 'staff', text: 'staff · 教职工' }),
    el('option', { value: 'public', text: 'public · 社会公众' }),
  );
  filterForm.append(
    mkField('开始日期', 'startDate', '含', inputStart),
    mkField('结束日期', 'endDate', '不含', inputEnd),
    mkField('阅览区', 'zoneId', 'zoneId', selectZone),
    mkField('分类', 'categoryId', 'categoryId', selectCat),
    mkField('读者类型', 'readerType', 'readerType', selectReader),
    el('div', { class: 'filter-submit-cell' },
      el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'apply-filter-btn', text: '应用筛选' }),
      el('button', { class: 'btn', type: 'button', 'data-role': 'clear-filters', 'data-testid': 'clear-filter-btn', text: '重置' }),
    ),
  );
  const filterStatus = el('div', { class: 'filter-status', 'aria-live': 'polite', 'data-testid': 'filter-status' });
  const presetRow = el('div', { class: 'preset-row' },
    el('span', { text: '快速对照' }),
    el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'preset-empty', text: '空结果' }),
    el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'preset-zero', text: '零馆藏' }),
    el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'preset-z01', text: 'Z01 阅览区' }),
  );
  const lastYear=el('button',{type:'button',class:'chip-btn','data-testid':'preset-year',text:'近 12 个月'});
  lastYear.addEventListener('click',()=>{inputStart.value='2025-12-01';inputEnd.value='2026-12-01';filterCtl.applyNow();});
  presetRow.append(lastYear);
  filterCard.append(filterForm, filterStatus, presetRow);
  root.append(filterCard);

  const overview = el('section', {class:'showcase-overview','aria-label':'运营摘要','data-testid':'showcase-overview'});
  const overviewMetrics = [
    ['copy_total','馆藏册数','库存 · 时点','books'],
    ['loan_out_count','借出册次','当前筛选 · 窗口','flow'],
    ['active_reader_count','活跃读者','当前筛选 · 去重','readers'],
    ['overdue_open_loan_count','当前逾期','未结借阅 · 时点','overdue'],
    ['return_count','归还册次','当前筛选 · 窗口','return'],
  ];
  root.append(overview);
  function renderOverview(items, status) {
    overview.replaceChildren(...overviewMetrics.map(([id,label,note,style])=>{
      const card=items && items.get(id);
      const val=status==='loading'?'…':status==='error'?'—':card?fmtCardValue(card):'—';
      const ctl=el('button',{type:'button',class:'showcase-metric showcase-metric--'+style,'data-testid':'summary-'+id, 'aria-label':label+'；查看指标明细'});
      ctl.append(el('span',{class:'metric-top'},el('span',{class:'metric-label',text:label}),el('span',{class:'metric-mark',text:({books:'▤',flow:'↗',readers:'◎',overdue:'!',return:'↙'})[style],'aria-hidden':'true'})),
        el('span',{class:'metric-value',text:val},el('small',{text:card&&card.unit&&!String(val).includes('%')?' '+card.unit:''})),
        el('span',{class:'metric-note',text:note},el('span',{class:'metric-arrow',text:'↗','aria-hidden':'true'})));
      ctl.disabled=!card||card.status==='FILTER_NOT_APPLICABLE'||!METRIC_META[id]?.drillable;
      ctl.addEventListener('click',()=>openDetail({metricId:id,label,expectedTotal:card.total,source:ctl,sourceName:'card'}));
      return ctl;
    }));
  }
  renderOverview(null,'loading');

  // KPI 区
  const kpiSection = el('details', { class: 'sl-panel showcase-kpi-details', id: 'section-cards' }, el('summary',{id:'kpi-heading', text:'全部指标与统计口径'}));
  kpiSection.append(el('div', { class: 'panel-head' },
    el('h2', { text: '核心指标' }),
    el('span', { class: 'panel-sub', text: '数值直接来自 /analytics/cards（按时点/窗口/档案分组请求）；不适用的条目显示“不适用”，绝不显示为 0。' }),
  ));
  const kpiGroups = {};
  for (const group of [CARD_GROUPS.stock, CARD_GROUPS.flow]) {
    const head = el('div', { class: 'kpi-group-head' },
      el('span', { text: group.title }),
      el('span', { class: 'group-note', 'data-testid': `kpi-group-note-${group.key}`, text: '' }),
    );
    const grid = el('div', { class: 'kpi-grid', 'data-testid': `kpi-grid-${group.key}` });
    kpiGroups[group.key] = { head, grid, section: el('div', {}, head, grid) };
    kpiSection.append(kpiGroups[group.key].section);
  }
  const kpiState = el('div', { 'data-testid': 'kpi-states' });
  kpiSection.append(kpiState);


  // 图表区
  const chartsGrid = el('div', { class: 'charts-grid' });

  function chartBlock({ id, span2 = false, title, caliberRef, tools = [], bodyRef }) {
    const block = el('section', { class: `sl-panel chart-block${span2 ? ' span-2' : ''}`, id, 'aria-labelledby': `${id}-title` });
    const head = el('div', { class: 'chart-head' });
    const headLeft = el('div', {});
    headLeft.append(el('h3', { id: `${id}-title`, text: title }));
    const caliberLine = el('p', { class: 'caliber-line', 'data-testid': `${id}-caliber` });
    const caliberDetails=el('details',{class:'showcase-caliber'},el('summary',{text:'统计口径与来源'}),caliberLine);
    headLeft.append(caliberDetails);
    const headTools = el('div', { class: 'chart-tools' });
    for (const tool of tools) headTools.append(tool);
    head.append(headLeft, headTools);
    const body = el('div', { class: 'chart-body', 'data-testid': `${id}-body` });
    const foot = el('div', { class: 'chart-foot' });
    block.append(head, body, foot);
    chartsGrid.append(block);
    refs[caliberRef] = { caliberLine, body, foot };
    refs[bodyRef] = body;
    return { block, caliberLine, body, foot };
  }

  // 分区二 · 借阅趋势
  const granSeg = el('div', { class: 'seg-group', role: 'group', 'aria-label': '趋势时间粒度', 'data-testid': 'granularity-switch' },
    el('button', { class: 'seg-btn', type: 'button', 'data-gran': 'day', 'aria-pressed': 'true', text: '按日' }),
    el('button', { class: 'seg-btn', type: 'button', 'data-gran': 'month', 'aria-pressed': 'false', text: '按月' }),
  );
  const trendTableBtn = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'data-testid': 'trend-table-toggle', text: '数据表' });
  const trend = chartBlock({
    id: 'section-trend', span2: false,
    title: '借阅趋势',
    caliberRef: 'trendCaliber', bodyRef: 'trendBody',
    tools: [granSeg, trendTableBtn],
  });
  const trendChart = createLineChart(refs.trendBody, {
    series: [{ name: '借出册次', color: '#245DA8', values: [] }, { name: '归还册次', color: '#2E8A81', values: [] }],
    categories: [], unit: '册次',
    ariaLabel: '借出册次与归还册次趋势图。焦点进入后：左右方向键移动日期，上下方向键切换借出/归还序列，Enter 打开该数据桶的等价明细。',
    onActivate: (seriesIndex, catIndex) => drillTrendPoint(seriesIndex, catIndex, refs.trendChartHost),
  });
  refs.trendChartHost = trendChart.host;
  trend.foot.append(el('span', { text: '提示：图表聚焦后左右方向键移动数据点、上下切换借出/归还序列、Enter 下钻；或使用“数据表”逐行下钻。桶明细同时发送 bucket 与 bucketEnd（左闭右开子区间）。' }));

  // 分区一 · 馆藏总览
  const invSeg = el('div', { class: 'seg-group', role: 'group', 'aria-label': '库存分组维度', 'data-testid': 'groupby-switch' },
    el('button', { class: 'seg-btn', type: 'button', 'data-gb': 'none', 'aria-pressed': 'true', text: '合计' }),
    el('button', { class: 'seg-btn', type: 'button', 'data-gb': 'zone', 'aria-pressed': 'false', text: '阅览区' }),
    el('button', { class: 'seg-btn', type: 'button', 'data-gb': 'category', 'aria-pressed': 'false', text: '分类' }),
  );
  const invTableBtn = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'data-testid': 'inventory-table-toggle', text: '数据表' });
  const inventory = chartBlock({
    id: 'section-inventory',
    title: '馆藏状态',
    caliberRef: 'invCaliber', bodyRef: 'invBody',
    tools: [invSeg, invTableBtn],
  });
  const invChart = createBarChart(refs.invBody, {
    groups: [], series: [], unit: '册',
    ariaLabel: '馆藏册件状态分布柱状图。左右方向键移动状态/分组，Enter 打开对应明细。',
    onActivate: (groupIndex) => drillInventoryGroup(groupIndex, invChart.host),
  });
  refs.invChartHost = invChart.host;
  const invConservation = el('span', { 'data-testid': 'conservation-strip', text: '' });
  inventory.foot.append(invConservation);

  // 分区三 · 热力图
  const heatTableBtn = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'data-testid': 'heatmap-table-toggle', text: '数据表' });
  const heatmap = chartBlock({
    id: 'section-heatmap',
    title: '阅览活跃热力图',
    caliberRef: 'heatCaliber', bodyRef: 'heatBody',
    tools: [heatTableBtn],
  });
  const heatFootLabel = el('span', { 'data-testid': 'heatmap-highlight-label', text: '' });
  const heatClearBtn = el('button', { class: 'chip-btn', type: 'button', text: '清除高亮', 'data-testid': 'heatmap-clear-highlight' });
  heatClearBtn.addEventListener('click', () => { state.hl = null; renderHeatHighlight(); });
  heatmap.foot.append(el('span', { text: '当前高亮：' }), heatFootLabel, heatClearBtn, el('span', { text: '合计必须等于同筛选借出册次（RC-5）。' }));

  // 分区四 · 分类排行
  const rankTableBtn = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'data-testid': 'ranking-table-toggle', text: '数据表' });
  const ranking = chartBlock({
    id: 'section-ranking',
    title: '热门图书分类',
    caliberRef: 'rankCaliber', bodyRef: 'rankBody',
    tools: [rankTableBtn],
  });
  const rankTotalNote = el('span', { 'data-testid': 'ranking-total-note', text: '' });
  ranking.foot.append(rankTotalNote, el('span', { text: '子类下钻为待决处置能力（A-14），本样稿仅开放一级分类 → 借出明细。' }));

  const accessions = chartBlock({id:'section-accessions', title:'近 12 个月馆藏入藏', caliberRef:'accessionCaliber',bodyRef:'accessionBody'});
  accessions.foot.append(el('span',{text:'固定统计区间 2025-12 至 2026-11 · 按实际册件入藏日期；适用阅览区与分类筛选，不适用读者类型。'}));
  const accessionApi = createTransport({mode:'real',base:'/api/showcase'});
  const accessionChart = createBarChart(refs.accessionBody,{groups:[],series:[],unit:'册',ariaLabel:'十二个月入藏册件柱状图；方向键选择月份。'});
  async function loadAccessions(){
    const seq=seqOf('accessions'),ref=refs.accessionCaliber;
    ref.body.replaceChildren();
    const q={};
    if(state.filters.zoneId)q.zoneId=state.filters.zoneId;
    if(state.filters.categoryId)q.categoryId=state.filters.categoryId;
    try{
      if (window.__SL_V2_APP__?.getMode()==='mock') {renderDataStates(ref.body,{name:'入藏趋势',status:'empty',emptyExtra:'内置预览无入藏流水；本机 API 模式提供。'});return;}
      const res=await accessionApi.request('/accessions',{query:q});
      if(!fresh('accessions',seq))return;
      blockErr.accessions=null;
      const d=res.data;
      ref.caliberLine.textContent='来源 /api/showcase/accessions · 按 copy.registered_at 实际聚合 · 合计 '+fmtInt(d.total)+' 册';
      ref.body.append(el('div',{class:'accession-total'},el('strong',{text:fmtInt(d.total)}),el('span',{text:'册 · 近十二个月入藏'})));
      accessionChart.update({groups:d.items.map(x=>x.month.slice(2)),series:[{name:'入藏册',values:d.items.map(x=>x.registeredCount),color:'#2E8A81'}]});
      ref.body.append(accessionChart.root);
    }catch(err){
      if(!fresh('accessions',seq))return;
      blockErr.accessions=toApiError(err);renderDataStates(ref.body,{name:'入藏趋势',status:'error',error:blockErr.accessions,onRetry:loadAccessions,testid:'accessions-error'});
    }
  }

  // 分区五 · 运营健康
  const health = chartBlock({
    id: 'section-health',
    title: '运营质量',
    caliberRef: 'healthCaliber', bodyRef: 'healthBody',
    tools: [],
  });
  health.foot.append(el('span', { text: '比率由服务端按 4 位 HALF_UP 计算并返回分子分母；分母为 0 时为 null（不伪造 0）。' }));
  root.append(chartsGrid,kpiSection,scopeBanner);

  const asofNote = el('p', { class: 'small muted', style: 'margin-top:4px', 'data-testid': 'dashboard-foot-note' });
  root.append(asofNote);

  /* ── 筛选与预设 ──────────────────────────────────────────── */
  function fillDimOptions() {
    if (!dims) return;
    for (const z of dims.zones || []) selectZone.append(el('option', { value: z.zoneId, text: `${z.zoneId} · ${z.name}` }));
    for (const c of dims.categories || []) selectCat.append(el('option', { value: c.categoryId, text: `${c.categoryId} · ${c.name}` }));
  }
  fillDimOptions();

  async function applyFilters(values) {
    state.filters = { ...values };
    await Promise.allSettled([loadCards(), loadTrend(), loadHeatmap(), loadRanking(), loadInventory(), loadHealth(), loadAccessions()]);
    const failed=Object.values(blockErr).find(Boolean); if(failed) throw failed;
  }

  const filterCtl = createFilterForm(filterForm, {
    statusEl: filterStatus,
    defaults: filterDefaults,
    maxEndDate: '2026-12-01',
    onApply: applyFilters,
    onClear: applyFilters,
  });

  function applyPreset(values) {
    filterCtl.writeValues(values);
    return applyFilters(values);
  }
  root.querySelector('[data-testid="preset-empty"]').addEventListener('click', () => {
    filterCtl.setStatus('正在选择空结果组合…');
    applyPreset({ ...filterDefaults, ...emptyPreset })
      .then(() => filterCtl.setStatus('已应用空结果组合；不适用与零分母按实际 API 回显。', { ok: true }))
      .catch(err => {const e=toApiError(err);filterCtl.setStatus('筛选失败：'+e.code+' · 请求号 '+e.requestId);});
  });
  root.querySelector('[data-testid="preset-zero"]').addEventListener('click', () => {
    filterCtl.setStatus('正在应用快捷组合：零馆藏阅览区（Z05）…');
    applyPreset({ ...filterDefaults, zoneId: 'Z05' })
      .then(() => filterCtl.setStatus('已应用快捷组合：零馆藏阅览区（Z05）—— 馆藏与借出均为空（零分母场景）。', { ok: true }))
      .catch(err => {const e=toApiError(err);filterCtl.setStatus('筛选失败：'+e.code+' · 请求号 '+e.requestId);});
  });
  root.querySelector('[data-testid="preset-z01"]').addEventListener('click', () => {
    filterCtl.setStatus('正在应用快捷组合：阅览区 Z01 对照…');
    applyPreset({ ...filterDefaults, zoneId: 'Z01' })
      .then(() => filterCtl.setStatus('已应用快捷组合：阅览区 Z01 对照。', { ok: true }))
      .catch(err => {const e=toApiError(err);filterCtl.setStatus('筛选失败：'+e.code+' · 请求号 '+e.requestId);});
  });

  /* ── 数据加载 ────────────────────────────────────────────── */
  function seqOf(key) {
    const next = (blockSeq.get(key) || 0) + 1;
    blockSeq.set(key, next);
    return next;
  }
  function fresh(key, seq) { return blockSeq.get(key) === seq; }

  const data = {
    cardsStock: null, cardsFlow: null, healthStock: null, healthFlow: null,
    trend: null, heatmap: null, ranking: null, inventory: null,
  };
  const blockErr = { cards: null, trend: null, heatmap: null, ranking: null, inventory: null, health: null };

  async function fetchJson(path, query) {
    const res = await transport.request(path, { query });
    return res;
  }

  function renderCaliber(ref, { endpoint, scope, resp, extra = [] }) {
    ref.caliberLine.textContent = '';
    ref.caliberLine.append(
      el('span', { text: `来源 ${endpoint}` }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: scope }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `统计时点 asOf=${resp && resp.asOf ? resp.asOf : '…'}` }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `筛选回显 ${echoText(resp && resp.filters, [['startDate', 'startDate'], ['endDate', 'endDate'], ['zoneId', 'zoneId'], ['categoryId', 'categoryId'], ['readerType', 'readerType']])}` }),
    );
    for (const item of extra) ref.caliberLine.append(el('span', { class: 'sep', text: '·' }), el('span', { text: item }));
  }

  async function loadCards() {
    const seq = seqOf('cards');
    renderKpis({ status: 'loading' });
    try {
      const [stock, flow] = await Promise.all([
        fetchJson('/analytics/cards', CARD_GROUPS.stock.query(state.filters)),
        fetchJson('/analytics/cards', CARD_GROUPS.flow.query(state.filters)),
      ]);
      if (!fresh('cards', seq)) return;
      data.cardsStock = stock.data; data.cardsFlow = flow.data;
      blockErr.cards = null;
      renderKpis({ status: 'ready' });
    } catch (err) {
      if (!fresh('cards', seq)) return;
      blockErr.cards = toApiError(err);
      renderKpis({ status: 'error' });
    }
  }

  function renderKpis({ status }) {
    for (const group of [CARD_GROUPS.stock, CARD_GROUPS.flow]) {
      const g = kpiGroups[group.key];
      g.head.querySelector('.group-note').textContent = '';
    }
    kpiState.textContent = '';
    if (status === 'loading') {
      renderOverview(null,status);
      renderDataStates(kpiState, { name: '指标卡片', status: 'loading', skeleton: 'kpi', testid: 'kpi-loading' });
      for (const key of ['stock', 'flow']) kpiGroups[key].grid.textContent = '';
      return;
    }
    if (status === 'error') {
      renderOverview(null,status);
      const e = blockErr.cards;
      renderDataStates(kpiState, {
        name: '指标卡片', status: 'error', error: e, testid: 'kpi-error',
        onRetry: () => loadCards(),
      });
      for (const key of ['stock', 'flow']) kpiGroups[key].grid.textContent = '';
      return;
    }
    const stockResp = data.cardsStock;
    const flowResp = data.cardsFlow;
    kpiGroups.stock.head.querySelector('.group-note').textContent =
      `统计时点 asOf=${stockResp ? stockResp.asOf : '…'} · 服务端回显 filters：${echoText(stockResp && stockResp.filters, [['startDate', 'startDate'], ['endDate', 'endDate'], ['zoneId', 'zoneId'], ['categoryId', 'categoryId'], ['readerType', 'readerType']])}`;
    kpiGroups.flow.head.querySelector('.group-note').textContent =
      `统计时点 asOf=${flowResp ? flowResp.asOf : '…'} · 窗口 [${state.filters.startDate || '不限'}, ${state.filters.endDate || '默认 2026-12-01'}）`;
    const items = new Map();
    for (const card of (stockResp && stockResp.items) || []) items.set(card.metricId, card);
    for (const card of (flowResp && flowResp.items) || []) items.set(card.metricId, card);
    renderOverview(items,'ready');
    if (items.size === 0) {
      renderDataStates(kpiState, {
        name: '指标卡片', status: 'empty',
        emptyExtra: '（/analytics/cards 返回空 items —— 空集注入或当前筛选下无指标条目）',
        testid: 'kpi-empty',
      });
      for (const key of ['stock', 'flow']) kpiGroups[key].grid.textContent = '';
      return;
    }
    for (const group of [CARD_GROUPS.stock, CARD_GROUPS.flow]) {
      const grid = kpiGroups[group.key].grid;
      grid.textContent = '';
      for (const metricId of group.metrics) {
        const card = items.get(metricId);
        grid.append(kpiCard(card, metricId));
      }
    }
  }

  function kpiCard(card, metricId) {
    const meta = METRIC_META[metricId] || {};
    const tag = caliberTagOf(metricId);
    const box = el('article', {
      class: 'kpi-card', 'data-testid': `kpi-${metricId}`,
      'data-item-status': card ? card.status : 'MISSING',
    });
    const top = el('div', { class: 'kpi-top' },
      el('span', { class: 'kpi-key', title: metricId, text: metricId }),
    );
    if (card && card.status !== 'FILTER_NOT_APPLICABLE' && meta.drillable) {
      const drillBtn = el('button', {
        class: 'btn--link btn kpi-drill', type: 'button', 'data-testid': `kpi-drill-${metricId}`,
        text: '明细 →', 'aria-label': `查看${(card && card.label) || meta.label}明细`,
        onclick: (event) => openDetail({
          metricId, label: (card && card.label) || meta.label,
          drill: {}, expectedTotal: card && card.total !== null ? card.total : null,
          source: event.currentTarget, sourceName: 'card',
        }),
      });
      top.append(drillBtn);
      box.classList.add('is-drillable');
    }
    box.append(top);
    box.append(el('span', { class: 'kpi-label', text: (card && card.label) || meta.label || metricId }));
    if (!card) {
      box.append(el('span', { class: 'kpi-value', text: '—' }));
      box.append(el('span', { class: 'kpi-foot', text: '该条目未包含在服务端返回中' }));
      return box;
    }
    if (card.status === 'FILTER_NOT_APPLICABLE') {
      box.append(el('span', { class: 'kpi-value is-na', text: '不适用' }));
      box.append(el('span', { class: 'kpi-foot caliber--na caliber', text: `FILTER_NOT_APPLICABLE · 不适用参数：${(card.notApplicableFilters || []).join('、') || '—'}（不伪造为 0）` }));
      return box;
    }
    box.append(el('span', { class: 'kpi-value' },
      el('span', { text: fmtCardValue(card) }),
      el('span', { class: 'kpi-unit', text: card.unit || '' }),
    ));
    const foot = el('span', { class: 'kpi-foot' },
      el('span', { class: `caliber ${tag.cls}`, text: tag.text }),
      el('span', { text: caliberFootText(metricId) }),
    );
    if (meta.cls === 'ratio' && card.numerator !== null && card.numerator !== undefined && card.denominator !== null && card.denominator !== undefined) {
      box.append(el('span', { class: 'kpi-ratio-line', text: `分子 ${fmtInt(card.numerator)} / 分母 ${fmtInt(card.denominator)}` }));
    }
    box.append(foot);
    return box;
  }

  /* ── 趋势 ────────────────────────────────────────────────── */
  async function loadTrend() {
    const seq = seqOf('trend');
    refs.trendCaliber.body.textContent = '';
    renderDataStates(refs.trendCaliber.body, { name: '借阅趋势', status: 'loading', skeleton: 'chart' });
    const q = { granularity: state.granularity };
    if (state.filters.startDate) q.startDate = state.filters.startDate;
    if (state.filters.endDate) q.endDate = state.filters.endDate;
    if (state.filters.zoneId) q.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) q.categoryId = state.filters.categoryId;
    if (state.filters.readerType) q.readerType = state.filters.readerType;
    try {
      const res = await fetchJson('/analytics/trend', q);
      if (!fresh('trend', seq)) return;
      data.trend = res.data;
      blockErr.trend = null;
      renderTrend();
    } catch (err) {
      if (!fresh('trend', seq)) return;
      blockErr.trend = toApiError(err);
      renderTrend();
    }
  }

  function trendItems() { return (data.trend && data.trend.items) || []; }

  function renderTrend() {
    const ref = refs.trendCaliber;
    ref.body.textContent = '';
    if (blockErr.trend) {
      renderCaliber(ref, { endpoint: '/analytics/trend', scope: `窗口 [${state.filters.startDate || '不限'}, ${state.filters.endDate || '默认 2026-12-01'}） · ${state.granularity === 'day' ? '按日' : '按月'}`, resp: null });
      renderDataStates(ref.body, { name: '借阅趋势', status: 'error', error: blockErr.trend, onRetry: loadTrend, testid: 'trend-error' });
      return;
    }
    const resp = data.trend;
    renderCaliber(ref, {
      endpoint: '/analytics/trend',
      scope: `窗口 [${state.filters.startDate || '不限'}, ${state.filters.endDate || '默认 2026-12-01'}） · ${resp.granularity === 'month' ? '按月' : '按日'}`,
      resp,
      extra: [`合计（全部桶之和）借出 ${fmtInt(resp.totals && resp.totals.loanOutCount)} / 归还 ${fmtInt(resp.totals && resp.totals.returnCount)}`],
    });
    const items = trendItems();
    if (!items.length) {
      renderDataStates(ref.body, { name: '借阅趋势', status: 'empty', testid: 'trend-empty' });
      trendTableBtn.disabled = true;
      return;
    }
    trendTableBtn.disabled = false;
    trendChart.update({
      categories: items.map((i) => i.bucketStart),
      series: [
        { name: '借出册次', color: '#245DA8', values: items.map((i) => i.loanOutCount) },
        { name: '归还册次', color: '#2E8A81', values: items.map((i) => i.returnCount) },
      ],
    });
    ref.body.append(trendChart.root);
  }

  function drillTrendPoint(seriesIndex, catIndex, sourceEl) {
    const items = trendItems();
    const item = items[catIndex];
    if (!item) return;
    const bucketStart = item.bucketStart;
    const bucketEnd = state.granularity === 'month' ? nextMonthStart(bucketStart) : addDays(bucketStart, 1);
    const isReturn = seriesIndex === 1;
    openDetail({
      metricId: isReturn ? 'return_count' : 'loan_out_count',
      label: `${isReturn ? '归还' : '借出'}趋势桶 ${bucketStart}${state.granularity === 'month' ? '（月）' : '（日）'}`,
      drill: { bucket: bucketStart, bucketEnd },
      expectedTotal: isReturn ? item.returnCount : item.loanOutCount,
      source: sourceEl, sourceName: 'trend',
    });
  }

  // 趋势数据表（键盘等价入口）
  function trendTableView() {
    const items = trendItems();
    const rows = items.map((item) => ({
      cells: [
        item.bucketStart,
        el('span', { class: 'num', text: fmtInt(item.loanOutCount) }),
        el('span', { class: 'num', text: fmtInt(item.returnCount) }),
        el('button', { class: 'btn--link btn', type: 'button', text: '借出明细', 'data-testid': `trend-drill-out-${item.bucketStart}`, onclick: () => drillTrendPoint(0, items.indexOf(item), refs.trendChartHost) }),
        el('button', { class: 'btn--link btn', type: 'button', text: '归还明细', 'data-testid': `trend-drill-ret-${item.bucketStart}`, onclick: () => drillTrendPoint(1, items.indexOf(item), refs.trendChartHost) }),
      ],
    }));
    return buildTable({
      columns: [
        { label: '桶起点（含）' }, { label: '借出册次', numeric: true }, { label: '归还册次', numeric: true }, { label: '下钻借出' }, { label: '下钻归还' },
      ],
      rows, caption: '借阅趋势等价数据表，每行提供下钻按钮',
    });
  }

  /* ── 馆藏总览 ────────────────────────────────────────────── */
  async function loadInventory() {
    const seq = seqOf('inventory');
    refs.invCaliber.body.textContent = '';
    renderDataStates(refs.invCaliber.body, { name: '馆藏总览', status: 'loading', skeleton: 'chart' });
    const q = { groupBy: state.groupBy };
    if (state.filters.zoneId) q.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) q.categoryId = state.filters.categoryId;
    try {
      const res = await fetchJson('/inventory/summary', q);
      if (!fresh('inventory', seq)) return;
      data.inventory = res.data;
      blockErr.inventory = null;
      renderInventory();
    } catch (err) {
      if (!fresh('inventory', seq)) return;
      blockErr.inventory = toApiError(err);
      renderInventory();
    }
  }

  function renderInventory() {
    const ref = refs.invCaliber;
    ref.body.textContent = '';
    if (blockErr.inventory) {
      renderCaliber(ref, { endpoint: '/inventory/summary', scope: '时点库存（不传时间窗）', resp: null });
      renderDataStates(ref.body, { name: '馆藏总览', status: 'error', error: blockErr.inventory, onRetry: loadInventory, testid: 'inventory-error' });
      invConservation.textContent = '';
      return;
    }
    const resp = data.inventory;
    renderCaliber(ref, {
      endpoint: '/inventory/summary',
      scope: `时点库存 · 分组 ${({ none: '合计', status: '状态', zone: '阅览区', category: '分类' })[resp.groupBy] || resp.groupBy}（不传时间窗与读者类型）`,
      resp,
    });
    invConservation.textContent = resp.conservation
      ? `守恒校验 ${resp.conservation.balanced ? '通过' : '异常'}：全馆册件 ${fmtInt(resp.conservation.copyTotal)} = 五态之和 ${fmtInt(resp.conservation.sumOfStatuses)}；在借册 ${fmtInt(resp.conservation.onLoanCopyCount)} = 未结借阅 ${fmtInt(resp.conservation.openLoanCount)}`
      : '';
    const items = resp.items || [];
    const meaningful = items.filter((i) => Number(i.copyTotal || 0) > 0);
    if (!meaningful.length) {
      renderDataStates(ref.body, { name: '馆藏总览', status: 'empty', emptyExtra: '（copyTotal 为 0）', testid: 'inventory-empty' });
      invTableBtn.disabled = true;
      return;
    }
    invTableBtn.disabled = false;
    const STATUS_ORDER = ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'];
    const STATUS_NAMES = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
    if (resp.groupBy === 'none') {
      const first = items[0];
      invChart.update({
        groups: STATUS_ORDER.map((s) => STATUS_NAMES[s]),
        series: [{ name: '册件数', values: STATUS_ORDER.map((s) => (first.statusCounts[s] || 0)), colors: ['#009e73', '#0072b2', '#d55e00', '#e69f00', '#6b778c'] }],
      });
    } else {
      invChart.update({
        groups: items.map((i) => i.groupLabel),
        series: STATUS_ORDER.map((s, si) => ({
          name: STATUS_NAMES[s], stack: 'total',
          values: items.map((i) => (i.statusCounts[s] || 0)),
        })),
      });
    }
    if (resp.groupBy==='none') {
      const item=items[0], total=Number(item.copyTotal);
      const colors=['#2E8A81','#245DA8','#C75C54','#DBA74D','#A6B1BE'];
      const ring=el('div',{class:'showcase-inventory-ring'});
      const canvas=el('div',{class:'ring-visual','aria-hidden':'true'});
      let at=0;const stops=STATUS_ORDER.map((key,index)=>{const start=at;at+=Number(item.statusCounts[key]||0)*100/total;return colors[index]+' '+start+'% '+at+'%';});
      canvas.style.background='conic-gradient('+stops.join(',')+')';
      canvas.append(el('div',{class:'ring-center'},el('strong',{text:fmtInt(total)}),el('span',{text:'馆藏合计 · 册'})));
      const legend=el('div',{class:'ring-legend'});
      STATUS_ORDER.forEach((key,i)=>{
        const btn=el('button',{class:'ring-row',type:'button'},el('i',{style:'background:'+colors[i]}),el('span',{text:STATUS_NAMES[key]}),el('b',{text:fmtInt(item.statusCounts[key]||0)}));
        btn.addEventListener('click',()=>drillInventoryGroup(i,btn));legend.append(btn);
      });
      ring.append(canvas,legend); refs.invCaliber.body.append(ring);
    } else refs.invCaliber.body.append(invChart.root);
  }

  function drillInventoryGroup(groupIndex, sourceEl) {
    const resp = data.inventory;
    if (!resp) return;
    if (resp.groupBy === 'none') {
      const STATUS_ORDER = ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'];
      const STATUS_NAMES = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
      const statusKey = STATUS_ORDER[groupIndex];
      const value = (resp.items[0].statusCounts[statusKey] || 0);
      if (statusKey === 'on_loan') {
        openDetail({ metricId: 'on_loan_copy_count', label: '库存状态：借出中', drill: {}, expectedTotal: value, source: sourceEl, sourceName: 'inventory' });
      } else {
        openDetail({ metricId: 'copy_status_count', label: `库存状态：${STATUS_NAMES[statusKey]}`, drill: { status: statusKey }, expectedTotal: value, source: sourceEl, sourceName: 'inventory' });
      }
      return;
    }
    const item = resp.items[groupIndex];
    if (!item) return;
    const drillPatch = resp.groupBy === 'zone' ? { zoneId: item.groupKey } : { categoryId: item.groupKey };
    openDetail({ metricId: 'copy_total', label: `库存分组：${item.groupLabel}`, drill: drillPatch, expectedTotal: item.copyTotal, source: sourceEl, sourceName: 'inventory' });
  }

  /* ── 热力图 ──────────────────────────────────────────────── */
  async function loadHeatmap() {
    const seq = seqOf('heatmap');
    refs.heatCaliber.body.textContent = '';
    renderDataStates(refs.heatCaliber.body, { name: '阅览区×星期热力图', status: 'loading', skeleton: 'chart' });
    const q = {};
    if (state.filters.startDate) q.startDate = state.filters.startDate;
    if (state.filters.endDate) q.endDate = state.filters.endDate;
    if (state.filters.zoneId) q.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) q.categoryId = state.filters.categoryId;
    if (state.filters.readerType) q.readerType = state.filters.readerType;
    try {
      const res = await fetchJson('/analytics/heatmap', q);
      if (!fresh('heatmap', seq)) return;
      data.heatmap = res.data;
      blockErr.heatmap = null;
      renderHeatmap();
    } catch (err) {
      if (!fresh('heatmap', seq)) return;
      blockErr.heatmap = toApiError(err);
      renderHeatmap();
    }
  }

  function renderHeatmap() {
    const ref = refs.heatCaliber;
    ref.body.textContent = '';
    if (blockErr.heatmap) {
      renderCaliber(ref, { endpoint: '/analytics/heatmap', scope: '借出册次（阅览区 × ISO 星期）', resp: null });
      renderDataStates(ref.body, { name: '阅览区×星期热力图', status: 'error', error: blockErr.heatmap, onRetry: loadHeatmap, testid: 'heatmap-error' });
      return;
    }
    const resp = data.heatmap;
    renderCaliber(ref, { endpoint: '/analytics/heatmap', scope: '借出册次（阅览区 × ISO 星期）', resp, extra: [`合计 ${fmtInt(resp.total)}（应等于同筛选借出册次）`] });
    const items = resp.items || [];
    if (!items.length) {
      renderDataStates(ref.body, { name: '阅览区×星期热力图', status: 'empty', testid: 'heatmap-empty' });
      heatTableBtn.disabled = true;
      heatFootLabel.textContent = '未选择单元格';
      return;
    }
    heatTableBtn.disabled = false;
    const zones = (dims && dims.zones) || [...new Set(items.map((i) => i.zoneId))].map((z) => ({ zoneId: z, name: z }));
    const valueOf = (zone, weekday) => {
      const hit = items.find((i) => i.zoneId === zone.zoneId && i.weekday === weekday);
      return hit ? hit.loanOutCount : 0;
    };
    refs.heatGrid = createHeatmapGrid(ref.body, {
      zones,
      valueOf,
      selected: state.hl,
      labelOf: (z) => z.name,
      onSelect: (zone, weekday, value, sourceEl) => {
        state.hl = { zoneId: zone.zoneId, weekday };
        renderHeatHighlight();
        openDetail({
          metricId: 'loan_out_count',
          label: `热力图单元格：${zone.name} · ${WEEKDAY_TEXT[weekday - 1]}`,
          drill: { zoneId: zone.zoneId, weekday },
          expectedTotal: value,
          source: sourceEl || null, sourceName: 'heatmap',
        });
      },
    });
    renderHeatHighlight();
  }

  function renderHeatHighlight() {
    if (refs.heatGrid) refs.heatGrid.setSelected(state.hl);
    heatFootLabel.textContent = state.hl
      ? `${zoneName(state.hl.zoneId)} · ${WEEKDAY_TEXT[state.hl.weekday - 1]}`
      : '未选择单元格（点击或按 Enter 选择非零单元格）';
  }

  /* ── 排行 ────────────────────────────────────────────────── */
  async function loadRanking() {
    const seq = seqOf('ranking');
    refs.rankCaliber.body.textContent = '';
    renderDataStates(refs.rankCaliber.body, { name: '热门分类排行', status: 'loading', skeleton: 'chart' });
    const q = {};
    if (state.filters.startDate) q.startDate = state.filters.startDate;
    if (state.filters.endDate) q.endDate = state.filters.endDate;
    if (state.filters.zoneId) q.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) q.categoryId = state.filters.categoryId;
    if (state.filters.readerType) q.readerType = state.filters.readerType;
    try {
      const res = await fetchJson('/analytics/rankings/categories', q);
      if (!fresh('ranking', seq)) return;
      data.ranking = res.data;
      blockErr.ranking = null;
      renderRanking();
    } catch (err) {
      if (!fresh('ranking', seq)) return;
      blockErr.ranking = toApiError(err);
      renderRanking();
    }
  }

  function renderRanking() {
    const ref = refs.rankCaliber;
    ref.body.textContent = '';
    if (blockErr.ranking) {
      renderCaliber(ref, { endpoint: '/analytics/rankings/categories', scope: '一级分类借出册次降序', resp: null });
      renderDataStates(ref.body, { name: '热门分类排行', status: 'error', error: blockErr.ranking, onRetry: loadRanking, testid: 'ranking-error' });
      rankTotalNote.textContent = '';
      return;
    }
    const resp = data.ranking;
    renderCaliber(ref, { endpoint: '/analytics/rankings/categories', scope: '一级分类借出册次降序', resp });
    rankTotalNote.textContent = `服务端返回排行 total（截断前全部分类合计）：${fmtInt(resp.total)}`;
    const items = resp.items || [];
    if (!items.length) {
      renderDataStates(ref.body, { name: '热门分类排行', status: 'empty', testid: 'ranking-empty' });
      rankTableBtn.disabled = true;
      return;
    }
    rankTableBtn.disabled = false;
    refs.rankList = createRankingList(ref.body, {
      items,
      valueOf: (i) => i.loanOutCount,
      nameOf: (i) => i.categoryName,
      onDrill: (item) => openDetail({
        metricId: 'loan_out_count',
        label: `热门分类：${item.categoryName}`,
        drill: { categoryId: item.categoryId },
        expectedTotal: item.loanOutCount,
        source: null, sourceName: 'ranking',
      }),
    });
  }

  /* ── 运营健康 ────────────────────────────────────────────── */
  async function loadHealth() {
    const seq = seqOf('health');
    refs.healthCaliber.body.textContent = '';
    renderDataStates(refs.healthCaliber.body, { name: '运营健康', status: 'loading', skeleton: 'chart' });
    const stockQ = { metricIds: 'on_loan_rate,overdue_open_rate' };
    if (state.filters.zoneId) stockQ.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) stockQ.categoryId = state.filters.categoryId;
    if (state.filters.readerType) stockQ.readerType = state.filters.readerType;
    const flowQ = { metricIds: 'return_on_time_rate' };
    if (state.filters.startDate) flowQ.startDate = state.filters.startDate;
    if (state.filters.endDate) flowQ.endDate = state.filters.endDate;
    if (state.filters.zoneId) flowQ.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) flowQ.categoryId = state.filters.categoryId;
    if (state.filters.readerType) flowQ.readerType = state.filters.readerType;
    try {
      const [stock, flow] = await Promise.all([
        fetchJson('/analytics/health', stockQ),
        fetchJson('/analytics/health', flowQ),
      ]);
      if (!fresh('health', seq)) return;
      data.healthStock = stock.data; data.healthFlow = flow.data;
      blockErr.health = null;
      renderHealth();
    } catch (err) {
      if (!fresh('health', seq)) return;
      blockErr.health = toApiError(err);
      renderHealth();
    }
  }

  const HEALTH_FORMULA = {
    on_loan_rate: '在借册 / 馆藏册总数',
    overdue_open_rate: '当前在借逾期笔数 / 在借册数',
    return_on_time_rate: '按期归还册次 / 归还册次',
  };

  function renderHealth() {
    const ref = refs.healthCaliber;
    ref.body.textContent = '';
    if (blockErr.health) {
      renderCaliber(ref, { endpoint: '/analytics/health', scope: '时点比率与窗口比率并存（逐条目 N/A）', resp: null });
      renderDataStates(ref.body, { name: '运营健康', status: 'error', error: blockErr.health, onRetry: loadHealth, testid: 'health-error' });
      return;
    }
    const stock = data.healthStock;
    const flow = data.healthFlow;
    renderCaliber(ref, {
      endpoint: '/analytics/health',
      scope: `时点比率 asOf=${stock && stock.asOf} + 窗口比率 [${state.filters.startDate || '不限'}, ${state.filters.endDate || '默认 2026-12-01'}）`,
      resp: stock,
    });
    const items = [...((stock && stock.items) || []), ...((flow && flow.items) || [])].map((item) => ({
      metricId: item.metricId,
      label: (item.label && item.label !== item.metricId ? item.label : null) || item.label || item.metricId,
      formula: HEALTH_FORMULA[item.metricId] || '',
      value: item.value,
      numerator: item.numerator,
      denominator: item.denominator,
      status: item.status,
      numeratorMetric: (METRIC_META[item.metricId] || {}).numerator || null,
    }));
    if (!items.length) {
      renderDataStates(ref.body, { name: '运营健康', status: 'empty', testid: 'health-empty' });
      return;
    }
    refs.healthList = createRatioList(ref.body, {
      items,
      onDrillNumerator: (item) => openDetail({
        metricId: item.numeratorMetric,
        label: `${item.label} 的分子：${(METRIC_META[item.numeratorMetric] || {}).label || item.numeratorMetric}`,
        drill: {},
        expectedTotal: item.numerator,
        source: null, sourceName: 'health',
      }),
    });
  }

  /* ── 明细对话框（可追溯明细）─────────────────────────────── */
  function openDetail({ metricId, label, drill = {}, expectedTotal = null, source = null, sourceName = '' }) {
    let page = 1;
    const pageSize = 10;
    const query = buildDetailQuery(metricId, state.filters, drill, { page, pageSize });
    const queryUrl = `/analytics/details/${metricId}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString()}`;
    const drillText = Object.entries(drill).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${v}`).join(' · ');

    const dialog = dialogs.open({
      kicker: `下钻明细 · 来源 ${sourceName || '驾驶舱'}${drillText ? ` · 下钻 ${drillText}` : ''}`,
      title: `${label}（${metricId}）`,
      source,
      build: (body, ctx) => {
        const metaStrip = el('div', { class: 'meta-strip', 'data-testid': 'detail-meta' });
        const echoLine = el('div', { class: 'echo-line', 'data-testid': 'server-filter-echo' });
        const drillEcho = el('div', { class: 'echo-line', 'data-testid': 'server-drill-echo' });
        const checkStrip = el('div', { class: 'warn-strip', 'data-testid': 'detail-expect', role: 'status' });
        const stateBox = el('div', { 'data-testid': 'detail-states' });
        body.append(metaStrip, echoLine, drillEcho, checkStrip, stateBox);

        async function load(nextPage) {
          page = nextPage;
          const q = buildDetailQuery(metricId, state.filters, drill, { page, pageSize });
          renderDataStates(stateBox, { name: '明细', status: 'loading', skeleton: 'table', testid: 'detail-loading' });
          try {
            const res = await transport.request(`/analytics/details/${metricId}`, { query: q });
            const resp = res.data;
            metaStrip.textContent = '';
            metaStrip.append(
              el('span', { class: 'tag', text: `metricId: ${resp.metricId}` }),
              el('span', { class: 'tag', text: `metricVersion: ${resp.metricVersion}` }),
              el('span', { class: 'tag tag--onloan', text: `统计时点 asOf：${resp.asOf}` }),
              el('span', { class: 'tag tag--ok', text: `total = ${fmtInt(resp.total)}` }),
              el('span', { class: 'tag', text: `HTTP ${res.status}` }),
              el('span', { class: 'tag', text: `requestId: ${res.requestId}` }),
            );
            echoLine.textContent = '';
            echoLine.append(el('span', { text: '服务端筛选回显（仅响应 filters）：' }));
            echoLine.append(el('code', { text: echoText(resp.filters, [['startDate', 'startDate'], ['endDate', 'endDate'], ['zoneId', 'zoneId'], ['categoryId', 'categoryId'], ['readerType', 'readerType']]) }));
            drillEcho.textContent = '';
            drillEcho.append(el('span', { text: '服务端下钻回显（仅响应 drill）：' }));
            if (resp.drill) {
              drillEcho.append(el('code', { text: echoText(resp.drill, [['bucket', 'bucket'], ['bucketEnd', 'bucketEnd'], ['weekday', 'weekday'], ['status', 'status']]) }));
            } else {
              drillEcho.append(el('code', { text: '服务端响应未包含 drill 字段（登记为集成复验项）' }));
            }
            checkStrip.textContent = '';
            if (expectedTotal !== null && expectedTotal !== undefined) {
              const match = Number(resp.total) === Number(expectedTotal);
              checkStrip.className = `warn-strip${match ? ' ok' : ''}`;
              checkStrip.append(el('span', {
                text: match
                  ? `图表/卡片参考值 ${fmtInt(expectedTotal)} 与明细 total 一致（RC-6）。`
                  : `图表/卡片参考值 ${fmtInt(expectedTotal)} 与明细 total ${fmtInt(resp.total)} 不一致 —— 已如实标注，待集成后核对下钻参数语义，不静默视为一致。`,
              }));
            } else {
              checkStrip.className = 'warn-strip ok';
              checkStrip.append(el('span', { text: '本次下钻未带图表参考值。' }));
            }
            if (Number(resp.total) === 0) {
              renderDataStates(stateBox, { name: '明细', status: 'empty', emptyExtra: '（total = 0，HTTP 200 空集）', testid: 'detail-empty' });
            } else {
              stateBox.textContent = '';
              stateBox.append(buildTable({
                columns: detailColumnsOf(metricId).map((c) => ({ label: c.label, numeric: c.numeric, mono: c.mono })),
                rows: resp.items.map((row) => ({ cells: detailColumnsOf(metricId).map((c) => detailCellText(c, row)) })),
                caption: `${label} 明细`,
              }));
            }
            ctx.setFoot(pagerNodes(resp, q));
            return { focus: null };
          } catch (err) {
            const e = toApiError(err);
            renderDataStates(stateBox, {
              name: '明细', status: 'error', error: e, testid: 'detail-error',
              onRetry: () => load(page),
            });
            ctx.setFoot([el('span', { text: `${e.code || ''} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'}` })]);
            return { focus: null };
          }
        }

        function pagerNodes(resp, q) {
          const totalPages = Math.max(1, Math.ceil(Number(resp.total) / Number(resp.pageSize || pageSize)));
          const wrap = el('div', { class: 'pager', 'data-testid': 'detail-pager' },
            el('span', { text: `第 ${resp.page} / ${totalPages} 页 · 每页 ${resp.pageSize} · 合计 ${fmtInt(resp.total)} 行` }),
          );
          const prev = el('button', { class: 'btn btn--sm', type: 'button', text: '上一页', disabled: resp.page <= 1 ? 'disabled' : null });
          const next = el('button', { class: 'btn btn--sm', type: 'button', text: '下一页', disabled: resp.page >= totalPages ? 'disabled' : null });
          prev.addEventListener('click', () => load(Math.max(1, page - 1)));
          next.addEventListener('click', () => load(Math.min(totalPages, page + 1)));
          wrap.append(prev, next);
          return wrap;
        }

        load(1);
        return { focus: null };
      },
    });
    return dialog;
  }

  /* ── 数据表切换（图表键盘等价入口）───────────────────────── */
  function bindTableToggle(btn, getView, bodyRef) {
    let open = false;
    let panel = null;
    btn.addEventListener('click', () => {
      open = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        panel = el('div', { class: 'chart-table', 'data-testid': `${btn.dataset.testid}-panel` });
        panel.append(getView());
        bodyRef.append(panel);
      } else if (panel) {
        panel.remove();
        panel = null;
      }
    });
  }
  bindTableToggle(trendTableBtn, trendTableView, refs.trendCaliber.body);
  bindTableToggle(invTableBtn, () => {
    const resp = data.inventory;
    if (!resp) return buildTable({ columns: [{ label: '—' }], rows: [] });
    const STATUS_ORDER = ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'];
    const STATUS_NAMES = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
    const rows = resp.items.map((item) => ({
      cells: [
        item.groupLabel, el('span', { class: 'num', text: fmtInt(item.copyTotal) }),
        ...STATUS_ORDER.map((s) => el('span', { class: 'num', text: fmtInt(item.statusCounts[s] || 0) })),
        el('button', { class: 'btn--link btn', type: 'button', text: '明细', onclick: () => drillInventoryGroup(resp.items.indexOf(item), refs.invChartHost) }),
      ],
    }));
    return buildTable({
      columns: [resp.groupBy === 'none' ? { label: '全馆' } : { label: resp.groupBy === 'zone' ? '阅览区' : '分类' }, { label: '册件合计', numeric: true }, ...STATUS_ORDER.map((s) => ({ label: STATUS_NAMES[s], numeric: true })), { label: '下钻' }],
      rows, caption: '馆藏总览等价数据表',
    });
  }, refs.invCaliber.body);
  bindTableToggle(heatTableBtn, () => {
    const resp = data.heatmap;
    if (!resp) return buildTable({ columns: [{ label: '—' }], rows: [] });
    const rows = (resp.items || []).map((cell) => ({
      cells: [
        zoneName(cell.zoneId), WEEKDAY_TEXT[cell.weekday - 1] || cell.weekday,
        el('span', { class: 'num', text: fmtInt(cell.loanOutCount) }),
        el('button', {
          class: 'btn--link btn', type: 'button', text: '明细',
          onclick: () => {
            state.hl = { zoneId: cell.zoneId, weekday: cell.weekday };
            renderHeatHighlight();
            openDetail({
              metricId: 'loan_out_count', label: `热力图单元格：${zoneName(cell.zoneId)} · ${WEEKDAY_TEXT[cell.weekday - 1]}`,
              drill: { zoneId: cell.zoneId, weekday: cell.weekday }, expectedTotal: cell.loanOutCount,
              source: null, sourceName: 'heatmap',
            });
          },
        }),
      ],
    }));
    return buildTable({ columns: [{ label: '阅览区' }, { label: '星期' }, { label: '借出册次', numeric: true }, { label: '下钻' }], rows, caption: '热力图等价数据表' });
  }, refs.heatCaliber.body);
  bindTableToggle(rankTableBtn, () => {
    const resp = data.ranking;
    if (!resp) return buildTable({ columns: [{ label: '—' }], rows: [] });
    const rows = (resp.items || []).map((item) => ({
      cells: [
        `第 ${item.rank} 名`, item.categoryName,
        el('span', { class: 'num', text: fmtInt(item.loanOutCount) }),
        el('button', {
          class: 'btn--link btn', type: 'button', text: '明细',
          onclick: () => openDetail({
            metricId: 'loan_out_count', label: `热门分类：${item.categoryName}`,
            drill: { categoryId: item.categoryId }, expectedTotal: item.loanOutCount,
            source: null, sourceName: 'ranking',
          }),
        }),
      ],
    }));
    return buildTable({ columns: [{ label: '名次' }, { label: '分类' }, { label: '借出册次', numeric: true }, { label: '下钻' }], rows, caption: '热门分类等价数据表' });
  }, refs.rankCaliber.body);

  /* ── 分段控件 ────────────────────────────────────────────── */
  granSeg.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.granularity = btn.dataset.gran;
      granSeg.querySelectorAll('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
      loadTrend();
    });
  });
  invSeg.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.groupBy = btn.dataset.gb;
      invSeg.querySelectorAll('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
      loadInventory();
    });
  });

  /* ── 全局刷新 ────────────────────────────────────────────── */
  async function refreshAll() {
    await Promise.allSettled([loadCards(), loadTrend(), loadInventory(), loadHeatmap(), loadRanking(), loadHealth(), loadAccessions()]);
    const asofs = [data.cardsStock, data.cardsFlow, data.trend, data.heatmap, data.ranking, data.inventory]
      .filter(Boolean).map((d) => d.asOf);
    asofNote.textContent = `各分区统计时点（asOf）：${[...new Set(asofs)].join('；')} —— 与页头“数据集截止”区分；本页未使用浏览器系统时间推断任何业务状态。`;
  }

  root.querySelector('[data-testid="reload-dashboard"]').addEventListener('click', () => { refreshAll(); });

  return {
    mount: refreshAll,
    refresh: refreshAll,
    applyFilters,
    get state() { return state; },
  };
}
