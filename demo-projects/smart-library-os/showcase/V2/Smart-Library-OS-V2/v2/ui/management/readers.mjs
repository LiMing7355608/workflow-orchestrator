/* ===========================================================================
 * Smart Library OS V2 · 管理页③读者档案（readers.mjs）
 * ---------------------------------------------------------------------------
 * 应用入口与启动：同 v2/ui/management/catalog.mjs 头注 —— 工厂契约
 *   createReadersPage({ root, transport, meta, dims, dialogs, preset })，
 *   由 pilot.html 集成接线（?page=readers）或本节点预览接线器挂载。
 * 可观察验收行为（读者档案页）：
 *   - 检索：读者类型 / 受限状态 两项筛选，Enter/按钮提交、清除恢复默认；
 *     命中与无命中均以统一三态呈现；分页（上一页/下一页 + 服务端 total）。
 *   - 表单标签：注册表单与档案编辑对话框全部控件均有显式 <label> 包裹的可访问
 *     名称（表单标签可朗读），错误提示内联 + 页首通知双通道。
 *   - 既有操作保留：读者注册（POST /readers + Idempotency-Key，重复证号 409
 *     READER_CARD_DUPLICATE）、档案编辑（PUT /readers/{id}/restriction 对话框，
 *     保存后状态反馈与焦点返回触发处）、试借出（受限拦截对照：受限读者 409
 *     READER_RESTRICTED；未受限读者将真实借出，属既有验证工具）。
 *   - 读者仅为模拟档案与分析对象（显示名禁止真实个人信息）；逾期不会自动限制
 *     读者，受限状态只经馆员设置接口变更（BR-1）。
 * 三态：加载/空/失败可区分且可恢复；样稿模式行为见 catalog.mjs A8 适配器说明。
 * =========================================================================== */

import {
  el, makeIdempotencyKey,
  explainErrorCode, toApiError, renderDataStates, buildTable,
} from '../workbench.mjs';
import {
  READER_TYPE_TEXT,
  createListFilterForm, createPageHead, pagerNodes, idempotencyField,
  validateBusinessTime, statusTag, optionEl,
} from './catalog.mjs';

