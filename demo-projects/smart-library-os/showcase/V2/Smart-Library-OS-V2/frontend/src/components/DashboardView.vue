<template>
  <div class="dashboard-view">
    <!-- 全局筛选栏：Enter 或点击提交，也可切换下拉即时生效 -->
    <section class="panel filter-panel" aria-labelledby="global-filter-title">
      <div class="filter-head">
        <div>
          <h2 id="global-filter-title">全局组合筛选</h2>
          <p class="muted small">同一组筛选同时作用于馆藏总览、指标卡片、借阅趋势、热力图、排行与运营健康；按 Enter 提交。</p>
        </div>
        <div class="asof-badges">
          <el-tag type="warning" effect="dark">{{ dataLabelText }}（非真实个人/业务数据）</el-tag>
          <el-tag type="info" effect="plain" data-testid="asof-badge">数据截至 {{ asOfText }}</el-tag>
          <el-tag size="small" effect="plain">metricVersion: {{ metricVersionText }}</el-tag>
        </div>
      </div>

      <form class="filter-form" data-testid="global-filter-form" @submit.prevent="submitFilters">
        <label class="field">
          <span class="field-label">开始日期（含 startDate）</span>
          <el-input v-model="draft.startDate" placeholder="YYYY-MM-DD，可留空" clearable data-testid="filter-startDate" />
        </label>
        <label class="field">
          <span class="field-label">结束日期（不含 endDate）</span>
          <el-input v-model="draft.endDate" placeholder="YYYY-MM-DD，默认次日" clearable data-testid="filter-endDate" />
        </label>
        <label class="field">
          <span class="field-label">阅览区（馆内维度 zoneId）</span>
          <el-select
            v-model="draft.zoneId"
            clearable
            placeholder="全部阅览区"
            data-testid="filter-zoneId"
            @change="submitFilters"
          >
            <el-option v-for="z in dims?.zones || []" :key="z.zoneId" :label="`${z.zoneId} · ${z.name}`" :value="z.zoneId" />
          </el-select>
        </label>
        <label class="field">
          <span class="field-label">图书分类（一级 categoryId）</span>
          <el-select
            v-model="draft.categoryId"
            clearable
            placeholder="全部一级分类"
            data-testid="filter-categoryId"
            @change="submitFilters"
          >
            <el-option v-for="c in dims?.categories || []" :key="c.categoryId" :label="`${c.categoryId} · ${c.name}`" :value="c.categoryId" />
          </el-select>
        </label>
        <label class="field">
          <span class="field-label">读者类型（readerType）</span>
          <el-select
            v-model="draft.readerType"
            clearable
            placeholder="全部读者类型"
            data-testid="filter-readerType"
            @change="submitFilters"
          >
            <el-option value="student" label="student · 学生" />
            <el-option value="staff" label="staff · 教职工" />
            <el-option value="public" label="public · 社会公众" />
          </el-select>
        </label>
        <div class="filter-submit-cell">
          <el-button type="primary" native-type="submit" data-testid="apply-filter-btn">应用筛选 (Enter)</el-button>
          <el-button data-testid="reset-filter-btn" @click="resetFilters">恢复默认</el-button>
        </div>
      </form>

      <div class="preset-row">
        <span class="muted small">快捷对照组合：</span>
        <el-button size="small" plain type="primary" data-testid="preset-empty" @click="applyPresetEmpty">
          无结果组合（Z02 + 文学 + staff）
        </el-button>
        <el-button v-if="zeroZone" size="small" plain data-testid="preset-zero" @click="applyPresetZero">
          零分母阅览区：{{ zeroZone.groupLabel }}（{{ zeroZone.groupKey }} 无馆藏）
        </el-button>
        <el-button v-else-if="zoneInventory.status === 'error'" size="small" plain @click="loadZonePreset">
          重新核对无馆藏阅览区
        </el-button>
        <el-button size="small" plain @click="applyPresetZ01">阅览区 Z01 对照</el-button>
        <span v-if="activeFilterChips(state, dims).length" class="active-chips">
          <span v-for="chip in activeFilterChips(state, dims)" :key="chip" class="chip-static">{{ chip }}</span>
        </span>
      </div>

      <div v-if="isMock" class="fault-bar" data-testid="fault-bar">
        <div class="fault-controls">
          <strong>Mock 三态注入：</strong>
          <el-select
            :model-value="state.fault"
            size="small"
            class="fault-select"
            data-testid="fault-select"
            aria-label="Mock 故障注入类型"
            @update:model-value="(v: string) => emitState({ fault: v as FaultMode })"
          >
            <el-option value="none" label="正常响应（不注入）" />
            <el-option value="delay" label="本地延迟 1800ms（加载态）" />
            <el-option value="empty" label="注入空集（空态）" />
            <el-option value="500" label="注入 HTTP 500（错误态）" />
            <el-option value="timeout" label="注入超时（2.5s 后客户端中止）" />
          </el-select>
          <el-button size="small" @click="loadAll">手动重试</el-button>
        </div>
        <el-alert
          v-if="state.fault !== 'none'"
          type="warning"
          :closable="false"
          show-icon
          data-testid="fault-active-alert"
          :title="`正在注入：${faultLabel}。旧图表数据已被替换；切回“正常响应”后自动恢复并清除错误。`"
        />
      </div>
    </section>

    <!-- 指标卡片 -->
    <section id="section-cards" class="section-anchor" tabindex="-1">
      <div class="section-header">
        <h2>核心指标卡片</h2>
        <p class="muted small">数值直接来自 /analytics/cards（按时点/窗口/档案分组请求）。服务端判定不适用的条目显示“不适用”，绝不显示为 0；可下钻卡片点击核对 total。</p>
      </div>
      <div v-if="cards.status === 'loading'" class="panel kpi-loading" data-testid="cards-loading">
        <el-skeleton animated :rows="2" />
      </div>
      <div v-else-if="cards.status === 'error'" class="panel error-banner" role="alert" data-testid="cards-error">
        <strong>指标卡片加载失败（{{ cards.error?.code }}）</strong>
        <span>{{ explainError(cards.error) }}</span>
        <el-button size="small" type="primary" @click="loadAll">重试</el-button>
      </div>
      <div v-else-if="cards.status === 'empty' || !cards.data" class="panel inline-empty" data-testid="cards-empty">
        指标卡片返回空 items（注入空集或无定义指标）。<el-button size="small" @click="clearFault">恢复正常响应</el-button>
      </div>
      <div v-else class="kpi-grid" data-testid="kpi-grid">
        <template v-for="card in cards.data.items" :key="card.metricId">
          <button
            v-if="canDrillCard(card)"
            type="button"
            class="kpi-card kpi-button"
            :data-testid="`kpi-${card.metricId}`"
            data-item-status="OK"
            :aria-label="`${card.label}：${summarizeCard(card)} ${card.unit}，点击进入明细`"
            @click="drillCard(card)"
          >
            <span class="kpi-id mono">{{ card.metricId }}</span>
            <span class="kpi-label">{{ card.label }}</span>
            <span class="kpi-value">{{ summarizeCard(card) }} <small>{{ card.unit }}</small></span>
            <span class="kpi-foot">{{ cardTimeBasis(card) }} · 下钻 →</span>
          </button>
          <div
            v-else-if="card.status === 'FILTER_NOT_APPLICABLE'"
            class="kpi-card kpi-na"
            :data-testid="`kpi-${card.metricId}`"
            data-item-status="FILTER_NOT_APPLICABLE"
          >
            <span class="kpi-id mono">{{ card.metricId }}</span>
            <span class="kpi-label">{{ card.label }}</span>
            <span class="kpi-value na-value">不适用</span>
            <span class="kpi-foot">FILTER_NOT_APPLICABLE · 不适用参数：{{ (card.notApplicableFilters || []).join('、') || '—' }}（不伪造为 0）</span>
          </div>
          <div v-else class="kpi-card kpi-static" :data-testid="`kpi-${card.metricId}`" data-item-status="OK">
            <span class="kpi-id mono">{{ card.metricId }}</span>
            <span class="kpi-label">{{ card.label }}</span>
            <span class="kpi-value">{{ summarizeCard(card) }} <small>{{ card.unit }}</small></span>
            <span class="kpi-foot">{{ cardTimeBasis(card) }}</span>
            <span v-if="card.numerator !== null && card.denominator !== null" class="kpi-foot">
              分子 {{ card.numerator }} / 分母 {{ card.denominator }} · 比率不可直接下钻
            </span>
          </div>
        </template>
      </div>
    </section>

    <!-- 五个驾驶舱分区 -->
    <div class="dashboard-grid">
      <div id="section-inventory" class="section-anchor" tabindex="-1">
        <ChartBlock
          title="分区一 · 馆藏总览（状态分布）"
          subtitle="/inventory/summary · 时点库存，五态守恒，不将逾期单列为库存状态"
          kind="inventory"
          :loadable="inventory as Loadable<unknown>"
          :option="inventoryOption"
          :height="280"
          @retry="loadAll"
          @clear-fault="clearFault"
          @preset-clear="resetFilters"
          @chart-click="onInventoryClick"
          @chart-enter="onInventoryEnter"
        >
          <template #actions>
            <el-radio-group
              :model-value="state.groupBy"
              size="small"
              aria-label="库存分组维度"
              @update:model-value="(v: string | number | boolean | undefined) => emitState({ groupBy: String(v) as DashboardState['groupBy'] })"
            >
              <el-radio-button value="none">合计</el-radio-button>
              <el-radio-button value="zone">阅览区</el-radio-button>
              <el-radio-button value="category">分类</el-radio-button>
            </el-radio-group>
          </template>
          <template #footer>
            <div v-if="inventory.data" class="conservation-strip" data-testid="conservation-strip">
              <el-tag :type="inventory.data.conservation.balanced ? 'success' : 'danger'" size="small">
                守恒 {{ inventory.data.conservation.balanced ? '通过' : '异常' }}
              </el-tag>
              <span>
                全馆册件 {{ inventory.data.conservation.copyTotal }} = 五态之和 {{ inventory.data.conservation.sumOfStatuses }}；
                在借册 {{ inventory.data.conservation.onLoanCopyCount }} = 未结借阅 {{ inventory.data.conservation.openLoanCount }}
              </span>
            </div>
            <p v-if="inventoryStockNote" class="footer-hint" data-testid="inventory-stock-note">{{ inventoryStockNote }}</p>
          </template>
        </ChartBlock>
      </div>

      <div id="section-trend" class="section-anchor" tabindex="-1">
        <ChartBlock
          title="分区二 · 借阅趋势"
          subtitle="/analytics/trend · 左闭右开区间，点击数据桶下钻对应借出/归还明细"
          kind="trend"
          :loadable="trend as Loadable<unknown>"
          :option="trendOption"
          :height="280"
          @retry="loadAll"
          @clear-fault="clearFault"
          @preset-clear="resetFilters"
          @chart-click="onTrendClick"
          @chart-enter="onTrendEnter"
        >
          <template #actions>
            <el-radio-group
              :model-value="state.granularity"
              size="small"
              aria-label="趋势时间粒度"
              data-testid="granularity-switch"
              @update:model-value="(v: string | number | boolean | undefined) => emitState({ granularity: v === 'month' ? 'month' : 'day' })"
            >
              <el-radio-button value="day">按日</el-radio-button>
              <el-radio-button value="month">按月</el-radio-button>
            </el-radio-group>
          </template>
          <template #footer>
            <p class="footer-hint">提示：点击“借出册次”实线或“归还册次”虚线的数据点进入对应明细；键盘聚焦图表后按 Enter 下钻首个桶。</p>
          </template>
        </ChartBlock>
      </div>

      <div id="section-heatmap" class="section-anchor" tabindex="-1">
        <ChartBlock
          title="分区三 · 阅览区 × 星期热力图"
          subtitle="/analytics/heatmap · 借出册次（A-13 试运行粒度），点击单元格下钻并保留高亮"
          kind="heatmap"
          :loadable="heatmap as Loadable<unknown>"
          :option="heatmapOption"
          :height="300"
          @retry="loadAll"
          @clear-fault="clearFault"
          @preset-clear="resetFilters"
          @chart-click="onHeatmapClick"
          @chart-enter="onHeatmapEnter"
        >
          <template #footer>
            <div class="heatmap-footer">
              <span class="footer-hint">
                当前高亮：
                <strong v-if="state.hlZone && state.hlDay" data-testid="heatmap-highlight-label">
                  {{ zoneLabel(state.hlZone) }} · 星期{{ state.hlDay }}
                </strong>
                <span v-else>未选择单元格（点击或按 Enter 选择）</span>
              </span>
              <el-button v-if="state.hlZone || state.hlDay" size="small" text @click="clearHighlight">清除高亮</el-button>
            </div>
            <div class="chip-row" aria-label="热力图非零单元格键盘快捷下钻">
              <button
                v-for="cell in (heatmap.data?.items || []).slice(0, 8)"
                :key="`${cell.zoneId}-${cell.weekday}`"
                type="button"
                class="chip-btn"
                :class="{ selected: state.hlZone === cell.zoneId && state.hlDay === cell.weekday }"
                @click="drillHeatmapCell(cell.zoneId, cell.weekday, cell.loanOutCount)"
              >
                {{ zoneLabel(cell.zoneId) }} · 周{{ weekShort(cell.weekday) }}（{{ cell.loanOutCount }}）
              </button>
            </div>
          </template>
        </ChartBlock>
      </div>

      <div id="section-ranking" class="section-anchor" tabindex="-1">
        <ChartBlock
          title="分区四 · 热门分类排行"
          subtitle="/analytics/rankings/categories · 一级分类借出册次降序（试运行暂不做子类下钻，A-14）"
          kind="ranking"
          :loadable="ranking as Loadable<unknown>"
          :option="rankingOption"
          :height="260"
          @retry="loadAll"
          @clear-fault="clearFault"
          @preset-clear="resetFilters"
          @chart-click="onRankingClick"
          @chart-enter="onRankingEnter"
        >
          <template #footer>
            <div v-if="ranking.data" class="footer-hint">服务端返回排行 total（截断前全部分类合计）：{{ ranking.data.total }}</div>
            <div class="chip-row" aria-label="热门分类键盘下钻按钮">
              <button
                v-for="item in ranking.data?.items || []"
                :key="item.categoryId"
                type="button"
                class="chip-btn"
                :data-testid="`ranking-btn-${item.categoryId}`"
                @click="drillRanking(item.categoryId, item.categoryName)"
              >
                第 {{ item.rank }} 名 · {{ item.categoryName }}（{{ item.loanOutCount }}）→
              </button>
            </div>
          </template>
        </ChartBlock>
      </div>

      <div id="section-health" class="section-anchor" tabindex="-1">
        <ChartBlock
          title="分区五 · 运营健康与读者活跃"
          subtitle="/analytics/health · 比率由服务端按 4 位 HALF_UP 计算并返回分子分母，分母为 0 时为 null"
          kind="health"
          :loadable="health as Loadable<unknown>"
          :option="healthOption"
          :height="240"
          @retry="loadAll"
          @clear-fault="clearFault"
          @preset-clear="resetFilters"
          @chart-click="onHealthClick"
          @chart-enter="onHealthEnter"
        >
          <template #footer>
            <div v-if="health.data" class="health-ratios">
              <div v-for="item in health.data.items" :key="item.metricId" class="ratio-line">
                <template v-if="item.status === 'FILTER_NOT_APPLICABLE'">
                  <span>{{ item.label || HEALTH_LABEL[item.metricId] || item.metricId }}</span>
                  <el-tag size="small" type="info">不适用</el-tag>
                  <span class="muted">notApplicableFilters: {{ (item.notApplicableFilters || []).join('、') }}</span>
                </template>
                <template v-else>
                  <span>{{ item.label || HEALTH_LABEL[item.metricId] || item.metricId }}</span>
                  <strong>{{ formatRatio(item.value) }}</strong>
                  <button
                    v-if="numeratorMetricOf(item)"
                    type="button"
                    class="link-btn"
                    :data-testid="`health-drill-${item.metricId}`"
                    @click="drillHealth(item.metricId)"
                  >分子明细</button>
                  <span class="mono muted">{{ item.numerator ?? '—' }} / {{ item.denominator ?? '—' }}</span>
                </template>
              </div>
            </div>
            <div class="footer-hint">读者活跃（去重口径）：窗口内活跃读者以卡片 active_reader_count 为准，不对分类/月份桶求和。</div>
          </template>
        </ChartBlock>
      </div>

      <aside class="panel notes-panel">
        <h3>试运行范围与口径提示</h3>
        <ul>
          <li><strong>数据截至日来源：</strong>页面展示服务端返回的 <code>asOf</code> / <code>cutoffAt</code>（{{ asOfText }}），不使用浏览器系统日期推断逾期或在借。</li>
          <li><strong>两类逾期区分：</strong><code>overdue_open_loan_count</code> 为当前在借逾期（时点），<code>overdue_returned_count</code> 为窗口内逾期后归还（A-08）。</li>
          <li><strong>去重不跨桶相加：</strong>如活跃读者在 C01 与 C02 各有 2 人，但全馆整体去重为 3 人（指标目录陷阱样例）。</li>
          <li><strong>延期下钻（A-14）：</strong>子类→册件链路依赖分类层级数据，试运行仅开放一级分类→借出明细。</li>
        </ul>
      </aside>
    </div>

    <DetailPanel
      v-if="state.detailMetric"
      :state="state"
      @back="goBack"
      @page-change="onPageChange"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts/core'
