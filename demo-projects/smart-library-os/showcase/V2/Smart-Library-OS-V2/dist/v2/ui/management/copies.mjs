/* ===========================================================================
 * Smart Library OS V2 · 管理页②馆藏册（copies.mjs）
 * ---------------------------------------------------------------------------
 * 应用入口与启动：同 v2/ui/management/catalog.mjs 头注 —— 工厂契约
 *   createCopiesPage({ root, transport, meta, dims, dialogs, preset })，
 *   由 pilot.html 集成接线（?page=copies）或本节点预览接线器挂载。
 * 可观察验收行为（馆藏册页）：
 *   - 检索：所属书目 / 阅览区 / 册件状态 三项筛选，Enter/按钮提交、清除恢复
 *     默认；命中与无命中均以统一三态呈现；分页（上一页/下一页 + 服务端 total）。
 *   - 既有操作保留：入藏登记（POST /copies + Idempotency-Key，重复条码 409
 *     COPY_BARCODE_DUPLICATE）、库存状态处理（POST /copies/{id}/transitions：
 *     damage/lost/repair/withdraw，非法迁移 409 ILLEGAL_TRANSITION、越界业务
 *     时间 422 BUSINESS_TIME_OUT_OF_RANGE）、行级详情（GET /copies/{copyId}，
 *     含所属书目 GET /books/{bookId} 与阅览区/状态更新时间呈现）。
 *   - 所属书目呈现：表格列显示 bookId，行内“书目”按钮打开书目详情对话框
 *     （书目与馆藏册分表 I-R3-2）；书目页“查看馆藏册”经 preset 预置筛选到达。
 *   - 状态处置规则（A-03/A-04 + BR-3~BR-6 草案，I-R3-2 签认未解除）：损坏仅限
 *     在馆册；在借册须先归还；遗失同事务终结未结借阅；在借册不可注销；lost 不
 *     可恢复只能注销。界面按草案演示，不作为已冻结语义。
 * 三态：加载/空/失败可区分且可恢复；样稿模式行为见 catalog.mjs A8 适配器说明。
 * =========================================================================== */

import {
  el, makeIdempotencyKey,
  explainErrorCode, toApiError, renderDataStates, buildTable,
} from '../workbench.mjs';
import {
  COPY_STATUS_TEXT, COPY_STATUS_TAG,
  createListFilterForm, createPageHead, pagerNodes, idempotencyField,
  validateBusinessTime, statusTag, optionEl,
} from './catalog.mjs';

