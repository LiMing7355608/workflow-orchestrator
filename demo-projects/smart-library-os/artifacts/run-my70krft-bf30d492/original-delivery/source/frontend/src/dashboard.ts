/**
 * 驾驶舱与试运行 URL 状态、ECharts 渲染、三态与键盘交互核心模块。
 * 页面数值只来自 API 响应；本模块不做业务指标推导或分桶求和，只负责格式化与可视化映射。
 */
import * as echarts from 'echarts/core'
import { BarChart, HeatmapChart, LineChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsCoreOption } from 'echarts/core'
import type { MetricId, ReaderType } from './api'
import { ApiError } from './api'
import { COPY_STATUS_LABEL, HEALTH_LABEL, METRIC_LABEL, WEEKDAY_LABEL, readerTypeText } from './labels'
import type { CopyStatus, InventorySummary } from './api'
import type { CardsData, Dimensions, HealthData, HeatmapData, RankingData, TrendData } from './api'
import { FILTER_DIM_OF_PARAM, METRIC_META } from './generated/openapi-meta'

echarts.use([
  LineChart,
  BarChart,
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  TitleComponent,
  CanvasRenderer,
])

export type ViewKey = 'dashboard' | 'circulation' | 'books' | 'copies' | 'readers' | 'inventory'
export type DrillSource = 'card' | 'trend' | 'heatmap' | 'ranking' | 'inventory' | 'health'
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error'
export type ChartKind = 'cards' | 'inventory' | 'trend' | 'heatmap' | 'ranking' | 'health' | 'detail'

export const VIEW_KEYS: ViewKey[] = ['dashboard', 'circulation', 'books', 'copies', 'readers', 'inventory']
export const DRILL_SOURCES: DrillSource[] = ['card', 'trend', 'heatmap', 'ranking', 'inventory', 'health']
export const FAULT_KINDS = ['none', 'delay', 'empty', '500', 'timeout'] as const
export type FaultMode = (typeof FAULT_KINDS)[number]

export interface DashboardState {
  view: ViewKey
  startDate: string
  endDate: string
  zoneId: string
  categoryId: string
  readerType: string
  granularity: 'day' | 'month'
  groupBy: 'none' | 'status' | 'zone' | 'category'
  fault: FaultMode
  hlZone: string
  hlDay: number | null
  drillWeekday: number | null
  expectedTotal: number | null
  detailMetric: MetricId | ''
  drillSource: DrillSource | ''
  drillLabel: string
  drillCategory: string
  drillZone: string
  drillStatus: string
  bucket: string
  bucketEnd: string
  page: number
  pageSize: number
}

export const DEFAULT_FILTERS = {
  startDate: '2026-11-01',
  endDate: '2026-12-01',
  granularity: 'day' as const,
}

export function createDefaultDashboardState(): DashboardState {
  return {
    view: 'dashboard',
    startDate: DEFAULT_FILTERS.startDate,
    endDate: DEFAULT_FILTERS.endDate,
    zoneId: '',
    categoryId: '',
    readerType: '',
    granularity: DEFAULT_FILTERS.granularity,
    groupBy: 'none',
    fault: 'none',
    hlZone: '',
    hlDay: null,
    drillWeekday: null,
    expectedTotal: null,
    detailMetric: '',
    drillSource: '',
    drillLabel: '',
    drillCategory: '',
    drillZone: '',
    drillStatus: '',
    bucket: '',
    bucketEnd: '',
    page: 1,
    pageSize: 10,
  }
}

function validDateOr(value: string | null, fallback: string): string {
  if (!value) return fallback
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : fallback
}

