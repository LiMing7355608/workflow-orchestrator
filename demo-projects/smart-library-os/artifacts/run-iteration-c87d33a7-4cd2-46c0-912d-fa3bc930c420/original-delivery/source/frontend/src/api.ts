import type { components } from './generated/openapi-types'
import { OPENAPI_QUERY_PARAMS } from './generated/openapi-meta'

export type Schemas = components['schemas']
export type Book = Schemas['Book']
export type CreateBook = Schemas['CreateBook']
export type Copy = Schemas['Copy']
export type CopyStatus = Schemas['CopyStatus']
export type CopyTransition = Schemas['CopyTransition']
export type CopyTransitionResult = Schemas['CopyTransitionResult']
export type DatasetManifest = Schemas['DatasetManifest']
export type DetailPage = Schemas['DetailPage']
export type DrillFilters = Schemas['DrillFilters']
export type Dimensions = Schemas['Dimensions']
export type Filters = Schemas['Filters']
export type InventorySummary = Schemas['InventorySummary']
export type Loan = Schemas['Loan']
export type LoanStatus = Schemas['LoanStatus']
export type MetricId = Schemas['MetricId']
export type Reader = Schemas['Reader']
export type ReaderType = Schemas['ReaderType']
export type ErrorBody = Schemas['Error']

/** OpenAPI MetricCard（含 status / errorCode / appliedFilters / notApplicableFilters / total）。 */
export type CardItem = Schemas['MetricCard'] & { windowApplied?: boolean }

export interface CardsData {
  metricVersion: string
  asOf: string
  dataLabel: string
  filters: Filters
  items: CardItem[]
}

export interface TrendData {
  metricVersion: string
  asOf: string
  filters: Filters
  granularity: 'day' | 'month'
  totals: { loanOutCount: number; returnCount: number }
  items: Array<{ bucketStart: string; loanOutCount: number; returnCount: number }>
}

export interface HeatmapData {
  metricVersion: string
  asOf: string
  filters: Filters
  metricId: 'loan_out_count'
  total: number
  items: Array<{ zoneId: string; weekday: number; loanOutCount: number }>
}

export interface RankingData {
  metricVersion: string
  asOf: string
  filters: Filters
  metricId: 'category_loan_count'
  total: number
  items: Array<{ rank: number; categoryId: string; categoryName: string; loanOutCount: number }>
}

export interface HealthData {
  metricVersion: string
  asOf: string
  filters: Filters
  items: CardItem[]
}

export interface PageData<T> {
  total: number
  page: number
  pageSize: number
  items: T[]
}

export type FaultKind = 'none' | 'delay' | 'empty' | '500' | 'timeout'
export type QueryValue = string | number | boolean | null | undefined
export type QueryParams = Record<string, QueryValue>
export type ApiErrorKind = 'http' | 'network' | 'timeout'

/**
 * 经协商提案的客户端请求超时预算（详见 visual-trial.md §4.4 与 interaction-trial.md）：
 * - 常规查询默认 3000 ms（G-7 汇总 p95≤500ms、明细 p95≤300ms、首屏数据 p95≤2s 的余量上限），
 *   可用环境变量 VITE_REQUEST_TIMEOUT_MS 覆盖（500..120000 ms）。
 * - 超时预算只用于发现“长时间未响应/疑似性能不足或挂起”，不是性能通过门槛；
 *   触发超时代表未收到服务端 HTTP 响应，与后端返回 5xx 错误响应明确区分。
 */
function parseTimeoutBudget(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 500 && n <= 120000 ? Math.round(n) : 3000
}

export const REQUEST_TIMEOUT_BUDGET_MS = parseTimeoutBudget(import.meta.env.VITE_REQUEST_TIMEOUT_MS)
export const TIMEOUT_FAULT_BUDGET_MS = 2500

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string
  readonly details: Record<string, unknown> | null
  readonly kind: ApiErrorKind
  readonly timeoutBudgetMs: number | null
  readonly elapsedMs: number | null

  constructor(opts: {
    message: string
    status: number
    code: string
    requestId: string
    details?: Record<string, unknown> | null
    kind?: ApiErrorKind
    timeoutBudgetMs?: number | null
    elapsedMs?: number | null
  }) {
    super(opts.message)
    this.name = 'ApiError'
    this.status = opts.status
    this.code = opts.code
    this.requestId = opts.requestId
    this.details = opts.details ?? null
    this.kind = opts.kind ?? 'http'
    this.timeoutBudgetMs = opts.timeoutBudgetMs ?? null
    this.elapsedMs = opts.elapsedMs ?? null
  }

  get isConflict(): boolean {
    return this.status === 409
  }
}

