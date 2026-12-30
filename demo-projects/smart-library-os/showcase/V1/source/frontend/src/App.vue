<template>
  <div class="app-shell">
    <a href="#main-content" class="skip-link">跳转到主内容</a>

    <header class="app-header">
      <div class="header-top">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="M4 6.5c5-1 9 .7 12 3.1 3-2.4 7-4.1 12-3.1V25c-5-1-9 .7-12 3.1-3-2.4-7-4.1-12-3.1V6.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M16 9.6v18.1M8 13l4 1.1M20 14.1l4-1.1M8 18l4 1.1M20 19.1l4-1.1" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg></div>
          <div>
            <h1>Smart Library OS <span class="brand-sub">V1 · 展示优化版</span></h1>
            <p class="brand-desc">本地馆员工作台</p>
          </div>
        </div>
        <div class="header-badges" data-testid="header-badges">
          <el-tag type="warning" effect="dark" data-testid="simulation-label">{{ dataset?.dataLabel || '模拟数据' }}</el-tag>
          <el-tag type="info" effect="plain">数据截至 {{ dataset?.cutoffAt || '加载中…' }}</el-tag>
          <el-tag type="info" effect="plain">契约 {{ contractVersion }} (DRAFT)</el-tag>
          <el-tag :type="API_MODE === 'mock' ? 'success' : 'primary'" effect="plain" data-testid="api-mode-tag">
            {{ API_MODE === 'mock' ? 'Mock API' : '真实 API' }} · {{ API_BASE }}
          </el-tag>
        </div>
      </div>

      <div class="nav-section-label">图书馆管理</div>
      <nav class="main-nav" aria-label="馆员功能导航">
        <button
          v-for="item in NAV_ITEMS"
          :key="item.key"
          type="button"
          class="nav-btn"
          :class="{ active: state.view === item.key }"
          :aria-current="state.view === item.key ? 'page' : undefined"
          :data-testid="`nav-${item.key}`"
          @click="switchView(item.key)"
        >
          <el-icon class="nav-icon" aria-hidden="true"><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </button>
      </nav>
      <div class="sidebar-foot"><strong>基础业务与可视统计</strong>独立展示版 · 原验收记录未改动</div>
    </header>

    <main id="main-content" class="app-main" tabindex="-1">
      <div class="showcase-hero"><div><p class="eyebrow">SMART LIBRARY / V1</p><h2>{{ NAV_ITEMS.find(item => item.key === state.view)?.label }}</h2><p>智慧图书馆本地工作台 · 基础管理与数据分析</p></div><div class="showcase-state"><i></i>展示优化版 · 模拟数据</div></div>
      <el-alert
        v-if="metaError"
        type="error"
        :closable="false"
        show-icon
        class="mb-3"
        :title="`基础清单加载失败：${metaError}`"
      >
        <el-button size="small" @click="loadMeta">重试加载数据集与维度</el-button>
      </el-alert>

      <details class="trial-scope-banner" data-testid="trial-scope-banner">
        <summary>查看原试运行边界与指标假设</summary>
        <div class="scope-body">
          <p>
            本原型仅用于验证契约、借还守恒、筛选下钻与 Mock 三态走查。业务模型与指标数值均为模拟数据；未决条件未满足前不做正式验收结论。
          </p>
          <div class="dispute-tags">
            <span v-for="d in DISPUTE_NOTES" :key="d.id" class="dispute-chip">
              <strong>{{ d.id }}</strong> {{ d.text }}
            </span>
          </div>
          <p class="small muted">
            排除范围（G-4 / I-R1-1 / I-R3-4 / I-R2-5）：读者自助类业务、费用与赔偿结算、身份认证类入口、跨馆与调拨业务、无原始记录的行为指标均不提供路由、菜单或按钮。
            暂缓项（A-14、P-01、P-02）：子类下钻、干净机离线包与正式视觉/性能走查。
          </p>
        </div>
      </details>

      <DashboardView
        v-if="state.view === 'dashboard'"
        :state="plainState"
        :dataset="dataset"
        :dims="dims"
        @update="onDashboardUpdate"
      />
      <CirculationView v-else-if="state.view === 'circulation'" />
      <BooksView v-else-if="state.view === 'books'" :dims="dims" @open-copies="openCopiesForBook" />
      <CopiesView v-else-if="state.view === 'copies'" :dims="dims" :initial-book-id="selectedBookId" />
      <ReadersView v-else-if="state.view === 'readers'" />
      <InventoryView v-else-if="state.view === 'inventory'" :dims="dims" @navigate="switchView" />
    </main>

    <footer class="app-footer">
      <span>Smart Library OS V1 · 后续展示优化 · 所有数据为模拟数据</span>
      <span>展示优化不替代原验收记录 · 本机回环 127.0.0.1</span>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { DataAnalysis, Reading, Tickets, Collection, User, Box } from '@element-plus/icons-vue'
