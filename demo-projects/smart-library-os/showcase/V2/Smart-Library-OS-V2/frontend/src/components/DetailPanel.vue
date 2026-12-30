<template>
  <section id="drill-detail-panel" class="panel detail-panel" tabindex="-1" aria-labelledby="drill-heading">
    <div class="detail-head">
      <div>
        <div class="detail-kicker">下钻明细 · {{ sourceLabel }}</div>
        <h3 id="drill-heading">{{ drillTitle(state) }}</h3>
      </div>
      <div class="detail-actions">
        <el-button size="small" @click="$emit('back')">返回上级 (Esc)</el-button>
      </div>
    </div>

    <div class="meta-strip">
      <el-tag size="small" effect="plain" type="primary">metricId: {{ state.detailMetric }}</el-tag>
      <el-tag v-if="detail.data" size="small" effect="plain">metricVersion: {{ detail.data.metricVersion }}</el-tag>
      <el-tag v-if="detail.data" size="small" type="info" effect="plain">数据截至 asOf：{{ detail.data.asOf }}</el-tag>
      <el-tag size="small" type="success" effect="plain" data-testid="detail-total">
        total = {{ detail.data ? detail.data.total : '…' }}
      </el-tag>
      <el-tag
        v-if="state.expectedTotal !== null"
        size="small"
        effect="plain"
        :type="detail.data && detail.data.total === state.expectedTotal ? 'success' : 'warning'"
        data-testid="detail-expect-total"
      >
        图表/卡片参考值 = {{ state.expectedTotal }}（{{ detail.data && detail.data.total === state.expectedTotal ? '一致' : '待核对/不一致' }}）
      </el-tag>
    </div>

    <!-- 严格只回显服务端响应中的 filters；不混入任何本地 state -->
    <div class="filter-echo" data-testid="server-filter-echo">
      <span class="echo-label">服务端筛选回显（仅响应 filters）：</span>
      <template v-if="detail.data?.filters">
        <code v-for="entry in serverFilterEntries" :key="entry[0]">{{ entry[0] }}={{ entry[1] === null || entry[1] === undefined || entry[1] === '' ? 'null' : entry[1] }}</code>
      </template>
      <span v-else class="muted">{{ detail.status === 'loading' ? '请求中…' : '尚无服务端 filters 回显' }}</span>
    </div>

    <!-- 单独展示服务端 drill 字段；同样严格来自响应 -->
    <div v-if="detail.data" class="filter-echo drill-echo" data-testid="server-drill-echo">
      <span class="echo-label">服务端下钻回显（响应 drill）：</span>
      <template v-if="serverDrill">
        <code v-for="entry in serverDrillEntries" :key="entry[0]">{{ entry[0] }}={{ entry[1] === null || entry[1] === undefined || entry[1] === '' ? 'null' : entry[1] }}</code>
      </template>
      <span v-else class="na-text" data-testid="missing-drill-echo">服务端响应未包含 drill 字段（可能尚未实现修订后契约的下钻回显）</span>
    </div>

    <!-- 当后端忽略下钻维度 / 未回显 drill / 返回 total 与图表值不符时，明确告警而非冒充一致 -->
    <div v-if="consistencyWarnings.length && detail.data" class="consistency-alerts" data-testid="detail-consistency-warning" role="alert">
      <el-alert
        v-for="(w, idx) in consistencyWarnings"
        :key="idx"
        type="warning"
        :closable="false"
        show-icon
        class="mb-2"
        :title="w.title"
        :description="w.detail"
      />
    </div>

    <div v-if="detail.status === 'loading'" class="chart-state loading-state" data-testid="detail-loading" aria-live="polite">
      <div class="loading-indicator">
        <span class="spinner" aria-hidden="true" />
        <strong>正在分页加载明细…</strong>
      </div>
    </div>

    <!-- 契约定义的“不支持”响应（422 FILTER_NOT_APPLICABLE / METRIC_NOT_DRILLABLE）：专门提示，而非通用报错或不一致 total -->
    <div
      v-else-if="detail.status === 'error' && isUnsupportedError"
      class="chart-state na-state"
      data-testid="detail-unsupported-notice"
      :data-error-code="detail.error?.code"
      role="status"
    >
      <div class="state-title">{{ errorCategoryLabel(detail.error) }}</div>
      <p class="state-desc">{{ explainError(detail.error) }}</p>
      <p class="mono">code: {{ detail.error?.code }} · HTTP {{ detail.error?.status }} · requestId: {{ detail.error?.requestId }}</p>
      <div class="state-actions">
        <el-button size="small" type="primary" @click="$emit('back')">返回上级重新选择下钻</el-button>
        <el-button size="small" @click="load">重试</el-button>
      </div>
    </div>

    <div
      v-else-if="detail.status === 'error'"
      class="chart-state error-state"
      data-testid="detail-error"
      :data-error-kind="detailErrorCategory"
      role="alert"
    >
      <div class="state-title">明细请求失败</div>
      <p>
        <el-tag size="small" :type="detailErrorCategory === 'client-timeout' ? 'warning' : 'danger'">
          {{ errorCategoryLabel(detail.error) }}
        </el-tag>
      </p>
      <p class="state-desc">{{ explainError(detail.error) }}</p>
      <p class="mono">code: {{ detail.error?.code }} · HTTP {{ detail.error?.status }} · requestId: {{ detail.error?.requestId }}</p>
      <div class="state-actions">
        <el-button size="small" type="primary" @click="load">重试明细</el-button>
        <el-button size="small" @click="$emit('back')">返回上级</el-button>
      </div>
    </div>

    <template v-else>
      <div v-if="!detail.data?.items?.length" class="inline-empty" data-testid="detail-empty">
        <strong>空明细：total = 0</strong> · 服务端返回 total 为 0、items 为空数组（HTTP 200）。若上方有回显告警，请以告警说明为准核对服务端下钻参数支持情况。
      </div>
      <div v-else class="table-wrap">
        <el-table :data="detail.data.items" size="small" stripe border max-height="420" style="width: 100%">
          <el-table-column
            v-for="col in columns"
            :key="col.prop"
            :prop="col.prop"
            :label="col.label"
            :min-width="col.minWidth"
            show-overflow-tooltip
          >
            <template #default="scope">
              <el-tag v-if="col.prop === 'status'" size="small" :type="statusTagType(scope.row.status)">
                {{ statusLabel(scope.row.status) }}
              </el-tag>
              <span v-else>{{ formatCell(scope.row[col.prop], col.prop) }}</span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div class="pagination-row">
        <span class="muted">分页参数来自 URL，排序与筛选由服务端响应决定（上方回显完全取自响应 filters / drill）</span>
        <el-pagination
          background
          layout="sizes, prev, pager, next, total"
          :total="detail.data?.total || 0"
          :current-page="state.page"
          :page-size="state.pageSize"
          :page-sizes="[5, 10, 20, 50]"
          data-testid="detail-pagination"
          @current-change="(p: number) => $emit('pageChange', p, state.pageSize)"
          @size-change="(s: number) => $emit('pageChange', 1, s)"
        />
      </div>
    </template>

    <div v-if="detail.lastRequestUrl" class="request-foot mono" :title="detail.lastRequestUrl">实际请求：{{ detail.lastRequestUrl }}</div>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import {
  api,
  errorCategoryLabel,
  explainError,
  getErrorCategory,
  type DetailPage,
  type MetricId,
} from '../api'
import {
  buildDetailQuery,
  drillTitle,
  runLoadable,
  type DashboardState,
  type Loadable,
} from '../dashboard'
import { COPY_STATUS_LABEL, COPY_STATUS_TAG, LOAN_STATUS_LABEL, LOAN_STATUS_TAG, readerTypeText } from '../labels'

