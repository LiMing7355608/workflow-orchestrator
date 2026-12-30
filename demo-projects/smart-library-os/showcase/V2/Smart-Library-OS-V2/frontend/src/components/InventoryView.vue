<template>
  <div class="management-view">
    <div class="section-header">
      <div>
        <h2 id="inventory-heading">库存分析与守恒核对</h2>
        <p class="muted small">库存唯一核算口径为馆藏册状态（逾期只是在借子集，不单列库存槽位）。库存处置请到“馆藏册”页执行。</p>
      </div>
      <div class="btn-row">
        <el-button size="small" type="primary" plain @click="$emit('navigate', 'copies')">前往馆藏册处置</el-button>
        <el-button size="small" @click="load">刷新库存</el-button>
      </div>
    </div>

    <section class="panel filter-panel">
      <div class="list-filter-row">
        <el-select v-model="zoneId" placeholder="全部阅览区" clearable style="width: 200px" @change="load">
          <el-option v-for="z in dims?.zones || []" :key="z.zoneId" :label="`${z.zoneId} · ${z.name}`" :value="z.zoneId" />
        </el-select>
        <el-select v-model="categoryId" placeholder="全部一级分类" clearable style="width: 180px" @change="load">
          <el-option v-for="c in dims?.categories || []" :key="c.categoryId" :label="c.name" :value="c.categoryId" />
        </el-select>
        <el-radio-group v-model="groupBy" size="small" @change="load">
          <el-radio-button value="none">不分组</el-radio-button>
          <el-radio-button value="zone">按阅览区</el-radio-button>
          <el-radio-button value="category">按分类</el-radio-button>
          <el-radio-button value="status">按状态</el-radio-button>
        </el-radio-group>
      </div>
    </section>

    <div class="dashboard-grid">
      <ChartBlock
        title="库存分组分布"
        subtitle="/inventory/summary"
        kind="inventory"
        :loadable="loadable as Loadable<unknown>"
        :option="option"
        @retry="load"
        @preset-clear="clearFilters"
      >
        <template #footer>
          <div v-if="loadable.data" class="conservation-strip" data-testid="inventory-conservation">
            <el-tag :type="loadable.data.conservation.balanced ? 'success' : 'danger'" size="small">
              balanced = {{ loadable.data.conservation.balanced }}
            </el-tag>
            <span>
              册件总数 {{ loadable.data.conservation.copyTotal }} / 五态之和 {{ loadable.data.conservation.sumOfStatuses }} ·
              未结借阅 {{ loadable.data.conservation.openLoanCount }} / 在借册 {{ loadable.data.conservation.onLoanCopyCount }}
            </span>
          </div>
        </template>
      </ChartBlock>

      <section class="panel">
        <h3>分组库存明细表（与图表同一次响应）</h3>
        <div v-if="loadable.status === 'loading'" class="loading-line">正在计算库存…</div>
        <div v-else-if="loadable.status === 'error'" class="error-state chart-state">
          <p>{{ explainError(loadable.error) }}</p>
          <el-button size="small" @click="load">重试</el-button>
        </div>
        <div v-else-if="!loadable.data?.items.length" class="inline-empty">当前筛选无库存分组记录。</div>
        <div v-else class="table-wrap">
          <el-table :data="loadable.data.items" size="small" border stripe style="width: 100%">
            <el-table-column prop="groupLabel" label="分组" min-width="130" />
            <el-table-column prop="copyTotal" label="册件合计" width="90" />
            <el-table-column label="在馆可借" width="86">
              <template #default="s">{{ s.row.statusCounts.available }}</template>
            </el-table-column>
            <el-table-column label="借出中" width="78">
              <template #default="s">{{ s.row.statusCounts.on_loan }}</template>
            </el-table-column>
            <el-table-column label="遗失" width="68">
              <template #default="s">{{ s.row.statusCounts.lost }}</template>
            </el-table-column>
            <el-table-column label="损坏" width="68">
              <template #default="s">{{ s.row.statusCounts.damaged }}</template>
            </el-table-column>
            <el-table-column label="注销" width="68">
              <template #default="s">{{ s.row.statusCounts.withdrawn }}</template>
            </el-table-column>
          </el-table>
        </div>
        <p v-if="loadable.data" class="footer-hint mono">
          asOf={{ loadable.data.asOf }} · metricVersion={{ loadable.data.metricVersion }}
        </p>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { EChartsCoreOption } from 'echarts/core'
import { api, explainError, type Dimensions, type InventorySummary } from '../api'
import { buildInventoryOption, createLoadable, runLoadable, type Loadable } from '../dashboard'
import ChartBlock from './ChartBlock.vue'

defineProps<{ dims: Dimensions | null }>()
defineEmits<{ navigate: [view: 'copies'] }>()

const zoneId = ref('')
const categoryId = ref('')
const groupBy = ref<'none' | 'status' | 'zone' | 'category'>('zone')
const loadable: Loadable<InventorySummary> = reactive(createLoadable<InventorySummary>())

const option = computed<EChartsCoreOption | null>(() =>
  loadable.data ? buildInventoryOption(loadable.data, groupBy.value) : null,
)

function load() {
  void runLoadable(loadable, 'inventory', async () => {
    const r = await api.getInventorySummary({
      zoneId: zoneId.value || undefined,
      categoryId: categoryId.value || undefined,
      groupBy: groupBy.value,
    })
    return { data: r.data, url: r.url }
  })
}

function clearFilters() {
  zoneId.value = ''
  categoryId.value = ''
  load()
}

onMounted(() => load())
</script>