export function createReadersPage({ root, transport, meta, dims, dialogs }) {
  const isMock = transport.mode !== 'real';
  const state = {
    filters: { readerType: '', restricted: '' },
    page: 1,
    pageSize: 10,
    readers: [],
    total: 0,
    busy: { create: false, edit: false, verify: false },
  };

  /* ── 骨架 ── */
  root.textContent = '';
  const reloadBtn = el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'reload-readers', text: '刷新读者' });
  const shell = createPageHead(root, {
    pageKey: 'readers',
    title: '读者档案管理（模拟读者）',
    purpose: '读者仅为档案与分析对象；检索档案、注册新读者并在契约的受限状态接口内编辑档案。',
    meta, isMock,
    extraCtas: [reloadBtn],
  });
  const { notice } = shell;

  const columns = el('div', { class: 'two-col' });
  root.append(columns);

  /* ── 左栏 · 读者注册（既有操作）── */
  const createPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'reader-create-heading' });
  createPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'reader-create-heading', text: '读者注册' }),
      el('span', { class: 'panel-sub', text: 'POST /readers · Idempotency-Key 头 · 读者证号唯一 · businessAt 必填' }),
    ),
  );
  const createForm = el('form', { class: 'stack-form', novalidate: true, 'data-testid': 'reader-create-form' });
  const cardNoInput = el('input', { class: 'input', type: 'text', name: 'cardNo', value: nextCardNo(), 'data-testid': 'reader-cardNo', maxlength: '32' });
  const nameInput = el('input', { class: 'input', type: 'text', name: 'displayName', value: '模拟读者 V2 验证', 'data-testid': 'reader-name', maxlength: '50' });
  const typeSelect = el('select', { class: 'select', name: 'readerType', 'data-testid': 'reader-type' });
  for (const [value, label] of Object.entries(READER_TYPE_TEXT)) {
    typeSelect.append(el('option', { value, text: `${value} · ${label}` }));
  }
  const limitInput = el('input', { class: 'input', type: 'number', name: 'loanLimit', value: '5', min: '0', max: '50', 'data-testid': 'reader-limit' });
  const businessAtInput = el('input', { class: 'input', type: 'text', name: 'businessAt', value: '2026-11-30T11:00:00+08:00', 'data-testid': 'reader-businessAt' });
  const idem = idempotencyField(makeIdempotencyKey('reader-create'), { testid: 'reader-idem' });
  const cardNoErr = el('p', { class: 'inline-err', 'data-err': 'cardNo', text: '' });
  const submitBtn = el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'reader-submit', text: '注册读者' });
  const dupCardBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-dup-card', text: '填入已有证号（测 409）' });
  createForm.append(
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '读者证号 ' }, el('span', { class: 'field-key', text: '（cardNo，6..32 位，唯一）' })),
      cardNoInput, el('div', { class: 'btn-row' }, dupCardBtn), cardNoErr,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '模拟读者显示名 ' }, el('span', { class: 'field-key', text: '（禁止录入真实个人信息）' })),
      nameInput,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '读者类型 ' }, el('span', { class: 'field-key', text: '（A-12 假设枚举，待确认）' })),
      typeSelect,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '可借上限 ' }, el('span', { class: 'field-key', text: '（loanLimit，0..50）' })),
      limitInput,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '注册业务时间 ' }, el('span', { class: 'field-key', text: '（businessAt，必填，+08:00）' })),
      businessAtInput,
      el('div', { class: 'btn-row' },
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-reader-time', text: '快照日 11:00' }),
        el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-reader-beyond', text: '越界时间（测 422）' }),
      ),
    ),
    idem.wrap,
    el('div', { class: 'btn-row' }, submitBtn),
  );
  createPanel.append(createForm);

  /* ── 右栏 · 读者档案列表 ── */
  const listPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'reader-list-heading' });
  listPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'reader-list-heading', text: '读者档案列表与编辑' }),
      el('span', { class: 'panel-sub', text: 'GET /readers?readerType&restricted&page&pageSize · 档案编辑仅开放契约已有的受限设置接口' }),
    ),
  );
  const filterCard = el('form', { class: 'filter-grid', novalidate: true, 'data-testid': 'readers-filter-form', style: 'margin-bottom:10px' });
  const typeFilterSelect = el('select', { class: 'select', name: 'readerType', 'data-testid': 'readers-filter-type' },
    optionEl('全部读者类型'));
  for (const [value, label] of Object.entries(READER_TYPE_TEXT)) {
    typeFilterSelect.append(el('option', { value, text: `${value} · ${label}` }));
  }
  const restrictedFilterSelect = el('select', { class: 'select', name: 'restricted', 'data-testid': 'readers-filter-restricted' },
    optionEl('全部受限状态'),
    optionEl('正常（未受限）', 'false'),
    optionEl('受限', 'true'),
  );
  filterCard.append(
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '读者类型' }), typeFilterSelect),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '受限状态' }), restrictedFilterSelect),
    el('div', { class: 'filter-submit-cell' },
      el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'readers-apply', text: '应用筛选 (Enter)' }),
      el('button', { class: 'btn', type: 'button', 'data-role': 'clear-filters', 'data-testid': 'readers-clear', text: '清除筛选' }),
    ),
  );
  const filterStatus = el('div', { class: 'filter-status', 'aria-live': 'polite', 'data-testid': 'readers-filter-status' });
  const listMeta = el('div', { class: 'table-meta-line', 'data-testid': 'readers-meta' });
  const listState = el('div', { 'data-testid': 'readers-list-state' });
  listPanel.append(filterCard, filterStatus, listMeta, listState);

  columns.append(listPanel, createPanel);
  root.append(el('p', { class: 'small muted', 'data-testid': 'readers-foot-note' },
    el('span', { text: '逾期不会自动限制读者（BR-1）；受限状态仅经 PUT /readers/{readerId}/restriction 由馆员设置。读者在借数量按服务端 readerId 精确查询（在借还页办理借还）。' }),
  ));

  /* ── 数据加载 ── */
  const seqs = { list: 0 };
  const blockErr = { list: null };
  const fresh = (key, s) => seqs[key] === s;

  async function loadList(nextPage = state.page) {
    state.page = nextPage;
    const seq = ++seqs.list;
    listMeta.textContent = '';
    renderDataStates(listState, { name: '读者档案列表', status: 'loading', skeleton: 'table', testid: 'readers-loading' });
    const query = { page: state.page, pageSize: state.pageSize };
    if (state.filters.readerType) query.readerType = state.filters.readerType;
    if (state.filters.restricted) query.restricted = state.filters.restricted;
    try {
      const res = await transport.request('/readers', { query });
      if (!fresh('list', seq)) return;
      state.readers = res.data.items || [];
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
        name: '读者档案列表', status: 'error', error: blockErr.list, onRetry: () => loadList(state.page), testid: 'readers-error',
      });
      return;
    }
    if (Number(resp.total) === 0) {
      renderDataStates(listState, {
        name: '读者档案列表', status: 'empty',
        emptyExtra: '（GET /readers 返回空集 / total = 0）', testid: 'readers-empty',
      });
      return;
    }
    renderDataStates(listState, {
      name: '读者档案列表', status: 'ready', testid: 'readers-table',
      content: () => {
        const rows = state.readers.map((reader) => ({
          cells: [
            el('span', { class: 'mono', text: reader.readerId }),
            el('span', { class: 'mono', text: reader.cardNo }),
            el('span', { title: reader.displayName, text: reader.displayName }),
            el('span', { text: `${reader.readerType} · ${READER_TYPE_TEXT[reader.readerType] || reader.readerType}` }),
            el('span', { class: 'num', text: String(reader.loanLimit) }),
            reader.restricted
              ? statusTag('受限', 'tag--restricted')
              : statusTag('正常', 'tag--ok'),
            buildReaderActions(reader),
          ],
        }));
        const table = buildTable({
          columns: [
            { label: '读者 ID', mono: true }, { label: '读者证号', mono: true }, { label: '模拟读者显示名' },
            { label: '读者类型' }, { label: '可借上限', numeric: true }, { label: '受限状态' }, { label: '操作' },
          ],
          rows, caption: '读者档案列表（GET /readers，读者 ID 升序）',
        });
        const frag = el('div', {});
        frag.append(table, pagerNodes(resp, { fallbackPageSize: state.pageSize, load: (p) => loadList(p), testid: 'readers-pager' }));
        return frag;
      },
    });
    listMeta.append(el('span', {
      text: `服务端回显：readerType=${state.filters.readerType || 'null'} · restricted=${state.filters.restricted || 'null'} · page=${resp.page} · pageSize=${resp.pageSize}`,
    }));
  }

  function buildReaderActions(reader) {
    const row = el('div', { class: 'btn-row', 'data-testid': `reader-actions-${reader.readerId}` });
    row.append(el('button', {
      class: 'btn btn--sm btn--ghost', type: 'button', 'data-testid': `edit-reader-${reader.readerId}`,
      text: '编辑档案', 'aria-label': `编辑读者 ${reader.readerId}（${reader.displayName}）档案：当前${reader.restricted ? '受限' : '正常'}`,
      onclick: (event) => openEditDialog(reader, event.currentTarget),
    }));
    row.append(el('button', {
      class: 'btn btn--sm btn--ghost', type: 'button', 'data-testid': `verify-reader-${reader.readerId}`,
      text: '试借出（受限拦截对照）',
      'aria-label': `对读者 ${reader.readerId} 执行借出对照：受限读者预期 409 拦截；未受限读者将真实借出一册`,
      onclick: (event) => verifyBorrowConflict(reader, event.currentTarget),
    }));
    return row;
  }

  /* ── 档案编辑对话框（PUT /readers/{readerId}/restriction）── */
  function openEditDialog(reader, source) {
    dialogs.open({
      kicker: '档案编辑 · PUT /readers/{readerId}/restriction',
      title: `编辑读者档案 ${reader.readerId}`,
      source,
      build: (body, ctx) => {
        const hint = el('p', { class: 'field-hint', 'data-testid': 'reader-edit-hint' },
          el('span', { text: `读者：${reader.readerId} · ${reader.cardNo} · ${reader.displayName} · 当前` }),
          statusTag(reader.restricted ? '受限' : '正常', reader.restricted ? 'tag--restricted' : 'tag--ok'),
          el('span', { text: '。草案契约未提供通用资料修改，档案编辑仅开放契约已有的受限状态设置；受限原因仅馆员登记用。' }),
        );
        const restrictedCheck = el('input', { type: 'checkbox', 'data-testid': 'restriction-switch' });
        restrictedCheck.checked = Boolean(reader.restricted);
        const reasonInput = el('input', { class: 'input', type: 'text', value: reader.restrictedReason || '', placeholder: '如：证件核验暂缓 / 馆员手工解除', 'data-testid': 'restriction-reason', maxlength: '200' });
        const timeInput = el('input', { class: 'input', type: 'text', value: '2026-11-30T17:00:00+08:00', 'data-testid': 'restriction-time' });
        const timeErr = el('p', { class: 'inline-err', 'data-err': 'restriction-time', text: '' });
        const saveBtn = el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'save-restriction', text: '保存档案修改' });
        const cancelBtn = el('button', { class: 'btn', type: 'button', 'data-testid': 'cancel-restriction', text: '取消' });
        const form = el('form', { class: 'stack-form', novalidate: true, 'data-testid': 'reader-edit-dialog' },
          hint,
          el('label', { class: 'field' },
            el('span', { class: 'field-label', text: '设为受限状态 ' }, el('span', { class: 'field-key', text: '（restricted，true=禁止新增借阅）' })),
            el('span', { class: 'check-line' }, restrictedCheck, el('span', { text: '受限（禁止新增借阅）' })),
          ),
          el('label', { class: 'field' },
            el('span', { class: 'field-label', text: '受限原因 ' }, el('span', { class: 'field-key', text: '（reason，可选，≤200 字符）' })),
            reasonInput,
          ),
          el('label', { class: 'field' },
            el('span', { class: 'field-label', text: '业务时间 ' }, el('span', { class: 'field-key', text: '（businessAt，必填，+08:00）' })),
            timeInput, timeErr,
          ),
          el('div', { class: 'btn-row' }, saveBtn, cancelBtn),
        );
        body.append(form);
        saveBtn.addEventListener('click', async () => {
          const businessAt = timeInput.value.trim();
          const invalid = validateBusinessTime(businessAt, { label: '业务时间' });
          if (invalid) {
            timeErr.textContent = invalid;
            timeInput.classList.add('is-invalid');
            notice.show({ type: 'error', title: '档案未保存（表单校验未通过）', detail: invalid, testid: 'form-error' });
            return;
          }
          timeErr.textContent = '';
          timeInput.classList.remove('is-invalid');
          state.busy.edit = true;
          saveBtn.disabled = true;
          saveBtn.setAttribute('aria-busy', 'true');
          const key = makeIdempotencyKey('reader-restr');
          const nextRestricted = restrictedCheck.checked;
          try {
            const res = await transport.request(`/readers/${encodeURIComponent(reader.readerId)}/restriction`, {
              method: 'PUT',
              body: { restricted: nextRestricted, reason: reasonInput.value.trim() || null, businessAt },
              idempotencyKey: key,
            });
            dialogs.close();
            notice.show({
              type: 'success',
              title: `档案已更新：${res.data.readerId} 当前状态为「${res.data.restricted ? '受限' : '正常'}」`,
              detail: res.data.restricted ? `受限原因：${res.data.restrictedReason || '馆员设置'}；该读者新增借出将被 409 READER_RESTRICTED 拦截。` : '已解除受限，可正常办理借出。',
              replayed: res.replayed, mock: isMock,
              meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`],
              testid: 'reader-edit-success',
            });
            await loadList(state.page);
            const trigger = listState.querySelector(`[data-testid="edit-reader-${reader.readerId}"]`);
            if (trigger) trigger.focus();
          } catch (err) {
            const e = toApiError(err);
            notice.show({
              type: 'error',
              title: e.status === 409 ? '档案保存被拒绝（HTTP 409 · 数据未变更）' : '档案保存请求失败',
              code: e.code, conflict: e.status === 409, errorText: explainErrorCode(e),
              mock: isMock,
              meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
              testid: 'reader-edit-error',
            });
          } finally {
            state.busy.edit = false;
            saveBtn.disabled = false;
            saveBtn.setAttribute('aria-busy', 'false');
          }
        });
        cancelBtn.addEventListener('click', () => dialogs.close());
        form.addEventListener('submit', (event) => { event.preventDefault(); saveBtn.click(); });
        return { focus: restrictedCheck };
      },
    });
  }

  /* ── 试借出对照（既有验证工具：受限读者预期 409）── */
  async function verifyBorrowConflict(reader, trigger) {
    state.busy.verify = true;
    const key = makeIdempotencyKey('verify-restr');
    try {
      const copiesRes = await transport.request('/copies', { query: { status: 'available', page: 1, pageSize: 1 } });
      const copyId = ((copiesRes.data.items || [])[0] || {}).copyId;
      if (!copyId) {
        notice.show({ type: 'info', title: '当前没有可借册件，无法执行借出对照（请先在馆藏册页登记或在借还页归还一册）', testid: 'verify-info' });
        return;
      }
      const businessAt = '2026-11-30T18:30:00+08:00';
      const res = await transport.request('/loans', {
        method: 'POST',
        body: { readerId: reader.readerId, copyId, businessAt },
        idempotencyKey: key,
      });
      notice.show({
        type: 'info',
        title: `${reader.readerId} 借出未被拦截（HTTP ${res.status}）`,
        detail: `该读者当前非受限，本次为真实借出：借阅单 ${res.data.loanId} · 册件 ${res.data.copyId}。如非预期请到借还页归还；受限读者的同一操作将返回 409 READER_RESTRICTED。`,
        mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`],
        testid: 'verify-not-restricted',
      });
      await loadList(state.page);
    } catch (err) {
      const e = toApiError(err);
      const isRestrictedBlock = e.code === 'READER_RESTRICTED';
      notice.show({
        type: isRestrictedBlock ? 'info' : 'error',
        title: isRestrictedBlock
          ? `${reader.readerId} 借出被拦截（409 READER_RESTRICTED，符合受限预期），数据未变更`
          : `${reader.readerId} 借出对照返回错误`,
        code: e.code, conflict: e.status === 409, errorText: explainErrorCode(e),
        mock: isMock,
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: isRestrictedBlock ? 'verify-restricted-blocked' : 'verify-error',
      });
    } finally {
      state.busy.verify = false;
      if (trigger && document.contains(trigger)) trigger.focus();
    }
  }

  /* ── 筛选（统一语义）── */
  const filterCtl = createListFilterForm(filterCard, {
    statusEl: filterStatus,
    defaults: { readerType: '', restricted: '' },
    fields: ['readerType', 'restricted'],
    onApply: (values) => {
      state.filters = { ...values };
      return loadList(1);
    },
    describe: (v) => [
      `读者类型：${v.readerType ? `${v.readerType} · ${READER_TYPE_TEXT[v.readerType]}` : '全部'}`,
      `受限状态：${v.restricted === 'true' ? '受限' : v.restricted === 'false' ? '正常（未受限）' : '全部'}`,
    ],
  });

  /* ── 注册提交（既有操作）── */
  async function submitCreate() {
    const cardNo = cardNoInput.value.trim();
    const displayName = nameInput.value.trim();
    const readerType = typeSelect.value;
    const loanLimit = limitInput.value.trim();
    const businessAt = businessAtInput.value.trim();
    const key = idem.keyInput.value.trim();
    const errs = [];
    if (!cardNo || cardNo.length < 6 || cardNo.length > 32) errs.push('读者证号应为 6..32 位字符');
    if (!displayName) errs.push('显示名必填（禁止录入真实个人信息，请用模拟标识）');
    if (!readerType) errs.push('请选择读者类型');
    const limitNum = Number(loanLimit);
    if (loanLimit === '' || Number.isNaN(limitNum) || limitNum < 0 || limitNum > 50) errs.push('可借上限应在 0..50 之间');
    const timeErr = validateBusinessTime(businessAt, { label: '注册业务时间' });
    if (timeErr) errs.push(timeErr);
    if (!key || key.length < 8 || key.length > 128) errs.push('Idempotency-Key 需为 8..128 位');
    if (errs.length) {
      cardNoErr.textContent = errs.join('；');
      cardNoInput.classList.add('is-invalid');
      notice.show({ type: 'error', title: '注册未提交（表单校验未通过）', detail: errs.join('；'), testid: 'form-error' });
      return;
    }
    cardNoErr.textContent = '';
    cardNoInput.classList.remove('is-invalid');
    state.busy.create = true;
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
    const body = { cardNo, displayName, readerType, loanLimit: limitNum, businessAt };
    try {
      const res = await transport.request('/readers', { method: 'POST', body, idempotencyKey: key });
      const created = res.data;
      notice.show({
        type: 'success',
        title: `读者注册成功：${created.readerId} · ${created.displayName}`,
        detail: `读者类型 ${READER_TYPE_TEXT[created.readerType] || created.readerType} · 可借上限 ${created.loanLimit} · 初始状态正常（未受限）。`,
        replayed: res.replayed, mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`, `耗时 ${res.elapsedMs} ms`],
        testid: 'reader-create-success',
      });
      idem.renew();
      cardNoInput.value = nextCardNo();
      await loadList(1);
      const trigger = listState.querySelector(`[data-testid="edit-reader-${created.readerId}"]`);
      if (trigger) trigger.focus();
    } catch (err) {
      const e = toApiError(err);
      cardNoErr.textContent = e.code === 'READER_CARD_DUPLICATE' ? '读者证号已存在（服务端 409），请使用唯一证号' : '';
      notice.show({
        type: 'error',
        title: e.status === 409 ? '注册被拒绝（HTTP 409 · 数据未变更）' : '注册请求失败',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        mock: isMock,
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: 'reader-create-error',
      });
      idem.renew();
    } finally {
      state.busy.create = false;
      submitBtn.disabled = false;
      submitBtn.setAttribute('aria-busy', 'false');
    }
  }
  createForm.addEventListener('submit', (event) => { event.preventDefault(); submitCreate(); });
  dupCardBtn.addEventListener('click', () => {
    if (state.readers[0]) {
      cardNoInput.value = state.readers[0].cardNo;
      cardNoErr.textContent = '';
    } else {
      notice.show({ type: 'info', title: '当前列表为空，无可复用的已有证号' });
    }
  });
  root.querySelector('[data-testid="fill-reader-time"]').addEventListener('click', () => {
    businessAtInput.value = '2026-11-30T11:00:00+08:00';
  });
  root.querySelector('[data-testid="fill-reader-beyond"]').addEventListener('click', () => {
    businessAtInput.value = '2026-12-01T00:00:00+08:00';
  });
  reloadBtn.addEventListener('click', () => { loadList(state.page); notice.clear(); });

  return {
    mount: async () => {
      await loadList(1);
    },
    refresh: () => loadList(state.page),
    notice,
    get state() { return state; },
  };
}

function nextCardNo() {
  cardNoSeq += 1;
  return `RC2099${cardNoSeq}`;
}
let cardNoSeq = 100;