export type ErrorCategory =
  | 'server-5xx'
  | 'client-timeout'
  | 'network-unreachable'
  | 'filter-na'
  | 'not-drillable'
  | 'conflict-409'
  | 'validation-422'
  | 'not-found-404'
  | 'other'

export function getErrorCategory(err: unknown): ErrorCategory {
  const e =
    err instanceof ApiError
      ? err
      : new ApiError({ message: String(err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
  if (e.code === 'FILTER_NOT_APPLICABLE') return 'filter-na'
  if (e.code === 'METRIC_NOT_DRILLABLE') return 'not-drillable'
  if (e.kind === 'timeout' || e.code === 'REQUEST_TIMEOUT') return 'client-timeout'
  if (e.kind === 'network' || e.code === 'NETWORK_UNREACHABLE') return 'network-unreachable'
  if (e.status >= 500) return 'server-5xx'
  if (e.status === 409) return 'conflict-409'
  if (e.status === 422) return 'validation-422'
  if (e.status === 404) return 'not-found-404'
  return 'other'
}

export function errorCategoryLabel(err: unknown): string {
  switch (getErrorCategory(err)) {
    case 'server-5xx':
      return '后端 5xx 错误响应（已收到 HTTP 响应）'
    case 'client-timeout':
      return '客户端超时超预算（未收到 HTTP 响应，疑似性能不足或挂起）'
    case 'network-unreachable':
      return '网络/连接不可达（服务未启动或连接被重置）'
    case 'filter-na':
      return '服务端不支持该筛选/下钻维度（FILTER_NOT_APPLICABLE）'
    case 'not-drillable':
      return '该指标不支持明细下钻（METRIC_NOT_DRILLABLE）'
    case 'conflict-409':
      return '业务状态冲突（HTTP 409，数据未变更）'
    case 'validation-422':
      return '请求参数校验错误（HTTP 422）'
    case 'not-found-404':
      return '资源不存在（HTTP 404）'
    default:
      return '请求失败'
  }
}

export const API_MODE: 'mock' | 'real' = import.meta.env.VITE_API_MODE === 'real' ? 'real' : 'mock'
export const API_BASE = (import.meta.env.VITE_API_BASE || '/api/v1').replace(/\/$/, '')

let keyCounter = 0

export function makeIdempotencyKey(prefix = 'ui'): string {
  keyCounter += 1
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${keyCounter}-${Math.random().toString(36).slice(2, 12)}`
}

/** 将筛选编码为候选 query；真正发出前还会经 OpenAPI 声明参数白名单过滤。 */
export function encodeFilters(filters: Partial<Filters>, extra: QueryParams = {}): QueryParams {
  const out: QueryParams = {}
  if (filters.startDate) out.startDate = filters.startDate
  if (filters.endDate) out.endDate = filters.endDate
  if (filters.zoneId) out.zoneId = filters.zoneId
  if (filters.categoryId) out.categoryId = filters.categoryId
  if (filters.readerType) out.readerType = filters.readerType
  for (const [k, v] of Object.entries(extra)) {
    if (v !== null && v !== undefined && v !== '') out[k] = v
  }
  return out
}

function matchOpenApiTemplate(path: string): string | null {
  const clean = path.split('?')[0].replace(/^\/api\/v1/, '')
  if (Object.prototype.hasOwnProperty.call(OPENAPI_QUERY_PARAMS, clean)) return clean
  for (const template of Object.keys(OPENAPI_QUERY_PARAMS)) {
    if (!template.includes('{')) continue
    const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, '[^/]+')}$`)
    if (pattern.test(clean)) return template
  }
  return null
}

/** 仅保留 OpenAPI 该端点声明的 query 参数，契约外参数一律拦截不发送。 */
export function filterDeclaredQuery(path: string, query?: QueryParams): { params: QueryParams; dropped: string[] } {
  const template = matchOpenApiTemplate(path)
  const declared = new Set(template ? OPENAPI_QUERY_PARAMS[template] || [] : [])
  const params: QueryParams = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue
    if (declared.has(key)) params[key] = value
    else dropped.push(key)
  }
  return { params, dropped }
}

