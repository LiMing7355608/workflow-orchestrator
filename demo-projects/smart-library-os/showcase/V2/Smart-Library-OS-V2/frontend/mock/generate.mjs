/**
 * Smart Library OS — 试运行 OpenAPI 驱动 Mock 引擎
 *
 * 数据源约束（docs/trial/run-protocol.md §4.2、metrics.yaml）：
 * - 响应结构、枚举、示例与错误码来自 contracts/trial/openapi.yaml（DRAFT 0.1.0-trial）。
 * - 控制夹具业务记录来自 contracts/trial/metrics.yaml 的 controlDataset，不另写替代业务夹具。
 * - 所有库存与统计值均从当前内存明细（book/copy/reader/loan/history）实时计算，借还后立即一致。
 * - 不使用机器时钟推断业务状态：所有业务时间来自请求 businessAt 且不得晚于 cutoffAt。
 * - 支持延迟、空集、HTTP 500、超时故障注入（query / header / setFault 三种方式）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const OPENAPI_URL = new URL('../../contracts/trial/openapi.yaml', import.meta.url)
const METRICS_URL = new URL('../../contracts/trial/metrics.yaml', import.meta.url)
const DAY_MS = 86_400_000
const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete'])

export function loadTrialContracts() {
  const openapi = YAML.parse(readFileSync(fileURLToPath(OPENAPI_URL), 'utf8'))
  const metrics = YAML.parse(readFileSync(fileURLToPath(METRICS_URL), 'utf8'))
  return { openapi, metrics }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function pad(num, width) {
  return String(num).padStart(width, '0')
}

function nextId(prefix, ids, width = 4) {
  let max = 0
  for (const id of ids) {
    if (typeof id === 'string' && id.startsWith(prefix)) {
      const n = Number.parseInt(id.slice(prefix.length), 10)
      if (Number.isFinite(n) && n > max) max = n
    }
  }
  return `${prefix}${pad(max + 1, width)}`
}

function dayOf(ts) {
  return String(ts).slice(0, 10)
}

/** 以下日期运算只使用显式日期字符串与固定 epoch 毫秒差，不创建机器时钟 Date 实例。 */
function addDays(day, days) {
  const totalDays = Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS) + days
  const z = totalDays + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const yy = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const dd = doy - Math.floor((153 * mp + 2) / 5) + 1
  const mm = mp + (mp < 10 ? 3 : -9)
  return `${String(yy + (mm <= 2 ? 1 : 0)).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
}

function daysBetween(fromDay, toDay) {
  const from = Date.parse(`${fromDay}T00:00:00.000Z`)
  const to = Date.parse(`${toDay}T00:00:00.000Z`)
  return Math.max(0, Math.round((to - from) / DAY_MS))
}

function isoWeekday(day) {
  const epochDays = Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS)
  // 1970-01-01 为周四（ISO 4）
  return (((epochDays + 3) % 7) + 7) % 7 + 1
}

function ratioHalfUp4(numerator, denominator) {
  if (!denominator) return null
  const scaled = (BigInt(numerator) * 20000n + BigInt(denominator)) / (2n * BigInt(denominator))
  return Number(scaled) / 10000
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isValidDateText(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string') return false
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return false
  return !Number.isNaN(Date.parse(value))
}

function normalizeQuery(input) {
  if (!input) return {}
  if (input instanceof URLSearchParams) return Object.fromEntries(input.entries())
  if (typeof input === 'string') return Object.fromEntries(new URLSearchParams(input).entries())
  return { ...input }
}

function lowerHeaders(input) {
  const out = {}
  if (!input) return out
  const entries = typeof input.entries === 'function' ? [...input.entries()] : Object.entries(input)
  for (const [k, v] of entries) out[String(k).toLowerCase()] = Array.isArray(v) ? v[0] : String(v)
  return out
}

/** 从 OpenAPI schema 生成骨架对象（用于空态与示例派生），example 优先于类型默认值。 */
export function generateFromSchema(schema, openapi, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return null
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop()
    if (seen.has(name)) return {}
    const next = new Set(seen)
    next.add(name)
    return generateFromSchema(openapi.components?.schemas?.[name], openapi, next)
  }
  if (schema.example !== undefined) return clone(schema.example)
  if (Array.isArray(schema.enum) && schema.enum.length) return clone(schema.enum[0])
  if (schema.default !== undefined) return clone(schema.default)
  switch (schema.type) {
    case 'object': {
      const out = {}
      for (const key of schema.required || Object.keys(schema.properties || {})) {
        out[key] = generateFromSchema(schema.properties?.[key], openapi, seen)
      }
      return out
    }
    case 'array':
      return []
    case 'integer':
    case 'number':
      return schema.minimum ?? 0
    case 'boolean':
      return false
    default:
      return null
  }
}

const ROUTES = [
  ['get', '/health', '/health'],
  ['get', '/meta/dataset', '/meta/dataset'],
  ['get', '/meta/dimensions', '/meta/dimensions'],
  ['get', '/books', '/books'],
  ['post', '/books', '/books'],
  ['get', '/books/{bookId}', '/books/([^/]+)'],
  ['get', '/copies', '/copies'],
  ['post', '/copies', '/copies'],
  ['get', '/copies/{copyId}', '/copies/([^/]+)'],
  ['post', '/copies/{copyId}/transitions', '/copies/([^/]+)/transitions'],
  ['get', '/readers', '/readers'],
  ['post', '/readers', '/readers'],
  ['get', '/readers/{readerId}', '/readers/([^/]+)'],
  ['put', '/readers/{readerId}/restriction', '/readers/([^/]+)/restriction'],
  ['get', '/loans', '/loans'],
  ['post', '/loans', '/loans'],
  ['post', '/loans/{loanId}/return', '/loans/([^/]+)/return'],
  ['get', '/inventory/summary', '/inventory/summary'],
  ['get', '/analytics/cards', '/analytics/cards'],
  ['get', '/analytics/trend', '/analytics/trend'],
  ['get', '/analytics/heatmap', '/analytics/heatmap'],
  ['get', '/analytics/rankings/categories', '/analytics/rankings/categories'],
  ['get', '/analytics/health', '/analytics/health'],
  ['get', '/analytics/details/{metricId}', '/analytics/details/([^/]+)'],
].map(([method, template, pattern]) => ({
  method,
  template,
  regex: new RegExp(`^${pattern}$`),
}))

const COPY_STATUS_LABELS = {
  available: '在馆可借',
  on_loan: '借出中',
  lost: '遗失',
  damaged: '损坏',
  withdrawn: '已注销',
}

const READER_TYPE_LABELS = {
  student: '学生',
  staff: '教职工',
  public: '社会公众',
}

export function createMockEngine(options = {}) {
  const { openapi, metrics } = loadTrialContracts()
  const control = metrics.controlDataset
  const snapshotDate = metrics.catalog.snapshotDate
  const cutoffAt = metrics.catalog.cutoffAt
  const asOf = metrics.catalog.asOf || cutoffAt
  const metricVersion = metrics.catalog.metricVersion
  const dataLabel = metrics.catalog.dataLabel || '模拟数据'
  const metricDefs = new Map(metrics.metrics.map((m) => [m.id, m]))
  const metricEnum = openapi.components.schemas.MetricId.enum
  const readerTypeEnum = openapi.components.schemas.ReaderType.enum
  const copyStatusEnum = openapi.components.schemas.CopyStatus.enum
  const loanStatusEnum = openapi.components.schemas.LoanStatus.enum

  const GLOBAL_PARAMS = metrics.filterModel.global.names
  const DRILL_PARAMS = metrics.filterModel.drill.names
  const API_TO_DIM = { ...metrics.filterModel.global.dimensionKeys, ...metrics.filterModel.drill.dimensionKeys }
  const DEFAULT_END = addDays(snapshotDate, 1)

  // 从控制夹具首笔借还推导借期（14 天），不另行硬编码业务规则数值。
  const firstLoan = control.loans[0]
  const loanPeriodDays = Math.max(
    1,
    Math.round(
      (Date.parse(`${firstLoan.dueDate}T00:00:00Z`) - Date.parse(`${dayOf(firstLoan.loanAt)}T00:00:00Z`)) / DAY_MS,
    ),
  )

  let state
  let requestSeq = 0
  const idempotencyStore = new Map()
  const inFlight = new Map()
  let faultConfig = {
    delayMs: Number(options.delayMs || 0),
    empty: Boolean(options.empty),
    status: Number(options.status || 0),
    timeout: Boolean(options.timeout),
    timeoutDelayMs: Number(options.timeoutDelayMs || 15000),
  }

  function buildInitialState() {
    const catName = (id) => control.categories.find((c) => c.categoryId === id)?.name || id
    return {
      books: control.books.map((b, i) => ({
        bookId: b.bookId,
        isbn: `9787000${pad(i + 1, 5)}`,
        title: `模拟${catName(b.categoryId)}书目 ${b.bookId}`,
        author: `模拟作者 ${pad(i + 1, 2)}`,
        categoryId: b.categoryId,
        publishYear: 2018 + i,
      })),
      copies: control.copies.map((c, i) => ({
        copyId: c.copyId,
        bookId: c.bookId,
        barcode: `31000000${pad(i + 1, 4)}`,
        zoneId: c.zoneId,
        status: c.status,
        registeredAt: c.registeredAt,
        statusUpdatedAt: '2026-11-28T10:00:00+08:00',
      })),
      readers: control.readers.map((r, i) => ({
        readerId: r.readerId,
        cardNo: `RC2026${pad(i + 1, 5)}`,
        displayName: `模拟读者 ${r.readerId}`,
        readerType: r.readerType,
        loanLimit: r.loanLimit,
        restricted: Boolean(r.restricted),
        restrictedReason: null,
        registeredAt: r.registeredAt,
      })),
      loans: control.loans.map((l) => ({
        loanId: l.loanId,
        readerId: l.readerId,
        copyId: l.copyId,
        bookId: stateBookId(control, l.copyId),
        loanAt: l.loanAt,
        dueDate: l.dueDate,
        returnedAt: l.returnedAt,
        status: l.status,
      })),
      history: control.loans.map((l, i) => ({
        eventId: `H${pad(i + 1, 4)}`,
        copyId: l.copyId,
        fromStatus: l.status === 'active' ? 'available' : 'on_loan',
        toStatus: l.status === 'active' ? 'on_loan' : 'available',
        businessAt: l.returnedAt || l.loanAt,
        cascadedLoanId: null,
        cascadedLoanStatus: null,
      })),
    }
  }

  function stateBookId(src, copyId) {
    return src.copies.find((c) => c.copyId === copyId)?.bookId || ''
  }

  function reset() {
    state = buildInitialState()
    idempotencyStore.clear()
    inFlight.clear()
    requestSeq = 0
  }
  reset()

  function requestId() {
    requestSeq += 1
    return `mock-req-${pad(requestSeq, 6)}`
  }

  function errorResult(status, code, message, details = null, extraHeaders = {}) {
    return {
      status,
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body: { error: { code, message, requestId: requestId(), details } },
    }
  }

  function okResult(status, body, extraHeaders = {}) {
    return {
      status,
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body,
    }
  }

  function validateBusinessAt(value, field = 'businessAt') {
    if (!isValidIsoTimestamp(value)) {
      return errorResult(422, 'VALIDATION_ERROR', `${field} 必须为带时区的 ISO 8601 时间（+08:00）`, { field })
    }
    if (Date.parse(value) > Date.parse(cutoffAt)) {
      return errorResult(
        422,
        'BUSINESS_TIME_OUT_OF_RANGE',
        `业务时间晚于数据集截止时刻 ${cutoffAt}`,
        { businessAt: value, cutoffAt },
      )
    }
    return null
  }

  function pageParams(query) {
    const rawPage = query.page === undefined || query.page === '' ? 1 : Number(query.page)
    const rawSize = query.pageSize === undefined || query.pageSize === '' ? 50 : Number(query.pageSize)
    if (!Number.isInteger(rawPage) || rawPage < 1) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'page 必须为不小于 1 的整数', { field: 'page' }) }
    }
    if (!Number.isInteger(rawSize) || rawSize < 1 || rawSize > 200) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'pageSize 超出范围（1..200）', { field: 'pageSize', max: 200 }) }
    }
    return { page: rawPage, pageSize: rawSize }
  }

  function paginate(items, page, pageSize) {
    const start = (page - 1) * pageSize
    return { total: items.length, page, pageSize, items: items.slice(start, start + pageSize) }
  }

  function parseFilters(query, { includeDrill = false } = {}) {
    const startDate = query.startDate || null
    const endDateSupplied = query.endDate || null
    const endDate = endDateSupplied || DEFAULT_END
    if (startDate && !isValidDateText(startDate)) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'startDate 格式必须为 YYYY-MM-DD', { field: 'startDate' }) }
    }
    if (!isValidDateText(endDate)) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'endDate 格式必须为 YYYY-MM-DD', { field: 'endDate' }) }
    }
    if (endDate > DEFAULT_END) {
      return {
        error: errorResult(422, 'SNAPSHOT_RANGE_EXCEEDED', `endDate 不能大于 ${DEFAULT_END}`, { endDate, maxEndDate: DEFAULT_END }),
      }
    }
    if (startDate && startDate > endDate) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'startDate 不能晚于 endDate', { startDate, endDate }) }
    }
    const readerType = query.readerType || null
    if (readerType && !readerTypeEnum.includes(readerType)) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'readerType 取值无效', { field: 'readerType', readerType }) }
    }
    let weekday = null
    if (includeDrill && query.weekday !== undefined && query.weekday !== '') {
      weekday = Number(query.weekday)
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
        return { error: errorResult(422, 'VALIDATION_ERROR', 'weekday 必须为 1..7 的整数', { field: 'weekday' }) }
      }
    }
    const drillStatus = includeDrill && query.status ? query.status : null
    if (drillStatus && !copyStatusEnum.includes(drillStatus)) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'status 取值无效', { field: 'status' }) }
    }
    const bucket = includeDrill && query.bucket ? query.bucket : null
    const bucketEnd = includeDrill && query.bucketEnd ? query.bucketEnd : null
    for (const [field, val] of [['bucket', bucket], ['bucketEnd', bucketEnd]]) {
      if (val && !isValidDateText(val)) {
        return { error: errorResult(422, 'VALIDATION_ERROR', `${field} 格式必须为 YYYY-MM-DD`, { field }) }
      }
    }
    const supplied = {
      startDate,
      endDate: endDateSupplied,
      zoneId: query.zoneId || null,
      categoryId: query.categoryId || null,
      readerType,
      bucket,
      bucketEnd,
      weekday,
      status: drillStatus,
    }
    const echo = { startDate, endDate, zoneId: supplied.zoneId, categoryId: supplied.categoryId, readerType }
    const drillEcho = { bucket, bucketEnd, weekday, status: drillStatus }
    // p.endDate 保持“用户是否显式传入”的语义（null 表示未传），bounds() 内部再取默认 2026-12-01，
    // 避免把默认终点误判为用户传入的窗口参数（FILTER_NOT_APPLICABLE 判定依赖 supplied）。
    const p = { ...supplied }
    return { supplied, echo, drillEcho, p }
  }

  function publicLoan(l) {
    return {
      loanId: l.loanId,
      readerId: l.readerId,
      copyId: l.copyId,
      bookId: l.bookId,
      loanAt: l.loanAt,
      dueDate: l.dueDate,
      returnedAt: l.returnedAt,
      status: l.status,
    }
  }

  function copyDto(c) {
    return {
      copyId: c.copyId,
      bookId: c.bookId,
      barcode: c.barcode,
      zoneId: c.zoneId,
      status: c.status,
      statusUpdatedAt: c.statusUpdatedAt,
    }
  }

  function readerDto(r) {
    const { registeredAt: _registeredAt, ...rest } = r
    return clone(rest)
  }

  function bounds(p) {
    let start = p.startDate || null
    let end = p.endDate || DEFAULT_END
    if (p.bucket && (!start || p.bucket > start)) start = p.bucket
    if (p.bucketEnd && p.bucketEnd < end) end = p.bucketEnd
    return { start, end }
  }

  function inWindow(day, p) {
    if (!day) return false
    const { start, end } = bounds(p)
    return (!start || day >= start) && day < end
  }

  function weekdayOk(day, p) {
    return p.weekday === null || p.weekday === undefined ? true : isoWeekday(day) === Number(p.weekday)
  }

  function suppliedKeys(p, keys) {
    return keys.filter((k) => p[k] !== null && p[k] !== undefined)
  }

  function notApplicable(metricId, p, includeDrill = false) {
    const m = metricDefs.get(metricId)
    const mFilters = m?.filters || {}
    const keys = includeDrill ? [...GLOBAL_PARAMS, ...DRILL_PARAMS] : GLOBAL_PARAMS
    return suppliedKeys(p, keys).filter((name) => !mFilters[API_TO_DIM[name]])
  }

  function enrichedLoans() {
    const copyMap = new Map(state.copies.map((c) => [c.copyId, c]))
    const bookMap = new Map(state.books.map((b) => [b.bookId, b]))
    const readerMap = new Map(state.readers.map((r) => [r.readerId, r]))
    return state.loans
      .map((l) => {
        const c = copyMap.get(l.copyId)
        const b = c && bookMap.get(c.bookId)
        const r = readerMap.get(l.readerId)
        if (!c || !b || !r) return null
        return {
          id: l.loanId,
          loanId: l.loanId,
          readerId: l.readerId,
          copyId: l.copyId,
          bookId: c.bookId,
          bookTitle: b.title,
          readerName: r.displayName,
          loanAt: l.loanAt,
          loanDay: dayOf(l.loanAt),
          dueDate: l.dueDate,
          returnedAt: l.returnedAt,
          retDay: l.returnedAt ? dayOf(l.returnedAt) : null,
          status: l.status,
          zoneId: c.zoneId,
          categoryId: b.categoryId,
          rtype: r.readerType,
        }
      })
      .filter(Boolean)
  }

  function loanOk(l, p) {
    return (
      (!p.zoneId || l.zoneId === p.zoneId) &&
      (!p.categoryId || l.categoryId === p.categoryId) &&
      (!p.readerType || l.rtype === p.readerType)
    )
  }

  function copyOk(c, p) {
    return (!p.zoneId || c.zoneId === p.zoneId) && (!p.categoryId || c.categoryId === p.categoryId) && (!p.status || c.status === p.status)
  }

  /** 与 check_contracts.py 参考模型 rows_for 相同的共享谓词（使用实时状态）。 */
  function rowsFor(metricId, p) {
    const loans = enrichedLoans()
    const copies = state.copies
      .filter((c) => c.registeredAt <= cutoffAt)
      .map((c) => ({
        ...c,
        id: c.copyId,
        categoryId: state.books.find((b) => b.bookId === c.bookId)?.categoryId || '',
      }))
    if (metricId === 'copy_total' || metricId === 'copy_status_count') {
      return copies.filter((c) => copyOk(c, p))
    }
    if (metricId === 'on_loan_copy_count') {
      const out = []
      for (const c of copies) {
        if (c.status !== 'on_loan' || !copyOk(c, p)) continue
        const active = loans.filter((l) => l.copyId === c.copyId && l.status === 'active')
        if (!p.readerType || active.some((l) => l.rtype === p.readerType)) {
          const first = active[0]
          out.push({
            id: c.copyId,
            copyId: c.copyId,
            loanId: first?.loanId || null,
            readerId: first?.readerId || null,
            bookId: c.bookId,
            zoneId: c.zoneId,
            categoryId: c.categoryId,
            status: c.status,
          })
        }
      }
      return out
    }
    if (metricId === 'open_loan_count') {
      return loans.filter((l) => l.status === 'active' && l.loanAt <= cutoffAt && loanOk(l, p))
    }
    if (metricId === 'loan_out_count' || metricId === 'active_reader_count' || metricId === 'category_loan_count') {
      return loans.filter((l) => loanOk(l, p) && inWindow(l.loanDay, p) && weekdayOk(l.loanDay, p) && l.loanAt <= cutoffAt)
    }
    if (metricId === 'return_count' || metricId === 'returned_on_time_count' || metricId === 'overdue_returned_count') {
      let out = loans.filter(
        (l) => l.retDay && loanOk(l, p) && inWindow(l.retDay, p) && weekdayOk(l.retDay, p) && l.returnedAt <= cutoffAt,
      )
      if (metricId === 'returned_on_time_count') out = out.filter((l) => l.retDay <= l.dueDate)
      if (metricId === 'overdue_returned_count') out = out.filter((l) => l.retDay > l.dueDate)
      return out
    }
    if (metricId === 'overdue_open_loan_count' || metricId === 'overdue_open_reader_count') {
      return loans.filter((l) => l.status === 'active' && l.dueDate < snapshotDate && loanOk(l, p))
    }
    if (metricId === 'reader_type_count') {
      return state.readers
        .filter((r) => r.registeredAt <= cutoffAt && (!p.readerType || r.readerType === p.readerType))
        .map((r) => ({ id: r.readerId, readerId: r.readerId, readerType: r.readerType, registeredAt: r.registeredAt }))
    }
    if (metricId === 'damaged_event_count' || metricId === 'lost_event_count') {
      const toStatus = metricId === 'damaged_event_count' ? 'damaged' : 'lost'
      const copyMap = new Map(copies.map((c) => [c.copyId, c]))
      return state.history
        .filter((h) => h.toStatus === toStatus && h.businessAt <= cutoffAt)
        .map((h) => {
          const c = copyMap.get(h.copyId)
          return {
            id: h.eventId,
            eventId: h.eventId,
            copyId: h.copyId,
            businessAt: h.businessAt,
            zoneId: c?.zoneId || null,
            categoryId: c?.categoryId || null,
            fromStatus: h.fromStatus,
            toStatus: h.toStatus,
            day: dayOf(h.businessAt),
          }
        })
        .filter((e) => (!p.zoneId || e.zoneId === p.zoneId) && (!p.categoryId || e.categoryId === p.categoryId) && inWindow(e.day, p) && weekdayOk(e.day, p))
    }
    return []
  }

  function countOf(metricId, p) {
    const rows = rowsFor(metricId, p)
    if (metricId === 'overdue_open_reader_count' || metricId === 'active_reader_count') {
      return new Set(rows.map((r) => r.readerId)).size
    }
    return rows.length
  }

  function ratioValue(metricId, p) {
    const m = metricDefs.get(metricId)
    const numMetric = m.derivedFrom?.numerator
    const denMetric = m.derivedFrom?.denominator
    const num = numMetric ? countOf(numMetric, p) : 0
    const den = denMetric ? countOf(denMetric, p) : 0
    return [ratioHalfUp4(num, den), num, den]
  }

  function buildItem(mid, p) {
    const m = metricDefs.get(mid) || { label: mid, unit: '' }
    const na = notApplicable(mid, p, false)
    const applied = suppliedKeys(p, GLOBAL_PARAMS).filter((k) => !na.includes(k))
    const base = {
      metricId: mid,
      label: m.label || mid,
      unit: m.unit || '',
      windowApplied: Boolean(m.filters?.window),
      appliedFilters: applied,
      notApplicableFilters: na,
    }
    if (na.length) {
      return {
        ...base,
        status: 'FILTER_NOT_APPLICABLE',
        errorCode: 'FILTER_NOT_APPLICABLE',
        value: null,
        numerator: null,
        denominator: null,
        total: null,
      }
    }
    if (m.class === 'ratio') {
      const [value, num, den] = ratioValue(mid, p)
      return {
        ...base,
        status: 'OK',
        errorCode: null,
        value,
        numerator: num,
        denominator: den,
        total: null,
      }
    }
    const n = countOf(mid, p)
    return { ...base, status: 'OK', errorCode: null, value: n, numerator: null, denominator: null, total: n }
  }

  function detailRows(metricId, p) {
    const m = metricDefs.get(metricId) || {}
    const cols = m.detailColumns || []
    const rows = rowsFor(metricId, p)
    const cmpStr = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0)
    const enriched = rows.map((r) => ({
      ...r,
      overdueDays: r.dueDate ? daysBetween(r.dueDate, snapshotDate) : undefined,
    }))
    let sorted = []
    switch (metricId) {
      case 'loan_out_count':
      case 'open_loan_count':
        sorted = enriched.sort((a, b) => cmpStr(a.loanId, b.loanId)).sort((a, b) => cmpStr(b.loanAt, a.loanAt))
        break
      case 'return_count':
      case 'returned_on_time_count':
      case 'overdue_returned_count':
        sorted = enriched.sort((a, b) => cmpStr(a.loanId, b.loanId)).sort((a, b) => cmpStr(b.returnedAt || '', a.returnedAt || ''))
        break
      case 'overdue_open_loan_count':
        sorted = enriched.sort((a, b) => cmpStr(a.loanId, b.loanId)).sort((a, b) => b.overdueDays - a.overdueDays)
        break
      case 'overdue_open_reader_count':
      case 'active_reader_count': {
        const map = new Map()
        for (const r of enriched) if (!map.has(r.readerId)) map.set(r.readerId, { id: r.readerId, readerId: r.readerId, readerType: r.rtype })
        sorted = [...map.values()].sort((a, b) => cmpStr(a.readerId, b.readerId))
        break
      }
      case 'reader_type_count':
        sorted = enriched.sort((a, b) => cmpStr(a.readerId, b.readerId))
        break
      case 'damaged_event_count':
      case 'lost_event_count':
        sorted = enriched.sort((a, b) => cmpStr(a.eventId, b.eventId)).sort((a, b) => cmpStr(b.businessAt, a.businessAt))
        break
      default:
        sorted = enriched.sort((a, b) => cmpStr(a.copyId || a.id, b.copyId || b.id))
    }
    if (cols.length) {
      return sorted.map((row) => {
        const out = {}
        for (const c of cols) out[c] = row[c] ?? null
        return out
      })
    }
    return sorted
  }

  function singleMetricNaError(mid, parsed, includeDrill = false) {
    const p = includeDrill ? parsed.supplied : parsed.supplied
    const na = notApplicable(mid, p, includeDrill)
    if (na.length) {
      return errorResult(422, 'FILTER_NOT_APPLICABLE', `参数 ${na.join('、')} 对端点/指标 ${mid} 不适用`, {
        parameter: na[0],
        notApplicableParameters: na,
        metricId: mid,
      })
    }
    return null
  }

  function resolveFault(query, headers, path) {
    const scoped = path.startsWith('/analytics/') || path.startsWith('/inventory/')
    const truthy = (v) => v === true || v === 'true' || v === '1' || v === 1
    const delayRaw = query.__delay ?? headers['x-mock-delay']
    const emptyRaw = query.__empty ?? headers['x-mock-empty']
    const statusRaw = query.__status ?? headers['x-mock-status']
    const timeoutRaw = query.__timeout ?? headers['x-mock-timeout']
    return {
      delayMs: delayRaw !== undefined ? Math.min(15000, Math.max(0, Number(delayRaw) || 0)) : scoped ? faultConfig.delayMs : 0,
      empty: emptyRaw !== undefined ? truthy(emptyRaw) : scoped ? faultConfig.empty : false,
      status: statusRaw !== undefined ? Number(statusRaw) || 0 : scoped ? faultConfig.status : 0,
      timeout: timeoutRaw !== undefined ? truthy(timeoutRaw) : scoped ? faultConfig.timeout : false,
      timeoutDelayMs: Number(query.__timeoutDelay || faultConfig.timeoutDelayMs),
      scoped,
    }
  }

  function emptyResponseFor(template, query) {
    const pg = pageParams(query)
    const page = pg.error ? 1 : pg.page
    const pageSize = pg.error ? 50 : pg.pageSize
    const isDetail = template.startsWith('/analytics/details/')
    const parsed = parseFilters(query, { includeDrill: isDetail })
    const fallbackEcho = { startDate: null, endDate: DEFAULT_END, zoneId: null, categoryId: null, readerType: null }
    const echo = parsed.error ? fallbackEcho : parsed.echo
    if (template === '/inventory/summary') {
      return okResult(200, {
        metricVersion,
        asOf,
        filters: echo,
        groupBy: query.groupBy || 'none',
        items: [],
        conservation: { copyTotal: 0, sumOfStatuses: 0, openLoanCount: 0, onLoanCopyCount: 0, balanced: true },
      })
    }
    if (isDetail) {
      return okResult(200, {
        metricId: decodeURIComponent(query.__metricId || ''),
        metricVersion,
        asOf,
        filters: echo,
        drill: parsed.error ? { bucket: null, bucketEnd: null, weekday: null, status: null } : parsed.drillEcho,
        total: 0,
        page,
        pageSize,
        items: [],
      })
    }
    if (template === '/analytics/cards') {
      return okResult(200, { metricVersion, asOf, dataLabel, filters: echo, items: [] })
    }
    if (template === '/analytics/trend') {
      return okResult(200, { metricVersion, asOf, filters: echo, granularity: query.granularity || 'month', totals: { loanOutCount: 0, returnCount: 0 }, items: [] })
    }
    if (template === '/analytics/heatmap' || template === '/analytics/rankings/categories') {
      return okResult(200, {
        metricVersion,
        asOf,
        filters: echo,
        metricId: template.includes('heatmap') ? 'loan_out_count' : 'category_loan_count',
        total: 0,
        items: [],
      })
    }
    if (template === '/analytics/health') {
      return okResult(200, { metricVersion, asOf, filters: echo, items: [] })
    }
    return okResult(200, { total: 0, page, pageSize, items: [] })
  }

  function handleMeta(path) {
    if (path === '/health') {
      const example = openapi.paths['/health'].get.responses['200'].content['application/json'].example
      return okResult(200, example ? clone(example) : { status: 'ok', contractVersion: openapi.info.version })
    }
    if (path === '/meta/dataset') {
      const example = clone(openapi.paths['/meta/dataset'].get.responses['200'].content['application/json'].example)
      example.counts = {
        book: state.books.length,
        copy: state.copies.length,
        reader: state.readers.length,
        loan: state.loans.length,
      }
      example.snapshotDate = snapshotDate
      example.cutoffAt = cutoffAt
      return okResult(200, example)
    }
    if (path === '/meta/dimensions') {
      const example = clone(openapi.paths['/meta/dimensions'].get.responses['200'].content['application/json'].example)
      example.zones = clone(control.zones)
      example.categories = control.categories.map((c) => ({ categoryId: c.categoryId, name: c.name, parentId: c.parentId ?? null }))
      example.readerTypes = clone(readerTypeEnum)
      example.copyStatuses = clone(copyStatusEnum)
      example.loanStatuses = clone(loanStatusEnum)
      return okResult(200, example)
    }
    return null
  }

  function handleBooks(method, params, body, query) {
    if (method === 'get') {
      const pg = pageParams(query)
      if (pg.error) return pg.error
      const q = (query.q || '').trim().toLowerCase()
      const filtered = state.books.filter(
        (b) =>
          (!query.categoryId || b.categoryId === query.categoryId) &&
          (!q || `${b.title} ${b.author} ${b.isbn}`.toLowerCase().includes(q)),
      )
      return okResult(200, paginate(filtered.map((b) => clone(b)), pg.page, pg.pageSize))
    }
    const { isbn, title, author = '', categoryId, publishYear } = body || {}
    if (
      typeof isbn !== 'string' ||
      isbn.length < 10 ||
      isbn.length > 13 ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 200 ||
      !control.categories.some((c) => c.categoryId === categoryId) ||
      !Number.isInteger(publishYear) ||
      publishYear < 1900 ||
      publishYear > Number(snapshotDate.slice(0, 4))
    ) {
      return errorResult(422, 'VALIDATION_ERROR', '书目字段不符合 CreateBook 约束', {
        required: ['isbn(10..13)', 'title', 'categoryId', 'publishYear(1900..2026)'],
      })
    }
    if (state.books.some((b) => b.isbn === isbn)) {
      return errorResult(409, 'BOOK_ISBN_DUPLICATE', 'ISBN 已存在，不能重复编目', { isbn })
    }
    const book = {
      bookId: nextId('B', state.books.map((b) => b.bookId)),
      isbn,
      title: title.trim(),
      author: String(author || '模拟作者'),
      categoryId,
      publishYear,
    }
    state.books.push(book)
    return okResult(201, clone(book))
  }

  function handleCopies(method, params, body, query) {
    if (method === 'get') {
      const pg = pageParams(query)
      if (pg.error) return pg.error
      if (query.status && !copyStatusEnum.includes(query.status)) {
        return errorResult(422, 'VALIDATION_ERROR', 'status 取值无效', { field: 'status' })
      }
      const filtered = state.copies.filter(
        (c) =>
          (!query.bookId || c.bookId === query.bookId) &&
          (!query.zoneId || c.zoneId === query.zoneId) &&
          (!query.status || c.status === query.status),
      )
      return okResult(200, paginate(filtered.map(copyDto), pg.page, pg.pageSize))
    }
    const { bookId, barcode, zoneId, businessAt } = body || {}
    const timeErr = validateBusinessAt(businessAt)
    if (timeErr) return timeErr
    if (typeof barcode !== 'string' || barcode.length < 6 || barcode.length > 32 || !zoneId) {
      return errorResult(422, 'VALIDATION_ERROR', '馆藏册字段不符合 RegisterCopy 约束', { field: 'barcode/zoneId' })
    }
    const book = state.books.find((b) => b.bookId === bookId)
    if (!book) return errorResult(404, 'NOT_FOUND', '书目不存在', { resource: 'book', id: bookId })
    if (!control.zones.some((z) => z.zoneId === zoneId)) {
      return errorResult(422, 'VALIDATION_ERROR', '阅览区不存在', { zoneId })
    }
    if (state.copies.some((c) => c.barcode === barcode)) {
      return errorResult(409, 'COPY_BARCODE_DUPLICATE', '馆藏册条码已存在', { barcode })
    }
    const copy = {
      copyId: nextId('K', state.copies.map((c) => c.copyId)),
      bookId,
      barcode,
      zoneId,
      status: 'available',
      registeredAt: businessAt,
      statusUpdatedAt: businessAt,
    }
    state.copies.push(copy)
    state.history.push({
      eventId: nextId('H', state.history.map((h) => h.eventId)),
      copyId: copy.copyId,
      fromStatus: 'available',
      toStatus: 'available',
      businessAt,
      cascadedLoanId: null,
      cascadedLoanStatus: null,
      note: 'register',
    })
    return okResult(201, copyDto(copy))
  }

  function handleCopyGet(copyId) {
    const copy = state.copies.find((c) => c.copyId === copyId)
    if (!copy) return errorResult(404, 'NOT_FOUND', '馆藏册不存在', { resource: 'copy', id: copyId })
    return okResult(200, copyDto(copy))
  }

  function handleCopyTransition(copyId, body) {
    const copy = state.copies.find((c) => c.copyId === copyId)
    if (!copy) return errorResult(404, 'NOT_FOUND', '馆藏册不存在', { resource: 'copy', id: copyId })
    const { action, businessAt, reason = null } = body || {}
    if (!['damage', 'lost', 'repair', 'withdraw'].includes(action)) {
      return errorResult(422, 'VALIDATION_ERROR', 'action 必须为 damage/lost/repair/withdraw', { field: 'action' })
    }
    const timeErr = validateBusinessAt(businessAt)
    if (timeErr) return timeErr
    const copyEvents = state.history.filter((h) => h.copyId === copyId)
    const lastEvent = copyEvents[copyEvents.length - 1]
    if (lastEvent && Date.parse(businessAt) < Date.parse(lastEvent.businessAt)) {
      return errorResult(422, 'VALIDATION_ERROR', 'businessAt 早于该册最近状态流水时间，拒绝写入以保持台账顺序可回放', { businessAt, lastBusinessAt: lastEvent.businessAt })
    }

    const fromStatus = copy.status
    let target = null
    if (action === 'damage' && fromStatus === 'available') target = 'damaged'
    if (action === 'lost' && (fromStatus === 'available' || fromStatus === 'on_loan')) target = 'lost'
    if (action === 'repair' && fromStatus === 'damaged') target = 'available'
    if (action === 'withdraw' && ['available', 'lost', 'damaged'].includes(fromStatus)) target = 'withdrawn'
    if (!target) {
      return errorResult(409, 'ILLEGAL_TRANSITION', `不允许从 ${COPY_STATUS_LABELS[fromStatus] || fromStatus} 执行该状态处理`, {
        copyId,
        fromStatus,
        action,
      })
    }

    let cascadedLoanId = null
    let cascadedLoanStatus = null
    if (action === 'lost' && fromStatus === 'on_loan') {
      const activeLoan = state.loans.find((l) => l.copyId === copyId && l.status === 'active')
      if (activeLoan) {
        activeLoan.status = 'lost'
        cascadedLoanId = activeLoan.loanId
        cascadedLoanStatus = 'lost'
      }
    }
    copy.status = target
    copy.statusUpdatedAt = businessAt
    const historyEntry = {
      eventId: nextId('H', state.history.map((h) => h.eventId)),
      copyId,
      fromStatus,
      toStatus: target,
      businessAt,
      cascadedLoanId,
      cascadedLoanStatus,
    }
    state.history.push({ ...historyEntry, reason })
    return okResult(200, { copy: copyDto(copy), historyEntry: clone(historyEntry) })
  }

  function handleReaders(method, params, body, query) {
    if (method === 'get') {
      const pg = pageParams(query)
      if (pg.error) return pg.error
      if (query.readerType && !readerTypeEnum.includes(query.readerType)) {
        return errorResult(422, 'VALIDATION_ERROR', 'readerType 取值无效', { field: 'readerType' })
      }
      const restricted = query.restricted === undefined || query.restricted === '' ? null : query.restricted === 'true' || query.restricted === '1'
      const filtered = state.readers.filter(
        (r) =>
          (!query.readerType || r.readerType === query.readerType) &&
          (restricted === null || r.restricted === restricted),
      )
      return okResult(200, paginate(filtered.map(readerDto), pg.page, pg.pageSize))
    }
    const { cardNo, displayName, readerType, loanLimit, businessAt } = body || {}
    const timeErr = validateBusinessAt(businessAt)
    if (timeErr) return timeErr
    if (
      typeof cardNo !== 'string' ||
      cardNo.length < 6 ||
      cardNo.length > 32 ||
      typeof displayName !== 'string' ||
      !displayName.trim() ||
      !readerTypeEnum.includes(readerType) ||
      !Number.isInteger(loanLimit) ||
      loanLimit < 0 ||
      loanLimit > 50
    ) {
      return errorResult(422, 'VALIDATION_ERROR', '读者字段不符合 CreateReader 约束', { field: 'cardNo/readerType/loanLimit' })
    }
    if (state.readers.some((r) => r.cardNo === cardNo)) {
      return errorResult(409, 'READER_CARD_DUPLICATE', '读者证号已存在', { cardNo })
    }
    const reader = {
      readerId: nextId('R', state.readers.map((r) => r.readerId)),
      cardNo,
      displayName: displayName.trim(),
      readerType,
      loanLimit,
      restricted: false,
      restrictedReason: null,
      registeredAt: businessAt,
    }
    state.readers.push(reader)
    return okResult(201, readerDto(reader))
  }

  function handleReaderSub(resourceId, sub, method, body) {
    const reader = state.readers.find((r) => r.readerId === resourceId)
    if (!reader) return errorResult(404, 'NOT_FOUND', '读者档案不存在', { resource: 'reader', id: resourceId })
    if (method === 'get' && !sub) return okResult(200, readerDto(reader))
    if (method === 'put' && sub === 'restriction') {
      if (typeof body?.restricted !== 'boolean') {
        return errorResult(422, 'VALIDATION_ERROR', 'restricted 必须为布尔值', { field: 'restricted' })
      }
      const timeErr = validateBusinessAt(body.businessAt)
      if (timeErr) return timeErr
      reader.restricted = body.restricted
      reader.restrictedReason = body.restricted ? String(body.reason || '馆员手动设置受限') : null
      return okResult(200, readerDto(reader))
    }
    return errorResult(404, 'NOT_FOUND', '接口路径不存在', { id: resourceId, sub })
  }

  function handleLoans(method, params, body, query) {
    if (method === 'get') {
      const pg = pageParams(query)
      if (pg.error) return pg.error
      if (query.loanStatus && !loanStatusEnum.includes(query.loanStatus)) {
        return errorResult(422, 'VALIDATION_ERROR', 'loanStatus 取值无效', { field: 'loanStatus' })
      }
      const parsed = parseFilters(query)
      if (parsed.error) return parsed.error
      const f = parsed.p
      const filtered = enrichedLoans()
        .filter(
          (r) =>
            (!query.readerId || r.readerId === query.readerId) &&
            (!query.copyId || r.copyId === query.copyId) &&
            (!query.loanStatus || r.status === query.loanStatus) &&
            inWindow(r.loanDay, f),
        )
        .sort((a, b) => (a.loanAt === b.loanAt ? (a.loanId < b.loanId ? -1 : a.loanId > b.loanId ? 1 : 0) : (b.loanAt < a.loanAt ? -1 : 1)))
      return okResult(200, paginate(filtered.map((r) => publicLoan(state.loans.find((l) => l.loanId === r.loanId))), pg.page, pg.pageSize))
    }

    const { readerId, copyId, businessAt } = body || {}
    const timeErr = validateBusinessAt(businessAt)
    if (timeErr) return timeErr
    const reader = state.readers.find((r) => r.readerId === readerId)
    if (!reader) return errorResult(404, 'NOT_FOUND', '读者不存在', { resource: 'reader', id: readerId })
    const copy = state.copies.find((c) => c.copyId === copyId)
    if (!copy) return errorResult(404, 'NOT_FOUND', '馆藏册不存在', { resource: 'copy', id: copyId })
    if (Date.parse(businessAt) < Date.parse(reader.registeredAt)) {
      return errorResult(422, 'VALIDATION_ERROR', '借出时间早于读者注册时间', { businessAt, registeredAt: reader.registeredAt })
    }
    if (Date.parse(businessAt) < Date.parse(copy.registeredAt)) {
      return errorResult(422, 'VALIDATION_ERROR', '借出时间早于馆藏册登记时间', { businessAt, registeredAt: copy.registeredAt })
    }
    if (reader.restricted) {
      return errorResult(409, 'READER_RESTRICTED', '读者处于受限状态，不能新增借阅', { readerId: reader.readerId })
    }
    const activeCount = state.loans.filter((l) => l.readerId === reader.readerId && l.status === 'active').length
    if (activeCount >= reader.loanLimit) {
      return errorResult(409, 'READER_LIMIT_REACHED', '读者当前在借数量已达可借上限', {
        readerId: reader.readerId,
        activeCount,
        loanLimit: reader.loanLimit,
      })
    }
    if (copy.status !== 'available') {
      return errorResult(409, 'COPY_NOT_AVAILABLE', '馆藏册当前不可借出', { copyId, currentStatus: copy.status })
    }

    const loan = {
      loanId: nextId('L', state.loans.map((l) => l.loanId)),
      readerId: reader.readerId,
      copyId: copy.copyId,
      bookId: copy.bookId,
      loanAt: businessAt,
      dueDate: addDays(dayOf(businessAt), loanPeriodDays),
      returnedAt: null,
      status: 'active',
    }
    state.loans.push(loan)
    copy.status = 'on_loan'
    copy.statusUpdatedAt = businessAt
    state.history.push({
      eventId: nextId('H', state.history.map((h) => h.eventId)),
      copyId: copy.copyId,
      fromStatus: 'available',
      toStatus: 'on_loan',
      businessAt,
      cascadedLoanId: null,
      cascadedLoanStatus: null,
    })
    return okResult(201, publicLoan(loan))
  }

  function handleReturn(loanId, body) {
    const loan = state.loans.find((l) => l.loanId === loanId)
    if (!loan) return errorResult(404, 'NOT_FOUND', '借阅单不存在', { resource: 'loan', id: loanId })
    if (loan.status !== 'active') {
      const code = loan.status === 'returned' ? 'LOAN_ALREADY_RETURNED' : 'ILLEGAL_TRANSITION'
      const msg = loan.status === 'returned' ? '借阅已归还，不能重复归还' : `借阅状态为 ${loan.status}，不能归还`
      return errorResult(409, code, msg, { loanId, currentStatus: loan.status })
    }
    const { businessAt } = body || {}
    const timeErr = validateBusinessAt(businessAt)
    if (timeErr) return timeErr
    if (Date.parse(businessAt) < Date.parse(loan.loanAt)) {
      return errorResult(422, 'VALIDATION_ERROR', '归还时间不能早于借出时间', { businessAt, loanAt: loan.loanAt })
    }
    loan.status = 'returned'
    loan.returnedAt = businessAt
    const copy = state.copies.find((c) => c.copyId === loan.copyId)
    if (copy) {
      copy.status = 'available'
      copy.statusUpdatedAt = businessAt
      state.history.push({
        eventId: nextId('H', state.history.map((h) => h.eventId)),
        copyId: copy.copyId,
        fromStatus: 'on_loan',
        toStatus: 'available',
        businessAt,
        cascadedLoanId: loan.loanId,
        cascadedLoanStatus: 'returned',
      })
    }
    return okResult(200, publicLoan(loan))
  }

  function handleInventory(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const naErr = singleMetricNaError('copy_status_count', parsed, false)
    if (naErr) return naErr
    const groupBy = query.groupBy || 'none'
    if (!['none', 'status', 'zone', 'category'].includes(groupBy)) {
      return errorResult(422, 'VALIDATION_ERROR', 'groupBy 取值无效', { field: 'groupBy' })
    }
    const p = parsed.p
    const filteredCopies = rowsFor('copy_status_count', p)
    const domainLabels = {
      none: [['all', '全馆（当前筛选）']],
      zone: control.zones.map((z) => [z.zoneId, z.name]),
      category: control.categories.map((c) => [c.categoryId, c.name]),
      status: copyStatusEnum.map((s) => [s, COPY_STATUS_LABELS[s] || s]),
    }
    // 分桶为该维度全部成员（含零计数分桶），筛选只改变计数不删除分桶。
    const items = (domainLabels[groupBy] || domainLabels.none).map(([key, label]) => {
      const members = filteredCopies.filter(
        (c) =>
          groupBy === 'none' ||
          (groupBy === 'zone' && c.zoneId === key) ||
          (groupBy === 'category' && c.categoryId === key) ||
          (groupBy === 'status' && c.status === key),
      )
      const sc = Object.fromEntries(copyStatusEnum.map((s) => [s, 0]))
      for (const c of members) sc[c.status] += 1
      return { groupKey: key, groupLabel: label, copyTotal: members.length, statusCounts: sc }
    })
    const total = filteredCopies.length
    const sumStatus = filteredCopies.filter((c) => copyStatusEnum.includes(c.status)).length
    const onLoan = filteredCopies.filter((c) => c.status === 'on_loan').length
    const openLoans = countOf('open_loan_count', { ...p, status: null })
    return okResult(200, {
      metricVersion,
      asOf,
      filters: parsed.echo,
      groupBy,
      items,
      conservation: {
        copyTotal: total,
        sumOfStatuses: sumStatus,
        openLoanCount: openLoans,
        onLoanCopyCount: onLoan,
        balanced: total === sumStatus && onLoan === openLoans,
      },
    })
  }

  function parseMetricIdsParam(raw, family) {
    if (raw === undefined || raw === null || raw === '') return { ids: family }
    const ids = String(raw).split(',').map((s) => s.trim()).filter(Boolean)
    if (!ids.length || ids.some((id) => !family.includes(id))) {
      return { error: errorResult(422, 'VALIDATION_ERROR', 'metricIds 包含不属于本端点指标族的 ID', { metricIds: ids, family }) }
    }
    return { ids }
  }

  function handleCards(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const family = metrics.metrics.filter((m) => (m.families || []).includes('cards')).map((m) => m.id)
    const req = parseMetricIdsParam(query.metricIds, family)
    if (req.error) return req.error
    return okResult(200, {
      metricVersion,
      asOf,
      dataLabel,
      filters: parsed.echo,
      items: req.ids.map((id) => buildItem(id, parsed.p)),
    })
  }

  function handleTrend(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const naErr = singleMetricNaError('loan_out_count', parsed, false)
    if (naErr) return naErr
    const granularity = query.granularity || 'month'
    if (!['day', 'month'].includes(granularity)) {
      return errorResult(422, 'VALIDATION_ERROR', 'granularity 必须为 day 或 month', { field: 'granularity' })
    }
    const allLoanDays = enrichedLoans().map((l) => l.loanDay).sort()
    let cur = parsed.p.startDate || allLoanDays[0] || snapshotDate
    const end = parsed.p.endDate || DEFAULT_END
    const items = []
    while (cur < end) {
      const bend = granularity === 'day' ? addDays(cur, 1) : nextMonthStart(cur)
      const clamped = bend < end ? bend : end
      const sub = { ...parsed.p, startDate: cur, endDate: clamped, bucket: null, bucketEnd: null }
      items.push({
        bucketStart: cur,
        loanOutCount: countOf('loan_out_count', sub),
        returnCount: countOf('return_count', sub),
      })
      cur = clamped
    }
    const totals = {
      loanOutCount: items.reduce((s, b) => s + b.loanOutCount, 0),
      returnCount: items.reduce((s, b) => s + b.returnCount, 0),
    }
    return okResult(200, { metricVersion, asOf, filters: parsed.echo, granularity, totals, items })
  }

  function nextMonthStart(day) {
    const y = Number(day.slice(0, 4))
    const m = Number(day.slice(5, 7))
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  }

  function handleHeatmap(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const naErr = singleMetricNaError('loan_out_count', parsed, false)
    if (naErr) return naErr
    const rows = rowsFor('loan_out_count', parsed.p)
    const map = new Map()
    for (const r of rows) {
      const wd = isoWeekday(r.loanDay)
      const key = `${r.zoneId}-${wd}`
      map.set(key, (map.get(key) || 0) + 1)
    }
    const items = [...map.entries()]
      .map(([k, count]) => {
        const [zoneId, wd] = k.split('-')
        return { zoneId, weekday: Number(wd), loanOutCount: count }
      })
      .sort((a, b) => (a.zoneId < b.zoneId ? -1 : a.zoneId > b.zoneId ? 1 : a.weekday - b.weekday))
    const total = items.reduce((sum, i) => sum + i.loanOutCount, 0)
    return okResult(200, { metricVersion, asOf, filters: parsed.echo, metricId: 'loan_out_count', total, items })
  }

  function handleRanking(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const naErr = singleMetricNaError('category_loan_count', parsed, false)
    if (naErr) return naErr
    const topN = query.topN === undefined || query.topN === '' ? 10 : Number(query.topN)
    if (!Number.isInteger(topN) || topN < 1 || topN > 50) {
      return errorResult(422, 'VALIDATION_ERROR', 'topN 超出范围（1..50）', { field: 'topN' })
    }
    const rows = rowsFor('category_loan_count', parsed.p)
    const counts = new Map()
    for (const r of rows) counts.set(r.categoryId, (counts.get(r.categoryId) || 0) + 1)
    const sorted = [...counts.entries()]
      .map(([categoryId, loanOutCount]) => ({
        categoryId,
        categoryName: control.categories.find((c) => c.categoryId === categoryId)?.name || categoryId,
        loanOutCount,
      }))
      .sort((a, b) => b.loanOutCount - a.loanOutCount || (a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0))
    const total = sorted.reduce((s, i) => s + i.loanOutCount, 0)
    return okResult(200, {
      metricVersion,
      asOf,
      filters: parsed.echo,
      metricId: 'category_loan_count',
      total,
      items: sorted.slice(0, topN).map((item, idx) => ({ rank: idx + 1, ...item })),
    })
  }

  function handleHealth(query) {
    const parsed = parseFilters(query, { includeDrill: false })
    if (parsed.error) return parsed.error
    const family = metrics.metrics.filter((m) => m.class === 'ratio' && (m.families || []).includes('health')).map((m) => m.id)
    const req = parseMetricIdsParam(query.metricIds, family)
    if (req.error) return req.error
    return okResult(200, { metricVersion, asOf, filters: parsed.echo, items: req.ids.map((id) => buildItem(id, parsed.p)) })
  }

  function handleDetail(metricId, query) {
    if (!metricEnum.includes(metricId)) {
      return errorResult(422, 'VALIDATION_ERROR', 'metricId 不在草案枚举中', { metricId })
    }
    const def = metricDefs.get(metricId)
    if (!def?.drillable) {
      const target = def?.drillTarget || (def?.derivedFrom ? `${def.derivedFrom.numerator} 或 ${def.derivedFrom.denominator}` : null)
      return errorResult(422, 'METRIC_NOT_DRILLABLE', `指标 ${metricId} 不提供明细下钻${target ? `，请下钻 ${target}` : ''}`, {
        metricId,
        drillTarget: target,
      })
    }
    const parsed = parseFilters(query, { includeDrill: true })
    if (parsed.error) return parsed.error
    const na = notApplicable(metricId, parsed.supplied, true)
    if (na.length) {
      return errorResult(422, 'FILTER_NOT_APPLICABLE', `参数 ${na.join('、')} 对指标 ${metricId} 不适用`, {
        parameter: na[0],
        notApplicableParameters: na,
        metricId,
      })
    }
    const pg = pageParams(query)
    if (pg.error) return pg.error
    const rows = detailRows(metricId, parsed.p)
    const page = paginate(rows, pg.page, pg.pageSize)
    return okResult(200, {
      metricId,
      metricVersion,
      asOf,
      filters: parsed.echo,
      drill: parsed.drillEcho,
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      items: page.items,
    })
  }

  async function dispatchBusiness(method, template, path, params, query, body) {
    if (method === 'get' && template.startsWith('/meta') || template === '/health') {
      const meta = handleMeta(path)
      if (meta) return meta
    }
    switch (template) {
      case '/books':
        return handleBooks(method, params, body, query)
      case '/books/{bookId}': {
        if (method === 'get') {
          const book = state.books.find((b) => b.bookId === params[0])
          return book ? okResult(200, clone(book)) : errorResult(404, 'NOT_FOUND', '书目不存在', { id: params[0] })
        }
        break
      }
      case '/copies':
        return handleCopies(method, params, body, query)
      case '/copies/{copyId}':
        return handleCopyGet(params[0])
      case '/copies/{copyId}/transitions':
        return handleCopyTransition(params[0], body)
      case '/readers':
        return handleReaders(method, params, body, query)
      case '/readers/{readerId}':
        return handleReaderSub(params[0], '', method, body)
      case '/readers/{readerId}/restriction':
        return handleReaderSub(params[0], 'restriction', method, body)
      case '/loans':
        return handleLoans(method, params, body, query)
      case '/loans/{loanId}/return':
        return handleReturn(params[0], body)
      case '/inventory/summary':
        return handleInventory(query)
      case '/analytics/cards':
        return handleCards(query)
      case '/analytics/trend':
        return handleTrend(query)
      case '/analytics/heatmap':
        return handleHeatmap(query)
      case '/analytics/rankings/categories':
        return handleRanking(query)
      case '/analytics/health':
        return handleHealth(query)
      default:
        if (template.startsWith('/analytics/details/')) {
          return handleDetail(params[0], query)
        }
    }
    return errorResult(404, 'NOT_FOUND', '接口路径不存在', { path })
  }

  async function handle(request) {
    const method = String(request.method || 'GET').toLowerCase()
    const cleanPath = String(request.path || '/').replace(/^\/api\/v1(?=\/)/, '').replace(/\/+$/, '') || '/'
    const query = normalizeQuery(request.query)
    const headers = lowerHeaders(request.headers)
    let body = request.body
    if (typeof body === 'string' && body.length) {
      try {
        body = JSON.parse(body)
      } catch {
        return errorResult(422, 'VALIDATION_ERROR', '请求体不是合法 JSON', null)
      }
    }

    // Mock 专用测试控制端点（不属于业务契约，不出现在前端业务导航中）
    if (cleanPath === '/__mock/reset' && method === 'post') {
      reset()
      faultConfig = { ...faultConfig, delayMs: 0, empty: false, status: 0, timeout: false }
      return okResult(200, { reset: true, counts: { loan: state.loans.length } })
    }
    if (cleanPath === '/__mock/fault' && method === 'post') {
      faultConfig = { ...faultConfig, ...(body || {}) }
      return okResult(200, { fault: faultConfig })
    }
    if (cleanPath === '/__mock/state' && method === 'get') {
      return okResult(200, { counts: { book: state.books.length, copy: state.copies.length, reader: state.readers.length, loan: state.loans.length }, idempotencyEntries: idempotencyStore.size })
    }

    const route = ROUTES.find((r) => r.method === method && r.regex.test(cleanPath))
    if (!route) {
      const pathExists = ROUTES.some((r) => r.regex.test(cleanPath))
      return pathExists
        ? errorResult(404, 'NOT_FOUND', '该路径不支持此 HTTP 方法', { method, path: cleanPath })
        : errorResult(404, 'NOT_FOUND', '接口路径不存在', { path: cleanPath })
    }
    const match = route.regex.exec(cleanPath)
    const params = match.slice(1).map(decodeURIComponent)

    // 契约规则（metrics.yaml filterModel.undeclaredParameter）：未声明 query 参数返回 422，不静默忽略（Mock 自带 __ 参数除外）
    const opSpec = openapi.paths[route.template]?.[route.method]
    const declaredQuery = new Set(
      (opSpec?.parameters || [])
        .map((prm) => (prm.$ref ? openapi.components.parameters[prm.$ref.split('/').pop()] : prm))
        .filter((prm) => prm && prm.in === 'query')
        .map((prm) => prm.name),
    )
    for (const key of Object.keys(query)) {
      if (key.startsWith('__')) continue
      if (!declaredQuery.has(key)) {
        return errorResult(422, 'VALIDATION_ERROR', `端点未声明查询参数 ${key}（契约禁止静默忽略）`, {
          field: key,
          template: route.template,
          declaredParameters: [...declaredQuery].sort(),
        })
      }
    }

    // 故障注入（仅 GET 统计/库存，或显式指定 __scope=all 时扩大到所有 GET）
    const fault = resolveFault(query, headers, cleanPath)
    const faultApplies = method === 'get' && (fault.scoped || query.__scope === 'all' || headers['x-mock-scope'] === 'all')
    if (faultApplies && fault.timeout) {
      await sleep(Math.min(20000, Math.max(50, fault.timeoutDelayMs || 15000)))
      if (request.signal?.aborted) return errorResult(499, 'CLIENT_CLOSED', '客户端已中止请求')
    } else if (faultApplies && fault.delayMs > 0) {
      await sleep(fault.delayMs)
    }
    if (faultApplies && fault.status >= 400) {
      return errorResult(fault.status, 'MOCK_INJECTED_ERROR', `Mock 注入故障：HTTP ${fault.status}（非业务结果）`, {
        injected: true,
        status: fault.status,
      })
    }
    if (faultApplies && fault.empty) {
      if (cleanPath.startsWith('/analytics/details/')) query.__metricId = params[0]
      return emptyResponseFor(route.template, query)
    }

    if (!WRITE_METHODS.has(method)) {
      return dispatchBusiness(method, route.template, cleanPath, params, query, body)
    }

    // 幂等键处理（A-10 / x-idempotency-test-protocol）
    const key = headers['idempotency-key']
    if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
      return errorResult(422, 'VALIDATION_ERROR', '写接口必须携带 8..128 位 Idempotency-Key 请求头', { field: 'Idempotency-Key' })
    }
    const scopedKey = `${method.toUpperCase()}:${route.template}:${key}`
    const bodyStr = stableStringify(body ?? null)

    const completed = idempotencyStore.get(scopedKey)
    if (completed) {
      if (completed.bodyStr !== bodyStr) {
        return errorResult(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同请求体', { idempotencyKey: key })
      }
      return {
        status: completed.status,
        headers: { ...completed.headers, 'idempotent-replayed': 'true' },
        body: clone(completed.body),
      }
    }
    if (inFlight.has(scopedKey)) {
      const pending = inFlight.get(scopedKey)
      if (pending.bodyStr !== bodyStr) {
        return errorResult(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键正在以不同请求体处理', { idempotencyKey: key })
      }
      return errorResult(409, 'IDEMPOTENCY_IN_PROGRESS', '相同幂等键请求仍在处理中', { idempotencyKey: key })
    }

    const pending = { bodyStr }
    inFlight.set(scopedKey, pending)
    try {
      if (fault.delayMs > 0 && fault.scoped === false && query.__writeDelay) {
        await sleep(Math.min(10000, Number(query.__writeDelay) || 0))
      }
      // 写操作可选本地延迟（__writeDelay），用于演示并发在途冲突
      if (query.__writeDelay) await sleep(Math.min(10000, Math.max(0, Number(query.__writeDelay) || 0)))
      const result = await dispatchBusiness(method, route.template, cleanPath, params, query, body)
      if ((result.status >= 200 && result.status < 300) || result.status === 409) {
        if (result.body?.error?.code !== 'IDEMPOTENCY_IN_PROGRESS' && result.body?.error?.code !== 'IDEMPOTENCY_KEY_CONFLICT') {
          idempotencyStore.set(scopedKey, {
            bodyStr,
            status: result.status,
            headers: { 'content-type': 'application/json' },
            body: clone(result.body),
          })
        }
      }
      return result
    } finally {
      inFlight.delete(scopedKey)
    }
  }

  return {
    handle,
    reset,
    setFault(partial) {
      faultConfig = { ...faultConfig, ...partial }
    },
    getFault() {
      return { ...faultConfig }
    },
    getState() {
      return clone(state)
    },
    openapi,
    metrics,
  }
}

export default createMockEngine
