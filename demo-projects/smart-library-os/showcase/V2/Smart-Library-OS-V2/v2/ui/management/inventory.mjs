/* ===========================================================================
 * Smart Library OS V2 · 管理页④库存分析（inventory.mjs）
 * ---------------------------------------------------------------------------
 * 应用入口与启动：同 v2/ui/management/catalog.mjs 头注 —— 工厂契约
 *   createInventoryPage({ root, transport, meta, dims, dialogs, preset })，
 *   由 pilot.html 集成接线（?page=inventory）或本节点预览接线器挂载。
 * 可观察验收行为（库存分析页）：
 *   - 筛选：阅览区 / 一级分类 + 分组维度（合计/按阅览区/按分类/按状态），
 *     Enter/按钮提交、清除恢复默认；命中与无命中（零馆藏 Z05、分类-阅览区
 *     无交集组合）以统一三态呈现。
 *   - 口径约束（I-R2-5 / metrics.yaml）：时点库存端点不传时间窗与读者类型
 *     （window=false、readerType=false；传参将 422 FILTER_NOT_APPLICABLE）；
 *     库存唯一核算口径为馆藏册状态，逾期只是在借子集。
 *   - 图表与明细同一次响应：柱状图（SVG 键盘漫游：左右移动分组、Enter 下钻）
 *     + 常驻等价数据表（每行“明细”按钮）；守恒台账常驻（balanced 校验）。
 *   - 可追溯下钻：行内“明细”经 /analytics/details/{metricId} 打开对话框
 *     （仅发送契约声明且适用的参数：zoneId/categoryId/status + 分页），
 *     显示 metricId/metricVersion/asOf/total、服务端 filters 与 drill 回显、
 *     参考值与明细 total 一致性标注（RC-6；不一致如实警示）。
 *   - 库存处置不在本页执行：页头提供“前往馆藏册处置”入口（保留签收版行为）。
 * =========================================================================== */

import {
  el, fmtInt,
  explainErrorCode, toApiError, renderDataStates, buildTable,
  createBarChart, METRIC_META,
} from '../workbench.mjs';
import {
  COPY_STATUS_TEXT,
  createListFilterForm, createPageHead, goManagementPage, optionEl,
} from './catalog.mjs';

const STATUS_ORDER = ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'];
const STATUS_COLORS = ['#009e73', '#0072b2', '#d55e00', '#e69f00', '#6b778c'];
const DETAIL_COLUMN_LABELS = {
  loanId: '借阅单', loanAt: '借出时间', returnedAt: '归还时间', dueDate: '到期日', overdueDays: '逾期天数',
  copyId: '册件', readerId: '读者', zoneId: '阅览区', categoryId: '分类', bookId: '书目',
  status: '册件状态', readerType: '读者类型', registeredAt: '登记时间', eventId: '事件号', businessAt: '业务时间',
};
const COPY_STATUS_TEXT_DETAIL = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
const READER_TYPE_TEXT = { student: '学生', staff: '教职工', public: '社会公众' };

