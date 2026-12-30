<template>
  <section class="panel chart-block" :aria-labelledby="headingId">
    <div class="panel-head">
      <div>
        <h3 :id="headingId" class="panel-title">{{ title }}</h3>
        <p v-if="subtitle" class="panel-subtitle">{{ subtitle }}</p>
      </div>
      <div class="panel-actions">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="loadable.status === 'loading' || loadable.status === 'idle'" class="chart-state loading-state" data-testid="chart-loading" aria-live="polite">
      <div class="loading-indicator">
        <span class="spinner" aria-hidden="true" />
        <strong>正在加载{{ title }}…</strong>
        <span class="muted">筛选条件已提交，等待本地 API 响应</span>
      </div>
      <el-skeleton animated :rows="4" class="state-skeleton" />
    </div>

    <div
      v-else-if="loadable.status === 'error'"
      class="chart-state"
      :class="errorCategory === 'client-timeout' ? 'na-state' : 'error-state'"
      data-testid="chart-error"
      :data-error-kind="errorCategory"
      role="alert"
    >
      <div class="state-title">{{ errorCategory === 'client-timeout' ? '请求超过超时预算未返回（非后端 5xx）' : '加载失败，已隐藏旧图表数据' }}</div>
      <div class="error-meta">
        <el-tag :type="errorCategory === 'client-timeout' ? 'warning' : 'danger'" size="small">
          {{ errorCategoryText }}
        </el-tag>
      </div>
      <p class="state-desc">{{ errorMessage }}</p>
      <div class="error-meta">
        <el-tag type="danger" size="small">code: {{ loadable.error?.code }}</el-tag>
        <el-tag type="info" size="small">HTTP {{ loadable.error?.status || 0 }}</el-tag>
        <el-tag v-if="errorCategory === 'client-timeout'" type="warning" size="small">
          超时预算 {{ loadable.error?.timeoutBudgetMs || '—' }} ms / 已等待 {{ loadable.error?.elapsedMs ?? '—' }} ms
        </el-tag>
        <span class="mono">requestId: {{ loadable.error?.requestId }}</span>
      </div>
      <div class="state-actions">
        <el-button type="primary" size="small" data-testid="retry-btn" @click="$emit('retry')">重试请求</el-button>
        <el-button size="small" @click="$emit('clearFault')">清除故障注入并重试</el-button>
      </div>
    </div>

    <div v-else-if="loadable.status === 'empty'" class="chart-state empty-state" data-testid="chart-empty">
      <div class="state-title">{{ emptyTitle || '当前筛选无数据（空态）' }}</div>
      <p class="state-desc">{{ emptyMessage || emptyStateMessage(kind) }}</p>
      <p v-if="emptyExtra" class="state-desc mono">{{ emptyExtra }}</p>
      <div class="state-actions">
        <el-button size="small" type="primary" plain @click="$emit('presetClear')">恢复默认筛选</el-button>
        <el-button size="small" @click="$emit('retry')">重新查询</el-button>
      </div>
    </div>

    <div v-show="loadable.status === 'ready'" class="chart-canvas-wrap">
      <div
        ref="canvasHost"
        class="chart-canvas"
        :style="{ height: `${height}px` }"
        tabindex="0"
        role="button"
        :aria-label="`${title}。点击图形下钻明细，或按 Enter 下钻首个/首个非零数据项；Tab 移动焦点。`"
        :data-testid="`chart-canvas-${kind}`"
        @keydown="onCanvasKeydown"
      />
    </div>

    <div v-if="loadable.lastRequestUrl" class="request-foot mono" :title="loadable.lastRequestUrl">
      请求：{{ loadable.lastRequestUrl }}
    </div>
    <slot name="footer" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts/core'
import { EChartController, emptyStateMessage, type ChartKind, type Loadable } from '../dashboard'
import { errorCategoryLabel, explainError, getErrorCategory } from '../api'

const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    kind: ChartKind
    loadable: Loadable<unknown>
    option: EChartsCoreOption | null
    height?: number
    emptyTitle?: string
    emptyMessage?: string
    emptyExtra?: string
  }>(),
  { height: 280, subtitle: '', emptyTitle: '', emptyMessage: '', emptyExtra: '' },
)

const emit = defineEmits<{
  retry: []
  clearFault: []
  presetClear: []
  chartClick: [params: any]
  chartEnter: []
}>()

let headingSeq = 0
const headingId = `chart-heading-${++headingSeq}`
const canvasHost = ref<HTMLElement | null>(null)
let controller: EChartController | null = null

const errorMessage = computed(() => (props.loadable.error ? explainError(props.loadable.error) : '请求失败'))
const errorCategory = computed(() => getErrorCategory(props.loadable.error))
const errorCategoryText = computed(() => errorCategoryLabel(props.loadable.error))

function renderChart() {
  if (!canvasHost.value) return
  if (props.loadable.status !== 'ready' || !props.option) {
    controller?.dispose()
    controller = null
    return
  }
  if (!controller) {
    controller = new EChartController(canvasHost.value, (params) => emit('chartClick', params))
  }
  controller.resize()
  controller.setOption(props.option)
}

watch(
  () => [props.loadable.status, props.option],
  async () => {
    await nextTick()
    renderChart()
  },
  { deep: true },
)

onMounted(async () => {
  await nextTick()
  renderChart()
})

onBeforeUnmount(() => {
  controller?.dispose()
  controller = null
})

function onCanvasKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
    event.preventDefault()
    emit('chartEnter')
  }
}
</script>
