/* ===========================================================================
 * Smart Library OS V2 · 管理页①图书书目（catalog.mjs）＋ 四管理页共享套件
 * ---------------------------------------------------------------------------
 * 应用入口与启动（本文件为纯 ES Module，无构建、无外部依赖、无网络资源）：
 *   - 集成入口（integrate-app 按 pilot-review.json IR-01/IR-09 接线）：
 *       pilot.html 的 page 工厂注册 `catalog: createCatalogPage` 后，
 *       导航“图书书目”按钮（?page=catalog）即挂载本模块；工厂契约与
 *       dashboard.mjs / circulation.mjs 完全一致：
 *         createCatalogPage({ root, transport, meta, dims, dialogs, preset })
 *   - 本节点同源预览入口（不动 pilot.html 的临时接线）：
 *       按签收基线 source-lock.json startCommand 启动同源应用后，在
 *       http://127.0.0.1:<port>/v2/ui/pilot.html 打开的页面里动态导入本模块并
 *       调用 mountPilotManagementPages('catalog') —— 该函数启用已登记导航中的
 *       “图书书目 / 馆藏册 / 读者档案 / 库存分析”四个占位按钮并挂载对应页
 *       （详见 v2/evidence/ui/management-tasks.json）。
 *   - 零后端样稿预览：python -m http.server 后同上打开，/api/v1 探测失败自动
 *       进入样稿模式（内置基线模拟库 + 本文件的书目/写操作适配器，合成样本）。
 * 可观察验收行为（书目页）：
 *   - 筛选（检索词 q + 一级分类）Enter/按钮提交、清除恢复默认；命中/无命中均以
 *     统一三态呈现（加载/空/失败 + 重试），分页（上一页/下一页 + 服务端 total）。
 *   - 既有操作保留：新增书目编目（POST /books + Idempotency-Key，重复 ISBN 409
 *     BOOK_ISBN_DUPLICATE）、行级“详情”（GET /books/{bookId} 对话框）、
 *     “查看馆藏册”（跳转馆藏册页并按该书目预置筛选）。
 *   - 对话框焦点入标题、Tab 圈闭、Esc 关闭后焦点返回触发处。
 * 冻结约束：页面数值只来自 API 响应；不读取机器时钟推断业务状态；不引入网络
 *   资源；不改已冻结验收条件；排除范围不变（无读者自助/预约/续借/罚金/支付/
 *   跨馆/登录入口）。
 * =========================================================================== */

import {
  el, fmtInt, makeIdempotencyKey, isValidIsoTimestamp,
  createNotice, createDialogManager, createTransport, probeRealApi, createBaselineEngine,
  explainErrorCode, toApiError, renderDataStates, buildTable,
} from '../workbench.mjs';

/* ═══════════════════════════════════════════════════════════════════════════
 * A. 四管理页共享套件（catalog/copies/readers/inventory 复用；
 *    位于本节点文件白名单内的 catalog.mjs，避免新增未授权文件）
 * ═══════════════════════════════════════════════════════════════════════════ */

export const COPY_STATUS_TEXT = { available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' };
export const COPY_STATUS_TAG = { available: 'tag--ok', on_loan: 'tag--onloan', lost: 'tag--lost', damaged: 'tag--damaged', withdrawn: 'tag--withdrawn' };
export const READER_TYPE_TEXT = { student: '学生', staff: '教职工', public: '社会公众' };
export const CUTOFF_AT = '2026-11-30T23:59:59+08:00';

export function statusTag(text, cls) {
  return el('span', { class: `tag ${cls || ''}`, text });
}

/** <option> 构造器：显式赋 value（el() 会跳过空串属性，默认“全部”项的 value=''
 *  若缺省将回退为选项文本，导致提交错误筛选值——详见本轮核验记录）。 */
export function optionEl(text, value = '') {
  const node = el('option', { text });
  node.value = value;
  return node;
}

/* ── A1. 跨页跳转注册（集成宿主或预览接线器注册 switcher）────────────── */
let managementSwitcher = null;
export function registerManagementSwitcher(fn) { managementSwitcher = fn; }
export function goManagementPage(pageKey, preset = null) {
  if (managementSwitcher) return managementSwitcher(pageKey, preset);
  // 未接线时退化为 URL 直跳（完整刷新；?page= 由宿主解析）
  const params = new URLSearchParams(window.location.search);
  params.set('page', pageKey);
  window.location.assign(`${window.location.pathname}?${params.toString()}`);
  return null;
}

/* ── A2. 统一筛选表单（列表页版：与驾驶舱 createFilterForm 语义一致）── */
/**
 * - Enter 或提交按钮提交一次；“清除筛选”写回默认值并重载。
 * - 提交期间双按钮禁用；状态行（aria-live）回显已提交筛选 chips。
 * - onApply 拒绝时状态行显示 筛选提交失败：稳定错误码 + 中文解释。
 */
export function createListFilterForm(form, {
  statusEl, defaults, fields, onApply, onClear,
  submitLabel = '应用筛选', clearLabel = '清除筛选',
  describe = () => [],
} = {}) {
  const inputs = {};
  for (const name of fields) inputs[name] = form.querySelector(`[name="${name}"]`);
  const submitBtn = form.querySelector('button[type="submit"]');
  const clearBtn = form.querySelector('[data-role="clear-filters"]');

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

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = readValues();
    setBusy(true);
    setStatus('正在按当前筛选刷新…');
    Promise.resolve(onApply(values))
      .then(() => setStatus('筛选已应用。', { ok: true, chips: describe(values) }))
      .catch((err) => {
        const e = toApiError(err);
        setStatus(`筛选提交失败：${e.code || 'UNKNOWN_ERROR'}；${explainErrorCode(e)}`);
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
        .then(() => setStatus('已恢复默认筛选。', { ok: true, chips: describe(values) }))
        .catch((err) => {
          const e = toApiError(err);
          setStatus(`恢复默认失败：${e.code || 'UNKNOWN_ERROR'}；${explainErrorCode(e)}`);
        })
        .finally(() => setBusy(false));
    });
  }

  return { readValues, writeValues, setBusy, setStatus, applyNow: () => (form.requestSubmit ? form.requestSubmit() : submitBtn && submitBtn.click()) };
}