function buildUrl(path: string, query?: QueryParams, fault: FaultKind = 'none'): string {
  const fullPath = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`
  const { params: clean, dropped } = filterDeclaredQuery(path, query)
  if (dropped.length) {
    console.warn(`[trial-api] 已拦截契约未声明参数（未发送）：${dropped.join(',')} @ ${path}`)
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(clean)) params.set(key, String(value))

  if (API_MODE === 'mock') {
    if (fault === 'delay') params.set('__delay', '1800')
    if (fault === 'empty') params.set('__empty', '1')
    if (fault === '500') params.set('__status', '500')
    if (fault === 'timeout') params.set('__timeout', '1')
  }
  const qs = params.toString()
  return `${fullPath}${qs ? `?${qs}` : ''}`
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: QueryParams
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
  timeoutMs?: number
  fault?: FaultKind
}

export interface ApiResult<T> {
  data: T
  status: number
  replayed: boolean
  url: string
  metricVersion?: string
  asOf?: string
}

function extractError(json: unknown, status: number): ApiError {
  const err = (json as ErrorBody | null)?.error
  if (err && typeof err.code === 'string') {
    return new ApiError({
      message: err.message,
      status,
      code: err.code,
      requestId: err.requestId || 'unknown',
      details: (err.details as Record<string, unknown> | null | undefined) ?? null,
      kind: 'http',
    })
  }
  return new ApiError({
    message: `服务端返回 HTTP ${status} 错误响应（非标准 Error 错误体）`,
    status,
    code: status >= 500 ? `HTTP_${status}_ERROR` : 'INVALID_ERROR_BODY',
    requestId: 'unknown',
    kind: 'http',
  })
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const method = options.method || 'GET'
  const fault = options.fault || 'none'
  const timeoutMs = options.timeoutMs ?? (fault === 'timeout' ? TIMEOUT_FAULT_BUDGET_MS : REQUEST_TIMEOUT_BUDGET_MS)
  const controller = new AbortController()
  let timedOut = false
  const startedAt = performance.now()
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const externalSignal = options.signal
  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET') {
    headers['Idempotency-Key'] = options.idempotencyKey || makeIdempotencyKey('w')
  }

  const url = buildUrl(path, options.query, fault)
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    })
    const elapsed = Math.round(performance.now() - startedAt)
    let json: unknown = null
    const text = await res.text()
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      throw new ApiError({
        message: `服务端响应不是合法 JSON（HTTP ${res.status}）`,
        status: res.status,
        code: 'INVALID_JSON_RESPONSE',
        requestId: res.headers.get('x-request-id') || 'unknown',
        kind: 'http',
      })
    }
    if (!res.ok) {
      const apiErr = extractError(json, res.status)
      apiErr.details && (apiErr.details.elapsedMs = elapsed)
      throw apiErr
    }
    const body = (json || {}) as T & { metricVersion?: string; asOf?: string }
    return {
      data: body,
      status: res.status,
      replayed: res.headers.get('idempotent-replayed') === 'true',
      url,
      metricVersion: typeof body.metricVersion === 'string' ? body.metricVersion : undefined,
      asOf: typeof body.asOf === 'string' ? body.asOf : undefined,
    }
  } catch (err) {
    if (err instanceof ApiError) throw err
    const elapsed = Math.round(performance.now() - startedAt)
    if (timedOut) {
      throw new ApiError({
        message: `客户端请求超过 ${timeoutMs} ms 超时预算未收到 HTTP 响应（已中止连接，耗时 ${elapsed} ms）`,
        status: 0,
        code: 'REQUEST_TIMEOUT',
        requestId: 'client-timeout',
        details: {
          timeoutMs,
          budgetMs: timeoutMs,
          elapsedMs: elapsed,
          url,
          failureOrigin: 'client-timeout-budget-exceeded（非服务端 5xx 响应）',
        },
        kind: 'timeout',
        timeoutBudgetMs: timeoutMs,
        elapsedMs: elapsed,
      })
    }
    if (controller.signal.aborted) {
      throw new ApiError({
        message: '请求被主动取消（非服务端错误）',
        status: 0,
        code: 'REQUEST_ABORTED',
        requestId: 'client-abort',
        kind: 'network',
        elapsedMs: elapsed,
      })
    }
    throw new ApiError({
      message: '未能建立 HTTP 连接（连接被拒绝/重置或网络不可达，未收到任何 HTTP 状态码）',
      status: 0,
      code: 'NETWORK_UNREACHABLE',
      requestId: 'client-network',
      details: { cause: String((err as Error)?.message || err), failureOrigin: 'connection-failed（非服务端 5xx 响应）' },
      kind: 'network',
      elapsedMs: elapsed,
    })
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err
  return new ApiError({
    message: String((err as Error)?.message || err || '未知错误'),
    status: 0,
    code: 'UNKNOWN_ERROR',
    requestId: 'unknown',
  })
}

/** 稳定错误码与错误类别的中文解释；严格区分后端 5xx、客户端超时预算、网络不可达和筛选不适用。 */
export function explainError(err: unknown): string {
  const e = toApiError(err)
  switch (e.code) {
    case 'FILTER_NOT_APPLICABLE': {
      const detail = e.details as { parameter?: string; notApplicableParameters?: string[]; metricId?: string } | null
      const params = detail?.notApplicableParameters?.join('、') || detail?.parameter || '部分参数'
      const mid = detail?.metricId ? `（指标 ${detail.metricId}）` : ''
      return `服务端判定参数「${params}」对当前端点或指标${mid}不适用（FILTER_NOT_APPLICABLE）。按契约“不适用不等于忽略”，服务端整体返回 422 而不静默丢弃参数，因此未产生可对比的明细 total。请调整不适用维度或确认前后端指标目录版本一致。`
    }
    case 'METRIC_NOT_DRILLABLE':
      return '该指标（如比率或排行汇总指标）按契约不提供明细下钻（METRIC_NOT_DRILLABLE），服务端返回 422。请改下钻其分子或分母指标（例如用借出册次或分类借出明细核对）。'
    case 'COPY_NOT_AVAILABLE':
      return '该馆藏册当前不在可借状态（可能已被借出、遗失、损坏或注销）。请刷新馆藏册列表后重试。'
    case 'READER_RESTRICTED':
      return '该读者处于馆员设置的受限状态。逾期不会自动限制读者；可在“读者档案”中解除受限后重试。'
    case 'READER_LIMIT_REACHED':
      return '读者当前在借数量已达到可借上限。请先归还部分图书或调整读者可借上限档案。'
    case 'LOAN_ALREADY_RETURNED':
      return '该借阅单已经归还，重复归还被拒绝且业务数据未发生变化。'
    case 'ILLEGAL_TRANSITION':
      return '当前册件状态不允许执行此操作（例如在借册不能直接登记损坏或注销），数据未改变。'
    case 'BOOK_ISBN_DUPLICATE':
      return 'ISBN 已存在，编目被唯一约束拒绝。'
    case 'COPY_BARCODE_DUPLICATE':
      return '馆藏册条码已存在，请使用全局唯一条码。'
    case 'READER_CARD_DUPLICATE':
      return '读者证号已存在，请使用唯一证号。'
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return '同一幂等键已用于不同请求体，已按冲突拒绝；请使用新幂等键提交新业务。'
    case 'IDEMPOTENCY_IN_PROGRESS':
      return '相同幂等键的请求仍在处理中，本次并发请求被拒绝，未产生重复记录。'
    case 'BUSINESS_TIME_OUT_OF_RANGE':
      return '业务时间晚于数据集截止时刻 2026-11-30T23:59:59+08:00，已被拒绝且未写入。'
    case 'SNAPSHOT_RANGE_EXCEEDED':
      return '筛选终点晚于允许的快照区间（endDate 最大为 2026-12-01）。'
    case 'VALIDATION_ERROR':
      return '参数校验未通过（422 VALIDATION_ERROR）。若是未声明参数或指标不适用，服务端分别返回 VALIDATION_ERROR / FILTER_NOT_APPLICABLE；请核对参数名、格式与契约版本。'
    case 'NOT_FOUND':
      return '请求的资源不存在（404 NOT_FOUND），请核对 ID。'
    case 'REQUEST_TIMEOUT':
      return `客户端超时（未收到服务端任何 HTTP 状态码，绝非 HTTP 5xx 响应）：已等待超过超时预算 ${e.timeoutBudgetMs ?? (e.details?.timeoutMs as number) ?? REQUEST_TIMEOUT_BUDGET_MS} ms 后由浏览器中止连接。这通常说明后端聚合/查询耗时超过预算（性能不足）、请求阻塞，或正在注入超时延迟；仅凭客户端超时无法判定是后端性能问题还是挂起故障，请对照后端请求日志/耗时记录确认。要验证“后端主动失败”，请使用 HTTP 500 注入或停止后端。`
    case 'NETWORK_UNREACHABLE':
      return '连接层失败（未收到 HTTP 响应，区别于后端 5xx 响应和客户端超时）：本机 API 服务未启动、已停止或连接被重置。请确认本地服务运行状态或检查 VITE_API_BASE 配置后重试。'
    default:
      if (e.status >= 500) {
        return `已收到后端返回的 HTTP ${e.status} 错误响应（服务端明确报告失败，非客户端超时）：属于后端内部错误或主动注入的 5xx 故障，请凭 requestId（${e.requestId}）核查服务端日志；恢复后端后点击“重试请求”即可清除本错误态。`
      }
      return e.message
  }
}

export const api = {
  getHealth: (opts?: RequestOptions) => apiRequest<{ status: string; contractVersion: string }>('/health', opts),
  getDataset: (opts?: RequestOptions) => apiRequest<DatasetManifest>('/meta/dataset', opts),
  getDimensions: (opts?: RequestOptions) => apiRequest<Dimensions>('/meta/dimensions', opts),

  listBooks: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<PageData<Book>>('/books', { ...opts, query }),
  createBook: (body: CreateBook, idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Book>('/books', { ...opts, method: 'POST', body, idempotencyKey }),

  listCopies: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<PageData<Copy>>('/copies', { ...opts, query }),
  getCopy: (copyId: string, opts?: RequestOptions) =>
    apiRequest<Copy>(`/copies/${encodeURIComponent(copyId)}`, opts),
  registerCopy: (body: Schemas['RegisterCopy'], idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Copy>('/copies', { ...opts, method: 'POST', body, idempotencyKey }),
  transitionCopy: (copyId: string, body: CopyTransition, idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<CopyTransitionResult>(
      `/copies/${encodeURIComponent(copyId)}/transitions`,
      { ...opts, method: 'POST', body, idempotencyKey },
    ),

  listReaders: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<PageData<Reader>>('/readers', { ...opts, query }),
  createReader: (body: Schemas['CreateReader'], idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Reader>('/readers', { ...opts, method: 'POST', body, idempotencyKey }),
  setReaderRestriction: (readerId: string, body: Schemas['ReaderRestriction'], idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Reader>(
      `/readers/${encodeURIComponent(readerId)}/restriction`,
      { ...opts, method: 'PUT', body, idempotencyKey },
    ),

  listLoans: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<PageData<Loan>>('/loans', { ...opts, query }),
  checkoutLoan: (body: Schemas['Checkout'], idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Loan>('/loans', { ...opts, method: 'POST', body, idempotencyKey }),
  returnLoan: (loanId: string, body: Schemas['Return'], idempotencyKey?: string, opts?: RequestOptions) =>
    apiRequest<Loan>(`/loans/${encodeURIComponent(loanId)}/return`, { ...opts, method: 'POST', body, idempotencyKey }),

  getInventorySummary: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<InventorySummary>('/inventory/summary', { ...opts, query }),
  getAnalyticsCards: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<CardsData>('/analytics/cards', { ...opts, query }),
  getAnalyticsTrend: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<TrendData>('/analytics/trend', { ...opts, query }),
  getAnalyticsHeatmap: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<HeatmapData>('/analytics/heatmap', { ...opts, query }),
  getCategoryRanking: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<RankingData>('/analytics/rankings/categories', { ...opts, query }),
  getOperationalHealth: (query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<HealthData>('/analytics/health', { ...opts, query }),
  getMetricDetail: (metricId: MetricId, query?: QueryParams, opts?: RequestOptions) =>
    apiRequest<DetailPage>(`/analytics/details/${encodeURIComponent(metricId)}`, { ...opts, query }),
}
