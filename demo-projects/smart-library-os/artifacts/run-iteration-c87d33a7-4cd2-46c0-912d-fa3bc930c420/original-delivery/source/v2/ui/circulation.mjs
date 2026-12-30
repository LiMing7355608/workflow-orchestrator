/* ===========================================================================
 * Smart Library OS V2 · 借还工作台应用模块（circulation.mjs）
 * ---------------------------------------------------------------------------
 * 首屏围绕“当前任务”（V2 优化计划 §1）：选择读者 → 选择馆藏册 → 业务时间 → 幂等键 → 确认借出。
 * 契约对接（冻结契约 contracts/trial/openapi.yaml，不改语义）：
 *   - POST /api/v1/loans        body {readerId, copyId, businessAt} + Idempotency-Key 头 → 201
 *   - POST /api/v1/loans/{id}/return  body {businessAt} + Idempotency-Key 头 → 200
 *   - GET  /api/v1/loans?loanStatus=active|returned&pageSize=…
 *   - GET  /api/v1/copies?status=available、GET /api/v1/readers
 *   - 业务时间必填且不以机器时间补值；写请求携带 8..128 位幂等键；同键同体重放、同键异体 409。
 *   - 读者在借数量按服务端精确查询（readerId + loanStatus=active 的 total），
 *     修正签收版“仅取最新 200 条前端计数”的展示口径缺陷（observations.json 已登记）。
 * 三态：读者/册件/借阅表均有加载、空、失败三态与统一文案；错误显示稳定错误码 + requestId。
 * =========================================================================== */

import {
  el, fmtInt, makeIdempotencyKey, isValidIsoTimestamp,
  createNotice, explainErrorCode, toApiError,
  renderDataStates, buildTable,
  STATE_COPY,
} from './workbench.mjs';

const COPY_STATUS_TEXT = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
const COPY_STATUS_TAG = { available: 'tag--ok', on_loan: 'tag--onloan', lost: 'tag--lost', damaged: 'tag--damaged', withdrawn: 'tag--withdrawn' };
const LOAN_STATUS_TEXT = { active: '在借', returned: '已归还', lost: '遗失终结' };
const READER_TYPE_TEXT = { student: '学生', staff: '教职工', public: '社会公众' };
const CUTOFF_AT = '2026-11-30T23:59:59+08:00';

function statusTag(text, cls) {
  return el('span', { class: `tag ${cls || ''}`, text });
}