import {
  api,
  API_MODE,
  explainError,
  type CardItem,
  type CardsData,
  type DatasetManifest,
  type Dimensions,
  type HealthData,
  type HeatmapData,
  type InventorySummary,
  type MetricId,
  type RankingData,
  type TrendData,
} from '../api'
import {
  buildHeatmapEChartsOption,
  buildInventoryOption,
  buildFlowCardsQuery,
  buildFlowHealthQuery,
  buildFlowQuery,
  buildProfileCardsQuery,
  buildStockCardsQuery,
  buildStockHealthQuery,
  buildStockInventoryQuery,
  buildRankingOption,
  buildTrendOption,
  buildHealthOption,
  closeDrillState,
  createLoadable,
  openDrillState,
  resolveChartDrill,
  resolveHeatmapDrill,
  runLoadable,
  summarizeCard,
  activeFilterChips,
  focusElementById,
  type DashboardState,
  type DrillSource,
  type FaultMode,
  type Loadable,
} from '../dashboard'
import { HEALTH_LABEL, WEEKDAY_LABEL, formatRatio } from '../labels'
import { METRIC_META } from '../generated/openapi-meta'
import ChartBlock from './ChartBlock.vue'
import DetailPanel from './DetailPanel.vue'

const props = defineProps<{
  state: DashboardState
  dataset: DatasetManifest | null
  dims: Dimensions | null
}>()