const props = defineProps<{
  state: DashboardState
}>()

defineEmits<{
  back: []
  pageChange: [page: number, pageSize: number]
}>()

const detail: Loadable<DetailPage> = reactive({ status: 'idle', data: null, error: null, lastRequestUrl: '' })

const sourceLabelMap: Record<string, string> = {
  card: '指标卡片',
  trend: '借阅趋势',
  heatmap: '星期 × 阅览区热力图',
  ranking: '热门分类排行',
  inventory: '馆藏总览',
  health: '运营健康比率',
}

const sourceLabel = computed(() => sourceLabelMap[props.state.drillSource] || '驾驶舱')

const detailErrorCategory = computed(() => getErrorCategory(detail.error))
const isUnsupportedError = computed(() => detailErrorCategory.value === 'filter-na' || detailErrorCategory.value === 'not-drillable')

/** 严格来自响应对象，绝不合并本地 state */
const serverFilterEntries = computed<Array<[string, unknown]>>(() => Object.entries(detail.data?.filters || {}))
const serverDrill = computed<Record<string, unknown> | null>(() => {
  const d = detail.data as (DetailPage & { drill?: Record<string, unknown> }) | null
  return d && d.drill && typeof d.drill === 'object' ? d.drill : null
})
const serverDrillEntries = computed<Array<[string, unknown]>>(() => Object.entries(serverDrill.value || {}))