export function createCirculationPage({ root, transport, meta, dims, dialogs }) {
  const isMock = transport.mode === 'mock';
  const state = {
    readers: [],
    copies: [],
    activeLoans: [],
    returnedLoans: [],
    allLoans: [],
    readerActiveTotal: {}, // readerId → 服务端精确在借 total
    checkout: { readerId: '', copyId: '', businessAt: CUTOFF_AT, key: makeIdempotencyKey('checkout') },
    returnBusinessAt: '2026-11-30T18:00:00+08:00',
    lastCheckout: null, // { body, key }
    copiesOnlyAvailable: true,
    busy: { checkout: false, context: false },
  };
  const zoneName = (id) => (dims && dims.zones ? (dims.zones.find((z) => z.zoneId === id) || {}).name || id : id);
  const refs = {};

  /* ── 骨架 ────────────────────────────────────────────────── */
  root.textContent = '';
  root.append(el('div', { class: 'page-head' },
    el('div', {},
      el('h1', { id: 'page-heading', tabindex: '-1', text: '借阅归还（馆员工作台）' }),
      el('p', { class: 'page-purpose', text: '当前任务：办理借出或归还。写接口必须携带显式业务时间 businessAt 与幂等键；成功后立即重新查询在借、可借册与借阅明细。' }),
      el('p', { class: 'small muted' },
        el('span', { text: '数据集截止：' }),
        el('strong', { text: (meta && meta.cutoffAt) || '加载中…' }),
        el('span', { text: '；业务时间不得晚于该时刻（服务端返回 422 BUSINESS_TIME_OUT_OF_RANGE）。' }),
      ),
    ),
    el('div', { class: 'page-cta' },
      el('a', { class: 'btn', href: '?page=dashboard', text: '← 回运营驾驶舱' }),
      el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'reload-circulation', text: '刷新借还数据' }),
    ),
  ));

  if (isMock) {
    root.append(el('div', { class: 'warn-strip', role: 'status', 'data-testid': 'mock-strip' },
      el('span', { text: '样稿预览 · 内置基线快照：未连接真实服务；借还写操作仅保存在本页内存（回执带“样稿回执”标签），不落库、不联网。接通同源 /api/v1 后由集成节点复验。' }),
    ));
  }

  const noticeBox = el('div', { 'data-testid': 'circulation-notice' });
  root.append(noticeBox);
  const notice = createNotice(noticeBox);

  const columns = el('div', { class: 'two-col' });
  root.append(columns);

  /* ── 左栏 · 办理借出 ─────────────────────────────────────── */
  const checkoutPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'checkout-heading' });
  checkoutPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'checkout-heading', text: '办理借出（当前任务）' }),
      el('span', { class: 'panel-sub', text: 'POST /loans · Idempotency-Key 头 · businessAt 必填' }),
    ),
  );
  const checkoutForm = el('form', { class: 'stack-form', novalidate: true, 'data-testid': 'checkout-form' });

  const readerSelect = el('select', { class: 'select', 'data-testid': 'checkout-reader', name: 'readerId' });
  const readerHint = el('p', { class: 'field-hint', 'data-testid': 'reader-hint', text: '选择读者后显示在借与受限状态' });
  const copySelect = el('select', { class: 'select', 'data-testid': 'checkout-copy', name: 'copyId' });
  const copyHint = el('p', { class: 'field-hint', 'data-testid': 'copy-hint', text: '' });
  const copiesOnly = el('label', { class: 'check-line' },
    el('input', { type: 'checkbox', checked: 'checked', 'data-testid': 'copies-only-available' }),
    el('span', { text: '仅显示可借册（取消勾选可查看在借/遗失等册，用于冲突对照）' }),
  );
  const timeInput = el('input', { class: 'input', type: 'text', name: 'businessAt', value: state.checkout.businessAt, placeholder: '2026-11-30T23:59:59+08:00', 'data-testid': 'checkout-time' });
  const timeErr = el('p', { class: 'inline-err', 'data-err': 'time', text: '' });
  const keyInput = el('input', { class: 'input', type: 'text', value: state.checkout.key, 'data-testid': 'checkout-key' });
  const submitBtn = el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'submit-checkout', text: '确认借出' });
  const replayBtn = el('button', { class: 'btn', type: 'button', 'data-testid': 'replay-checkout', text: '同幂等键重放', disabled: 'disabled' });
  const conflictBtn = el('button', { class: 'btn', type: 'button', 'data-testid': 'conflict-idempotency', text: '同键异请求（409）', disabled: 'disabled' });
  const busyCopyBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-busy-copy', text: '在借册冲突示例' });
  const beyondBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-beyond-time', text: '越界时间（测 422）' });
  const boundaryBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-boundary-time', text: '截止时刻边界' });
  const raceBtn = el('button', { class: 'btn btn--sm btn--warn-plain', type: 'button', 'data-testid': 'concurrent-checkout', text: '并发抢借同一册（预期 1 个 201 + 1 个 409）' });

  checkoutForm.append(
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, el('span', { class: 'step-tag', text: '1' }), '选择读者 ', el('span', { class: 'field-key', text: '（readerId）' })),
      readerSelect,
      readerHint,
    ),
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, el('span', { class: 'step-tag', text: '2' }), '选择馆藏册 ', el('span', { class: 'field-key', text: '（copyId）' })),
      copySelect,
      copiesOnly,
      copyHint,
    ),
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, el('span', { class: 'step-tag', text: '3' }), '业务时间 businessAt ', el('span', { class: 'field-key', text: '（必填，+08:00，不用机器时间补值）' })),
      timeInput,
      el('div', { class: 'btn-row' }, boundaryBtn, beyondBtn),
      timeErr,
    ),
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, el('span', { class: 'step-tag', text: '4' }), 'Idempotency-Key ', el('span', { class: 'field-key', text: '（8..128 位）' })),
      el('div', { class: 'btn-row', style: 'flex-wrap:nowrap' },
        keyInput,
        el('button', { class: 'btn btn--sm', type: 'button', 'data-testid': 'new-key', text: '新键' }),
      ),
    ),
    el('div', { class: 'btn-row' }, submitBtn, replayBtn, conflictBtn),
    el('div', { class: 'field', style: 'border-top:1px dashed var(--sl-line);padding-top:10px' },
      el('span', { class: 'field-label', text: '异常与并发对照（冻结契约行为验证）' }),
      el('div', { class: 'btn-row' }, busyCopyBtn),
      el('div', { class: 'btn-row' }, raceBtn),
      el('p', { class: 'field-hint', text: '并发对照使用两个不同幂等键同时借同一册；预期恰好一个 201、一个 409 COPY_NOT_AVAILABLE。' }),
    ),
  );
  checkoutPanel.append(checkoutForm);
  columns.append(checkoutPanel);

  /* ── 右栏 · 归还办理 ─────────────────────────────────────── */
  const returnPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'return-heading' });
  returnPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'return-heading', text: '归还办理与重复归还对照' }),
      el('span', { class: 'panel-sub', text: 'POST /loans/{loanId}/return · Idempotency-Key 头' }),
    ),
  );
  const returnTimeInput = el('input', { class: 'input', type: 'text', value: state.returnBusinessAt, 'data-testid': 'return-time' });
  const returnErr = el('p', { class: 'inline-err', 'data-err': 'return-time', text: '' });
  returnPanel.append(
    el('div', { class: 'field' },
      el('span', { class: 'field-label', text: '归还业务时间 businessAt（必填）' }),
      returnTimeInput,
      el('div', { class: 'btn-row' },
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-return-snapshot', text: '快照日 18:00' }),
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-return-beyond', text: '越界归还时间（测 422）' }),
      ),
      returnErr,
    ),
  );
  const activeState = el('div', { 'data-testid': 'active-loans-state' });
  returnPanel.append(
    el('h3', { class: 'mt-2', style: 'font-size:var(--sl-fs-sm)', text: '当前未结借阅（可直接归还）' }),
    activeState,
  );
  const returnedState = el('div', { 'data-testid': 'returned-loans-state' });
  returnPanel.append(
    el('h3', { class: 'mt-3', style: 'font-size:var(--sl-fs-sm)', text: '近期已归还（用于重复归还 409 对照）' }),
    returnedState,
  );
  columns.append(returnPanel);

  /* ── 下栏 · 在借总览 ─────────────────────────────────────── */
  const overviewPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'overview-heading' });
  const overviewMeta = el('div', { class: 'table-meta-line', 'data-testid': 'all-loans-meta' });
  const overviewState = el('div', { 'data-testid': 'all-loans-state' });
  overviewPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'overview-heading', text: '在借总览（最新分页，服务端 total 为准）' }),
      overviewMeta,
    ),
    overviewState,
  );
  root.append(overviewPanel);

  root.append(el('p', { class: 'small muted', 'data-testid': 'circulation-foot-note' },
    el('span', { text: '本页未提供读者自助、预约、续借、罚金赔偿、支付或登录入口（G-4 排除范围）；所有业务时间均来自显式输入，不读取浏览器系统时间。' }),
  ));

  /* ── 数据与交互 ──────────────────────────────────────────── */
  const seqs = { context: 0, overview: 0 };
  const fresh = (key, s) => seqs[key] === s;

  async function loadReaderActiveCount(readerId) {
    if (!readerId) return;
    try {
      const res = await transport.request('/loans', { query: { readerId, loanStatus: 'active', page: 1, pageSize: 1 } });
      state.readerActiveTotal[readerId] = res.data.total;
    } catch {
      state.readerActiveTotal[readerId] = null;
    }
    renderReaderHint();
  }

  function renderReaderHint() {
    const reader = state.readers.find((r) => r.readerId === state.checkout.readerId);
    readerHint.textContent = '';
    if (!reader) {
      readerHint.append(el('span', { text: state.readers.length ? '未选择读者' : '读者列表加载中…' }));
      return;
    }
    const active = state.readerActiveTotal[reader.readerId];
    readerHint.append(
      el('span', { text: '读者当前在借：' }),
      el('strong', { 'data-testid': 'reader-active-count', text: active === undefined || active === null ? '查询中…' : fmtInt(active) }),
      el('span', { text: ` / ${reader.loanLimit}（按服务端查询 readerId=${reader.readerId} 的 total）；` }),
    );
    if (reader.restricted) {
      readerHint.append(el('span', { class: 'tag tag--restricted', text: '受限' }), el('span', { text: ` 借出将被 409 拦截（${reader.restrictedReason || '馆员设置'}）` }));
    } else {
      readerHint.append(el('span', { class: 'tag tag--ok', text: '正常' }));
    }
  }

  function renderCopyOptions() {
    copySelect.textContent = '';
    const list = state.copies.filter((c) => (state.copiesOnlyAvailable ? c.status === 'available' : true));
    if (!list.length) {
      copySelect.append(el('option', { value: '', text: state.copies.length ? '当前筛选无可借册（空结果）' : '馆藏册列表加载中…' }));
    }
    for (const copy of list) {
      const disabled = state.copiesOnlyAvailable && copy.status !== 'available';
      copySelect.append(el('option', {
        value: copy.copyId,
        disabled: disabled ? 'disabled' : null,
        text: `${copy.copyId} · 条码 ${copy.barcode} · ${COPY_STATUS_TEXT[copy.status]} · ${copy.zoneId}`,
      }));
    }
    renderCopyHint();
  }

  function renderCopyHint() {
    const copy = state.copies.find((c) => c.copyId === copySelect.value);
    copyHint.textContent = '';
    if (copy) {
      copyHint.append(statusTag(COPY_STATUS_TEXT[copy.status], COPY_STATUS_TAG[copy.status]), el('span', { text: ` 阅览区 ${zoneName(copy.zoneId)} · 状态更新于 ${copy.statusUpdatedAt}` }));
    } else if (state.copies.length) {
      copyHint.append(el('span', { text: '未选中册件；可勾选“仅显示可借册”切换列表。' }));
    }
  }

  copiesOnly.querySelector('input').addEventListener('change', (e) => {
    state.copiesOnlyAvailable = e.target.checked;
    renderCopyOptions();
  });

  readerSelect.addEventListener('change', () => {
    state.checkout.readerId = readerSelect.value;
    renderReaderHint();
    loadReaderActiveCount(readerSelect.value);
  });
  copySelect.addEventListener('change', () => {
    state.checkout.copyId = copySelect.value;
    renderCopyHint();
  });

  keyInput.addEventListener('input', () => { state.checkout.key = keyInput.value.trim(); });
  timeInput.addEventListener('input', () => {
    state.checkout.businessAt = timeInput.value.trim();
    timeErr.textContent = '';
    timeInput.classList.remove('is-invalid');
  });
  returnTimeInput.addEventListener('input', () => {
    state.returnBusinessAt = returnTimeInput.value.trim();
    returnErr.textContent = '';
    returnTimeInput.classList.remove('is-invalid');
  });

  root.querySelector('[data-testid="new-key"]').addEventListener('click', () => {
    state.checkout.key = makeIdempotencyKey('checkout');
    keyInput.value = state.checkout.key;
  });
  boundaryBtn.addEventListener('click', () => {
    timeInput.value = CUTOFF_AT;
    state.checkout.businessAt = CUTOFF_AT;
    timeErr.textContent = '';
  });
  beyondBtn.addEventListener('click', () => {
    timeInput.value = '2026-12-01T00:00:00+08:00';
    state.checkout.businessAt = timeInput.value;
  });
  returnPanel.querySelector('[data-testid="fill-return-snapshot"]').addEventListener('click', () => {
    returnTimeInput.value = '2026-11-30T18:00:00+08:00';
    state.returnBusinessAt = returnTimeInput.value;
  });
  returnPanel.querySelector('[data-testid="fill-return-beyond"]').addEventListener('click', () => {
    returnTimeInput.value = '2026-12-01T00:00:01+08:00';
    state.returnBusinessAt = returnTimeInput.value;
  });
  busyCopyBtn.addEventListener('click', () => {
    state.copiesOnlyAvailable = false;
    copiesOnly.querySelector('input').checked = false;
    renderCopyOptions();
    const busy = state.copies.find((c) => c.status === 'on_loan');
    if (busy) {
      copySelect.value = busy.copyId;
      state.checkout.copyId = busy.copyId;
      renderCopyHint();
    }
  });

  function busy(bus, which) {
    state.busy[which] = bus;
    submitBtn.disabled = state.busy.checkout;
    submitBtn.setAttribute('aria-busy', state.busy.checkout ? 'true' : 'false');
    raceBtn.disabled = state.busy.checkout;
  }

  function validateCheckout() {
    const errs = [];
    if (!state.checkout.readerId) errs.push('请选择读者');
    if (!state.checkout.copyId) errs.push('请选择馆藏册');
    if (!state.checkout.businessAt) errs.push('业务时间 businessAt 必填（契约禁止以机器时间补值）');
    else if (!isValidIsoTimestamp(state.checkout.businessAt)) errs.push('业务时间应为带时区的 ISO 时间，例如 2026-11-30T23:59:59+08:00');
    const key = state.checkout.key;
    if (!key || key.length < 8 || key.length > 128) errs.push('Idempotency-Key 需为 8..128 位');
    return errs;
  }

  async function submitCheckout() {
    const errs = validateCheckout();
    if (errs.length) {
      timeErr.textContent = errs.join('；');
      timeInput.classList.add('is-invalid');
      notice.show({ type: 'error', title: '借出未提交（表单校验未通过）', detail: errs.join('；'), testid: 'form-error' });
      return;
    }
    const body = { readerId: state.checkout.readerId, copyId: state.checkout.copyId, businessAt: state.checkout.businessAt };
    const key = state.checkout.key;
    const before = state.readerActiveTotal[body.readerId];
    busy(true, 'checkout');
    try {
      const res = await transport.request('/loans', { method: 'POST', body, idempotencyKey: key });
      state.lastCheckout = { body, key };
      replayBtn.disabled = false;
      conflictBtn.disabled = false;
      await refreshContext();
      await loadReaderActiveCount(body.readerId); // 服务端精确在借数（供“由 X 变为 Y”回执）
      const after = state.readerActiveTotal[body.readerId];
      const nextAvailable = state.copies.find((c) => c.status === 'available' && c.copyId !== body.copyId);
      state.checkout.key = makeIdempotencyKey('checkout');
      keyInput.value = state.checkout.key;
      if (nextAvailable) {
        copySelect.value = nextAvailable.copyId;
        state.checkout.copyId = nextAvailable.copyId;
        renderCopyHint();
      }
      notice.show({
        type: 'success',
        title: `借出成功：${res.data.loanId}（册件 ${res.data.copyId} 已变为借出中）`,
        detail: `读者 ${body.readerId} 在借数量由 ${before === undefined || before === null ? '—' : fmtInt(before)} 变为 ${after === undefined || after === null ? '—' : fmtInt(after)}（服务端精确查询）；驾驶舱下一次查询立即包含本次变化。`,
        replayed: res.replayed,
        mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `loanAt: ${res.data.loanAt}`, `dueDate: ${res.data.dueDate}`, `回执 HTTP ${res.status}`, `耗时 ${res.elapsedMs} ms`],
        testid: 'checkout-success',
      });
    } catch (err) {
      const e = toApiError(err);
      // 每次已发出的提交（无论成败）之后轮换幂等键：避免同一表单后续修改再次提交时
      // 与上一次被拒请求发生 IDEMPOTENCY_KEY_CONFLICT（重放/冲突对照按钮使用 lastCheckout 中的成功键）。
      state.checkout.key = makeIdempotencyKey('checkout');
      keyInput.value = state.checkout.key;
      notice.show({
        type: 'error',
        title: e.status === 409 ? '借出被拒绝（HTTP 409 · 数据未变更）' : '借出请求失败',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        mock: isMock && e.kind !== 'http',
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: 'checkout-error',
      });
    } finally {
      busy(false, 'checkout');
    }
  }
  checkoutForm.addEventListener('submit', (event) => { event.preventDefault(); submitCheckout(); });

  async function replayCheckout() {
    const last = state.lastCheckout;
    if (!last) return;
    try {
      const res = await transport.request('/loans', { method: 'POST', body: last.body, idempotencyKey: last.key });
      notice.show({
        type: res.replayed ? 'info' : 'success',
        title: `同幂等键重放：返回首次借阅单 ${res.data.loanId}`,
        detail: `借阅记录数重放前后保持不变（预期不变）；Idempotent-Replayed: ${res.replayed}。`,
        replayed: res.replayed,
        mock: isMock,
        meta: [`Idempotency-Key: ${last.key}`, `回执 HTTP ${res.status}`],
        testid: 'replay-notice',
      });
    } catch (err) {
      const e = toApiError(err);
      notice.show({
        type: 'error', title: '重放请求失败', code: e.code, errorText: explainErrorCode(e),
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${last.key}`],
        testid: 'replay-error',
      });
    }
  }
  replayBtn.addEventListener('click', replayCheckout);

  async function conflictIdempotency() {
    const last = state.lastCheckout;
    if (!last) return;
    const otherReader = state.readers.find((r) => r.readerId !== last.body.readerId);
    const body = { ...last.body, readerId: otherReader ? otherReader.readerId : last.body.readerId };
    try {
      const res = await transport.request('/loans', { method: 'POST', body, idempotencyKey: last.key });
      notice.show({
        type: 'error',
        title: `意外成功 HTTP ${res.status}（不符合同键异请求 409 预期，请核查服务端幂等实现）`,
        code: 'UNEXPECTED_SUCCESS', mock: isMock,
        testid: 'conflict-notice',
      });
    } catch (err) {
      const e = toApiError(err);
      notice.show({
        type: e.code === 'IDEMPOTENCY_KEY_CONFLICT' ? 'info' : 'error',
        title: e.code === 'IDEMPOTENCY_KEY_CONFLICT' ? '同键异请求被拒绝：幂等冲突符合预期（409）' : '同键异请求返回错误',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${last.key}`],
        testid: 'conflict-notice',
      });
    }
  }
  conflictBtn.addEventListener('click', conflictIdempotency);

  async function raceCheckout() {
    const target = state.copies.find((c) => c.status === 'available')
      || state.copies.find((c) => c.status === 'on_loan');
    if (!target) {
      notice.show({ type: 'info', title: '当前没有可借册件，请先归还一册后再执行并发抢借对照' });
      return;
    }
    const candidates = state.readers.filter((r) => !r.restricted);
    if (candidates.length < 2) {
      notice.show({ type: 'info', title: '需要至少两名未受限读者进行并发抢借对照' });
      return;
    }
    busy(true, 'checkout');
    const businessAt = state.checkout.businessAt;
    try {
      const results = await Promise.allSettled([
        transport.request('/loans', { method: 'POST', body: { readerId: candidates[0].readerId, copyId: target.copyId, businessAt }, idempotencyKey: makeIdempotencyKey('race-a') }),
        transport.request('/loans', { method: 'POST', body: { readerId: candidates[1].readerId, copyId: target.copyId, businessAt }, idempotencyKey: makeIdempotencyKey('race-b') }),
      ]);
      await refreshContext();
      const lines = results.map((r, idx) => {
        if (r.status === 'fulfilled') return `请求 ${idx + 1}：HTTP ${r.value.status} 成功，loanId=${r.value.data.loanId}`;
        const e = toApiError(r.reason);
        return `请求 ${idx + 1}：HTTP ${e.status ?? 0}，错误码 ${e.code || 'UNKNOWN'}`;
      });
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      notice.show({
        type: okCount === 1 ? 'success' : 'error',
        title: `并发抢借册 ${target.copyId} 结果：${okCount} 个成功（预期恰好 1 个）`,
        lines, mock: isMock,
        testid: 'race-notice',
      });
    } finally {
      busy(false, 'checkout');
    }
  }
  raceBtn.addEventListener('click', raceCheckout);

  function validateReturn() {
    if (!state.returnBusinessAt) return '归还业务时间 businessAt 必填';
    if (!isValidIsoTimestamp(state.returnBusinessAt)) return '归还业务时间应为带时区的 ISO 时间，例如 2026-11-30T18:00:00+08:00';
    return '';
  }

  async function submitReturn(loan, { expectConflict = false } = {}) {
    const invalid = validateReturn();
    if (invalid) {
      returnErr.textContent = invalid;
      returnTimeInput.classList.add('is-invalid');
      notice.show({ type: 'error', title: '归还未提交（表单校验未通过）', detail: invalid, testid: 'form-error' });
      return;
    }
    const key = makeIdempotencyKey('return');
    try {
      const res = await transport.request(`/loans/${encodeURIComponent(loan.loanId)}/return`, {
        method: 'POST', body: { businessAt: state.returnBusinessAt }, idempotencyKey: key,
      });
      await refreshContext();
      if (state.checkout.readerId) loadReaderActiveCount(state.checkout.readerId);
      notice.show({
        type: 'success',
        title: `归还成功：${res.data.loanId}（册件 ${res.data.copyId} 已回到在馆可借）`,
        detail: `归还时间 ${res.data.returnedAt}；借阅状态 ${LOAN_STATUS_TEXT[res.data.status]}。下一次驾驶舱查询与明细已同步更新。`,
        replayed: res.replayed, mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`],
        testid: 'return-success',
      });
    } catch (err) {
      const e = toApiError(err);
      const isDup = e.code === 'LOAN_ALREADY_RETURNED';
      notice.show({
        type: isDup ? 'info' : 'error',
        title: isDup ? '重复归还被拒绝（409 LOAN_ALREADY_RETURNED），数据不变' : (e.status === 409 ? '归还被拒绝（HTTP 409 · 数据未变更）' : '归还请求失败'),
        code: e.code, conflict: e.status === 409,
        errorText: explainErrorCode(e),
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: isDup ? 'dup-return-notice' : 'return-error',
      });
    }
  }

  function loanActionButton(loan, expectConflict) {
    return el('button', {
      class: 'btn btn--sm btn--primary', type: 'button', 'data-testid': `${expectConflict ? 'dup-return-btn-' : 'return-btn-'}${loan.loanId}`,
      text: expectConflict ? '再次归还' : '归还',
      'aria-label': expectConflict ? `对已归还借阅单 ${loan.loanId} 再次归还（预期 409）` : `归还借阅单 ${loan.loanId}`,
      onclick: (event) => submitReturn(loan, { expectConflict }).then(() => { if (document.contains(event.currentTarget)) event.currentTarget.focus(); }),
    });
  }

  function renderActiveLoans() {
    const status = blockStatus('active');
    renderDataStates(activeState, {
      name: '未结借阅', status, error: blockErr.active,
      skeleton: 'table', testid: 'active-loans-table',
      emptyExtra: '（loanStatus=active 空集）',
      onRetry: refreshContext,
      content: () => {
        const rows = state.activeLoans.map((loan) => ({
          cells: [
            el('span', { class: 'mono', text: loan.loanId }),
            loan.readerId, loan.copyId,
            el('span', { class: 'num', text: loan.dueDate }),
            el('span', { class: 'num', text: overdueDaysOf(loan) === null ? '—' : `${overdueDaysOf(loan)} 天` }),
            loanActionButton(loan, false),
          ],
        }));
        return buildTable({
          columns: [{ label: '借阅单', mono: true }, { label: '读者' }, { label: '册件' }, { label: '到期日', numeric: true }, { label: '当前逾期（相对 2026-11-30）', numeric: true }, { label: '操作' }],
          rows, caption: '当前未结借阅列表',
          emptyText: '未结借阅为空（空集，total = 0）',
        });
      },
    });
  }

  function overdueDaysOf(loan) {
    if (!loan.dueDate || loan.status !== 'active') return null;
    if (loan.dueDate >= '2026-11-30') return 0;
    const days = Math.round((Date.parse(`2026-11-30T00:00:00Z`) - Date.parse(`${loan.dueDate}T00:00:00Z`)) / 86400000);
    return days > 0 ? days : 0;
  }

  function renderReturnedLoans() {
    const status = blockStatus('returned');
    renderDataStates(returnedState, {
      name: '近期已归还', status, error: blockErr.returned,
      skeleton: 'table', testid: 'returned-loans-table',
      onRetry: refreshContext,
      content: () => {
        const rows = state.returnedLoans.slice(0, 6).map((loan) => ({
          cells: [
            el('span', { class: 'mono', text: loan.loanId }),
            loan.copyId, loan.returnedAt || '—',
            loanActionButton(loan, true),
          ],
        }));
        return buildTable({
          columns: [{ label: '借阅单', mono: true }, { label: '册件' }, { label: '归还时间' }, { label: '对照测试' }],
          rows, caption: '近期已归还列表',
          emptyText: '近期无已归还借阅（空集）',
        });
      },
    });
  }

  function renderOverview() {
    const status = blockStatus('overview');
    overviewMeta.textContent = '';
    renderDataStates(overviewState, {
      name: '在借总览', status, error: blockErr.overview,
      skeleton: 'table', testid: 'all-loans-table',
      onRetry: refreshContext,
      content: () => {
        const rows = state.allLoans.slice(0, 50).map((loan) => ({
          cells: [
            el('span', { class: 'mono', text: loan.loanId }),
            loan.readerId, loan.copyId, loan.bookId,
            loan.loanAt, el('span', { class: 'num', text: loan.dueDate }),
            statusTag(LOAN_STATUS_TEXT[loan.status] || loan.status, loan.status === 'active' ? 'tag--onloan' : loan.status === 'returned' ? 'tag--ok' : 'tag--lost'),
          ],
        }));
        return buildTable({
          columns: [{ label: '借阅单', mono: true }, { label: '读者' }, { label: '册件' }, { label: '书目' }, { label: '借出时间' }, { label: '到期日', numeric: true }, { label: '状态' }],
          rows, caption: '在借总览（最新分页）',
          emptyText: '借阅记录为空（空集）',
        });
      },
    });
  }

  const blockErr = { active: null, returned: null, overview: null };
  function blockStatus(which) {
    if (state.busy.context) return 'loading';
    if (blockErr[which]) return 'error';
    return 'ready';
  }

  async function refreshContext() {
    const seq = ++seqs.context;
    state.busy.context = true;
    renderActiveLoans(); renderReturnedLoans(); renderOverview();
    try {
      const [rPage, cPage, aPage, retPage, allPage] = await Promise.all([
        transport.request('/readers', { query: { page: 1, pageSize: 200 } }),
        transport.request('/copies', { query: { page: 1, pageSize: 200 } }),
        transport.request('/loans', { query: { loanStatus: 'active', page: 1, pageSize: 200 } }),
        transport.request('/loans', { query: { loanStatus: 'returned', page: 1, pageSize: 200 } }),
        transport.request('/loans', { query: { page: 1, pageSize: 200 } }),
      ]);
      if (!fresh('context', seq)) return;
      state.readers = rPage.data.items;
      state.copies = cPage.data.items;
      state.activeLoans = aPage.data.items;
      state.activeTotal = aPage.data.total;
      state.returnedLoans = retPage.data.items;
      state.allLoans = allPage.data.items;
      state.allTotal = allPage.data.total;
      blockErr.active = blockErr.returned = blockErr.overview = null;
      state.busy.context = false;
      rebuildReaderOptions();
      rebuildCopySelection();
      renderActiveLoans(); renderReturnedLoans(); renderOverview();
      overviewMeta.textContent = `服务端 total：全部借阅 ${fmtInt(state.allTotal)} · 未结借阅 ${fmtInt(state.activeTotal)}（本表展示最新 ${state.allLoans.length} 条）`;
    } catch (err) {
      if (!fresh('context', seq)) return;
      const e = toApiError(err);
      blockErr.active = e; blockErr.returned = e; blockErr.overview = e;
      state.busy.context = false;
      renderActiveLoans(); renderReturnedLoans(); renderOverview();
      notice.show({
        type: 'error', title: '借还数据加载失败', code: e.code, errorText: explainErrorCode(e),
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`],
        testid: 'context-error',
      });
    }
  }

  function rebuildReaderOptions() {
    const previous = state.checkout.readerId;
    readerSelect.textContent = '';
    for (const r of state.readers) {
      readerSelect.append(el('option', {
        value: r.readerId,
        text: `${r.readerId} · ${r.displayName}（${READER_TYPE_TEXT[r.readerType] || r.readerType}）${r.restricted ? '【受限】' : ''}`,
      }));
    }
    state.checkout.readerId = state.readers.some((r) => r.readerId === previous) ? previous : (state.readers[0] ? state.readers[0].readerId : '');
    readerSelect.value = state.checkout.readerId;
    renderReaderHint();
    if (state.checkout.readerId) loadReaderActiveCount(state.checkout.readerId);
  }

  function rebuildCopySelection() {
    const previous = state.checkout.copyId;
    renderCopyOptions();
    const selected = state.copies.find((c) => c.copyId === previous);
    if (!selected || (state.copiesOnlyAvailable && selected.status !== 'available')) {
      const avail = state.copies.find((c) => c.status === 'available');
      state.checkout.copyId = avail ? avail.copyId : (state.copies[0] ? state.copies[0].copyId : '');
      copySelect.value = state.checkout.copyId;
    } else {
      copySelect.value = previous;
      state.checkout.copyId = previous;
    }
    renderCopyHint();
  }

  root.querySelector('[data-testid="reload-circulation"]').addEventListener('click', () => refreshContext());

  return {
    mount: async () => {
      await refreshContext();
      renderActiveLoans(); renderReturnedLoans(); renderOverview();
    },
    refresh: refreshContext,
    notice,
    get state() { return state; },
  };
}