/** 从 URL query 恢复全部筛选、下钻、分页、热力图高亮与 Mock 故障注入状态。 */
export function parseDashboardState(search: string | URLSearchParams): DashboardState {
  const sp = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search
  const s = createDefaultDashboardState()

  const view = sp.get('view') || ''
  if ((VIEW_KEYS as string[]).includes(view)) s.view = view as ViewKey

  s.startDate = sp.get('startDate') === '' ? '' : validDateOr(sp.get('startDate'), s.startDate)
  s.endDate = sp.get('endDate') === '' ? '' : validDateOr(sp.get('endDate'), s.endDate)
  s.zoneId = sp.get('zoneId') || ''
  s.categoryId = sp.get('categoryId') || ''
  s.readerType = sp.get('readerType') || ''

  const gran = sp.get('granularity')
  if (gran === 'month' || gran === 'day') s.granularity = gran
  const gb = sp.get('groupBy')
  if (gb === 'none' || gb === 'status' || gb === 'zone' || gb === 'category') s.groupBy = gb
  const fault = sp.get('fault') as FaultMode | null
  if (fault && (FAULT_KINDS as readonly string[]).includes(fault)) s.fault = fault

  s.hlZone = sp.get('hlZone') || ''
  const hlDay = Number(sp.get('hlDay'))
  if (Number.isInteger(hlDay) && hlDay >= 1 && hlDay <= 7) s.hlDay = hlDay
  const dw = Number(sp.get('drillWeekday'))
  if (Number.isInteger(dw) && dw >= 1 && dw <= 7) s.drillWeekday = dw

  const dm = sp.get('detailMetric') || ''
  const drillSource = (sp.get('drillSource') || '') as DrillSource
  if (dm && (DRILL_SOURCES as string[]).includes(drillSource)) {
    s.detailMetric = dm as MetricId
    s.drillSource = drillSource
    s.drillLabel = sp.get('drillLabel') || ''
    s.drillCategory = sp.get('drillCategory') || ''
    s.drillZone = sp.get('drillZone') || ''
    s.drillStatus = sp.get('drillStatus') || ''
    s.bucket = sp.get('bucket') || ''
    s.bucketEnd = sp.get('bucketEnd') || ''
  }

  const page = Number(sp.get('page'))
  const pageSize = Number(sp.get('pageSize'))
  if (Number.isInteger(page) && page >= 1) s.page = page
  if (Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 200) s.pageSize = pageSize
  const exp = sp.get('expectTotal')
  if (exp !== null && /^\d+$/.test(exp)) s.expectedTotal = Number(exp)
  return s
}

/** 序列化为干净的可分享 URL；默认值省略，复制到新标签页或刷新均可复现。 */
export function serializeDashboardState(state: DashboardState): string {
  const p = new URLSearchParams()
  const d = createDefaultDashboardState()
  if (state.view !== d.view) p.set('view', state.view)
  if (state.startDate !== d.startDate) p.set('startDate', state.startDate)
  if (state.endDate !== d.endDate) p.set('endDate', state.endDate)
  if (state.zoneId) p.set('zoneId', state.zoneId)
  if (state.categoryId) p.set('categoryId', state.categoryId)
  if (state.readerType) p.set('readerType', state.readerType)
  if (state.granularity !== d.granularity) p.set('granularity', state.granularity)
  if (state.groupBy !== d.groupBy) p.set('groupBy', state.groupBy)
  if (state.fault !== 'none') p.set('fault', state.fault)
  if (state.hlZone) p.set('hlZone', state.hlZone)
  if (state.hlDay !== null) p.set('hlDay', String(state.hlDay))
  if (state.detailMetric && state.drillWeekday !== null) p.set('drillWeekday', String(state.drillWeekday))
  if (state.detailMetric && state.expectedTotal !== null) p.set('expectTotal', String(state.expectedTotal))
  if (state.detailMetric && state.drillSource) {
    p.set('detailMetric', state.detailMetric)
    p.set('drillSource', state.drillSource)
    if (state.drillLabel) p.set('drillLabel', state.drillLabel)
    if (state.drillCategory) p.set('drillCategory', state.drillCategory)
    if (state.drillZone) p.set('drillZone', state.drillZone)
    if (state.drillStatus) p.set('drillStatus', state.drillStatus)
    if (state.bucket) p.set('bucket', state.bucket)
    if (state.bucketEnd) p.set('bucketEnd', state.bucketEnd)
  }
  if (state.page !== 1) p.set('page', String(state.page))
  if (state.pageSize !== d.pageSize) p.set('pageSize', String(state.pageSize))
  const qs = p.toString()
  return qs ? `?${qs}` : ''
}

export function syncDashboardUrl(state: DashboardState, mode: 'push' | 'replace' = 'push'): string {
  const search = serializeDashboardState(state)
  const url = `${window.location.pathname}${search}`
  if (mode === 'push') window.history.pushState({ trial: true }, '', url)
  else window.history.replaceState({ trial: true }, '', url)
  return url
}