const emit = defineEmits<{
  update: [patch: Partial<DashboardState>, mode?: 'push' | 'replace']
}>()

const isMock = API_MODE === 'mock'

const cards: Loadable<CardsData> = reactive(createLoadable<CardsData>())
const inventory: Loadable<InventorySummary> = reactive(createLoadable<InventorySummary>())
// 按区分桶即使有维度筛选也会列出其他区的零行。因此预设只能使用独立的全馆查询。
const zoneInventory: Loadable<InventorySummary> = reactive(createLoadable<InventorySummary>())
let lastZoneFault: FaultMode | undefined
const zeroZone = computed(() => {
  const result = zoneInventory.data
  if (result?.groupBy !== 'zone' || result.filters?.zoneId || result.filters?.categoryId || result.filters?.readerType) return null
  return result.items.find(row => row.copyTotal === 0 && row.groupKey?.trim() && row.groupLabel?.trim()) || null
})
const trend: Loadable<TrendData> = reactive(createLoadable<TrendData>())
const heatmap: Loadable<HeatmapData> = reactive(createLoadable<HeatmapData>())
const ranking: Loadable<RankingData> = reactive(createLoadable<RankingData>())
const health: Loadable<HealthData> = reactive(createLoadable<HealthData>())

const draft = reactive({
  startDate: props.state.startDate,
  endDate: props.state.endDate,
  zoneId: props.state.zoneId,
  categoryId: props.state.categoryId,
  readerType: props.state.readerType,
})