/** 校验请求与响应的一致性（比较过程不写回回显区） */
const consistencyWarnings = computed(() => {
  const d = detail.data
  if (!d) return []
  const out: Array<{ title: string; detail: string }> = []
  const sent = buildDetailQuery(props.state)
  const sd = serverDrill.value
  const unconfirmed: string[] = []
  for (const key of ['bucket', 'bucketEnd', 'weekday', 'status']) {
    if (sent[key] === undefined) continue
    const got = sd ? sd[key] : undefined
    if (got === undefined || got === null || String(got) !== String(sent[key])) {
      unconfirmed.push(`${key}：请求 ${String(sent[key])}，服务端回显 ${got === undefined || got === null ? 'null' : String(got)}`)
    }
  }
  if (unconfirmed.length) {
    out.push({
      title: '服务端未确认按请求的下钻维度过滤（drill 回显缺失或不一致）',
      detail: `当前后端可能没有实现修订契约的下钻参数，因此下列明细 total 不能视为已按该维度过滤：${unconfirmed.join('；')}。修订后预期：服务端 drill 回显与请求一致且 total 等于所点图表值。`,
    })
  }

  const filterMismatches: string[] = []
  for (const key of ['startDate', 'endDate', 'zoneId', 'categoryId', 'readerType']) {
    if (sent[key] === undefined || !d.filters) continue
    const got = (d.filters as Record<string, unknown>)[key]
    if (got === undefined || got === null || String(got) !== String(sent[key])) {
      filterMismatches.push(`${key}：请求 ${String(sent[key])}，响应 filters 为 ${got === undefined || got === null ? 'null' : String(got)}`)
    }
  }
  if (filterMismatches.length) {
    out.push({
      title: '服务端 filters 回显未体现已发送的筛选参数',
      detail: `后端可能忽略了这些筛选条件，明细口径与驾驶舱筛选不一致：${filterMismatches.join('；')}`,
    })
  }

  if (props.state.expectedTotal !== null && d.total !== props.state.expectedTotal) {
    out.push({
      title: `明细 total（${d.total}）与所点图表/卡片参考值（${props.state.expectedTotal}）不一致`,
      detail: '修订契约 RC-6 / I-2~I-4 预期相同筛选与下钻参数下二者严格相等。当前差异通常由服务端尚未支持下钻参数（如 weekday/bucket/status）或跨端点筛选口径分叉导致；前端不修改服务端数字，也不将本结果标记为对账通过。',
    })
  }
  return out
})