export function toApiFilters(state: DashboardState) {
  return {
    startDate: state.startDate || null,
    endDate: state.endDate || null,
    zoneId: state.zoneId || null,
    categoryId: state.categoryId || null,
    readerType: (state.readerType || null) as ReaderType | null,
  }
}

/** 组装明细分页请求：只包含契约声明且对该 detailMetric 适用的参数（避免 422 FILTER_NOT_APPLICABLE）。 */
export function buildDetailQuery(state: DashboardState): Record<string, string | number> {
  const q: Record<string, string | number> = { page: state.page, pageSize: state.pageSize }
  const meta = state.detailMetric ? METRIC_META[state.detailMetric] : undefined
  const f = meta?.filters || { window: true, zoneId: true, categoryId: true, readerType: true, bucket: true, weekday: true, status: true }
  const allowF = (paramName: string) => {
    const dim = FILTER_DIM_OF_PARAM[paramName]
    return dim ? Boolean(f[dim]) : false
  }
  if (allowF('startDate') && state.startDate) q.startDate = state.startDate
  if (allowF('endDate') && state.endDate) q.endDate = state.endDate
  const zone = state.drillZone || state.zoneId
  const cat = state.drillCategory || state.categoryId
  if (allowF('zoneId') && zone) q.zoneId = zone
  if (allowF('categoryId') && cat) q.categoryId = cat
  if (allowF('readerType') && state.readerType) q.readerType = state.readerType
  if (f.bucket && state.bucket) q.bucket = state.bucket
  if (f.bucket && state.bucketEnd) q.bucketEnd = state.bucketEnd
  if (f.weekday && state.drillWeekday !== null) q.weekday = state.drillWeekday
  if (f.status && state.drillStatus) q.status = state.drillStatus
  return q
}

/** 库存时点端点：只传 zoneId/categoryId/groupBy（readerType 与时间窗对其不适用，契约规定会 422）。 */
export function buildStockInventoryQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { groupBy: state.groupBy }
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  return q
}

/** 流量类单指标端点（trend / heatmap / ranking 的 5 个全局参数全部适用且已声明）。 */
export function buildFlowQuery(state: DashboardState, extra: Record<string, string | number> = {}): Record<string, string | number> {
  const q: Record<string, string | number> = { ...extra }
  if (state.startDate) q.startDate = state.startDate
  if (state.endDate) q.endDate = state.endDate
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  if (state.readerType) q.readerType = state.readerType
  return q
}

export const STOCK_CARD_IDS: MetricId[] = [
  'copy_total',
  'on_loan_copy_count',
  'open_loan_count',
  'overdue_open_loan_count',
  'overdue_open_reader_count',
]
export const FLOW_CARD_IDS: MetricId[] = [
  'loan_out_count',
  'return_count',
  'overdue_returned_count',
  'returned_on_time_count',
  'active_reader_count',
  'loans_per_active_reader',
]
export const PROFILE_CARD_IDS: MetricId[] = ['reader_type_count']

/** 按 metrics.yaml dashboardComposition 分组调用复合 cards（时点组不传时间窗；不适用条目由服务端返回 status）。 */
export function buildStockCardsQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { metricIds: STOCK_CARD_IDS.join(',') }
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  if (state.readerType) q.readerType = state.readerType
  return q
}

export function buildFlowCardsQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { metricIds: FLOW_CARD_IDS.join(',') }
  if (state.startDate) q.startDate = state.startDate
  if (state.endDate) q.endDate = state.endDate
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  if (state.readerType) q.readerType = state.readerType
  return q
}

export function buildProfileCardsQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { metricIds: PROFILE_CARD_IDS.join(',') }
  if (state.readerType) q.readerType = state.readerType
  return q
}

export function buildStockHealthQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { metricIds: 'on_loan_rate,overdue_open_rate' }
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  if (state.readerType) q.readerType = state.readerType
  return q
}

export function buildFlowHealthQuery(state: DashboardState): Record<string, string> {
  const q: Record<string, string> = { metricIds: 'return_on_time_rate' }
  if (state.startDate) q.startDate = state.startDate
  if (state.endDate) q.endDate = state.endDate
  if (state.zoneId) q.zoneId = state.zoneId
  if (state.categoryId) q.categoryId = state.categoryId
  if (state.readerType) q.readerType = state.readerType
  return q
}