/* ── A3. 页头（标题 / 用途 / 数据集截止 / CTA / 样稿与适配说明 / 通知区）─ */
export function createPageHead(root, {
  pageKey, title, purpose, meta, isMock = false, adapterNote = '', extraCtas = [],
}) {
  const cta = el('div', { class: 'page-cta' });
  cta.append(el('a', { class: 'btn', href: '?page=dashboard', text: '← 回运营驾驶舱' }));
  for (const node of extraCtas) cta.append(node);
  root.append(el('div', { class: 'page-head' },
    el('div', {},
      el('h1', { id: 'page-heading', tabindex: '-1', text: title }),
      el('p', { class: 'page-purpose', text: purpose }),
      el('p', { class: 'small muted', 'data-testid': 'dataset-time-note' },
        el('span', { text: '数据集截止：' }),
        el('strong', { text: (meta && meta.cutoffAt) || '加载中…' }),
        el('span', { text: '（数据集边界）；列表与统计均以服务端响应为准，页面不读取机器时钟推断业务状态。' }),
      ),
    ),
    cta,
  ));
  if (isMock) {
    root.append(el('div', { class: 'warn-strip', role: 'status', 'data-testid': 'mock-strip' },
      el('span', { text: '样稿预览 · 内置基线快照：未连接真实服务；列表为样稿样本，写操作仅保存在本页内存（回执带“样稿回执”标识），不落库、不联网。' }),
    ));
  }
  if (adapterNote) {
    root.append(el('div', { class: 'warn-strip', role: 'status', 'data-testid': 'adapter-strip' },
      el('span', { text: adapterNote }),
    ));
  }
  const noticeBox = el('div', { 'data-testid': `${pageKey}-notice` });
  root.append(noticeBox);
  return { noticeBox, notice: createNotice(noticeBox) };
}

/* ── A4. 分页（与驾驶舱明细 pager 同构：上一页/下一页 + 服务端 total）── */
export function pagerNodes(resp, { fallbackPageSize = 10, load, testid = 'list-pager' }) {
  const page = Math.max(1, Number(resp.page) || 1);
  const size = Math.max(1, Number(resp.pageSize) || fallbackPageSize);
  const total = Math.max(0, Number(resp.total) || 0);
  const totalPages = Math.max(1, Math.ceil(total / size));
  const wrap = el('div', { class: 'pager', 'data-testid': testid },
    el('span', { text: `第 ${page} / ${totalPages} 页 · 每页 ${size} · 服务端 total ${fmtInt(total)} 行` }));
  const prev = el('button', { class: 'btn btn--sm', type: 'button', text: '上一页', disabled: page <= 1 ? 'disabled' : null });
  const next = el('button', { class: 'btn btn--sm', type: 'button', text: '下一页', disabled: page >= totalPages ? 'disabled' : null });
  prev.addEventListener('click', () => load(Math.max(1, page - 1)));
  next.addEventListener('click', () => load(Math.min(totalPages, page + 1)));
  wrap.append(prev, next);
  return wrap;
}

/* ── A5. 服务端回显（PageData 列表端点无 filters 字段，回显为提交值）── */
export function echoText(filtersObj, names) {
  const parts = [];
  for (const [k, label] of names) {
    const v = filtersObj ? filtersObj[k] : null;
    parts.push(`${label}=${v === null || v === undefined || v === '' ? 'null' : v}`);
  }
  return parts.join(' · ');
}

/* ── A6. 幂等键输入组（与借还页一致的“显式幂等键 + 新键”）──────────── */
export function idempotencyField(keyText, { testid = 'idem-key' } = {}) {
  const keyInput = el('input', { class: 'input', type: 'text', value: keyText, 'data-testid': testid, 'aria-label': 'Idempotency-Key（8..128 位）' });
  const wrap = el('div', { class: 'field' },
    el('span', { class: 'field-label', text: 'Idempotency-Key ' }, el('span', { class: 'field-key', text: '（8..128 位）' })),
    el('div', { class: 'btn-row', style: 'flex-wrap:nowrap' },
      keyInput,
      el('button', { class: 'btn btn--sm', type: 'button', 'data-testid': `${testid}-new`, text: '新键' }),
    ),
    el('p', { class: 'field-hint', text: '写接口必须携带显式幂等键；同一幂等键重复同体请求将被服务端按重放处理（Idempotent-Replayed），同键异体请求被 409 拒绝。' }),
  );
  const renew = () => {
    const next = makeIdempotencyKey('mgmt');
    keyInput.value = next;
    return next;
  };
  wrap.querySelector(`[data-testid="${testid}-new"]`).addEventListener('click', renew);
  return { wrap, keyInput, renew };
}

/* ── A7. 通用业务时间校验（必填 + ISO +08:00 格式）──────────────────────
 * 说明：不晚于数据集截止时刻（cutoffAt）由服务端裁决（422
 * BUSINESS_TIME_OUT_OF_RANGE），与已批准的借还页“越界时间（测 422）”对照路径
 * 一致——客户端不预拦截止时刻，保证服务端契约行为可观察。 */
export function validateBusinessTime(value, { label = '业务时间' } = {}) {
  if (!value) return `${label}必填（契约禁止以机器时间补值）`;
  if (!isValidIsoTimestamp(value)) return `${label}应为带时区的 ISO 时间，例如 2026-11-30T12:30:00+08:00`;
  return '';
}

/* ═══════════════════════════════════════════════════════════════════════════
 * A8. 样稿模式适配器（仅 transport.mode !== 'real' 时启用）
 * ---------------------------------------------------------------------------
 * 背景：内置基线模拟库（workbench.mjs createBaselineEngine）未登记 /books、
 * POST /copies、POST /copies/{id}/transitions、POST /readers、PUT restriction，
 * 且 /copies 不支持 bookId 过滤、/readers 不支持 readerType/restricted 过滤。
 * 适配器以“覆盖层”实现同契约行为：
 *   - 首次使用时经基础 transport 播种 /copies、/readers 样本（8 条合成样例）；
 *     书目为确定性合成样表（12 条，含一条超长中文书名，供宽表格走查）。
 *   - 写操作仅存内存（样稿回执），幂等三行为与引擎一致：同键同体重放
 *     （Idempotent-Replayed）、同键异体 409 IDEMPOTENCY_KEY_CONFLICT、
 *     处理中 409 IDEMPOTENCY_IN_PROGRESS（本适配器为同步实现，无处理中窗口）。
 *   - 业务时间校验与引擎同口径（ISO +08:00、不晚于数据集截止时刻）。
 *   - 故障注入（?fault=delay|empty|500|timeout 注入的 __ 参数）透传基础
 *     transport，保证三态走查在全部端点可用。
 * 边界（已在 strip 中常驻声明）：不回写引擎的借阅台账与馆藏册快照；预览结束
 *   即丢弃；真实语义以同源 /api/v1 为准。
 * ═══════════════════════════════════════════════════════════════════════════ */