watch(
  () => [props.state.startDate, props.state.endDate, props.state.zoneId, props.state.categoryId, props.state.readerType],
  () => {
    draft.startDate = props.state.startDate
    draft.endDate = props.state.endDate
    draft.zoneId = props.state.zoneId
    draft.categoryId = props.state.categoryId
    draft.readerType = props.state.readerType
  },
)

const dataLabelText = computed(() => cards.data?.dataLabel || props.dataset?.dataLabel || '模拟数据')
const asOfText = computed(() => cards.data?.asOf || inventory.data?.asOf || props.dataset?.cutoffAt || '读取中…')
const metricVersionText = computed(() => cards.data?.metricVersion || inventory.data?.metricVersion || '1.0.0-trial')

const inventoryOption = computed<EChartsCoreOption | null>(() =>
  inventory.data ? buildInventoryOption(inventory.data, props.state.groupBy) : null,
)
const trendOption = computed<EChartsCoreOption | null>(() => (trend.data ? buildTrendOption(trend.data) : null))
const heatmapOption = computed<EChartsCoreOption | null>(() =>
  heatmap.data ? buildHeatmapEChartsOption(heatmap.data, props.dims?.zones || [], props.state.hlZone, props.state.hlDay) : null,
)
const rankingOption = computed<EChartsCoreOption | null>(() => (ranking.data ? buildRankingOption(ranking.data) : null))
const healthOption = computed<EChartsCoreOption | null>(() => (health.data ? buildHealthOption(health.data) : null))