export function openDrillState(
  state: DashboardState,
  patch: Partial<DashboardState> & { detailMetric: MetricId; drillSource: DrillSource },
): DashboardState {
  return {
    ...state,
    ...patch,
    detailMetric: patch.detailMetric,
    drillSource: patch.drillSource,
    page: 1,
  }
}

/** 返回上级：清除下钻与分页参数，保留全局筛选；keepHighlight 时保留热力图高亮（I-4）。 */
export function closeDrillState(state: DashboardState, keepHighlight = true): DashboardState {
  return {
    ...state,
    detailMetric: '',
    drillSource: '',
    drillLabel: '',
    drillCategory: '',
    drillZone: '',
    drillStatus: '',
    drillWeekday: null,
    expectedTotal: null,
    bucket: '',
    bucketEnd: '',
    page: 1,
    hlZone: keepHighlight ? state.hlZone : '',
    hlDay: keepHighlight ? state.hlDay : null,
  }
}

export function activeFilterChips(state: DashboardState, dims?: Dimensions | null): string[] {
  const chips: string[] = []
  const zoneName = (id: string) => dims?.zones.find((z) => z.zoneId === id)?.name || id
  const catName = (id: string) => dims?.categories.find((c) => c.categoryId === id)?.name || id
  chips.push(`区间 [${state.startDate || '不限'}, ${state.endDate || '默认'}）`)
  chips.push(`阅览区：${state.zoneId ? zoneName(state.zoneId) : '全部'}`)
  chips.push(`分类：${state.categoryId ? catName(state.categoryId) : '全部'}`)
  chips.push(`读者类型：${state.readerType ? readerTypeText(state.readerType) : '全部'}`)
  return chips
}

export function drillTitle(state: DashboardState): string {
  if (state.drillLabel) return state.drillLabel
  if (!state.detailMetric) return ''
  return METRIC_LABEL[state.detailMetric] || state.detailMetric
}

// ───────────────────────── 三态管理 ─────────────────────────

export interface Loadable<T> {
  status: LoadStatus
  data: T | null
  error: ApiError | null
  lastRequestUrl: string
}

export function createLoadable<T>(): Loadable<T> {
  return { status: 'idle', data: null, error: null, lastRequestUrl: '' }
}

const loadSeq = new WeakMap<object, number>()

export function isChartDataEmpty(kind: ChartKind, data: unknown): boolean {
  if (!data) return true
  const d = data as { items?: any[]; conservation?: { copyTotal?: number } }
  const items = Array.isArray(d.items) ? d.items : []
  switch (kind) {
    case 'inventory':
      return items.length === 0 || items.every((i) => Number(i.copyTotal || 0) === 0)
    case 'trend':
    case 'heatmap':
    case 'ranking':
      return items.length === 0
    case 'health':
      return items.length === 0 || items.every((i) => i.status === 'FILTER_NOT_APPLICABLE' || i.value === null || i.denominator === 0)
    case 'detail':
      return Number((d as { total?: number }).total || 0) === 0
    case 'cards':
    default:
      return items.length === 0
  }
}

export function emptyStateMessage(kind: ChartKind): string {
  switch (kind) {
    case 'health':
      return '当前筛选下比率分母均为 0（或所有比率条目为 FILTER_NOT_APPLICABLE），服务端未给出可绘制比率，不伪造 0 值。'
    case 'inventory':
      return '当前筛选下没有馆藏册（copyTotal 为 0），可切换阅览区或清除分类筛选。'
    case 'detail':
      return '当前筛选与下钻条件下无匹配明细（total = 0），返回 200 空集而非错误。'
    default:
      return '当前筛选条件下无业务记录（空集）。可点击“清空筛选”或切换其他阅览区/分类。'
  }
}