export function createInventoryPage({ root, transport, meta, dims, dialogs }) {
  const isMock = transport.mode !== 'real';
  const state = {
    filters: { zoneId: '', categoryId: '' },
    groupBy: 'zone',
    summary: null,
    busy: { load: false },
  };
  const zoneName = (id) => (dims && dims.zones ? (dims.zones.find((z) => z.zoneId === id) || {}).name || id : id);
  const catName = (id) => (dims && dims.categories ? (dims.categories.find((c) => c.categoryId === id) || {}).name || id : id);

  /* ── 骨架 ── */
  root.textContent = '';
  const gotoCopiesBtn = el('a', { class: 'btn', href: '?page=copies', 'data-testid': 'goto-copies', text: '前往馆藏册处置 →' });
  const reloadBtn = el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'reload-inventory', text: '刷新库存' });
  const shell = createPageHead(root, {
    pageKey: 'inventory',
    title: '库存分析与守恒核对',
    purpose: '以馆藏册状态为唯一核算口径查看库存分布；状态处置请到馆藏册页执行；数字可下钻到可追溯明细。',
    meta, isMock,
    extraCtas: [gotoCopiesBtn, reloadBtn],
  });
  const { notice } = shell;

  /* ── 筛选卡 ── */
  const filterCard = el('section', { class: 'sl-panel filter-card', 'aria-labelledby': 'inventory-filter-heading', 'data-testid': 'inventory-filter-card' });
  filterCard.append(
    el('div', { class: 'panel-head', style: 'margin-bottom:12px' },
      el('h2', { id: 'inventory-filter-heading', text: '库存筛选与分组' }),
      el('span', { class: 'panel-sub', text: '时点库存不传时间窗与读者类型（传参将 422 FILTER_NOT_APPLICABLE）；Enter 提交。' }),
    ),
  );
  const filterForm = el('form', { class: 'filter-grid', novalidate: true, 'data-testid': 'inventory-filter-form' });
  const zoneSelect = el('select', { class: 'select', name: 'zoneId', 'data-testid': 'inventory-zone' },
    optionEl('全部阅览区'));
  for (const z of (dims && dims.zones) || []) {
    zoneSelect.append(el('option', { value: z.zoneId, text: `${z.zoneId} · ${z.name}` }));
  }
  const catSelect = el('select', { class: 'select', name: 'categoryId', 'data-testid': 'inventory-category' },
    optionEl('全部一级分类'));
  for (const c of (dims && dims.categories) || []) {
    catSelect.append(el('option', { value: c.categoryId, text: `${c.categoryId} · ${c.name}` }));
  }
  const groupSeg = el('div', { class: 'seg-group', role: 'group', 'aria-label': '库存分组维度', 'data-testid': 'inventory-groupby' });
  for (const [value, label] of [['none', '合计'], ['zone', '按阅览区'], ['category', '按分类'], ['status', '按状态']]) {
    const btn = el('button', { class: 'seg-btn', type: 'button', 'data-gb': value, 'aria-pressed': state.groupBy === value ? 'true' : 'false', text: label });
    btn.addEventListener('click', () => {
      state.groupBy = value;
      groupSeg.querySelectorAll('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', b.dataset.gb === value ? 'true' : 'false'));
      filterCtl.setStatus(`分组维度已切换为「${label}」，正在重新加载…`);
      loadSummary().catch(() => {});
    });
    groupSeg.append(btn);
  }
  filterForm.append(
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '阅览区' }), zoneSelect),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '一级分类' }), catSelect),
    el('div', { class: 'field' }, el('span', { class: 'field-label', text: '分组维度' }), groupSeg),
    el('div', { class: 'filter-submit-cell' },
      el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'inventory-apply', text: '应用筛选 (Enter)' }),
      el('button', { class: 'btn', type: 'button', 'data-role': 'clear-filters', 'data-testid': 'inventory-clear', text: '清除筛选' }),
    ),
  );
  const filterStatus = el('div', { class: 'filter-status', 'aria-live': 'polite', 'data-testid': 'inventory-filter-status' });
  filterCard.append(filterForm, filterStatus);
  root.append(filterCard);

  /* ── 图表块（与明细表同一次响应）── */
  const chartBlock = el('section', { class: 'sl-panel chart-block', id: 'section-inventory-summary', 'aria-labelledby': 'inventory-chart-title' });
  chartBlock.append(
    el('div', { class: 'chart-head' },
      el('div', {},
        el('h3', { id: 'inventory-chart-title', text: '库存分组分布' }),
        el('p', { class: 'caliber-line', 'data-testid': 'inventory-caliber' }),
      ),
      (() => {
        const tableBtn = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'data-testid': 'inventory-table-toggle', text: '数据表（键盘等价）' });
        return tableBtn;
      })(),
    ),
  );
  const chartBody = el('div', { class: 'chart-body', 'data-testid': 'inventory-chart-body' });
  const chartFoot = el('div', { class: 'chart-foot' });
  const conservationStrip = el('span', { 'data-testid': 'inventory-conservation', text: '' });
  chartFoot.append(conservationStrip);
  chartBlock.append(chartBody, chartFoot);
  root.append(chartBlock);
  const chartTableBtn = chartBlock.querySelector('[data-testid="inventory-table-toggle"]');
  const caliberLine = chartBlock.querySelector('[data-testid="inventory-caliber"]');

  const invChart = createBarChart(chartBody, {
    groups: [], series: [], unit: '册',
    ariaLabel: '库存分组分布柱状图。左右方向键移动分组，Enter 打开对应分组或状态的库存明细。',
    onActivate: (groupIndex) => drillGroup(groupIndex, invChart.host),
  });

  /* ── 分组明细表块 ── */
  const tablePanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'inventory-table-heading' });
  tablePanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'inventory-table-heading', text: '分组库存明细表（与图表同一次响应）' }),
      el('span', { class: 'panel-sub', text: '分桶为维度全部成员（含 copyTotal 为 0 的分桶，不静默丢弃）；行内“明细”下钻可追溯明细。' }),
    ),
  );
  const tableMeta = el('div', { class: 'table-meta-line', 'data-testid': 'inventory-meta' });
  const tableState = el('div', { 'data-testid': 'inventory-list-state' });
  tablePanel.append(tableMeta, tableState);
  root.append(tablePanel);

  root.append(el('p', { class: 'small muted', 'data-testid': 'inventory-foot-note' },
    el('span', { text: '守恒口径（I-R3-2）：册件总数 = 五态之和；在借册 = 未结借阅。当前在借逾期与历史逾期归还的细分口径为试运行候选（I-R3-1/A-08 未裁决），不写入正式语义；子类下钻（A-14）仍为待决处置能力。' }),
  ));

  /* ── 数据加载 ── */
  const seqs = { summary: 0 };
  const blockErr = { summary: null };
  const fresh = (key, s) => seqs[key] === s;

  async function loadSummary() {
    const seq = ++seqs.summary;
    state.busy.load = true;
    caliberLine.textContent = '';
    tableMeta.textContent = '';
    renderDataStates(chartBody, { name: '库存分组分布', status: 'loading', skeleton: 'chart', testid: 'inventory-loading' });
    renderDataStates(tableState, { name: '分组库存明细表', status: 'loading', skeleton: 'table', testid: 'inventory-table-loading' });
    const query = { groupBy: state.groupBy };
    if (state.filters.zoneId) query.zoneId = state.filters.zoneId;
    if (state.filters.categoryId) query.categoryId = state.filters.categoryId;
    try {
      const res = await transport.request('/inventory/summary', { query });
      if (!fresh('summary', seq)) return;
      state.summary = res.data;
      blockErr.summary = null;
      renderSummary();
    } catch (err) {
      if (!fresh('summary', seq)) return;
      blockErr.summary = toApiError(err);
      renderSummary();
    } finally {
      state.busy.load = false;
    }
  }

  function renderCaliber(resp) {
    caliberLine.textContent = '';
    caliberLine.append(
      el('span', { text: '来源 /inventory/summary' }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `时点库存 · 分组 ${{ none: '合计', status: '状态', zone: '阅览区', category: '分类' }[resp.groupBy] || resp.groupBy}（不传时间窗与读者类型）` }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `统计时点 asOf=${resp.asOf || '…'}` }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `筛选回显 zoneId=${(resp.filters && resp.filters.zoneId) ?? 'null'} · categoryId=${(resp.filters && resp.filters.categoryId) ?? 'null'}` }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: `metricVersion=${resp.metricVersion || '—'}` }),
    );
  }

  function renderSummary() {
    chartBody.textContent = '';
    tableMeta.textContent = '';
    const resp = state.summary;
    if (blockErr.summary) {
      renderCaliber({ groupBy: state.groupBy, asOf: '…', filters: state.filters, metricVersion: '—' });
      renderDataStates(chartBody, { name: '库存分组分布', status: 'error', error: blockErr.summary, onRetry: loadSummary, testid: 'inventory-error' });
      renderDataStates(tableState, { name: '分组库存明细表', status: 'error', error: blockErr.summary, onRetry: loadSummary, testid: 'inventory-table-error' });
      conservationStrip.textContent = '';
      return;
    }
    renderCaliber(resp);
    conservationStrip.textContent = resp.conservation
      ? `全馆守恒校验 ${resp.conservation.balanced ? '通过' : '异常'}（全馆口径，不随阅览区/分类筛选缩放）：全馆册件 ${fmtInt(resp.conservation.copyTotal)} = 五态之和 ${fmtInt(resp.conservation.sumOfStatuses)}；在借册 ${fmtInt(resp.conservation.onLoanCopyCount)} = 未结借阅 ${fmtInt(resp.conservation.openLoanCount)}`
      : '';
    const items = resp.items || [];
    if (!items.length) {
      renderDataStates(chartBody, { name: '库存分组分布', status: 'empty', emptyExtra: '（/inventory/summary 返回空 items）', testid: 'inventory-empty' });
      renderDataStates(tableState, { name: '分组库存明细表', status: 'empty', emptyExtra: '（/inventory/summary 返回空 items）', testid: 'inventory-table-empty' });
      chartTableBtn.disabled = true;
      return;
    }
    chartTableBtn.disabled = false;
    if (state.groupBy === 'none') {
      const first = items[0];
      invChart.update({
        groups: STATUS_ORDER.map((s) => COPY_STATUS_TEXT[s]),
        series: [{ name: '册件数', values: STATUS_ORDER.map((s) => Number(first.statusCounts[s] || 0)), colors: STATUS_COLORS }],
      });
    } else if (state.groupBy === 'status') {
      invChart.update({
        groups: items.map((i) => COPY_STATUS_TEXT[i.groupKey] || i.groupLabel),
        series: [{ name: '册件数', values: items.map((i) => Number(i.copyTotal || 0)), colors: STATUS_COLORS }],
      });
    } else {
      invChart.update({
        groups: items.map((i) => i.groupLabel),
        series: STATUS_ORDER.map((s, si) => ({
          name: COPY_STATUS_TEXT[s], stack: 'total',
          values: items.map((i) => Number(i.statusCounts[s] || 0)),
          color: STATUS_COLORS[si],
        })),
      });
    }
    chartBody.append(invChart.root);
    chartFootTitle();
    renderDetailTable(items);
  }

  function chartFootTitle() {
    if (!chartFoot.querySelector('.chart-foot-note')) {
      chartFoot.append(el('span', { class: 'chart-foot-note', text: '图表聚焦后左右方向键移动分组、Enter 下钻；或使用数据表逐行下钻。' }));
    }
  }

  function renderDetailTable(items) {
    tableMeta.textContent = '';
    const totalAll = items.reduce((a, b) => a + Number(b.copyTotal || 0), 0);
    tableMeta.append(el('span', {
      text: `服务端回显：groupBy=${resp_groupBy()} · zoneId=${state.filters.zoneId || 'null'} · categoryId=${state.filters.categoryId || 'null'} · asOf=${state.summary.asOf} · 分桶合计 ${fmtInt(totalAll)} 册`,
    }));
    const rows = items.map((item, index) => ({
      cells: [
        el('span', { text: item.groupLabel }),
        el('span', { class: 'num', text: fmtInt(item.copyTotal) }),
        ...STATUS_ORDER.map((s) => el('span', { class: 'num', text: fmtInt(item.statusCounts[s] || 0) })),
        drillButton(item, index),
      ],
    }));
    renderDataStates(tableState, {
      name: '分组库存明细表', status: 'ready', testid: 'inventory-table',
      content: () => buildTable({
        columns: [
          { label: groupColumnLabel() }, { label: '册件合计', numeric: true },
          ...STATUS_ORDER.map((s) => ({ label: COPY_STATUS_TEXT[s], numeric: true })),
          { label: '下钻明细' },
        ],
        rows, caption: '分组库存明细表（与图表同一次响应；含 copyTotal 为 0 的分桶）',
      }),
    });
  }

  function resp_groupBy() { return state.summary ? state.summary.groupBy : state.groupBy; }
  function groupColumnLabel() {
    return { none: '全馆', status: '册件状态', zone: '阅览区', category: '一级分类' }[resp_groupBy()] || '分组';
  }

  function drillButton(item, index) {
    const isStatusRow = resp_groupBy() === 'none' || resp_groupBy() === 'status';
    const label = isStatusRow ? '状态明细' : '明细';
    return el('button', {
      class: 'btn btn--sm btn--ghost', type: 'button', 'data-testid': `inventory-drill-${item.groupKey}`,
      text: label,
      'aria-label': `下钻${item.groupLabel}的库存明细（册件 ${fmtInt(item.copyTotal)}）`,
      onclick: (event) => {
        if (resp_groupBy() === 'none') {
          // 合计视图：行即状态行（items[0].statusCounts），按状态列下钻
          drillStatusRow(item, STATUS_ORDER[index], event.currentTarget);
        } else if (resp_groupBy() === 'status') {
          drillStatusRow(item, item.groupKey, event.currentTarget);
        } else {
          openDetail({
            metricId: 'copy_total',
            label: `库存分组：${item.groupLabel}（${resp_groupBy() === 'zone' ? '阅览区' : '分类'}）`,
            drill: resp_groupBy() === 'zone' ? { zoneId: item.groupKey } : { categoryId: item.groupKey },
            expectedTotal: item.copyTotal,
            source: event.currentTarget, sourceName: 'inventory-table',
          });
        }
      },
    });
  }

  function drillStatusRow(item, statusKey, source) {
    const value = resp_groupBy() === 'status' ? item.copyTotal : Number(item.statusCounts[statusKey] || 0);
    if (statusKey === 'on_loan') {
      openDetail({ metricId: 'on_loan_copy_count', label: '库存状态：借出中', drill: {}, expectedTotal: value, source, sourceName: 'inventory-table' });
    } else {
      openDetail({ metricId: 'copy_status_count', label: `库存状态：${COPY_STATUS_TEXT[statusKey] || statusKey}`, drill: { status: statusKey }, expectedTotal: value, source, sourceName: 'inventory-table' });
    }
  }

  function drillGroup(groupIndex, sourceEl) {
    const resp = state.summary;
    if (!resp) return;
    const items = resp.items || [];
    if (resp.groupBy === 'none') {
      drillStatusRow(items[0], STATUS_ORDER[groupIndex], sourceEl);
    } else if (resp.groupBy === 'status') {
      drillStatusRow(items[groupIndex], items[groupIndex].groupKey, sourceEl);
    } else {
      const item = items[groupIndex];
      if (!item) return;
      openDetail({
        metricId: 'copy_total',
        label: `库存分组：${item.groupLabel}`,
        drill: resp.groupBy === 'zone' ? { zoneId: item.groupKey } : { categoryId: item.groupKey },
        expectedTotal: item.copyTotal,
        source: sourceEl, sourceName: 'inventory-chart',
      });
    }
  }

  /* ── 等价数据表（图表键盘等价入口）── */
  let chartTableOpen = false;
  let chartTablePanel = null;
  chartTableBtn.addEventListener('click', () => {
    chartTableOpen = !chartTableOpen;
    chartTableBtn.setAttribute('aria-expanded', chartTableOpen ? 'true' : 'false');
    if (chartTableOpen) {
      chartTablePanel = el('div', { class: 'chart-table', 'data-testid': 'inventory-table-toggle-panel' });
      chartTablePanel.append(inventoryTableView());
      chartBody.append(chartTablePanel);
    } else if (chartTablePanel) {
      chartTablePanel.remove();
      chartTablePanel = null;
    }
  });
  function inventoryTableView() {
    const resp = state.summary;
    if (!resp) return buildTable({ columns: [{ label: '—' }], rows: [] });
    const items = resp.items || [];
    const rows = items.map((item, index) => ({
      cells: [
        item.groupLabel,
        el('span', { class: 'num', text: fmtInt(item.copyTotal) }),
        ...STATUS_ORDER.map((s) => el('span', { class: 'num', text: fmtInt(item.statusCounts[s] || 0) })),
        (() => {
          const btn = drillButton(item, index);
          btn.textContent = '明细';
          return btn;
        })(),
      ],
    }));
    return buildTable({
      columns: [groupColumnLabel(), { label: '册件合计', numeric: true }, ...STATUS_ORDER.map((s) => ({ label: COPY_STATUS_TEXT[s], numeric: true })), { label: '下钻' }],
      rows, caption: '库存分组分布等价数据表',
    });
  }

  /* ── 可追溯明细对话框（/analytics/details/{metricId}）── */
  function buildDrillQuery(metricId, drill, page) {
    const q = { page, pageSize: 10 };
    const m = METRIC_META[metricId];
    if (m && m.filters.zoneId) {
      const z = drill.zoneId || state.filters.zoneId;
      if (z) q.zoneId = z;
    }
    if (m && m.filters.categoryId) {
      const c = drill.categoryId || state.filters.categoryId;
      if (c) q.categoryId = c;
    }
    if (m && m.filters.status && drill.status) q.status = drill.status;
    return q;
  }

  function detailColumnsOf(metricId) {
    const m = METRIC_META[metricId];
    const cols = (m && m.detailColumns) || [];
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
    if (col.key === 'status') return COPY_STATUS_TEXT_DETAIL[v] || v;
    if (col.key === 'readerType') return READER_TYPE_TEXT[v] || v;
    return v;
  }

  function openDetail({ metricId, label, drill = {}, expectedTotal = null, source = null, sourceName = '' }) {
    let page = 1;
    const pageSize = 10;
    const drillText = Object.entries(drill).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${v}`).join(' · ');
    dialogs.open({
      kicker: `下钻明细 · 来源 ${sourceName || '库存分析'}${drillText ? ` · 下钻 ${drillText}` : ''}`,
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
          const q = buildDrillQuery(metricId, drill, page);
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
            echoLine.append(el('code', { text: `startDate=${(resp.filters && resp.filters.startDate) ?? 'null'} · endDate=${(resp.filters && resp.filters.endDate) ?? 'null'} · zoneId=${(resp.filters && resp.filters.zoneId) ?? 'null'} · categoryId=${(resp.filters && resp.filters.categoryId) ?? 'null'} · readerType=${(resp.filters && resp.filters.readerType) ?? 'null'}` }));
            drillEcho.textContent = '';
            drillEcho.append(el('span', { text: '服务端下钻回显（仅响应 drill）：' }));
            drillEcho.append(el('code', { text: resp.drill
              ? `bucket=${resp.drill.bucket ?? 'null'} · weekday=${resp.drill.weekday ?? 'null'} · status=${resp.drill.status ?? 'null'}`
              : '服务端响应未包含 drill 字段（登记为集成复验项）' }));
            checkStrip.textContent = '';
            if (expectedTotal !== null && expectedTotal !== undefined) {
              const match = Number(resp.total) === Number(expectedTotal);
              checkStrip.className = `warn-strip${match ? ' ok' : ''}`;
              checkStrip.append(el('span', {
                text: match
                  ? `库存分组/状态参考值 ${fmtInt(expectedTotal)} 与明细 total 一致（RC-6）。`
                  : `库存分组/状态参考值 ${fmtInt(expectedTotal)} 与明细 total ${fmtInt(resp.total)} 不一致 —— 已如实标注，待集成后核对下钻参数语义，不静默视为一致。`,
              }));
            } else {
              checkStrip.className = 'warn-strip ok';
              checkStrip.append(el('span', { text: '本次下钻未带参考值。' }));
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
            const totalPages = Math.max(1, Math.ceil(Number(resp.total) / Number(resp.pageSize || pageSize)));
            const pager = el('div', { class: 'pager', 'data-testid': 'detail-pager' },
              el('span', { text: `第 ${resp.page} / ${totalPages} 页 · 每页 ${resp.pageSize} · 合计 ${fmtInt(resp.total)} 行` }));
            const prev = el('button', { class: 'btn btn--sm', type: 'button', text: '上一页', disabled: resp.page <= 1 ? 'disabled' : null });
            const next = el('button', { class: 'btn btn--sm', type: 'button', text: '下一页', disabled: resp.page >= totalPages ? 'disabled' : null });
            prev.addEventListener('click', () => load(Math.max(1, page - 1)));
            next.addEventListener('click', () => load(Math.min(totalPages, page + 1)));
            pager.append(prev, next);
            ctx.setFoot(pager);
          } catch (err) {
            const e = toApiError(err);
            renderDataStates(stateBox, { name: '明细', status: 'error', error: e, onRetry: () => load(page), testid: 'detail-error' });
            ctx.setFoot([el('span', { text: `${e.code || ''} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'}` })]);
          }
        }
        load(1);
        return { focus: null };
      },
    });
  }

  /* ── 筛选（统一语义）── */
  const filterCtl = createListFilterForm(filterForm, {
    statusEl: filterStatus,
    defaults: { zoneId: '', categoryId: '' },
    fields: ['zoneId', 'categoryId'],
    onApply: (values) => {
      state.filters = { ...values };
      return loadSummary();
    },
    describe: (v) => [
      `阅览区：${v.zoneId ? `${v.zoneId} · ${zoneName(v.zoneId)}` : '全部'}`,
      `一级分类：${v.categoryId ? `${v.categoryId} · ${catName(v.categoryId)}` : '全部'}`,
      `分组维度：${{ none: '合计', zone: '按阅览区', category: '按分类', status: '按状态' }[state.groupBy]}`,
    ],
  });

  gotoCopiesBtn.addEventListener('click', (event) => {
    event.preventDefault();
    goManagementPage('copies');
  });
  reloadBtn.addEventListener('click', () => { loadSummary(); notice.clear(); });

  return {
    mount: async () => {
      await loadSummary();
    },
    refresh: loadSummary,
    notice,
    get state() { return state; },
  };
}