function faultOpt() {
  return { fault: props.state.fault }
}

const inventoryStockNote = computed(() => {
  const omitted: string[] = []
  if (props.state.startDate || props.state.endDate) omitted.push('时间窗口 startDate/endDate')
  if (props.state.readerType) omitted.push('readerType')
  if (!omitted.length) return ''
  return `时点库存按 asOf 口径汇总：${omitted.join('与')}对库存汇总不适用（契约 FILTER_NOT_APPLICABLE），因此未向库存端点发送这些参数；卡片中的逐条目适用性由服务端返回。库存请求仍随每次全局筛选变更同步重查。`
})

/** 时点/事件窗口由冻结指标定义区分；只用已返回的生效参数与时间边界，不能用界面草稿或 Mock 私有字段推断。 */
function cardTimeBasis(card: CardItem): string {
  const metric = METRIC_META[card.metricId]
  if (!metric) return '指标口径未核实'
  if (card.metricId === 'reader_type_count') return '读者档案（asOf）'
  if (!metric.filters.window) return '时点口径（asOf）'
  const filters = cards.data?.filters
  if (!filters?.endDate || !Array.isArray(card.appliedFilters)) return '窗口口径 · 日期未核实'
  const hasStart = card.appliedFilters.includes('startDate')
  const hasEnd = card.appliedFilters.includes('endDate')
  if ((hasStart && !filters.startDate) || (!hasStart && filters.startDate)) return '窗口口径 · 日期未核实'
  if (filters.startDate && hasEnd) return `窗口口径 · [${filters.startDate}, ${filters.endDate})`
  const start = filters.startDate ? `自 ${filters.startDate}（含）` : '起点不限'
  const end = hasEnd ? '截止' : '默认截止'
  return `窗口口径 · ${start} / ${end} ${filters.endDate}（不含）`
}

