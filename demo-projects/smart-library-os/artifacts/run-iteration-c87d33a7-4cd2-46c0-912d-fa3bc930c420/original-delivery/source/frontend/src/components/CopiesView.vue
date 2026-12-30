<template>
  <div class="management-view">
    <div class="section-header">
      <div>
        <h2 id="copies-heading">馆藏册登记与状态处置</h2>
        <p class="muted small">唯一条码对应具体实体册；状态迁移、遗失联动与非法迁移均由接口按事务规则处理（A-03 待确认状态模型）。</p>
      </div>
      <el-button size="small" @click="loadAll">刷新馆藏册</el-button>
    </div>

    <ResultNotice :notice="notice" @close="notice = null" />

    <div class="two-col">
      <section class="panel">
        <h3>馆藏册入藏登记（POST /copies）</h3>
        <form class="stack-form" data-testid="copy-register-form" @submit.prevent="submitRegister">
          <label class="field">
            <span class="field-label">所属书目 bookId</span>
            <el-select v-model="form.bookId" filterable data-testid="copy-bookId">
              <el-option v-for="b in allBooks" :key="b.bookId" :label="`${b.bookId} · ${b.title}`" :value="b.bookId" />
            </el-select>
          </label>
          <label class="field">
            <span class="field-label">全局唯一条码 barcode</span>
            <el-input v-model="form.barcode" data-testid="copy-barcode" />
          </label>
          <div class="btn-row">
            <el-button size="small" @click="fillDuplicateBarcode">填入已有条码（测 409）</el-button>
          </div>
          <label class="field">
            <span class="field-label">馆内阅览区 zoneId（单馆多阅览区）</span>
            <el-select v-model="form.zoneId" data-testid="copy-zoneId">
              <el-option v-for="z in dims?.zones || []" :key="z.zoneId" :label="`${z.zoneId} · ${z.name}`" :value="z.zoneId" />
            </el-select>
          </label>
          <label class="field">
            <span class="field-label">登记业务时间 businessAt</span>
            <el-input v-model="form.businessAt" />
          </label>
          <el-button type="primary" native-type="submit" :loading="submitting" data-testid="copy-submit">登记馆藏册</el-button>
        </form>

        <div class="subsection-test">
          <h4>库存状态处理参数（用于下方各行操作）</h4>
          <label class="field">
            <span class="field-label">处置业务时间 businessAt</span>
            <el-input v-model="transitionTime" />
          </label>
          <label class="field">
            <span class="field-label">备注原因（可选）</span>
            <el-input v-model="transitionReason" placeholder="如：书脊磨损 / 外借未还遗失" />
          </label>
          <p class="field-hint">规则待验证（BR-3~BR-6）：损坏仅限在馆册；在借册须先归还；遗失同事务终结未结借阅；在借册不可注销。</p>
          <el-button size="small" type="warning" plain data-testid="illegal-damage-test" @click="testIllegalDamage">
            对在借册登记损坏（预期 409）
          </el-button>
        </div>
      </section>

      <section class="panel">
        <h3>馆藏册列表（GET /copies）</h3>
        <div class="list-filter-row">
          <el-select v-model="filterBookId" placeholder="全部书目" clearable filterable style="width: 200px" @change="reloadPage1">
            <el-option v-for="b in allBooks" :key="b.bookId" :label="`${b.bookId} · ${b.title}`" :value="b.bookId" />
          </el-select>
          <el-select v-model="filterZone" placeholder="全部阅览区" clearable style="width: 160px" @change="reloadPage1">
            <el-option v-for="z in dims?.zones || []" :key="z.zoneId" :label="z.name" :value="z.zoneId" />
          </el-select>
          <el-select v-model="filterStatus" placeholder="全部状态" clearable style="width: 150px" data-testid="copy-status-filter" @change="reloadPage1">
            <el-option v-for="(label, val) in COPY_STATUS_LABEL" :key="val" :label="label" :value="val" />
          </el-select>
          <el-button size="small" @click="clearFilters">清空</el-button>
        </div>

        <div v-if="loading" class="loading-line">加载馆藏册中…</div>
        <template v-else>
          <div class="table-wrap">
            <el-table :data="copies" size="small" border stripe style="width: 100%" data-testid="copies-table">
              <el-table-column prop="copyId" label="册 ID" width="78" />
              <el-table-column prop="barcode" label="条码" width="124" />
              <el-table-column prop="bookId" label="书目" width="80" />
              <el-table-column prop="zoneId" label="阅览区" width="80" />
              <el-table-column label="状态" width="104">
                <template #default="scope">
                  <el-tag size="small" :type="COPY_STATUS_TAG[scope.row.status as CopyStatus]">
                    {{ COPY_STATUS_LABEL[scope.row.status as CopyStatus] || scope.row.status }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="库存状态处理" min-width="290">
                <template #default="scope">
                  <div class="row-actions">
                    <el-button
                      v-if="scope.row.status === 'available'"
                      size="small"
                      plain
                      type="warning"
                      @click="doTransition(scope.row, 'damage')"
                    >损坏</el-button>
                    <el-button
                      v-if="scope.row.status === 'available' || scope.row.status === 'on_loan'"
                      size="small"
                      plain
                      type="danger"
                      @click="doTransition(scope.row, 'lost')"
                    >遗失</el-button>
                    <el-button
                      v-if="scope.row.status === 'damaged'"
                      size="small"
                      plain
                      type="success"
                      @click="doTransition(scope.row, 'repair')"
                    >维修恢复</el-button>
                    <el-button
                      v-if="scope.row.status !== 'withdrawn'"
                      size="small"
                      plain
                      @click="doTransition(scope.row, 'withdraw')"
                    >注销</el-button>
                    <el-button
                      v-if="scope.row.status === 'on_loan'"
                      size="small"
                      text
                      type="warning"
                      @click="doTransition(scope.row, 'damage')"
                    >试损坏(409)</el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div class="pagination-row">
            <span class="muted small">total = {{ total }}</span>
            <el-pagination
              background
              layout="prev, pager, next"
              :total="total"
              :current-page="page"
              :page-size="pageSize"
              @current-change="(p: number) => { page = p; void loadCopies() }"
            />
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import {
  api,
  ApiError,
  makeIdempotencyKey,
  type Book,
  type Copy,
  type CopyStatus,
  type Dimensions,
} from '../api'
import { COPY_STATUS_LABEL, COPY_STATUS_TAG } from '../labels'
import ResultNotice, { type NoticeModel } from './ResultNotice.vue'

const props = defineProps<{ dims: Dimensions | null; initialBookId?: string }>()

const allBooks = ref<Book[]>([])
const copies = ref<Copy[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 8
const filterBookId = ref(props.initialBookId || '')
const filterZone = ref('')
const filterStatus = ref('')
const loading = ref(false)
const submitting = ref(false)
const transitionTime = ref('2026-11-30T16:00:00+08:00')
const transitionReason = ref('')
const notice = ref<NoticeModel | null>(null)
let barcodeSeq = 900

const form = reactive({
  bookId: 'B0001',
  barcode: nextBarcode(),
  zoneId: 'Z01',
  businessAt: '2026-11-30T12:30:00+08:00',
})

watch(
  () => props.initialBookId,
  (v) => {
    if (v !== undefined) {
      filterBookId.value = v
      page.value = 1
      void loadCopies()
    }
  },
)

function nextBarcode(): string {
  barcodeSeq += 1
  return `3100999${barcodeSeq}`
}

function reloadPage1() {
  page.value = 1
  void loadCopies()
}

function clearFilters() {
  filterBookId.value = ''
  filterZone.value = ''
  filterStatus.value = ''
  reloadPage1()
}

function fillDuplicateBarcode() {
  if (copies.value[0]) form.barcode = copies.value[0].barcode
}

async function loadAll() {
  await Promise.all([loadBooksAll(), loadCopies()])
}

async function loadBooksAll() {
  const r = await api.listBooks({ pageSize: 200 })
  allBooks.value = r.data.items
}

async function loadCopies() {
  loading.value = true
  try {
    const r = await api.listCopies({
      bookId: filterBookId.value || undefined,
      zoneId: filterZone.value || undefined,
      status: filterStatus.value || undefined,
      page: page.value,
      pageSize,
    })
    copies.value = r.data.items
    total.value = r.data.total
  } catch (err) {
    notice.value = toNotice(err, '馆藏册查询失败')
  } finally {
    loading.value = false
  }
}

async function submitRegister() {
  submitting.value = true
  const key = makeIdempotencyKey('copy-reg')
  try {
    const r = await api.registerCopy({ ...form }, key)
    notice.value = {
      type: 'success',
      title: `馆藏册登记成功：${r.data.copyId}（条码 ${r.data.barcode}，初始状态在馆可借）`,
      idempotencyKey: key,
    }
    form.barcode = nextBarcode()
    await loadCopies()
  } catch (err) {
    notice.value = { ...toNotice(err, '馆藏册登记失败'), idempotencyKey: key }
  } finally {
    submitting.value = false
  }
}

async function doTransition(copy: Copy, action: 'damage' | 'lost' | 'repair' | 'withdraw') {
  const key = makeIdempotencyKey('transition')
  try {
    const r = await api.transitionCopy(
      copy.copyId,
      { action, businessAt: transitionTime.value, reason: transitionReason.value || null },
      key,
    )
    const h = r.data.historyEntry
    notice.value = {
      type: 'success',
      title: `状态迁移成功：${copy.copyId}（${h.fromStatus} → ${h.toStatus}）`,
      detail: h.cascadedLoanId ? `已在同一事务内终结未结借阅 ${h.cascadedLoanId}（状态 ${h.cascadedLoanStatus}）。` : '状态流水已记录，库存汇总即时更新。',
      idempotencyKey: key,
      extraLines: [`eventId: ${h.eventId}`, `businessAt: ${h.businessAt}`],
    }
    await loadCopies()
  } catch (err) {
    notice.value = { ...toNotice(err, '状态处理被拒绝'), idempotencyKey: key }
  }
}

async function testIllegalDamage() {
  let onLoan: Copy | undefined = copies.value.find((c) => c.status === 'on_loan')
  if (!onLoan) onLoan = await allOnLoanFallback()
  if (!onLoan) {
    notice.value = { type: 'info', title: '当前筛选下没有在借册，请清空筛选后重试' }
    return
  }
  await doTransition(onLoan, 'damage')
}

async function allOnLoanFallback(): Promise<Copy | undefined> {
  const r = await api.listCopies({ status: 'on_loan', pageSize: 1 })
  return r.data.items[0]
}

function toNotice(err: unknown, title: string): NoticeModel {
  const e = err instanceof ApiError ? err : new ApiError({ message: String(err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
  return { type: 'error', title, error: e }
}

onMounted(() => {
  void loadAll()
})
</script>