const SYNTHETIC_BOOKS = [
  { bookId: 'B000001', isbn: '9787008800001', title: '样稿书目：城市水文学导论', author: '样稿作者·水文组', categoryId: 'C06', publishYear: 2023 },
  { bookId: 'B000002', isbn: '9787008800002', title: '样稿书目：概率论与数理统计习题精解', author: '样稿作者·数学组', categoryId: 'C06', publishYear: 2022 },
  { bookId: 'B000003', isbn: '9787008800003', title: '样稿书目：当代小说叙事研究', author: '样稿作者·文学组', categoryId: 'C01', publishYear: 2024 },
  { bookId: 'B000004', isbn: '9787008800004', title: '样稿书目：图书馆空间再造案例分析', author: '样稿作者·图情组', categoryId: 'C11', publishYear: 2025 },
  { bookId: 'B000005', isbn: '9787008800005', title: '样稿书目：数据结构（样稿教学版）', author: '样稿作者·计算机组', categoryId: 'C02', publishYear: 2024 },
  { bookId: 'B000006', isbn: '9787008800006', title: '样稿书目：区域经济与产业政策', author: '样稿作者·经管组', categoryId: 'C03', publishYear: 2021 },
  { bookId: 'B000007', isbn: '9787008800007', title: '样稿书目：中国古代史专题（样稿修订版）', author: '样稿作者·历史组', categoryId: 'C04', publishYear: 2020 },
  { bookId: 'B000008', isbn: '9787008800008', title: '样稿书目：艺术设计与视觉传达', author: '样稿作者·设计组', categoryId: 'C08', publishYear: 2026 },
  { bookId: 'B000009', isbn: '9787008800009', title: '样稿书目：面向公众文化服务的地方文献资源建设、古籍保护修复与阅读推广长周期协同实践研究（超长书名示例）', author: '样稿作者·公共文化组', categoryId: 'C11', publishYear: 2026 },
  { bookId: 'B000010', isbn: '9787008800010', title: '样稿书目：英语学术写作基础', author: '样稿作者·语言组', categoryId: 'C09', publishYear: 2023 },
  { bookId: 'B000011', isbn: '9787008800011', title: '样稿书目：医学检验技术手册', author: '样稿作者·医学组', categoryId: 'C10', publishYear: 2022 },
  { bookId: 'B000012', isbn: '9787008800012', title: '样稿书目：教育学原理与考试辅导', author: '样稿作者·教育组', categoryId: 'C12', publishYear: 2025 },
];