function mergeUniqueCards(responses: Array<CardsData['items']>): CardsData['items'] {
  const map = new Map<string, CardsData['items'][number]>()
  for (const list of responses) {
    for (const item of list || []) {
      if (!map.has(item.metricId)) map.set(item.metricId, item)
    }
  }
  return [...map.values()]
}

function loadAll() {
  const s = props.state
  const fo = faultOpt()
  void runLoadable(cards, 'cards', async () => {
    const [st, fl, pf] = await Promise.all([
      api.getAnalyticsCards(buildStockCardsQuery(s), fo),
      api.getAnalyticsCards(buildFlowCardsQuery(s), fo),
      api.getAnalyticsCards(buildProfileCardsQuery(s), fo),
    ])
    return {
      data: {
        metricVersion: fl.data.metricVersion,
        asOf: fl.data.asOf,
        dataLabel: fl.data.dataLabel,
        filters: fl.data.filters,
        items: mergeUniqueCards([st.data.items, fl.data.items, pf.data.items]),
      },
      url: [st.url, fl.url, pf.url].join('  |  '),
    }
  })
  const stockQuery = buildStockInventoryQuery(s)
  const stock = api.getInventorySummary(stockQuery, fo)
  void runLoadable(inventory, 'inventory', () => stock)
  const allZones = stockQuery.groupBy === 'zone' && !stockQuery.zoneId && !stockQuery.categoryId
  if (allZones || lastZoneFault !== fo.fault) {
    lastZoneFault = fo.fault
    // 首屏先完成主库存查询，避免冷库并发做两遍台账回放；主图同为全馆按区时直接共享。
    void runLoadable(zoneInventory, 'inventory', async () => {
      const first = await stock
      return allZones ? first : api.getInventorySummary({ groupBy: 'zone' }, fo)
    })
  }
  void runLoadable(trend, 'trend', async () => {
    const r = await api.getAnalyticsTrend(buildFlowQuery(s, { granularity: s.granularity }), fo)
    return { data: r.data, url: r.url }
  })
  void runLoadable(heatmap, 'heatmap', async () => {
    const r = await api.getAnalyticsHeatmap(buildFlowQuery(s), fo)
    return { data: r.data, url: r.url }
  })
  void runLoadable(ranking, 'ranking', async () => {
    const r = await api.getCategoryRanking(buildFlowQuery(s, { topN: 10 }), fo)
    return { data: r.data, url: r.url }
  })
  void runLoadable(health, 'health', async () => {
    const [st, fl] = await Promise.all([
      api.getOperationalHealth(buildStockHealthQuery(s), fo),
      api.getOperationalHealth(buildFlowHealthQuery(s), fo),
    ])
    return {
      data: {
        metricVersion: st.data.metricVersion,
        asOf: st.data.asOf,
        filters: fl.data.filters,
        items: mergeUniqueCards([st.data.items, fl.data.items]),
      },
      url: [st.url, fl.url].join('  |  '),
    }
  })
}

watch(
  () =>
    JSON.stringify([
      props.state.startDate,
      props.state.endDate,
      props.state.zoneId,
      props.state.categoryId,
      props.state.readerType,
      props.state.granularity,
      props.state.groupBy,
      props.state.fault,
    ]),
  () => loadAll(),
  { immediate: true },
)

function emitState(patch: Partial<DashboardState>, mode: 'push' | 'replace' = 'push') {
  emit('update', patch, mode)
}

function submitFilters() {
  emitState({
    startDate: draft.startDate.trim(),
    endDate: draft.endDate.trim(),
    zoneId: draft.zoneId || '',
    categoryId: draft.categoryId || '',
    readerType: draft.readerType || '',
    ...closeDrillPatch(true),
  })
}

function resetFilters() {
  emitState({
    startDate: '2026-11-01',
    endDate: '2026-12-01',
    zoneId: '',
    categoryId: '',
    readerType: '',
    fault: 'none',
    hlZone: '',
    hlDay: null,
    ...closeDrillPatch(false),
  })
}

function applyPresetEmpty() {
  emitState({
    startDate: '2026-11-01',
    endDate: '2026-12-01',
    zoneId: 'Z02',
    categoryId: 'C01',
    readerType: 'staff',
    fault: 'none',
    ...closeDrillPatch(true),
  })
}

function loadZonePreset() {
  return runLoadable(zoneInventory, 'inventory', () => api.getInventorySummary({ groupBy: 'zone' }, faultOpt()))
}