const COLUMN_DEFS: Array<{ prop: string; label: string; minWidth: number }> = [
  { prop: 'loanId', label: '借阅单号', minWidth: 96 },
  { prop: 'copyId', label: '册件 ID', minWidth: 86 },
  { prop: 'barcode', label: '条码', minWidth: 130 },
  { prop: 'bookId', label: '书目 ID', minWidth: 90 },
  { prop: 'bookTitle', label: '模拟书名', minWidth: 160 },
  { prop: 'readerId', label: '读者 ID', minWidth: 86 },
  { prop: 'readerName', label: '模拟读者', minWidth: 120 },
  { prop: 'readerType', label: '读者类型', minWidth: 104 },
  { prop: 'zoneId', label: '阅览区', minWidth: 86 },
  { prop: 'categoryId', label: '分类', minWidth: 78 },
  { prop: 'loanAt', label: '借出时间', minWidth: 180 },
  { prop: 'returnedAt', label: '归还时间', minWidth: 180 },
  { prop: 'dueDate', label: '到期日', minWidth: 110 },
  { prop: 'overdueDays', label: '逾期天数', minWidth: 96 },
  { prop: 'status', label: '状态', minWidth: 104 },
  { prop: 'statusUpdatedAt', label: '状态更新时间', minWidth: 180 },
  { prop: 'businessAt', label: '业务时间', minWidth: 180 },
  { prop: 'registeredAt', label: '注册时间', minWidth: 180 },
  { prop: 'eventId', label: '状态流水号', minWidth: 110 },
]

const columns = computed(() => {
  const items = detail.data?.items || []
  if (!items.length) return []
  const present = new Set<string>()
  for (const row of items.slice(0, 20)) {
    for (const key of Object.keys(row as Record<string, unknown>)) present.add(key)
  }
  const ordered = COLUMN_DEFS.filter((c) => present.has(c.prop))
  const known = new Set(ordered.map((c) => c.prop))
  for (const key of present) {
    if (!known.has(key)) ordered.push({ prop: key, label: key, minWidth: 110 })
  }
  return ordered
})

function load() {
  const metric = props.state.detailMetric as MetricId
  if (!metric) return
  void runLoadable(detail, 'detail', () =>
    api.getMetricDetail(metric, buildDetailQuery(props.state), {
      fault: props.state.fault === 'none' ? 'none' : props.state.fault,
    }),
  )
}

watch(
  () =>
    JSON.stringify({
      m: props.state.detailMetric,
      f: [props.state.startDate, props.state.endDate, props.state.zoneId, props.state.categoryId, props.state.readerType],
      d: [
        props.state.drillZone,
        props.state.drillCategory,
        props.state.drillStatus,
        props.state.drillWeekday,
        props.state.bucket,
        props.state.bucketEnd,
        props.state.drillSource,
      ],
      p: [props.state.page, props.state.pageSize],
      fault: props.state.fault,
    }),
  () => load(),
  { immediate: true },
)

function formatCell(val: unknown, prop?: string): string {
  if (prop === 'readerType' && typeof val === 'string') return `${val}（${readerTypeText(val)}）`
  if (val === null || val === undefined || val === '') return '—'
  return String(val)
}

function statusLabel(value: unknown): string {
  const s = String(value || '')
  return (COPY_STATUS_LABEL as Record<string, string>)[s] || (LOAN_STATUS_LABEL as Record<string, string>)[s] || s
}

function statusTagType(value: unknown): 'success' | 'primary' | 'danger' | 'warning' | 'info' {
  const s = String(value || '')
  return (
    (COPY_STATUS_TAG as Record<string, 'success' | 'primary' | 'danger' | 'warning' | 'info'>)[s] ||
    (LOAN_STATUS_TAG as Record<string, 'success' | 'primary' | 'danger' | 'warning' | 'info'>)[s] ||
    'info'
  )
}
</script>