import { api, API_BASE, API_MODE, type DatasetManifest, type Dimensions } from './api'
import {
  attachDashboardKeyboard,
  closeDrillState,
  createDefaultDashboardState,
  focusElementById,
  parseDashboardState,
  serializeDashboardState,
  syncDashboardUrl,
  type DashboardState,
  type ViewKey,
} from './dashboard'
import DashboardView from './components/DashboardView.vue'
import CirculationView from './components/CirculationView.vue'
import BooksView from './components/BooksView.vue'
import CopiesView from './components/CopiesView.vue'
import ReadersView from './components/ReadersView.vue'
import InventoryView from './components/InventoryView.vue'

const NAV_ITEMS = [
  { key: 'dashboard' as const, label: '运营驾驶舱', icon: markRaw(DataAnalysis) },
  { key: 'circulation' as const, label: '借阅归还', icon: markRaw(Reading) },
  { key: 'books' as const, label: '图书书目', icon: markRaw(Collection) },
  { key: 'copies' as const, label: '馆藏册', icon: markRaw(Tickets) },
  { key: 'readers' as const, label: '读者档案', icon: markRaw(User) },
  { key: 'inventory' as const, label: '库存分析', icon: markRaw(Box) },
]

const DISPUTE_NOTES = [
  { id: 'I-R2-1', text: '阻断：干净参考机、参考硬件与离线包验收条件待确认（暂缓 V-07~V-11）' },
  { id: 'I-R1-1 / P-06', text: '遗失、损坏、维修恢复、注销及 BR-1~BR-7 待人工逐项签字，Mock 按草案规则演示' },
  { id: 'I-R3-2 / A-03', text: '册件五态与借阅三态为试运行合并假设，正式冻结前须统一状态模型' },
  { id: 'I-R3-1 / A-05', text: '快照日 2026-11-30 与截止时刻 23:59:59 待确认；统计只取服务端 asOf' },
  { id: 'I-R2-4 / I-R2-5', text: 'OpenAPI 与指标字典未五方会签；A-09 比率精度 4 位为试运行假设' },
  { id: 'I-R2-3 / A-16', text: '正式规模与参考机压测暂缓；开发机数据不作为性能成绩' },
  { id: 'I-R2-6 / R6-1', text: '默认主题暂定浅色（P-09）；浏览器稳定版与 R6-1 口径差异待统一' },
  { id: 'I-R5-5 / A-14', text: '交互规格待会签；子类下钻暂缓，仅一级分类到借出明细' },
]

const state = reactive<DashboardState>(parseDashboardState(window.location.search))
const dataset = ref<DatasetManifest | null>(null)
const dims = ref<Dimensions | null>(null)
const contractVersion = ref('0.1.0-trial')
const metaError = ref('')
const selectedBookId = ref('')

const plainState = computed<DashboardState>(() => ({ ...state }))

function serializePlain(s: DashboardState): string {
  return JSON.stringify(s)
}

function applyState(next: DashboardState, mode: 'push' | 'replace' = 'push') {
  Object.assign(state, next)
  syncDashboardUrl(JSON.parse(serializePlain(state)), mode)
}

function onDashboardUpdate(patch: Partial<DashboardState>, mode: 'push' | 'replace' = 'push') {
  applyState({ ...JSON.parse(serializePlain(state)), ...patch }, mode)
}

function switchView(view: ViewKey) {
  if (view !== state.view) applyState({ ...JSON.parse(serializePlain(state)), view }, 'push')
}

function openCopiesForBook(bookId: string) {
  selectedBookId.value = bookId
  switchView('copies')
}

function handlePopState() {
  const next = parseDashboardState(window.location.search)
  Object.assign(state, next)
}

async function loadMeta() {
  metaError.value = ''
  const [ds, dim, health] = await Promise.allSettled([api.getDataset(), api.getDimensions(), api.getHealth()])
  if (ds.status === 'fulfilled') dataset.value = ds.value.data
  else metaError.value = String(ds.reason?.message || ds.reason)
  if (dim.status === 'fulfilled') dims.value = dim.value.data
  else metaError.value = String(dim.reason?.message || dim.reason)
  if (health.status === 'fulfilled') contractVersion.value = health.value.data.contractVersion
}

let detachKeyboard: (() => void) | null = null

onMounted(() => {
  window.addEventListener('popstate', handlePopState)
  void loadMeta()
  detachKeyboard = attachDashboardKeyboard({
    isDrillOpen: () => state.view === 'dashboard' && Boolean(state.detailMetric),
    onEscape: () => {
      const source = state.drillSource
      applyState({ ...closeDrillState(JSON.parse(serializePlain(state)), true) }, 'push')
      const map: Record<string, string> = {
        card: 'section-cards',
        trend: 'section-trend',
        heatmap: 'section-heatmap',
        ranking: 'section-ranking',
        inventory: 'section-inventory',
        health: 'section-health',
      }
      void nextTick(() => focusElementById(map[source] || 'section-cards'))
    },
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('popstate', handlePopState)
  detachKeyboard?.()
})
</script>