async function applyPresetZero() {
  const target = zeroZone.value?.groupKey
  if (!target) return
  const before = JSON.stringify(props.state)
  // 核对点击时的实际库存；若原区已有馆藏/筛选被手动更改，不套用旧值。
  await loadZonePreset()
  if (zeroZone.value?.groupKey !== target || JSON.stringify(props.state) !== before) return
  emitState({ zoneId: target, categoryId: '', readerType: '', fault: 'none', ...closeDrillPatch(false) })
}

function applyPresetZ01() {
  emitState({
    startDate: '2026-11-01',
    endDate: '2026-12-01',
    zoneId: 'Z01',
    categoryId: '',
    readerType: '',
    fault: 'none',
    ...closeDrillPatch(true),
  })
}

function closeDrillPatch(keepHighlight: boolean): Partial<DashboardState> {
  const c = closeDrillState(props.state, keepHighlight)
  return {
    detailMetric: c.detailMetric,
    drillSource: c.drillSource,
    drillLabel: '',
    drillCategory: '',
    drillZone: '',
    drillStatus: '',
    drillWeekday: null,
    expectedTotal: null,
    bucket: '',
    bucketEnd: '',
    page: 1,
    hlZone: c.hlZone,
    hlDay: c.hlDay,
  }
}

function clearFault() {
  emitState({ fault: 'none' })
}

function clearHighlight() {
  emitState({ hlZone: '', hlDay: null }, 'replace')
}

function openPatch(source: DrillSource, patch: Partial<DashboardState>) {
  // 从干净下钻上下文起步，避免上一个图表遗留 bucket/weekday/status 混入新下钻
  const cleanBase = closeDrillState(props.state, true)
  const merged = { ...cleanBase, ...patch }
  const next = openDrillState(merged, {
    detailMetric: (patch.detailMetric || 'loan_out_count') as MetricId,
    drillSource: source,
  })
  emit('update', next, 'push')
}

function canDrillCard(card: CardsData['items'][number]): boolean {
  return card.status !== 'FILTER_NOT_APPLICABLE' && Boolean(METRIC_META[card.metricId]?.drillable)
}

function drillCard(card: CardsData['items'][number]) {
  const expected = card.total !== null && card.total !== undefined ? card.total : typeof card.value === 'number' ? card.value : null
  openPatch('card', { detailMetric: card.metricId, drillLabel: `指标卡片：${card.label}`, expectedTotal: expected })
}

function onInventoryClick(params: any) {
  const statusKey = params?.data?.statusKey as string | undefined
  const groupKey = (params?.data?.groupKey as string | undefined) || ''
  const value = typeof params?.value === 'number' ? params.value : null
  const patch: Partial<DashboardState> = { expectedTotal: value }
  if (statusKey) {
    const label = Object.entries({ available: '在馆可借', on_loan: '借出中', lost: '遗失', damaged: '损坏', withdrawn: '已注销' }).find(([k]) => k === statusKey)?.[1] || statusKey
    if (statusKey === 'on_loan') patch.detailMetric = 'on_loan_copy_count'
    else {
      patch.detailMetric = 'copy_status_count'
      patch.drillStatus = statusKey
    }
    patch.drillLabel = `库存状态：${label}${props.state.groupBy !== 'none' ? `（${params.name || groupKey}）` : ''}`
    if (props.state.groupBy === 'zone' && groupKey && groupKey !== 'all') patch.drillZone = groupKey
    if (props.state.groupBy === 'category' && groupKey && groupKey !== 'all') patch.drillCategory = groupKey
  } else {
    patch.detailMetric = 'copy_total'
    patch.drillLabel = `库存分组：${params.name || '合计'}`
    if (props.state.groupBy === 'zone' && groupKey) patch.drillZone = groupKey
    if (props.state.groupBy === 'category' && groupKey) patch.drillCategory = groupKey
  }
  openPatch('inventory', patch)
}

function onInventoryEnter() {
  const statuses: Array<keyof InventorySummary['items'][number]['statusCounts']> = [
    'available',
    'on_loan',
    'lost',
    'damaged',
    'withdrawn',
  ]
  const sc = inventory.data?.items?.[0]?.statusCounts
  const first = statuses.find((s) => (sc ? sc[s] > 0 : false)) || 'available'
  onInventoryClick({ data: { statusKey: first }, value: sc ? sc[first] : 0, name: first })
}

function onTrendClick(params: any) {
  const p = params || {}
  const bucketStart = p.data?.bucketStart || p.name
  const val = typeof p.value === 'number' ? p.value : typeof p.data?.value === 'number' ? p.data.value : null
  const r = resolveChartDrill('trend', { ...p, value: val, data: { ...(p.data || {}), bucketStart, value: val } }, trend.data || undefined)
  if (r) openPatch(r.source, r.patch)
}