export function createCopiesPage({ root, transport, meta, dims, dialogs, preset }) {
  const isMock = transport.mode !== 'real';
  const state = {
    filters: { bookId: '', zoneId: '', status: '' },
    page: 1,
    pageSize: 10,
    copies: [],
    total: 0,
    books: [],
    transitionTime: '2026-11-30T16:00:00+08:00',
    transitionReason: '',
    busy: { register: false, transition: false },
  };
  const zoneName = (id) => (dims && dims.zones ? (dims.zones.find((z) => z.zoneId === id) || {}).name || id : id);
  const catName = (id) => (dims && dims.categories ? (dims.categories.find((c) => c.categoryId === id) || {}).name || id : id);

  /* ── 骨架 ── */
  root.textContent = '';
  const reloadBtn = el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'reload-copies', text: '刷新馆藏册' });
  const shell = createPageHead(root, {
    pageKey: 'copies',
    title: '馆藏册登记与状态处置',
    purpose: '唯一条码对应具体实体册；登记入藏、查看状态台账并执行库存状态处理；库存核算口径在库存分析页。',
    meta, isMock,
    extraCtas: [reloadBtn],
  });
  const { notice } = shell;

  const columns = el('div', { class: 'two-col' });
  root.append(columns);

  /* ── 左栏 · 入藏登记（既有操作）── */
  const registerPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'copy-register-heading' });
  registerPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'copy-register-heading', text: '馆藏册入藏登记' }),
      el('span', { class: 'panel-sub', text: 'POST /copies · Idempotency-Key 头 · 条码全局唯一 · businessAt 必填' }),
    ),
  );
  const registerForm = el('form', { class: 'stack-form', novalidate: true, 'data-testid': 'copy-register-form' });
  const bookSelect = el('select', { class: 'select', name: 'bookId', 'data-testid': 'copy-bookId' },
    optionEl('加载书目中…'));
  const barcodeInput = el('input', { class: 'input', type: 'text', name: 'barcode', value: nextBarcode(), 'data-testid': 'copy-barcode', maxlength: '32' });
  const zoneSelect = el('select', { class: 'select', name: 'zoneId', 'data-testid': 'copy-zone' });
  const businessAtInput = el('input', { class: 'input', type: 'text', name: 'businessAt', value: '2026-11-30T12:30:00+08:00', 'data-testid': 'copy-businessAt' });  const idem = idempotencyField(makeIdempotencyKey('copy-reg'), { testid: 'copy-idem' });
  const barcodeErr = el('p', { class: 'inline-err', 'data-err': 'barcode', text: '' });
  const registerBtn = el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'copy-submit', text: '登记馆藏册' });
  const dupBarcodeBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-dup-barcode', text: '填入已有条码（测 409）' });
  registerForm.append(
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '所属书目 ' }, el('span', { class: 'field-key', text: '（bookId，书目与馆藏册分表）' })),
      bookSelect,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '全局唯一条码 ' }, el('span', { class: 'field-key', text: '（barcode，6..32 位）' })),
      barcodeInput, el('div', { class: 'btn-row' }, dupBarcodeBtn), barcodeErr,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '馆内阅览区 ' }, el('span', { class: 'field-key', text: '（zoneId，单馆多阅览区）' })),
      zoneSelect,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '登记业务时间 ' }, el('span', { class: 'field-key', text: '（businessAt，必填，+08:00）' })),
      businessAtInput,
      el('div', { class: 'btn-row' },
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-copy-time', text: '快照日 12:30' }),
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-copy-beyond', text: '越界时间（测 422）' }),
      ),
    ),
    idem.wrap,
    el('div', { class: 'btn-row' }, registerBtn),
  );
  registerPanel.append(registerForm);

  // 库存状态处理参数（供右侧行内操作使用）
  const transitionBox = el('div', { class: 'field', style: 'border-top:1px dashed var(--sl-line);padding-top:10px' },
    el('span', { class: 'field-label', text: '库存状态处理参数（用于列表行内操作）' }),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '处置业务时间 ' }, el('span', { class: 'field-key', text: '（businessAt）' })),
      (() => {
        const input = el('input', { class: 'input', type: 'text', value: state.transitionTime, 'data-testid': 'transition-time' });
        input.addEventListener('input', () => { state.transitionTime = input.value.trim(); });
        return input;
      })(),
      el('div', { class: 'btn-row' },
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-transition-time', text: '快照日 16:00' }),
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-transition-beyond', text: '越界时间（测 422）' }),
      ),
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '备注原因 ' }, el('span', { class: 'field-key', text: '（reason，可选，≤200 字符）' })),
      (() => {
        const input = el('input', { class: 'input', type: 'text', value: '', placeholder: '如：书脊磨损 / 外借未还遗失', 'data-testid': 'transition-reason' });
        input.addEventListener('input', () => { state.transitionReason = input.value.trim(); });
        return input;
      })(),
    ),
    el('p', { class: 'field-hint', text: '规则为草案演示（A-03/A-04 与 BR-3~BR-6，I-R3-2 状态模型签认未解除）：损坏仅限在馆册；在借册须先归还；遗失同事务终结未结借阅；在借册不可注销；遗失不可恢复只能注销。' }),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn btn--sm btn--warn-plain', type: 'button', 'data-testid': 'illegal-damage-test', text: '对在借册登记损坏（预期 409）' }),
    ),
  );
  registerPanel.append(transitionBox);

  /* ── 右栏 · 馆藏册列表 ── */
  const listPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'copy-list-heading' });
  listPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'copy-list-heading', text: '馆藏册列表' }),
      el('span', { class: 'panel-sub', text: 'GET /copies?bookId&zoneId&status&page&pageSize · 排序固定为册件 ID 升序（服务端）' }),
    ),
  );
  const filterCard = el('form', { class: 'filter-grid', novalidate: true, 'data-testid': 'copies-filter-form', style: 'margin-bottom:10px' });
  const bookFilterSelect = el('select', { class: 'select', name: 'bookId', 'data-testid': 'copies-filter-book' },
    optionEl('全部书目（加载中…）'));
  const zoneFilterSelect = el('select', { class: 'select', name: 'zoneId', 'data-testid': 'copies-filter-zone' },
    optionEl('全部阅览区'));
  for (const z of (dims && dims.zones) || []) {
    zoneFilterSelect.append(el('option', { value: z.zoneId, text: `${z.zoneId} · ${z.name}` }));
    zoneSelect.append(el('option', { value: z.zoneId, text: `${z.zoneId} · ${z.name}` }));
  }
  const statusFilterSelect = el('select', { class: 'select', name: 'status', 'data-testid': 'copies-filter-status-select' },
    optionEl('全部状态'));
  for (const [key, label] of Object.entries(COPY_STATUS_TEXT)) {
    statusFilterSelect.append(el('option', { value: key, text: `${key} · ${label}` }));
  }
  filterCard.append(
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '所属书目' }), bookFilterSelect),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '阅览区' }), zoneFilterSelect),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '册件状态' }), statusFilterSelect),
    el('div', { class: 'filter-submit-cell' },
      el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'copies-apply', text: '应用筛选 (Enter)' }),
      el('button', { class: 'btn', type: 'button', 'data-role': 'clear-filters', 'data-testid': 'copies-clear', text: '清除筛选' }),
    ),
  );
  const filterStatus = el('div', { class: 'filter-status', 'aria-live': 'polite', 'data-testid': 'copies-filter-status' });
  const listMeta = el('div', { class: 'table-meta-line', 'data-testid': 'copies-meta' });
  const listState = el('div', { 'data-testid': 'copies-list-state' });
  listPanel.append(filterCard, filterStatus, listMeta, listState);

  columns.append(listPanel, registerPanel);
  root.append(el('p', { class: 'small muted', 'data-testid': 'copies-foot-note' },
    el('span', { text: '同一册件任一时刻至多一笔未结借阅（部分唯一索引）；逾期只是在借子集，不单列库存槽位（I-R3-2 库存守恒口径）。' }),
  ));

  /* ── 数据加载 ── */
  const seqs = { list: 0, books: 0 };
  const blockErr = { list: null };
  const fresh = (key, s) => seqs[key] === s;

  async function loadBooks({ silent = false } = {}) {
    const seq = ++seqs.books;
    try {
      const res = await transport.request('/books', { query: { page: 1, pageSize: 200 } });
      if (!fresh('books', seq)) return;
      state.books = res.data.items || [];
      fillBookOptions();
    } catch (err) {
      if (!fresh('books', seq)) return;
      if (!silent) {
        const e = toApiError(err);
        notice.show({
          type: 'error', title: '书目清单加载失败（所属书目下拉不可用）', code: e.code, errorText: explainErrorCode(e),
          meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`],
          testid: 'copies-books-error',
        });
      }
    }
  }

  function fillBookOptions() {
    // 重建选项后按 state.filters 恢复筛选值（跨页 preset 与已提交筛选不因重建丢失）
    const keepRegister = bookSelect.value;
    bookSelect.textContent = '';
    bookFilterSelect.textContent = '';
    bookSelect.append(optionEl(state.books.length ? '请选择所属书目' : '书目清单加载失败'));
    bookFilterSelect.append(optionEl('全部书目'));
    for (const b of state.books) {
      const label = `${b.bookId} · ${b.title}`;
      bookSelect.append(el('option', { value: b.bookId, text: label }));
      bookFilterSelect.append(el('option', { value: b.bookId, text: label }));
    }
    bookSelect.value = state.books.some((b) => b.bookId === keepRegister) ? keepRegister : '';
    bookFilterSelect.value = state.filters.bookId || '';
  }

  async function loadList(nextPage = state.page) {
    state.page = nextPage;
    const seq = ++seqs.list;
    listMeta.textContent = '';
    renderDataStates(listState, { name: '馆藏册列表', status: 'loading', skeleton: 'table', testid: 'copies-loading' });
    const query = { page: state.page, pageSize: state.pageSize };
    if (state.filters.bookId) query.bookId = state.filters.bookId;
    if (state.filters.zoneId) query.zoneId = state.filters.zoneId;
    if (state.filters.status) query.status = state.filters.status;
    try {
      const res = await transport.request('/copies', { query });
      if (!fresh('list', seq)) return;
      state.copies = res.data.items || [];
      state.total = Number(res.data.total) || 0;
      blockErr.list = null;
      renderList(res.data);
    } catch (err) {
      if (!fresh('list', seq)) return;
      blockErr.list = toApiError(err);
      renderList(null);
    }
  }

  function renderList(resp) {
    listMeta.textContent = '';
    if (blockErr.list) {
      renderDataStates(listState, {
        name: '馆藏册列表', status: 'error', error: blockErr.list, onRetry: () => loadList(state.page), testid: 'copies-error',
      });
      return;
    }
    if (Number(resp.total) === 0) {
      renderDataStates(listState, {
        name: '馆藏册列表', status: 'empty',
        emptyExtra: '（GET /copies 返回空集 / total = 0）', testid: 'copies-empty',
      });
      return;
    }
    renderDataStates(listState, {
      name: '馆藏册列表', status: 'ready', testid: 'copies-table',
      content: () => {
        const rows = state.copies.map((copy) => ({
          cells: [
            el('span', { class: 'mono', text: copy.copyId }),
            el('span', { class: 'mono', text: copy.barcode }),
            el('button', {
              class: 'btn--link btn', type: 'button', 'data-testid': `copy-book-${copy.copyId}`,
              text: copy.bookId, 'aria-label': `查看馆藏册 ${copy.copyId} 的所属书目 ${copy.bookId}`,
              onclick: (event) => openBookDialog(copy.bookId, event.currentTarget),
            }),
            el('span', { text: zoneName(copy.zoneId) }),
            statusTag(COPY_STATUS_TEXT[copy.status] || copy.status, COPY_STATUS_TAG[copy.status]),
            el('span', { class: 'mono', text: copy.statusUpdatedAt }),
            buildCopyActions(copy),
          ],
        }));
        const table = buildTable({
          columns: [
            { label: '册件 ID', mono: true }, { label: '条码', mono: true }, { label: '所属书目' },
            { label: '阅览区' }, { label: '状态' }, { label: '状态更新时间' }, { label: '库存状态处理' },
          ],
          rows, caption: '馆藏册列表（GET /copies，册件 ID 升序）',
        });
        const frag = el('div', {});
        frag.append(table, pagerNodes(resp, { fallbackPageSize: state.pageSize, load: (p) => loadList(p), testid: 'copies-pager' }));
        return frag;
      },
    });
    listMeta.append(el('span', {
      text: `服务端回显：bookId=${state.filters.bookId || 'null'} · zoneId=${state.filters.zoneId || 'null'} · status=${state.filters.status || 'null'} · page=${resp.page} · pageSize=${resp.pageSize}`,
    }));
  }

  function buildCopyActions(copy) {
    const row = el('div', { class: 'btn-row', 'data-testid': `copy-actions-${copy.copyId}` });
    const action = (label, act, cls, testidSuffix = act) => el('button', {
      class: `btn btn--sm ${cls || ''}`, type: 'button',
      'data-testid': `copy-${testidSuffix}-${copy.copyId}`,
      text: label,
      'aria-label': `对馆藏册 ${copy.copyId}（${COPY_STATUS_TEXT[copy.status]}）执行${label}，使用下方处置业务时间与备注`,
      onclick: (event) => doTransition(copy, act, event.currentTarget),
    });
    if (copy.status === 'available') {
      row.append(action('损坏', 'damage', 'btn--warn-plain'));
      row.append(action('遗失', 'lost', 'btn--danger-plain'));
      row.append(action('注销', 'withdraw', ''));
    } else if (copy.status === 'on_loan') {
      row.append(action('遗失', 'lost', 'btn--danger-plain'));
      row.append(action('试损坏(409)', 'damage', 'btn--ghost', 'illegal-damage'));
    } else if (copy.status === 'damaged') {
      row.append(action('维修恢复', 'repair', ''));
      row.append(action('注销', 'withdraw', ''));
    } else if (copy.status === 'lost') {
      row.append(action('注销', 'withdraw', ''));
    } else {
      row.append(el('span', { class: 'muted small', text: '—（已注销）' }));
    }
    row.append(el('button', {
      class: 'btn btn--sm btn--ghost', type: 'button', 'data-testid': `copy-detail-${copy.copyId}`,
      text: '详情', 'aria-label': `查看馆藏册 ${copy.copyId} 详情`,
      onclick: (event) => openCopyDialog(copy.copyId, event.currentTarget),
    }));
    return row;
  }

  /* ── 状态迁移（既有操作，BR 草案规则由服务端裁决）── */
  async function doTransition(copy, actionKind, trigger) {
    const businessAt = state.transitionTime;
    const invalid = validateBusinessTime(businessAt, { label: '处置业务时间' });
    if (invalid) {
      notice.show({ type: 'error', title: '状态处理未提交（表单校验未通过）', detail: invalid, testid: 'form-error' });
      return;
    }
    state.busy.transition = true;
    const key = makeIdempotencyKey('transition');
    const body = { action: actionKind, businessAt, reason: state.transitionReason || null };
    try {
      const res = await transport.request(`/copies/${encodeURIComponent(copy.copyId)}/transitions`, {
        method: 'POST', body, idempotencyKey: key,
      });
      const entry = res.data.historyEntry || {};
      await loadList(state.page);
      notice.show({
        type: 'success',
        title: `状态迁移成功：${copy.copyId}（${COPY_STATUS_TEXT[entry.fromStatus] || entry.fromStatus} → ${COPY_STATUS_TEXT[entry.toStatus] || entry.toStatus}）`,
        detail: entry.cascadedLoanId
          ? `已在同一事务内终结未结借阅 ${entry.cascadedLoanId}（状态 ${entry.cascadedLoanStatus || 'lost'}）；状态流水已记录，库存汇总即时更新。`
          : '状态流水已记录，库存汇总即时更新。',
        replayed: res.replayed, mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `eventId: ${entry.eventId || '—'}`, `businessAt: ${entry.businessAt || businessAt}`, `回执 HTTP ${res.status}`],
        testid: 'transition-success',
      });
    } catch (err) {
      const e = toApiError(err);
      notice.show({
        type: 'error',
        title: e.status === 409 ? '状态处理被拒绝（HTTP 409 · 数据未变更）' : '状态处理请求失败',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        mock: isMock,
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: 'transition-error',
      });
    } finally {
      state.busy.transition = false;
      if (trigger && document.contains(trigger)) trigger.focus();
    }
  }

  /* ── 行级详情对话框（GET /copies/{copyId} + 所属书目）── */
  function openCopyDialog(copyId, source) {
    dialogs.open({
      kicker: '馆藏册详情 · GET /copies/{copyId}',
      title: `馆藏册 ${copyId}`,
      source,
      build: (body, ctx) => {
        const metaStrip = el('div', { class: 'meta-strip', 'data-testid': 'copy-detail-meta' });
        const stateBox = el('div', { 'data-testid': 'copy-detail-state' });
        body.append(metaStrip, stateBox);
        renderDataStates(stateBox, { name: '馆藏册详情', status: 'loading', skeleton: 'table', testid: 'copy-detail-loading' });
        transport.request(`/copies/${encodeURIComponent(copyId)}`)
          .then(async (res) => {
            const copy = res.data;
            metaStrip.textContent = '';
            metaStrip.append(
              el('span', { class: 'tag', text: `copyId: ${copy.copyId}` }),
              statusTag(COPY_STATUS_TEXT[copy.status] || copy.status, COPY_STATUS_TAG[copy.status]),
              el('span', { class: 'tag', text: `HTTP ${res.status}` }),
              el('span', { class: 'tag', text: `requestId: ${res.requestId}` }),
            );
            let book = null;
            try {
              book = (await transport.request(`/books/${encodeURIComponent(copy.bookId)}`)).data;
            } catch {
              book = null; // 所属书目查询失败不阻塞册件详情（标注缺项）
            }
            stateBox.textContent = '';
            stateBox.append(buildTable({
              columns: [{ label: '字段' }, { label: '值' }],
              rows: [
                { cells: ['条码', el('span', { class: 'mono', text: copy.barcode })] },
                { cells: ['所属书目', book
                  ? el('span', {}, `${book.bookId} · ${book.title}`, el('span', { class: 'muted small', text: `（ISBN ${book.isbn} · ${book.categoryId} · ${catName(book.categoryId)} · ${book.publishYear} 年版）` }))
                  : `${copy.bookId}（书目详情加载失败，缺项标注，不阻塞）`] },
                { cells: ['阅览区', `${copy.zoneId} · ${zoneName(copy.zoneId)}`] },
                { cells: ['当前状态', statusTag(COPY_STATUS_TEXT[copy.status] || copy.status, COPY_STATUS_TAG[copy.status])] },
                { cells: ['状态更新时间', el('span', { class: 'mono', text: copy.statusUpdatedAt })] },
              ],
              caption: `馆藏册 ${copy.copyId} 详情`,
            }));
            ctx.setFoot([el('span', { text: '同一册件任一时刻至多一笔未结借阅（I-R3-2）；状态处置规则为草案演示（BR-3~BR-6）。' })]);
          })
          .catch((err) => {
            const e = toApiError(err);
            renderDataStates(stateBox, { name: '馆藏册详情', status: 'error', error: e, onRetry: () => openCopyDialog(copyId, source), testid: 'copy-detail-error' });
            ctx.setFoot([el('span', { text: `${e.code || ''} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'}` })]);
          });
        return { focus: null };
      },
    });
  }

  function openBookDialog(bookId, source) {
    dialogs.open({
      kicker: '所属书目 · GET /books/{bookId}',
      title: `书目 ${bookId}`,
      source,
      build: (body, ctx) => {
        const metaStrip = el('div', { class: 'meta-strip', 'data-testid': 'copy-book-meta' });
        const stateBox = el('div', { 'data-testid': 'copy-book-state' });
        body.append(metaStrip, stateBox);
        renderDataStates(stateBox, { name: '所属书目', status: 'loading', skeleton: 'table', testid: 'copy-book-loading' });
        transport.request(`/books/${encodeURIComponent(bookId)}`)
          .then((res) => {
            const book = res.data;
            metaStrip.textContent = '';
            metaStrip.append(
              el('span', { class: 'tag', text: `bookId: ${book.bookId}` }),
              el('span', { class: 'tag', text: `HTTP ${res.status}` }),
              el('span', { class: 'tag', text: `requestId: ${res.requestId}` }),
            );
            stateBox.textContent = '';
            stateBox.append(buildTable({
              columns: [{ label: '字段' }, { label: '值' }],
              rows: [
                { cells: ['书名', book.title] },
                { cells: ['作者', book.author] },
                { cells: ['ISBN', el('span', { class: 'mono', text: book.isbn })] },
                { cells: ['一级分类', `${book.categoryId} · ${catName(book.categoryId)}`] },
                { cells: ['出版年份', el('span', { class: 'num', text: String(book.publishYear) })] },
              ],
              caption: `所属书目 ${book.bookId} 详情`,
            }));
            ctx.setFoot([el('span', { text: '借阅单关联馆藏册，馆藏册关联书目（分表模型）；借还办理在借还页完成。' })]);
          })
          .catch((err) => {
            const e = toApiError(err);
            renderDataStates(stateBox, { name: '所属书目', status: 'error', error: e, onRetry: () => openBookDialog(bookId, source), testid: 'copy-book-error' });
            ctx.setFoot([el('span', { text: `${e.code || ''} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'}` })]);
          });
        return { focus: null };
      },
    });
  }

  /* ── 筛选（统一语义）── */
  const filterCtl = createListFilterForm(filterCard, {
    statusEl: filterStatus,
    defaults: { bookId: '', zoneId: '', status: '' },
    fields: ['bookId', 'zoneId', 'status'],
    onApply: (values) => {
      state.filters = { ...values };
      return loadList(1);
    },
    describe: (v) => [
      `书目：${v.bookId || '全部'}`,
      `阅览区：${v.zoneId ? `${v.zoneId} · ${zoneName(v.zoneId)}` : '全部'}`,
      `状态：${v.status ? `${v.status} · ${COPY_STATUS_TEXT[v.status]}` : '全部'}`,
    ],
  });

  /* ── 入藏登记提交（既有操作）── */
  async function submitRegister() {
    const bookId = bookSelect.value;
    const barcode = barcodeInput.value.trim();
    const zoneId = zoneSelect.value;
    const businessAt = businessAtInput.value.trim();
    const key = idem.keyInput.value.trim();
    const errs = [];
    if (!bookId) errs.push('请选择所属书目');
    if (!barcode || barcode.length < 6 || barcode.length > 32) errs.push('条码应为 6..32 位字符');
    if (!zoneId) errs.push('请选择馆内阅览区');
    const timeErr = validateBusinessTime(businessAt, { label: '登记业务时间' });
    if (timeErr) errs.push(timeErr);
    if (!key || key.length < 8 || key.length > 128) errs.push('Idempotency-Key 需为 8..128 位');
    if (errs.length) {
      barcodeErr.textContent = errs.join('；');
      barcodeInput.classList.add('is-invalid');
      notice.show({ type: 'error', title: '登记未提交（表单校验未通过）', detail: errs.join('；'), testid: 'form-error' });
      return;
    }
    barcodeErr.textContent = '';
    barcodeInput.classList.remove('is-invalid');
    state.busy.register = true;
    registerBtn.disabled = true;
    registerBtn.setAttribute('aria-busy', 'true');
    const body = { bookId, barcode, zoneId, businessAt };
    try {
      const res = await transport.request('/copies', { method: 'POST', body, idempotencyKey: key });
      const created = res.data;
      notice.show({
        type: 'success',
        title: `馆藏册登记成功：${created.copyId}（条码 ${created.barcode}，初始状态在馆可借）`,
        detail: `阅览区 ${zoneName(created.zoneId)} · 登记业务时间 ${created.statusUpdatedAt}；可在库存分析页核对守恒台账。`,
        replayed: res.replayed, mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`, `耗时 ${res.elapsedMs} ms`],
        testid: 'copy-register-success',
      });
      idem.renew();
      barcodeInput.value = nextBarcode();
      await loadList(1);
      const cell = listState.querySelector(`[data-testid="copy-detail-${created.copyId}"]`);
      if (cell) cell.focus();
    } catch (err) {
      const e = toApiError(err);
      barcodeErr.textContent = e.code === 'COPY_BARCODE_DUPLICATE' ? '条码已存在（服务端 409），请使用全局唯一条码' : '';
      notice.show({
        type: 'error',
        title: e.status === 409 ? '登记被拒绝（HTTP 409 · 数据未变更）' : '登记请求失败',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        mock: isMock,
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: 'copy-register-error',
      });
      idem.renew();
    } finally {
      state.busy.register = false;
      registerBtn.disabled = false;
      registerBtn.setAttribute('aria-busy', 'false');
    }
  }
  registerForm.addEventListener('submit', (event) => { event.preventDefault(); submitRegister(); });
  dupBarcodeBtn.addEventListener('click', () => {
    if (state.copies[0]) {
      barcodeInput.value = state.copies[0].barcode;
      barcodeErr.textContent = '';
    } else {
      notice.show({ type: 'info', title: '当前列表为空，无可复用的已有条码' });
    }
  });

  // 快捷填入按钮
  root.querySelector('[data-testid="fill-copy-time"]').addEventListener('click', () => {
    businessAtInput.value = '2026-11-30T12:30:00+08:00';
  });
  root.querySelector('[data-testid="fill-copy-beyond"]').addEventListener('click', () => {
    businessAtInput.value = '2026-12-01T00:00:00+08:00';
  });
  root.querySelector('[data-testid="fill-transition-time"]').addEventListener('click', () => {
    const input = root.querySelector('[data-testid="transition-time"]');
    input.value = '2026-11-30T16:00:00+08:00';
    state.transitionTime = input.value;
  });
  root.querySelector('[data-testid="fill-transition-beyond"]').addEventListener('click', () => {
    const input = root.querySelector('[data-testid="transition-time"]');
    input.value = '2026-12-01T00:00:01+08:00';
    state.transitionTime = input.value;
  });
  root.querySelector('[data-testid="illegal-damage-test"]').addEventListener('click', async () => {
    let onLoan = state.copies.find((c) => c.status === 'on_loan');
    if (!onLoan) {
      try {
        const res = await transport.request('/copies', { query: { status: 'on_loan', page: 1, pageSize: 1 } });
        onLoan = (res.data.items || [])[0];
      } catch { onLoan = null; }
    }
    if (!onLoan) {
      notice.show({ type: 'info', title: '当前没有在借册（loanStatus 无在借样本），请先在借还页借出一册后重试' });
      return;
    }
    await doTransition(onLoan, 'damage', root.querySelector('[data-testid="illegal-damage-test"]'));
  });
  reloadBtn.addEventListener('click', () => { loadBooks({ silent: true }); loadList(state.page); notice.clear(); });

  // preset：书目页“查看馆藏册”预置 bookId 筛选
  const presetBookId = preset && preset.copies ? preset.copies.bookId : '';
  if (presetBookId) {
    filterCtl.writeValues({ bookId: presetBookId, zoneId: '', status: '' });
    state.filters = { bookId: presetBookId, zoneId: '', status: '' };
  }

  return {
    mount: async () => {
      await Promise.all([loadBooks({ silent: true }), loadList(1)]);
      if (presetBookId && state.books.some((b) => b.bookId === presetBookId)) {
        filterCtl.setStatus('已按书目页跳转预置筛选：所属书目。', { ok: true, chips: [`书目：${presetBookId}`] });
      }
    },
    refresh: () => Promise.all([loadBooks({ silent: true }), loadList(state.page)]),
    notice,
    get state() { return state; },
  };
}

function nextBarcode() {
  barcodeSeq += 1;
  return `3100999${barcodeSeq}`;
}
let barcodeSeq = 900;