export function createManagementPreviewAdapter(base) {
  const store = {
    books: SYNTHETIC_BOOKS.map((b) => ({ ...b })),
    copies: null, readers: null,
    idem: new Map(),
    seedCopiesPromise: null, seedReadersPromise: null,
    bookSeq: 0, copySeq: 0, readerSeq: 0, eventSeq: 0,
  };
  let adapterSeq = 0;

  function ok(data, status = 200, headers = {}) {
    return {
      status, data, headers, replayed: headers['Idempotent-Replayed'] === 'true',
      url: '', requestId: `mock-adapter-${String(++adapterSeq).padStart(4, '0')}`, elapsedMs: 0,
    };
  }
  function throwErr(status, code, message, details = null) {
    const e = new Error(message);
    e.name = 'SlApiError'; e.status = status; e.code = code; e.requestId = `mock-adapter-${String(++adapterSeq).padStart(4, '0')}`;
    e.details = details; e.kind = 'http';
    throw e;
  }

  async function ensureCopies() {
    if (!store.copies) {
      store.seedCopiesPromise = store.seedCopiesPromise || base.request('/copies', { query: { page: 1, pageSize: 200 } })
        .then((r) => { store.copies = r.data.items.map((c) => ({ ...c })); })
        .catch((err) => { store.seedCopiesPromise = null; throw err; });
      await store.seedCopiesPromise;
    }
    return store.copies;
  }
  async function ensureReaders() {
    if (!store.readers) {
      store.seedReadersPromise = store.seedReadersPromise || base.request('/readers', { query: { page: 1, pageSize: 200 } })
        .then((r) => { store.readers = r.data.items.map((r0) => ({ ...r0 })); })
        .catch((err) => { store.seedReadersPromise = null; throw err; });
      await store.seedReadersPromise;
    }
    return store.readers;
  }

  function runIdempotent(key, canonicalBody, execute) {
    if (!key || key.length < 8 || key.length > 128) {
      throwErr(422, 'VALIDATION_ERROR', 'Idempotency-Key 缺失或长度不在 8..128 位', { field: 'Idempotency-Key' });
    }
    const canonical = JSON.stringify(canonicalBody);
    const record = store.idem.get(key);
    if (record) {
      if (record.canonical !== canonical) {
        throwErr(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同请求体', { idempotencyKey: key });
      }
      return { ...record.result, headers: { ...record.result.headers, 'Idempotent-Replayed': 'true' }, replayed: true };
    }
    const result = execute(); // 业务被拒时不写入幂等记录（与引擎/后端一致：重试可重新执行）
    store.idem.set(key, { canonical, result: { status: result.status, data: JSON.parse(JSON.stringify(result.data)) } });
    return result;
  }

  function checkBusinessAt(body) {
    if (!body || !body.businessAt) throwErr(422, 'VALIDATION_ERROR', '缺少必填字段 businessAt', { field: 'businessAt' });
    if (!isValidIsoTimestamp(body.businessAt)) throwErr(422, 'VALIDATION_ERROR', 'businessAt 应为带时区的 ISO 时间（如 2026-11-30T12:30:00+08:00）', { field: 'businessAt' });
    if (body.businessAt > CUTOFF_AT) {
      throwErr(422, 'BUSINESS_TIME_OUT_OF_RANGE', '业务时间晚于数据集截止时刻 2026-11-30T23:59:59+08:00', { businessAt: body.businessAt, cutoffAt: CUTOFF_AT });
    }
  }

  function paginate(items, query, fallbackSize = 50) {
    const size = Math.min(200, Math.max(1, Number(query.pageSize) || fallbackSize));
    const page = Math.max(1, Number(query.page) || 1);
    const slice = items.slice((page - 1) * size, page * size);
    return { total: items.length, page, pageSize: size, items: slice.map((x) => JSON.parse(JSON.stringify(x))) };
  }

  /* --- /books --- */
  function listBooks(query) {
    let items = store.books;
    if (query.q) {
      const needle = String(query.q).toLowerCase();
      items = items.filter((b) => `${b.title}${b.isbn}${b.author}`.toLowerCase().includes(needle));
    }
    if (query.categoryId) items = items.filter((b) => b.categoryId === query.categoryId);
    return ok(paginate(items, query, 10));
  }
  function getBook(bookId) {
    const book = store.books.find((b) => b.bookId === bookId);
    if (!book) throwErr(404, 'NOT_FOUND', `书目 ${bookId} 不存在`, { bookId });
    return ok(JSON.parse(JSON.stringify(book)));
  }
  function createBook(body, key) {
    for (const field of ['isbn', 'title', 'author', 'categoryId', 'publishYear']) {
      if (body[field] === undefined || body[field] === null || body[field] === '') {
        throwErr(422, 'VALIDATION_ERROR', `缺少必填字段 ${field}`, { field });
      }
    }
    if (typeof body.isbn !== 'string' || body.isbn.length < 10 || body.isbn.length > 13) {
      throwErr(422, 'VALIDATION_ERROR', 'ISBN 应为 10..13 位字符', { field: 'isbn' });
    }
    if (Number(body.publishYear) < 1900 || Number(body.publishYear) > 2026) {
      throwErr(422, 'VALIDATION_ERROR', '出版年份应在 1900..2026 之间', { field: 'publishYear' });
    }
    return runIdempotent(key, body, () => {
      if (store.books.some((b) => b.isbn === body.isbn)) {
        throwErr(409, 'BOOK_ISBN_DUPLICATE', 'ISBN 已存在，编目被唯一约束拒绝', { isbn: body.isbn });
      }
      store.bookSeq += 1;
      const book = {
        bookId: `B${String(100000 + store.bookSeq).slice(1)}`,
        isbn: body.isbn, title: body.title, author: body.author,
        categoryId: body.categoryId, publishYear: Number(body.publishYear),
      };
      store.books.push(book);
      return ok(JSON.parse(JSON.stringify(book)), 201);
    });
  }

  /* --- /copies --- */
  async function listCopies(query) {
    const items = await ensureCopies();
    let rows = items;
    if (query.bookId) rows = rows.filter((c) => c.bookId === query.bookId);
    if (query.zoneId) rows = rows.filter((c) => c.zoneId === query.zoneId);
    if (query.status) rows = rows.filter((c) => c.status === query.status);
    return ok(paginate(rows, query, 50));
  }
  async function getCopy(copyId) {
    const items = await ensureCopies();
    const copy = items.find((c) => c.copyId === copyId);
    if (!copy) throwErr(404, 'NOT_FOUND', `馆藏册 ${copyId} 不存在`, { copyId });
    return ok(JSON.parse(JSON.stringify(copy)));
  }
  async function registerCopy(body, key) {
    checkBusinessAt(body);
    if (!body.bookId) throwErr(422, 'VALIDATION_ERROR', '缺少必填字段 bookId', { field: 'bookId' });
    if (!body.barcode || String(body.barcode).length < 6 || String(body.barcode).length > 32) {
      throwErr(422, 'VALIDATION_ERROR', '条码应为 6..32 位字符', { field: 'barcode' });
    }
    await ensureCopies();
    return runIdempotent(key, body, () => {
      if (!store.books.some((b) => b.bookId === body.bookId)) {
        throwErr(404, 'NOT_FOUND', `书目 ${body.bookId} 不存在`, { bookId: body.bookId });
      }
      if (store.copies.some((c) => c.barcode === body.barcode)) {
        throwErr(409, 'COPY_BARCODE_DUPLICATE', '馆藏册条码已存在，请使用全局唯一条码', { barcode: body.barcode });
      }
      store.copySeq += 1;
      const copy = {
        copyId: `K${String(900000 + store.copySeq)}`,
        bookId: body.bookId, barcode: body.barcode, zoneId: body.zoneId,
        status: 'available', statusUpdatedAt: body.businessAt,
      };
      store.copies.push(copy);
      return ok(JSON.parse(JSON.stringify(copy)), 201);
    });
  }
  async function transitionCopy(copyId, body, key) {
    checkBusinessAt(body);
    if (!['damage', 'lost', 'repair', 'withdraw'].includes(body.action)) {
      throwErr(422, 'VALIDATION_ERROR', 'action 取值应为 damage|lost|repair|withdraw', { field: 'action' });
    }
    if (body.reason && String(body.reason).length > 200) {
      throwErr(422, 'VALIDATION_ERROR', '备注原因最长 200 字符', { field: 'reason' });
    }
    const items = await ensureCopies();
    return runIdempotent(key, { copyId, ...body }, () => {
      const copy = items.find((c) => c.copyId === copyId);
      if (!copy) throwErr(404, 'NOT_FOUND', `馆藏册 ${copyId} 不存在`, { copyId });
      const from = copy.status;
      let to = null;
      let cascaded = null;
      if (body.action === 'damage') {
        if (from !== 'available') throwErr(409, 'ILLEGAL_TRANSITION', `损坏仅限在馆册（当前状态 ${COPY_STATUS_TEXT[from] || from}）；在借册须先归还（BR-3 草案规则）`, { copyId, fromStatus: from });
        to = 'damaged';
      } else if (body.action === 'lost') {
        if (from !== 'available' && from !== 'on_loan') {
          throwErr(409, 'ILLEGAL_TRANSITION', `当前状态 ${COPY_STATUS_TEXT[from] || from} 不允许登记遗失`, { copyId, fromStatus: from });
        }
        to = 'lost';
      } else if (body.action === 'repair') {
        if (from !== 'damaged') throwErr(409, 'ILLEGAL_TRANSITION', '维修恢复仅限损坏册（BR-4 草案规则）', { copyId, fromStatus: from });
        to = 'available';
      } else if (body.action === 'withdraw') {
        if (from === 'withdrawn') throwErr(409, 'ILLEGAL_TRANSITION', '该册已注销', { copyId, fromStatus: from });
        if (from === 'on_loan') throwErr(409, 'ILLEGAL_TRANSITION', '在借册不可注销，须先归还（BR-5 草案规则）', { copyId, fromStatus: from });
        to = 'withdrawn';
      }
      copy.status = to;
      copy.statusUpdatedAt = body.businessAt;
      const entry = {
        eventId: `EADP${String(++store.eventSeq).padStart(5, '0')}`,
        copyId, fromStatus: from, toStatus: to, businessAt: body.businessAt,
        cascadedLoanId: null, cascadedLoanStatus: null,
      };
      return ok({ copy: JSON.parse(JSON.stringify(copy)), historyEntry: entry }, 200);
    });
  }

  /* --- /readers --- */
  async function listReaders(query) {
    const items = await ensureReaders();
    let rows = items;
    if (query.readerType) rows = rows.filter((r) => r.readerType === query.readerType);
    if (query.restricted === 'true' || query.restricted === true) rows = rows.filter((r) => r.restricted);
    if (query.restricted === 'false' || query.restricted === false) rows = rows.filter((r) => !r.restricted);
    return ok(paginate(rows, query, 50));
  }
  async function createReader(body, key) {
    checkBusinessAt(body);
    if (!body.cardNo || String(body.cardNo).length < 6 || String(body.cardNo).length > 32) {
      throwErr(422, 'VALIDATION_ERROR', '读者证号应为 6..32 位字符', { field: 'cardNo' });
    }
    if (!body.displayName) throwErr(422, 'VALIDATION_ERROR', '缺少必填字段 displayName', { field: 'displayName' });
    if (!['student', 'staff', 'public'].includes(body.readerType)) {
      throwErr(422, 'VALIDATION_ERROR', 'readerType 取值应为 student|staff|public', { field: 'readerType' });
    }
    if (Number(body.loanLimit) < 0 || Number(body.loanLimit) > 50) {
      throwErr(422, 'VALIDATION_ERROR', '可借上限应在 0..50 之间', { field: 'loanLimit' });
    }
    const items = await ensureReaders();
    return runIdempotent(key, body, () => {
      if (items.some((r) => r.cardNo === body.cardNo)) {
        throwErr(409, 'READER_CARD_DUPLICATE', '读者证号已存在，请使用唯一证号', { cardNo: body.cardNo });
      }
      store.readerSeq += 1;
      const reader = {
        readerId: `R${String(900000 + store.readerSeq)}`,
        cardNo: body.cardNo, displayName: body.displayName,
        readerType: body.readerType, loanLimit: Number(body.loanLimit),
        restricted: false, restrictedReason: null,
      };
      items.push(reader);
      return ok(JSON.parse(JSON.stringify(reader)), 201);
    });
  }
  async function setRestriction(readerId, body, key) {
    checkBusinessAt(body);
    if (typeof body.restricted !== 'boolean') {
      throwErr(422, 'VALIDATION_ERROR', 'restricted 应为布尔值', { field: 'restricted' });
    }
    const items = await ensureReaders();
    return runIdempotent(key, { readerId, ...body }, () => {
      const reader = items.find((r) => r.readerId === readerId);
      if (!reader) throwErr(404, 'NOT_FOUND', `读者 ${readerId} 不存在`, { readerId });
      reader.restricted = body.restricted;
      reader.restrictedReason = body.restricted ? (body.reason || '馆员设置') : null;
      return ok(JSON.parse(JSON.stringify(reader)), 200);
    });
  }

  async function request(path, opts = {}) {
    // 预览故障注入（pilot.html ?fault=delay|empty|500|timeout 在引擎层统一短路）：
    // 带故障参数时全部请求透传基础 transport，保证三态走查覆盖含 /books 在内的所有端点。
    const urlFault = new URLSearchParams(window.location.search).get('fault');
    if (urlFault) return base.request(path, opts);
    const clean = String(path).replace(/^\/api\/v1/, '').split('?')[0];
    const query = opts.query || {};
    const hasFault = Object.keys(query).some((k) => k.startsWith('__'));
    if (hasFault) return base.request(path, opts); // 查询级注入同样透传（引擎在路由前短路）
    const m = (opts.method || 'GET').toUpperCase();
    if (m === 'GET' && clean === '/books') return listBooks(query);
    if (m === 'GET' && clean === '/copies') return listCopies(query);
    if (m === 'GET' && clean === '/readers') return listReaders(query);
    if (m === 'POST' && clean === '/books') return createBook(opts.body || {}, opts.idempotencyKey);
    if (m === 'POST' && clean === '/copies') return registerCopy(opts.body || {}, opts.idempotencyKey);
    if (m === 'POST' && clean === '/readers') return createReader(opts.body || {}, opts.idempotencyKey);
    let match = clean.match(/^\/books\/([^/]+)$/);
    if (m === 'GET' && match) return getBook(decodeURIComponent(match[1]));
    match = clean.match(/^\/copies\/([^/]+)$/);
    if (m === 'GET' && match) return getCopy(decodeURIComponent(match[1]));
    match = clean.match(/^\/copies\/([^/]+)\/transitions$/);
    if (m === 'POST' && match) return transitionCopy(decodeURIComponent(match[1]), opts.body || {}, opts.idempotencyKey);
    match = clean.match(/^\/readers\/([^/]+)\/restriction$/);
    if (m === 'PUT' && match) return setRestriction(decodeURIComponent(match[1]), opts.body || {}, opts.idempotencyKey);
    return base.request(path, opts);
  }

  return { request, label: '样稿管理适配器' };
}

/** 为样稿模式传输叠加管理适配器；真实模式原样返回。 */
export function withManagementAdapter(transport) {
  if (!transport || transport.mode === 'real') return transport;
  const adapter = createManagementPreviewAdapter(transport);
  const wrapped = { mode: transport.mode, base: transport.base };
  wrapped.request = (path, opts) => adapter.request(path, opts);
  return wrapped;
}

/* ═══════════════════════════════════════════════════════════════════════════
 * A9. pilot.html 运行时接线（本节点预览路径；不动 pilot.html 源文件）
 * ---------------------------------------------------------------------------
 * mountPilotManagementPages(page)：在已打开的 pilot.html 页面内：
 *   1. 探测同源 /api/v1（URL 参数 api=auto|real|mock 同 pilot），构造 transport
 *      （样稿模式叠加 A8 管理适配器），加载 /meta/dataset + /meta/dimensions
 *      （冷启动按预算重试最多 3 次，与 pilot 页头逻辑一致）；
 *   2. 启用已登记导航中的四个管理页占位按钮（图书书目/馆藏册/读者档案/库存分析），
 *      补 data-page 与 click 接线，aria-current 随切换更新；
 *   3. 挂载指定页到 .sl-main；管理页之间切换经此接线器（URL 用 replaceState，
 *      不与 pilot 自身 popstate 冲突）；preset 支持跨页预置筛选（如书目→馆藏册）。
 * 集成说明：integrate-app 可改为在 pilot.html 静态注册四个工厂并直接调用
 *   registerManagementSwitcher（工厂契约不变）。
 * ═══════════════════════════════════════════════════════════════════════════ */

import { createCopiesPage } from './copies.mjs';
import { createReadersPage } from './readers.mjs';
import { createInventoryPage } from './inventory.mjs';

/** 四管理页元数据与动态工厂装载器（catalog 同步可用；其余三页按需动态导入，
 *  避免静态循环依赖；integrate-app 接线时也可改为静态 import 后直接注册工厂）。 */
export const MANAGEMENT_PAGES = {
  catalog: { key: 'catalog', label: '图书书目' },
  copies: { key: 'copies', label: '馆藏册' },
  readers: { key: 'readers', label: '读者档案' },
  inventory: { key: 'inventory', label: '库存分析' },
};

const FACTORY_LOADERS = {
  catalog: () => Promise.resolve(createCatalogPage),
  copies: () => import('./copies.mjs').then((m) => m.createCopiesPage),
  readers: () => import('./readers.mjs').then((m) => m.createReadersPage),
  inventory: () => import('./inventory.mjs').then((m) => m.createInventoryPage),
};

export async function mountPilotManagementPages(initialPage = 'catalog', { host = document } = {}) {
  const mainEl = host.querySelector('.sl-main') || host.getElementById('main-content');
  if (!mainEl) throw new Error('未找到 pilot.html 外壳（.sl-main）——请先打开 pilot.html 再调用本函数');

  // 解析四个页面的工厂（其余三页动态导入；闭包绑定在本函数作用域内，避免
  // 模块级常量引用函数作用域变量导致的 ReferenceError——详见本轮核验记录）。
  const factories = {};
  for (const [key, loader] of Object.entries(FACTORY_LOADERS)) {
    factories[key] = await loader();
  }
  if (!mainEl) throw new Error('未找到 pilot.html 外壳（.sl-main）——请先打开 pilot.html 再调用本函数');

  const params = new URLSearchParams(window.location.search);
  const apiParam = (params.get('api') || 'auto').toLowerCase();
  let mode = apiParam;
  if (mode === 'auto') mode = (await probeRealApi('/api/v1')) ? 'real' : 'mock';
  const faultParam = (params.get('fault') || '').toLowerCase();
  const FAULT_QUERY = {
    delay: { __delay: '1400' },
    empty: { __empty: '1' },
    500: { __status: '500' },
    timeout: { __timeout: '1' },
  }[faultParam] || null;

  const engine = mode === 'mock' ? createBaselineEngine() : null;
  const baseTransport = createTransport({
    mode,
    engine: mode === 'mock' ? (FAULT_QUERY
      ? { handle: (ctx) => engine.handle({ ...ctx, query: { ...(ctx.query || {}), ...FAULT_QUERY } }) }
      : engine)
    : null,
    base: '/api/v1',
  });
  const transport = withManagementAdapter(baseTransport);

  let meta = null;
  let dims = null;
  let metaError = '';
  let health = null;
  for (let attempt = 1; attempt <= 3 && !meta; attempt += 1) {
    try {
      const [ds, dim, h] = await Promise.all([
        transport.request('/meta/dataset'),
        transport.request('/meta/dimensions'),
        transport.request('/health'),
      ]);
      meta = ds.data; dims = dim.data; health = h.data;
    } catch (err) {
      meta = null;
      metaError = explainErrorCode(toApiError(err));
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  if (metaError) {
    const strip = document.createElement('div');
    strip.className = 'warn-strip';
    strip.setAttribute('role', 'alert');
    strip.setAttribute('data-testid', 'meta-error');
    strip.textContent = `基础清单加载失败：${metaError}`;
    mainEl.prepend(strip);
  }

  const dialogs = createDialogManager(host.getElementById('dialog-root') || document.getElementById('dialog-root'));
  const presetStore = {};
  let currentPage = MANAGEMENT_PAGES[initialPage] ? initialPage : 'catalog';
  let pageInstance = null;
  let destroyed = false;

  function setNavCurrent(pageKey) {
    host.querySelectorAll('.sl-nav-btn[data-page]').forEach((btn) => {
      if (btn.dataset.page === pageKey) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  async function switchPage(pageKey, { preset = null, skipUrl = false } = {}) {
    if (destroyed || !MANAGEMENT_PAGES[pageKey]) return;
    currentPage = pageKey;
    if (preset) presetStore[pageKey] = preset;
    if (!skipUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set('page', pageKey);
      window.history.replaceState({ managementPage: pageKey }, '', url.toString());
    }
    setNavCurrent(pageKey);
    if (pageInstance && pageInstance.destroy) pageInstance.destroy();
    mainEl.textContent = '';
    if (meta) document.title = `Smart Library OS V2 · ${meta.dataLabel || '模拟数据'} · ${MANAGEMENT_PAGES[pageKey].label}`;
    pageInstance = factories[pageKey]({
      root: mainEl, transport, meta, dims, dialogs, preset: presetStore[pageKey] || null,
    });
    await pageInstance.mount();
    const heading = document.getElementById('page-heading');
    if (heading) heading.focus({ preventScroll: true });
  }

  registerManagementSwitcher((pageKey, preset) => switchPage(pageKey, { preset }));

  // 启用导航占位（移除 disabled、补 data-page、接 click）
  const nav = host.querySelector('[data-testid="main-nav"]');
  if (nav) {
    const labelMap = { catalog: '图书书目', copies: '馆藏册', readers: '读者档案', inventory: '库存分析' };
    const buttons = [...nav.querySelectorAll('.sl-nav-btn[disabled]')];
    for (const btn of buttons) {
      const label = (btn.textContent || '').trim();
      const entry = Object.entries(labelMap).find(([, text]) => label.startsWith(text));
      if (!entry) continue;
      btn.disabled = false;
      btn.removeAttribute('title');
      btn.dataset.page = entry[0];
      btn.setAttribute('data-testid', `nav-${entry[0]}`);
      btn.textContent = labelMap[entry[0]];
      btn.addEventListener('click', () => { if (currentPage !== entry[0]) switchPage(entry[0]); });
    }
  }

  return {
    get mode() { return mode; },
    get currentPage() { return currentPage; },
    get transport() { return transport; },
    switchPage,
    destroy() { destroyed = true; if (pageInstance && pageInstance.destroy) pageInstance.destroy(); },
    mount: async () => { await switchPage(currentPage, { skipUrl: true }); },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * B. 书目页 createCatalogPage
 * ═══════════════════════════════════════════════════════════════════════════ */

export function createCatalogPage({ root, transport, meta, dims, dialogs, preset }) {
  const isMock = transport.mode !== 'real';
  const state = {
    filters: { q: '', categoryId: '' },
    page: 1,
    pageSize: 10,
    books: [],
    total: 0,
    busy: { create: false },
  };
  const zoneName = (id) => (dims && dims.zones ? (dims.zones.find((z) => z.zoneId === id) || {}).name || id : id);
  const catName = (id) => (dims && dims.categories ? (dims.categories.find((c) => c.categoryId === id) || {}).name || id : id);

  /* ── 骨架 ── */
  root.textContent = '';
  const reloadBtn = el('button', { class: 'btn btn--primary', type: 'button', 'data-testid': 'reload-catalog', text: '刷新书目' });
  const shell = createPageHead(root, {
    pageKey: 'catalog',
    title: '图书书目与入藏编目',
    purpose: '先检索书目确认已有编目，再新增编目或跳转馆藏册为其登记实体册件；书目与馆藏册分表管理。',
    meta, isMock,
    adapterNote: isMock ? '样稿模式适配说明：内置基线模拟库未登记 /books 端点，本页书目数据由 v2/ui/management/catalog.mjs 内置合成样表提供（12 条确定性样例，含超长中文书名）；POST /books 行为同契约（409 BOOK_ISBN_DUPLICATE / 幂等重放），真实语义以同源 /api/v1 为准。' : '',
    extraCtas: [reloadBtn],
  });
  const { notice } = shell;

  const columns = el('div', { class: 'two-col' });
  root.append(columns);

  /* ── 左栏 · 新增书目编目（既有操作）── */
  const createPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'book-create-heading' });
  createPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'book-create-heading', text: '新增书目编目' }),
      el('span', { class: 'panel-sub', text: 'POST /books · Idempotency-Key 头 · ISBN 唯一（重复 409）' }),
    ),
  );
  const createForm = el('form', { class: 'stack-form', novalidate: true, 'data-testid': 'book-create-form' });
  const isbnInput = el('input', { class: 'input', type: 'text', name: 'isbn', value: '9787008800099', 'data-testid': 'book-isbn', maxlength: '13' });
  const titleInput = el('input', { class: 'input', type: 'text', name: 'title', value: 'V2 管理页推广验证书目', 'data-testid': 'book-title' });
  const authorInput = el('input', { class: 'input', type: 'text', name: 'author', value: 'ui-management 节点', 'data-testid': 'book-author' });
  const catSelect = el('select', { class: 'select', name: 'categoryId', 'data-testid': 'book-category' });
  const yearInput = el('input', { class: 'input', type: 'number', name: 'publishYear', value: '2026', min: '1900', max: '2026', 'data-testid': 'book-year' });
  const idem = idempotencyField(makeIdempotencyKey('book'), { testid: 'book-idem' });
  const isbnErr = el('p', { class: 'inline-err', 'data-err': 'isbn', text: '' });
  const submitBtn = el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'book-submit', text: '提交编目' });
  const dupBtn = el('button', { class: 'chip-btn', type: 'button', 'data-testid': 'fill-dup-isbn', text: '填入已有 ISBN（测 409）' });
  createForm.append(
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: 'ISBN ' }, el('span', { class: 'field-key', text: '（10..13 位字符，唯一）' })),
      isbnInput, el('div', { class: 'btn-row' }, dupBtn), isbnErr,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '书名' }),
      titleInput,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '作者（模拟标识）' }),
      authorInput,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '一级分类' }),
      catSelect,
    ),
    el('label', { class: 'field' },
      el('span', { class: 'field-label', text: '出版年份 ' }, el('span', { class: 'field-key', text: '（1900..2026）' })),
      yearInput,
    ),
    idem.wrap,
    el('div', { class: 'btn-row' }, submitBtn),
  );
  createPanel.append(createForm);

  /* ── 右栏 · 书目列表 ── */
  const listPanel = el('section', { class: 'sl-panel', 'aria-labelledby': 'book-list-heading' });
  listPanel.append(
    el('div', { class: 'panel-head' },
      el('h2', { id: 'book-list-heading', text: '书目列表' }),
      el('span', { class: 'panel-sub', text: 'GET /books?q&categoryId&page&pageSize · 排序固定为书目 ID 升序（服务端）' }),
    ),
  );
  const filterCard = el('form', { class: 'filter-grid', novalidate: true, 'data-testid': 'catalog-filter-form', style: 'margin-bottom:10px' });
  const qInput = el('input', { class: 'input', type: 'search', name: 'q', placeholder: '按书名 / 作者 / ISBN 检索', 'data-testid': 'catalog-q' });
  const catFilterSelect = el('select', { class: 'select', name: 'categoryId', 'data-testid': 'catalog-category' },
    optionEl('全部分类'));
  for (const c of (dims && dims.categories) || []) {
    catFilterSelect.append(el('option', { value: c.categoryId, text: `${c.categoryId} · ${c.name}` }));
    catSelect.append(el('option', { value: c.categoryId, text: `${c.categoryId} · ${c.name}` }));
  }
  filterCard.append(
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '检索词 ' }, el('span', { class: 'field-key', text: '（q，匹配书名/作者/ISBN）' })), qInput),
    el('label', { class: 'field' }, el('span', { class: 'field-label', text: '一级分类' }), catFilterSelect),
    el('div', { class: 'filter-submit-cell' },
      el('button', { class: 'btn btn--primary', type: 'submit', 'data-testid': 'catalog-apply', text: '应用筛选 (Enter)' }),
      el('button', { class: 'btn', type: 'button', 'data-role': 'clear-filters', 'data-testid': 'catalog-clear', text: '清除筛选' }),
    ),
  );
  const filterStatus = el('div', { class: 'filter-status', 'aria-live': 'polite', 'data-testid': 'catalog-filter-status' });
  const listMeta = el('div', { class: 'table-meta-line', 'data-testid': 'catalog-meta' });
  const listState = el('div', { 'data-testid': 'catalog-list-state' });
  listPanel.append(filterCard, filterStatus, listMeta, listState);

  columns.append(listPanel, createPanel);
  root.append(el('p', { class: 'small muted', 'data-testid': 'catalog-foot-note' },
    el('span', { text: '子类下钻为待决处置能力（A-14，I-R2-5 解除条件未满足）：本页仅一级分类筛选，不提供子类维度；无读者自助、预约、续借、罚金、支付、跨馆或登录入口（排除范围不变）。' }),
  ));

  /* ── 数据加载 ── */
  const seqs = { list: 0 };
  const blockErr = { list: null };
  const fresh = (key, s) => seqs[key] === s;

  async function loadList(nextPage = state.page) {
    state.page = nextPage;
    const seq = ++seqs.list;
    listMeta.textContent = '';
    renderDataStates(listState, { name: '书目列表', status: 'loading', skeleton: 'table', testid: 'catalog-loading' });
    const query = { page: state.page, pageSize: state.pageSize };
    if (state.filters.q) query.q = state.filters.q;
    if (state.filters.categoryId) query.categoryId = state.filters.categoryId;
    try {
      const res = await transport.request('/books', { query });
      if (!fresh('list', seq)) return;
      state.books = res.data.items || [];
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
        name: '书目列表', status: 'error', error: blockErr.list, onRetry: () => loadList(state.page), testid: 'catalog-error',
      });
      return;
    }
    if (Number(resp.total) === 0) {
      renderDataStates(listState, {
        name: '书目列表', status: 'empty',
        emptyExtra: '（GET /books 返回空集 / total = 0）', testid: 'catalog-empty',
      });
      return;
    }
    renderDataStates(listState, {
      name: '书目列表', status: 'ready', testid: 'catalog-table',
      content: () => {
        const rows = state.books.map((book) => ({
          cells: [
            el('span', { class: 'mono', text: book.bookId }),
            el('span', { class: 'mono', text: book.isbn }),
            el('div',{class:'showcase-book'},el('span',{class:'book-glyph cat-'+book.categoryId, 'aria-hidden':'true',text:'▥'}),el('span',{class:'book-title',title:book.title,text:book.title})),
            el('span', { title: book.author, text: book.author }),
            el('span', { text: `${book.categoryId} · ${catName(book.categoryId)}` }),
            el('span', { class: 'num', text: String(book.publishYear) }),
            el('div', { class: 'btn-row', style: 'flex-wrap:nowrap' },
              el('button', {
                class: 'btn btn--sm btn--ghost', type: 'button', 'data-testid': `book-detail-${book.bookId}`,
                text: '详情', 'aria-label': `查看书目 ${book.bookId} 详情（${book.title}）`,
                onclick: (event) => openBookDialog(book.bookId, event.currentTarget),
              }),
              el('button', {
                class: 'btn btn--sm', type: 'button', 'data-testid': `book-open-copies-${book.bookId}`,
                text: '查看馆藏册', 'aria-label': `前往馆藏册页并按书目 ${book.bookId} 筛选`,
                onclick: () => goManagementPage('copies', { copies: { bookId: book.bookId } }),
              }),
            ),
          ],
        }));
        const table = buildTable({
          columns: [
            { label: '书目 ID', mono: true }, { label: 'ISBN', mono: true }, { label: '书名' },
            { label: '作者' }, { label: '一级分类' }, { label: '年份', numeric: true }, { label: '操作' },
          ],
          rows, caption: '书目列表（GET /books，书目 ID 升序）',
        });
        const frag = el('div', {});
        frag.append(table, pagerNodes(resp, { fallbackPageSize: state.pageSize, load: (p) => loadList(p), testid: 'catalog-pager' }));
        return frag;
      },
    });
    listMeta.append(el('span', { text: `服务端回显：q=${state.filters.q || 'null'} · categoryId=${state.filters.categoryId || 'null'} · page=${resp.page} · pageSize=${resp.pageSize}` }));
  }

  /* ── 筛选（统一语义）── */
  const filterCtl = createListFilterForm(filterCard, {
    statusEl: filterStatus,
    defaults: { q: '', categoryId: '' },
    fields: ['q', 'categoryId'],
    onApply: (values) => {
      state.filters = { ...values };
      return loadList(1);
    },
    describe: (v) => [`检索词：“${v.q || '不限'}”`, `分类：${v.categoryId ? `${v.categoryId} · ${catName(v.categoryId)}` : '全部'}`],
  });
  if (preset && preset.catalog) {
    filterCtl.writeValues(preset.catalog);
    state.filters = { ...preset.catalog };
  }

  /* ── 书目详情对话框（GET /books/{bookId}）── */
  function openBookDialog(bookId, source) {
    dialogs.open({
      kicker: '书目详情 · GET /books/{bookId}',
      title: `书目 ${bookId}`,
      source,
      build: (body, ctx) => {
        const metaStrip = el('div', { class: 'meta-strip', 'data-testid': 'book-detail-meta' });
        const stateBox = el('div', { 'data-testid': 'book-detail-state' });
        body.append(metaStrip, stateBox);
        renderDataStates(stateBox, { name: '书目详情', status: 'loading', skeleton: 'table', testid: 'book-detail-loading' });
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
                { cells: ['册件登记', el('button', { class: 'btn--link btn', type: 'button', text: '前往馆藏册页登记 →', onclick: () => { dialogs.close(); goManagementPage('copies', { copies: { bookId: book.bookId } }); } })] },
              ],
              caption: `书目 ${book.bookId} 详情`,
            }));
            ctx.setFoot([el('span', { text: '书目与馆藏册分表（I-R3-2）；实体册件的登记与状态处置在馆藏册页完成。' })]);
          })
          .catch((err) => {
            const e = toApiError(err);
            renderDataStates(stateBox, { name: '书目详情', status: 'error', error: e, onRetry: () => openBookDialog(bookId, source), testid: 'book-detail-error' });
            ctx.setFoot([el('span', { text: `${e.code || ''} · HTTP ${e.status ?? '—'} · requestId: ${e.requestId || '—'}` })]);
          });
        return { focus: null };
      },
    });
  }

  /* ── 新增编目提交（既有操作）── */
  async function submitCreate() {
    const isbn = isbnInput.value.trim();
    const title = titleInput.value.trim();
    const author = authorInput.value.trim();
    const categoryId = catSelect.value;
    const publishYear = yearInput.value.trim();
    const key = idem.keyInput.value.trim();
    const errs = [];
    if (isbn.length < 10 || isbn.length > 13) errs.push('ISBN 应为 10..13 位字符');
    if (!title) errs.push('书名必填');
    if (!categoryId) errs.push('请选择一级分类');
    const yearNum = Number(publishYear);
    if (!publishYear || Number.isNaN(yearNum) || yearNum < 1900 || yearNum > 2026) errs.push('出版年份应在 1900..2026 之间');
    if (!key || key.length < 8 || key.length > 128) errs.push('Idempotency-Key 需为 8..128 位');
    if (errs.length) {
      isbnErr.textContent = errs.join('；');
      isbnInput.classList.add('is-invalid');
      notice.show({ type: 'error', title: '编目未提交（表单校验未通过）', detail: errs.join('；'), testid: 'form-error' });
      return;
    }
    isbnErr.textContent = '';
    isbnInput.classList.remove('is-invalid');
    state.busy.create = true;
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
    const body = { isbn, title, author, categoryId, publishYear: yearNum };
    try {
      const res = await transport.request('/books', { method: 'POST', body, idempotencyKey: key });
      const created = res.data;
      notice.show({
        type: 'success',
        title: `编目成功：${created.bookId} · ${created.title}`,
        detail: '新书目已进入书目列表；可前往馆藏册页为其登记实体册件（书目与馆藏册分表）。',
        replayed: res.replayed,
        mock: isMock,
        meta: [`Idempotency-Key: ${key}`, `回执 HTTP ${res.status}`, `耗时 ${res.elapsedMs} ms`],
        testid: 'book-create-success',
      });
      idem.renew();
      isbnInput.value = nextSuggestedIsbn(created.isbn);
      isbnInput.classList.remove('is-invalid');
      await loadList(1);
      const cell = listState.querySelector(`[data-testid="book-detail-${created.bookId}"]`);
      if (cell) cell.focus();
    } catch (err) {
      const e = toApiError(err);
      isbnErr.textContent = e.code === 'BOOK_ISBN_DUPLICATE' ? 'ISBN 已存在（服务端 409），请更换后重试' : '';
      notice.show({
        type: 'error',
        title: e.status === 409 ? '编目被拒绝（HTTP 409 · 数据未变更）' : '编目请求失败',
        code: e.code,
        conflict: e.status === 409,
        errorText: explainErrorCode(e),
        mock: isMock,
        meta: [`HTTP ${e.status ?? '—'}`, `requestId: ${e.requestId || '—'}`, `Idempotency-Key: ${key}`],
        testid: 'book-create-error',
      });
      idem.renew();
    } finally {
      state.busy.create = false;
      submitBtn.disabled = false;
      submitBtn.setAttribute('aria-busy', 'false');
    }
    return undefined;
  }
  function nextSuggestedIsbn(prevIsbn) {
    const digits = prevIsbn.replace(/\D/g, '');
    const seq = Number(digits.slice(-4)) + 1;
    return `${digits.slice(0, digits.length - 4)}${String(Math.min(seq, 9999)).padStart(4, '0')}`;
  }
  createForm.addEventListener('submit', (event) => { event.preventDefault(); submitCreate(); });
  dupBtn.addEventListener('click', () => {
    if (state.books[0]) {
      isbnInput.value = state.books[0].isbn;
      isbnErr.textContent = '';
    } else {
      notice.show({ type: 'info', title: '当前列表为空，无可复用的已有 ISBN' });
    }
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