function onTrendEnter() {
  const item = trend.data?.items.find((i) => i.loanOutCount > 0) || trend.data?.items[0]
  if (item) onTrendClick({ name: item.bucketStart, seriesIndex: 0, value: item.loanOutCount, data: { bucketStart: item.bucketStart, value: item.loanOutCount } })
}

function onHeatmapClick(params: any) {
  const zoneId = params?.data?.zoneId
  const weekday = Number(params?.data?.weekday)
  if (!zoneId || !weekday) return
  const cellCount = Number(params?.data?.loanOutCount ?? params?.value?.[2] ?? 0)
  drillHeatmapCell(zoneId, weekday, cellCount)
}

function drillHeatmapCell(zoneId: string, weekday: number, knownCount?: number) {
  const cell = heatmap.data?.items.find((c) => c.zoneId === zoneId && c.weekday === weekday)
  const count = knownCount !== undefined && Number.isFinite(knownCount) ? knownCount : cell ? cell.loanOutCount : null
  openPatch('heatmap', { ...resolveHeatmapDrill(zoneId, weekday, zoneLabel(zoneId)), expectedTotal: count })
}

function onHeatmapEnter() {
  const first = heatmap.data?.items[0]
  if (first) drillHeatmapCell(first.zoneId, first.weekday, first.loanOutCount)
}

function onRankingClick(params: any) {
  const categoryId = params?.data?.categoryId
  if (!categoryId) return
  drillRanking(String(categoryId), params.data.categoryName || categoryId, params.data.value ?? params.value)
}

function drillRanking(categoryId: string, categoryName: string, knownCount?: number) {
  const row = ranking.data?.items.find((r) => r.categoryId === categoryId)
  const count = row ? row.loanOutCount : knownCount !== undefined && Number.isFinite(Number(knownCount)) ? Number(knownCount) : null
  openPatch('ranking', {
    detailMetric: 'loan_out_count',
    drillCategory: categoryId,
    drillLabel: `热门分类：${categoryName}`,
    expectedTotal: count,
  })
}

function onRankingEnter() {
  const first = ranking.data?.items[0]
  if (first) drillRanking(first.categoryId, first.categoryName, first.loanOutCount)
}

function numeratorMetricOf(item: CardsData['items'][number]): MetricId | null {
  return (METRIC_META[item.metricId]?.numeratorMetric as MetricId | null) || null
}

function drillHealth(metricId: string) {
  const item = health.data?.items.find((i) => i.metricId === metricId)
  const numId = numeratorMetricOf(item || ({ metricId } as CardsData['items'][number]))
  if (!numId) return
  openPatch('health', {
    detailMetric: numId,
    drillLabel: `${item?.label || HEALTH_LABEL[metricId] || metricId} · 分子明细`,
    expectedTotal: item?.numerator ?? null,
  })
}

function onHealthClick(params: any) {
  const raw = params?.data?.raw
  if (raw) drillHealth(raw.metricId)
}

function onHealthEnter() {
  const firstOk = health.data?.items.find((i) => i.status !== 'FILTER_NOT_APPLICABLE' && numeratorMetricOf(i))
  if (firstOk) drillHealth(firstOk.metricId)
}

function onPageChange(page: number, pageSize: number) {
  emitState({ page, pageSize }, 'push')
}

const lastSource = ref<DrillSource | ''>('')
watch(
  () => props.state.drillSource,
  (src) => {
    if (src) lastSource.value = src
  },
)

function goBack() {
  const targetSource = lastSource.value
  emitState(closeDrillPatch(true), 'push')
  void nextTick(() => {
    const map: Record<string, string> = {
      card: 'section-cards',
      trend: 'section-trend',
      heatmap: 'section-heatmap',
      ranking: 'section-ranking',
      inventory: 'section-inventory',
      health: 'section-health',
    }
    focusElementById(map[targetSource] || 'section-cards')
  })
}

function zoneLabel(id: string): string {
  return props.dims?.zones.find((z) => z.zoneId === id)?.name || id
}

function weekShort(wd: number): string {
  return (WEEKDAY_LABEL[wd - 1] || '').replace('周', '') || String(wd)
}

const faultLabels: Record<FaultMode, string> = {
  none: '无',
  delay: '本地延迟 1800ms',
  empty: '注入空集',
  '500': 'HTTP 500',
  timeout: '请求超时',
}
const faultLabel = computed(() => faultLabels[props.state.fault])

onMounted(() => {
  // 支持 URL 初始恢复时焦点不跳动，仅补充窗口 resize 由 EChartController 处理
  void nextTick()
})
onBeforeUnmount(() => {})
</script>