export async function runLoadable<T>(
  target: Loadable<T>,
  kind: ChartKind,
  fetcher: () => Promise<{ data: T; url?: string }>,
): Promise<void> {
  const seq = (loadSeq.get(target) || 0) + 1
  loadSeq.set(target, seq)
  target.status = 'loading'
  target.error = null
  // 不保留旧数据冒充新数据（B-26、I-7）；加载与错误期间由状态视图替换图表。
  target.data = null
  try {
    const result = await fetcher()
    if (loadSeq.get(target) !== seq) return
    target.data = result.data
    target.lastRequestUrl = result.url || ''
    target.status = isChartDataEmpty(kind, result.data) ? 'empty' : 'ready'
  } catch (err) {
    if (loadSeq.get(target) !== seq) return
    target.data = null
    target.error = err instanceof ApiError ? err : new ApiError({ message: String(err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
    target.status = 'error'
  }
}

// ───────────────────────── ECharts 配置与控制器 ─────────────────────────

export const CHART_PALETTE = ['#0072b2', '#e69f00', '#009e73', '#cc79a7', '#56b4e9', '#d55e00']
const TEXT_DARK = '#233047'
const AXIS_LINE = '#8a99b0'

function baseOption(): EChartsCoreOption {
  return {
    backgroundColor: '#ffffff',
    color: CHART_PALETTE,
    textStyle: { color: TEXT_DARK, fontSize: 12, fontFamily: '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif' },
    tooltip: {
      confine: true,
      renderMode: 'richText',
      backgroundColor: '#ffffff',
      borderColor: '#b8c4d6',
      textStyle: { color: '#17233b' },
    },
    legend: { top: 0, textStyle: { color: TEXT_DARK }, itemWidth: 14, itemHeight: 10 },
    grid: { left: 16, right: 24, top: 42, bottom: 12, containLabel: true },
  }
}

function axisCommon() {
  return {
    axisLine: { lineStyle: { color: AXIS_LINE } },
    axisLabel: { color: TEXT_DARK },
    splitLine: { lineStyle: { color: '#e4eaf3' } },
  }
}

export interface ChartClickPayload {
  metricId: MetricId
  label: string
  data?: Record<string, unknown>
}

export function buildInventoryOption(summary: InventorySummary, groupBy: DashboardState['groupBy']): EChartsCoreOption {
  const opt = baseOption()
  const statuses: CopyStatus[] = ['available', 'on_loan', 'lost', 'damaged', 'withdrawn']
  if (groupBy === 'none' && summary.items[0]) {
    const item = summary.items[0]
    return {
      ...opt,
      tooltip: { ...(opt.tooltip as object), trigger: 'axis' },
      legend: { show: false },
      xAxis: { type: 'category', data: statuses.map((s) => COPY_STATUS_LABEL[s]), ...axisCommon() },
      yAxis: { type: 'value', minInterval: 1, ...axisCommon() },
      series: [
        {
          name: '册件数',
          type: 'bar',
          barMaxWidth: 46,
          data: statuses.map((s, i) => ({
            value: item.statusCounts[s] ?? 0,
            statusKey: s,
            groupKey: 'all',
            itemStyle: { color: ['#009e73', '#0072b2', '#d55e00', '#e69f00', '#6b778c'][i] },
          })),
          label: { show: true, position: 'top', color: TEXT_DARK },
        },
      ],
    }
  }
  const labels = summary.items.map((i) => i.groupLabel)
  return {
    ...opt,
    tooltip: { ...(opt.tooltip as object), trigger: 'axis' },
    xAxis: { type: 'category', data: labels, ...axisCommon(), axisLabel: { color: TEXT_DARK, interval: 0 } },
    yAxis: { type: 'value', minInterval: 1, ...axisCommon() },
    series: statuses.map((s) => ({
      name: COPY_STATUS_LABEL[s],
      type: 'bar',
      stack: groupBy === 'none' || groupBy === 'status' ? undefined : 'total',
      data: summary.items.map((item) => ({
        value: item.statusCounts[s] || 0,
        groupKey: item.groupKey,
        groupLabel: item.groupLabel,
        statusKey: s,
      })),
    })),
  }
}

export function buildTrendOption(trend: TrendData): EChartsCoreOption {
  const opt = baseOption()
  return {
    ...opt,
    tooltip: { ...(opt.tooltip as object), trigger: 'axis' },
    legend: { ...(opt.legend as object), data: ['借出册次', '归还册次'] },
    xAxis: { type: 'category', data: trend.items.map((i) => i.bucketStart), boundaryGap: false, ...axisCommon(), axisLabel: { color: TEXT_DARK, interval: 'auto', rotate: trend.items.length > 12 ? 35 : 0 } },
    yAxis: { type: 'value', minInterval: 1, ...axisCommon() },
    series: [
      {
        name: '借出册次',
        type: 'line',
        symbolSize: 10,
        lineStyle: { width: 3 },
        data: trend.items.map((i) => ({ value: i.loanOutCount, bucketStart: i.bucketStart })),
      },
      {
        name: '归还册次',
        type: 'line',
        symbolSize: 10,
        lineStyle: { width: 3, type: 'dashed' },
        data: trend.items.map((i) => ({ value: i.returnCount, bucketStart: i.bucketStart })),
      },
    ],
  }
}

export function buildHeatmapOption(heatmap: HeatmapData, zones: Dimensions['zones'], hlZone = '', hlDay: number | null = null): EChartsCoreOption {
  return buildHeatmapEChartsOption(heatmap, zones, hlZone, hlDay)
}

export function buildHeatmapEChartsOption(heatmap: HeatmapData, zones: Dimensions['zones'], hlZone: string, hlDay: number | null): EChartsCoreOption {
  const zoneList = zones.length
    ? zones
    : [...new Set(heatmap.items.map((i) => i.zoneId))]
        .sort()
        .map((zoneId) => ({ zoneId, name: zoneId }))
  const zoneIndex = new Map(zoneList.map((z, idx) => [z.zoneId, idx]))
  const cellData = heatmap.items
    .filter((i) => zoneIndex.has(i.zoneId))
    .map((i) => ({
      value: [i.weekday - 1, zoneIndex.get(i.zoneId) || 0, i.loanOutCount],
      zoneId: i.zoneId,
      weekday: i.weekday,
    }))
  const maxVal = Math.max(1, ...heatmap.items.map((i) => i.loanOutCount))
  return {
    ...baseOption(),
    tooltip: {
      renderMode: 'richText',
      position: 'top',
      backgroundColor: '#ffffff',
      borderColor: '#b8c4d6',
      textStyle: { color: '#17233b' },
      formatter: (p: any) => `${zoneList[p.value[1]]?.name || ''} · ${WEEKDAY_LABEL[p.value[0]]}\n借出册次：${p.value[2]}`,
    },
    grid: { left: 16, right: 24, top: 16, bottom: 64, containLabel: true },
    xAxis: { type: 'category', data: WEEKDAY_LABEL, splitArea: { show: true }, ...axisCommon() },
    yAxis: { type: 'category', data: zoneList.map((z) => z.name), splitArea: { show: true }, axisLabel: { color: TEXT_DARK, interval: 0 }, axisLine: { lineStyle: { color: AXIS_LINE } } },
    visualMap: {
      min: 0,
      max: maxVal,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      textStyle: { color: TEXT_DARK },
      inRange: { color: ['#f2f6fc', '#d6e6ff', '#a9ccff', '#79adff'] },
    },
    series: [
      {
        name: '借出册次',
        type: 'heatmap',
        data: cellData.map((d) => ({
          ...d,
          itemStyle:
            hlZone && d.zoneId === hlZone && hlDay === d.weekday
              ? { borderColor: '#b42318', borderWidth: 4, shadowBlur: 0 }
              : { borderColor: '#ffffff', borderWidth: 2 },
        })),
        label: { show: true, color: '#17233b', fontWeight: 'bold' },
        emphasis: { itemStyle: { borderColor: '#17233b', borderWidth: 2 } },
      },
    ],
  }
}

export function buildRankingOption(ranking: RankingData): EChartsCoreOption {
  const opt = baseOption()
  const items = [...ranking.items].reverse()
  return {
    ...opt,
    tooltip: { ...(opt.tooltip as object), trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 16, right: 44, top: 16, bottom: 16, containLabel: true },
    xAxis: { type: 'value', minInterval: 1, ...axisCommon() },
    yAxis: { type: 'category', data: items.map((i) => i.categoryName), axisLabel: { color: TEXT_DARK, interval: 0 }, axisLine: { lineStyle: { color: AXIS_LINE } } },
    series: [
      {
        name: '借出册次',
        type: 'bar',
        barMaxWidth: 28,
        itemStyle: { color: '#0072b2' },
        label: { show: true, position: 'right', color: TEXT_DARK, fontWeight: 'bold' },
        data: items.map((i) => ({ value: i.loanOutCount, categoryId: i.categoryId, categoryName: i.categoryName })),
      },
    ],
  }
}

export function buildHealthOption(health: HealthData): EChartsCoreOption {
  const opt = baseOption()
  const order: MetricId[] = ['on_loan_rate', 'overdue_open_rate', 'return_on_time_rate']
  const map = new Map(health.items.map((i) => [i.metricId, i]))
  const rows = order
    .map((id) => map.get(id))
    .filter((x): x is HealthData['items'][number] => Boolean(x && x.status !== 'FILTER_NOT_APPLICABLE' && x.value !== null))
  return {
    ...opt,
    tooltip: {
      ...(opt.tooltip as object),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (ps: any) => {
        const first = Array.isArray(ps) ? ps[0] : ps
        const raw = first?.data?.raw
        if (!raw) return ''
        const pct = raw.value === null ? 'null' : `${(raw.value * 100).toFixed(2)}%`
        return `${raw.label || raw.metricId}\n比率：${pct}\n分子 / 分母：${raw.numerator ?? '—'} / ${raw.denominator ?? '—'}`
      },
    },
    grid: { left: 16, right: 64, top: 16, bottom: 16, containLabel: true },
    xAxis: { type: 'value', min: 0, max: 100, axisLabel: { color: TEXT_DARK, formatter: '{value}%' }, splitLine: { lineStyle: { color: '#e4eaf3' } }, axisLine: { lineStyle: { color: AXIS_LINE } } },
    yAxis: {
      type: 'category',
      data: rows.map((r) => (r.label || HEALTH_LABEL[r.metricId] || r.metricId).slice(0, 6)),
      axisLabel: { color: TEXT_DARK, interval: 0 },
      axisLine: { lineStyle: { color: AXIS_LINE } },
    },
    series: [
      {
        name: '比率（%）',
        type: 'bar',
        barMaxWidth: 26,
        itemStyle: { color: '#009e73' },
        label: { show: true, position: 'right', color: TEXT_DARK, formatter: (p: any) => (p.data.raw.value === null ? 'null' : `${(p.data.raw.value * 100).toFixed(2)}%`) },
        data: rows.map((r) => ({ value: r.value === null ? 0 : Math.round(r.value * 10000) / 100, raw: r, numeratorMetric: METRIC_META[r.metricId]?.numeratorMetric })),
      },
    ],
  }
}

/** 从 ECharts click params 解析每张图的下钻意图；返回 null 表示该点不可下钻。 */
export function resolveChartDrill(kind: ChartKind, params: any, trend?: TrendData): { patch: Partial<DashboardState>; source: DrillSource } | null {
  if (kind === 'inventory') {
    const statusKey = params?.data?.statusKey as string | undefined
    const groupKey = params?.data?.groupKey as string | undefined
    const status = statusKey || (params?.name && Object.keys(COPY_STATUS_LABEL).find((k) => COPY_STATUS_LABEL[k as CopyStatus] === params.name))
    if (status && ['available', 'on_loan', 'lost', 'damaged', 'withdrawn'].includes(status)) {
      const isLoan = status === 'on_loan'
      return {
        source: 'inventory',
        patch: {
          detailMetric: isLoan ? 'on_loan_copy_count' : 'copy_status_count',
          drillStatus: isLoan ? '' : status,
          drillLabel: `库存状态：${COPY_STATUS_LABEL[status as CopyStatus]}`,
        },
      }
    }
    if (groupKey && groupKey !== 'all') {
      return { source: 'inventory', patch: { detailMetric: 'copy_total', drillLabel: `库存分组：${params.name || groupKey}` } }
    }
    return { source: 'inventory', patch: { detailMetric: 'copy_total', drillLabel: '馆藏册总数明细' } }
  }
  if (kind === 'trend' && trend) {
    const bucketStart = params?.data?.bucketStart || params?.name
    if (!bucketStart) return null
    const isReturn = params?.seriesIndex === 1
    const gran = trend.granularity
    const bucketEnd = gran === 'month' ? nextMonthStart(String(bucketStart)) : addOneDay(String(bucketStart))
    return {
      source: 'trend',
      patch: {
        detailMetric: isReturn ? 'return_count' : 'loan_out_count',
        bucket: String(bucketStart),
        bucketEnd: gran === 'month' ? String(bucketEnd) : '',
        drillLabel: `${isReturn ? '归还' : '借出'}趋势桶 ${bucketStart}${gran === 'month' ? '（月）' : '（日）'}`,
        expectedTotal: typeof params?.value === 'number' ? params.value : null,
      },
    }
  }
  if (kind === 'ranking') {
    const categoryId = params?.data?.categoryId
    if (!categoryId) return null
    return {
      source: 'ranking',
      patch: { detailMetric: 'loan_out_count', drillCategory: String(categoryId), drillLabel: `热门分类：${params.data.categoryName || categoryId}` },
    }
  }
  return null
}

export function resolveHeatmapDrill(zoneId: string, weekday: number, zoneLabel?: string): Partial<DashboardState> {
  return {
    detailMetric: 'loan_out_count',
    drillSource: 'heatmap',
    drillZone: zoneId,
    drillWeekday: weekday,
    hlZone: zoneId,
    hlDay: weekday,
    drillLabel: `热力图单元格：${zoneLabel || zoneId} · ${WEEKDAY_LABEL[weekday - 1] || weekday}`,
  }
}

/** 纯历法日加减，不构造 Date 对象、不读取机器时钟（G-11 / V-15）。 */
export function addOneDay(day: string): string {
  const totalDays = Math.round(Date.parse(`${day}T00:00:00.000Z`) / 86_400_000) + 1
  const days = totalDays + 719468
  const era = Math.floor(days / 146097)
  const doe = days - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const yy = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const dd = doy - Math.floor((153 * mp + 2) / 5) + 1
  const mm = mp + (mp < 10 ? 3 : -9)
  return `${yy + (mm <= 2 ? 1 : 0)}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
}

function nextMonthStart(day: string): string {
  const y = Number(day.slice(0, 4))
  const m = Number(day.slice(5, 7))
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

export type EChartInstance = ReturnType<typeof echarts.init>

export class EChartController {
  private instance: EChartInstance | null = null
  private observer: ResizeObserver | null = null

  constructor(el: HTMLElement, onClick?: (params: any) => void) {
    this.instance = echarts.init(el, undefined, { renderer: 'canvas' })
    if (onClick) this.instance.on('click', onClick)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.instance?.resize())
      this.observer.observe(el)
    }
  }

  setOption(option: EChartsCoreOption) {
    if (!this.instance) return
    // notMerge: true 即可完整替换配置；避免在悬停时 clear() 销毁 tooltip DOM 引发空节点写入
    this.instance.setOption(option, { notMerge: true, lazyUpdate: false })
  }

  clear() {
    if (!this.instance) return
    this.instance.dispatchAction({ type: 'hideTip' })
    this.instance.clear()
  }

  resize() {
    this.instance?.resize()
  }

  dispose() {
    this.observer?.disconnect()
    this.observer = null
    this.instance?.dispose()
    this.instance = null
  }
}

// ───────────────────────── 键盘交互 ─────────────────────────

/** Element Plus 下拉层展开时，Esc 优先交给下拉组件自身处理。 */
export function isElementOverlayOpen(): boolean {
  const selectors = ['.el-select-dropdown', '.el-picker-panel']
  for (const sel of selectors) {
    const nodes = document.querySelectorAll<HTMLElement>(sel)
    for (const node of nodes) {
      const style = window.getComputedStyle(node)
      if (style.display !== 'none' && style.visibility !== 'hidden' && node.getBoundingClientRect().width > 0) {
        return true
      }
    }
  }
  return false
}

export function isPlainEnter(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey
}

export function attachDashboardKeyboard(options: {
  isDrillOpen: () => boolean
  onEscape: () => void
}): () => void {
  const listener = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if (!options.isDrillOpen()) return
    if (isElementOverlayOpen()) return
    event.preventDefault()
    event.stopPropagation()
    options.onEscape()
  }
  window.addEventListener('keydown', listener)
  return () => window.removeEventListener('keydown', listener)
}

export function focusElementById(id: string): void {
  requestAnimationFrame(() => {
    const el = document.getElementById(id)
    if (el) el.focus({ preventScroll: false })
  })
}

export function cardMetricLabel(id: MetricId): string {
  return METRIC_LABEL[id] || id
}

export function summarizeCard(card: CardsData['items'][number]): string {
  if (card.status === 'FILTER_NOT_APPLICABLE') return '不适用'
  if (card.value === null) return '—'
  if (card.unit === '比率') return `${(card.value * 100).toFixed(2)}%`
  if (Math.abs(card.value - Math.round(card.value)) > 1e-6) return String(card.value)
  return String(card.value)
}
