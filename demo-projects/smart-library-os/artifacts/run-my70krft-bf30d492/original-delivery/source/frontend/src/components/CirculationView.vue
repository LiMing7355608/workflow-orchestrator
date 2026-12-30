<template>
  <div class="management-view">
    <div class="section-header">
      <div>
        <h2 id="circulation-heading">借阅归还办理（馆员工作台）</h2>
        <p class="muted small">仅馆员单操作员办理；写接口携带幂等键与显式 businessAt。借还成功后立即重新查询在借、可借册与借阅明细。</p>
      </div>
      <el-button size="small" data-testid="reload-circulation" @click="loadAll">刷新借还数据</el-button>
    </div>

    <ResultNotice :notice="notice" @close="notice = null" />

    <div class="two-col">
      <section class="panel">
        <h3>办理借出</h3>
        <form class="stack-form" data-testid="checkout-form" @submit.prevent="submitCheckout">
          <label class="field">
            <span class="field-label">选择读者（readerId）</span>
            <el-select v-model="checkoutForm.readerId" filterable data-testid="checkout-reader">
              <el-option
                v-for="r in readers"
                :key="r.readerId"
                :value="r.readerId"
                :label="`${r.readerId} · ${r.displayName}（${readerTypeText(r.readerType)}）${r.restricted ? '【受限】' : ''}`"
              />
            </el-select>
          </label>
          <p v-if="selectedReader" class="field-hint">
            读者当前在借：<strong data-testid="reader-active-count">{{ activeCountOf(selectedReader.readerId) }}</strong> /
            {{ selectedReader.loanLimit }}；
            状态：{{ selectedReader.restricted ? '受限（借出将被 409 拦截）' : '正常' }}
            <el-button link type="primary" size="small" @click="$emit('navigate', 'readers')">前往档案设置受限</el-button>
          </p>

          <label class="field">
            <span class="field-label">选择馆藏册（copyId，默认仅列可借，可搜索其他册测试冲突）</span>
            <el-select v-model="checkoutForm.copyId" filterable data-testid="checkout-copy">
              <el-option
                v-for="c in copies"
                :key="c.copyId"
                :value="c.copyId"
                :label="`${c.copyId} · 条码 ${c.barcode} · ${copyStatusText(c.status)} · ${zoneName(c.zoneId)}`"
              />
            </el-select>
          </label>

          <label class="field">
            <span class="field-label">业务时间 businessAt（+08:00，必填，不用机器时间补值）</span>
            <el-input v-model="checkoutForm.businessAt" placeholder="2026-11-30T12:00:00+08:00" data-testid="checkout-time" />
          </label>
          <div class="btn-row wrap">
            <el-button size="small" @click="checkoutForm.businessAt = '2026-11-30T23:59:59+08:00'">截止时刻边界</el-button>
            <el-button size="small" @click="checkoutForm.businessAt = '2026-12-01T00:00:00+08:00'">越界时间（测 422）</el-button>
            <el-button size="small" @click="fillUnavailableCopy">在借册冲突示例</el-button>
          </div>

          <label class="field">
            <span class="field-label">Idempotency-Key（8..128 位）</span>
            <div class="key-input-row">
              <el-input v-model="checkoutKey" data-testid="checkout-key" />
              <el-button size="small" @click="checkoutKey = makeIdempotencyKey('checkout')">新键</el-button>
            </div>
          </label>

          <div class="btn-row wrap">
            <el-button type="primary" native-type="submit" :loading="submitting" data-testid="submit-checkout">确认借出</el-button>
            <el-button :disabled="!lastCheckout" data-testid="replay-checkout" @click="replayCheckout">
              同幂等键重放
            </el-button>
            <el-button :disabled="!lastCheckout" data-testid="conflict-idempotency" @click="conflictIdempotency">
              同键异请求（409）
            </el-button>
          </div>
        </form>

        <div class="subsection-test">
          <h4>异常与并发对照实验</h4>
          <p class="field-hint">使用两个不同幂等键同时借同一册，预期一个 201、一个 409（COPY_NOT_AVAILABLE）。</p>
          <el-button size="small" type="warning" plain data-testid="concurrent-checkout" :loading="concurrencyRunning" @click="testConcurrentCheckout">
            并发抢借同一册测试
          </el-button>
        </div>
      </section>

      <section class="panel">
        <h3>归还办理与重复归还冲突</h3>
        <label class="field">
          <span class="field-label">归还业务时间 businessAt</span>
          <el-input v-model="returnBusinessAt" data-testid="return-time" />
        </label>
        <div class="btn-row wrap">
          <el-button size="small" @click="returnBusinessAt = '2026-11-30T18:00:00+08:00'">快照日 18:00</el-button>
          <el-button size="small" @click="returnBusinessAt = '2026-12-01T00:00:01+08:00'">越界归还时间（测 422）</el-button>
        </div>

        <div v-if="contextLoading" class="loading-line">正在加载未结借阅…</div>
        <div v-else class="table-wrap">
          <el-table :data="activeLoans" size="small" border stripe style="width: 100%" data-testid="active-loans-table">
            <el-table-column prop="loanId" label="借阅单" width="88" />
            <el-table-column prop="readerId" label="读者" width="72" />
            <el-table-column prop="copyId" label="册件" width="72" />
            <el-table-column prop="dueDate" label="到期日" width="100" />
            <el-table-column label="操作" min-width="90">
              <template #default="scope">
                <el-button
                  size="small"
                  type="primary"
                  :data-testid="`return-btn-${scope.row.loanId}`"
                  @click="submitReturn(scope.row)"
                >
                  归还
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <h4 class="mt-4">近期已归还（可用于验证重复归还 409）</h4>
        <div class="table-wrap">
          <el-table :data="recentReturned" size="small" stripe style="width: 100%">
            <el-table-column prop="loanId" label="借阅单" width="88" />
            <el-table-column prop="copyId" label="册件" width="72" />
            <el-table-column prop="returnedAt" label="归还时间" min-width="170" />
            <el-table-column label="对照测试" width="130">
              <template #default="scope">
                <el-button
                  size="small"
                  plain
                  type="danger"
                  :data-testid="`dup-return-btn-${scope.row.loanId}`"
                  @click="submitReturn(scope.row)"
                >
                  再次归还
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section>
    </div>

    <section class="panel mt-4">
      <div class="panel-head">
        <h3>当前全部未结借阅与在借读者核对</h3>
        <span class="muted small">未结借阅条数（本表）：{{ activeLoans.length }}</span>
      </div>
      <div class="table-wrap">
        <el-table :data="loansAll" size="small" stripe max-height="320" style="width: 100%">
          <el-table-column prop="loanId" label="借阅单" width="88" />
          <el-table-column prop="readerId" label="读者" width="80" />
          <el-table-column prop="copyId" label="册件" width="80" />
          <el-table-column prop="bookId" label="书目" width="84" />
          <el-table-column prop="loanAt" label="借出时间" min-width="180" />
          <el-table-column prop="dueDate" label="到期日" width="106" />
          <el-table-column label="状态" width="110">
            <template #default="scope">
              <el-tag size="small" :type="LOAN_STATUS_TAG[scope.row.status as LoanStatus]">
                {{ LOAN_STATUS_LABEL[scope.row.status as LoanStatus] || scope.row.status }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  api,
  ApiError,
  makeIdempotencyKey,
  type Copy,
  type Loan,
  type LoanStatus,
  type Reader,
} from '../api'
import { COPY_STATUS_LABEL, LOAN_STATUS_LABEL, LOAN_STATUS_TAG, copyStatusText, readerTypeText } from '../labels'
import ResultNotice, { type NoticeModel } from './ResultNotice.vue'

const props = defineProps<{ presetReaderId?: string }>()
const emit = defineEmits<{ navigate: [view: 'readers' | 'copies']; dataChanged: [] }>()

const readers = ref<Reader[]>([])
const copies = ref<Copy[]>([])
const activeLoans = ref<Loan[]>([])
const recentReturned = ref<Loan[]>([])
const loansAll = ref<Loan[]>([])
const contextLoading = ref(false)
const submitting = ref(false)
const concurrencyRunning = ref(false)
const notice = ref<NoticeModel | null>(null)

const checkoutForm = reactive({
  readerId: props.presetReaderId || 'R03',
  copyId: 'K02',
  businessAt: '2026-11-30T12:00:00+08:00',
})
const checkoutKey = ref(makeIdempotencyKey('checkout'))
const returnBusinessAt = ref('2026-11-30T18:00:00+08:00')
const lastCheckout = ref<{ body: { readerId: string; copyId: string; businessAt: string }; key: string } | null>(null)

const selectedReader = computed(() => readers.value.find((r) => r.readerId === checkoutForm.readerId))

function activeCountOf(readerId: string): number {
  return loansAll.value.filter((l) => l.readerId === readerId && l.status === 'active').length
}

function zoneName(id: string): string {
  return id
}

function normalizeError(err: unknown): NoticeModel {
  const apiErr =
    err instanceof ApiError
      ? err
      : new ApiError({ message: String((err as Error)?.message || err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
  return {
    type: 'error',
    title: '业务请求被拒绝',
    error: apiErr,
    idempotencyKey: checkoutKey.value,
  }
}

async function loadAll() {
  contextLoading.value = true
  try {
    const [rPage, cPage, aPage, retPage, allPage] = await Promise.all([
      api.listReaders({ pageSize: 200 }),
      api.listCopies({ pageSize: 200 }),
      api.listLoans({ loanStatus: 'active', pageSize: 200 }),
      api.listLoans({ loanStatus: 'returned', pageSize: 200 }),
      api.listLoans({ pageSize: 200 }),
    ])
    readers.value = rPage.data.items
    copies.value = cPage.data.items
    activeLoans.value = aPage.data.items
    recentReturned.value = retPage.data.items.slice(0, 8)
    loansAll.value = allPage.data.items
    const selectedCopy = copies.value.find((c) => c.copyId === checkoutForm.copyId)
    if (!selectedCopy || selectedCopy.status !== 'available') {
      const avail = copies.value.find((c) => c.status === 'available')
      if (avail) checkoutForm.copyId = avail.copyId
    }
  } catch (err) {
    notice.value = normalizeError(err)
  } finally {
    contextLoading.value = false
  }
}

function fillUnavailableCopy() {
  const busy = copies.value.find((c) => c.status === 'on_loan')
  if (busy) checkoutForm.copyId = busy.copyId
}

async function submitCheckout() {
  submitting.value = true
  const body = { readerId: checkoutForm.readerId, copyId: checkoutForm.copyId, businessAt: checkoutForm.businessAt }
  const key = checkoutKey.value.trim()
  try {
    const before = activeCountOf(body.readerId)
    const res = await api.checkoutLoan(body, key)
    await loadAll()
    const after = activeCountOf(body.readerId)
    lastCheckout.value = { body, key }
    checkoutKey.value = makeIdempotencyKey('checkout')
    notice.value = {
      type: 'success',
      title: `借出成功：${res.data.loanId}（册件 ${res.data.copyId} 已变为借出中）`,
      detail: `读者 ${body.readerId} 在借数量由 ${before} 变为 ${after}，驾驶舱下一次查询立即包含本次变化。`,
      idempotencyKey: key,
      extraLines: [`loanAt: ${res.data.loanAt}`, `dueDate: ${res.data.dueDate}`, `回执 HTTP ${res.status}`],
    }
    emit('dataChanged')
  } catch (err) {
    notice.value = { ...normalizeError(err), idempotencyKey: key }
  } finally {
    submitting.value = false
  }
}

async function replayCheckout() {
  const last = lastCheckout.value
  if (!last) return
  try {
    const beforeTotal = loansAll.value.length
    const res = await api.checkoutLoan(last.body, last.key)
    await loadAll()
    notice.value = {
      type: res.replayed ? 'success' : 'info',
      title: `同幂等键重放：返回首次借阅单 ${res.data.loanId}`,
      detail: `借阅总记录数重放前后：${beforeTotal} → ${loansAll.value.length}（预期不变）。`,
      replayed: res.replayed,
      idempotencyKey: last.key,
    }
  } catch (err) {
    notice.value = normalizeError(err)
  }
}

async function conflictIdempotency() {
  const last = lastCheckout.value
  if (!last) return
  const otherReader = readers.value.find((r) => r.readerId !== last.body.readerId)?.readerId || last.body.readerId
  try {
    const res = await api.checkoutLoan({ ...last.body, readerId: otherReader }, last.key)
    notice.value = { type: 'info', title: `意外成功 ${res.status}（不符合冲突预期）` }
  } catch (err) {
    const e = err as { code?: string }
    notice.value = { ...normalizeError(err), title: e.code === 'IDEMPOTENCY_KEY_CONFLICT' ? '幂等冲突符合预期（409）' : '同键异请求返回错误', idempotencyKey: last.key }
  }
}

async function submitReturn(loan: Loan) {
  const body = { businessAt: returnBusinessAt.value }
  const key = makeIdempotencyKey('return')
  try {
    const res = await api.returnLoan(loan.loanId, body, key)
    await loadAll()
    notice.value = {
      type: 'success',
      title: `归还成功：${res.data.loanId}（册件 ${res.data.copyId} 已回到在馆可借）`,
      detail: `归还时间 ${res.data.returnedAt}；借阅状态 ${res.data.status}。下一次驾驶舱查询与明细已同步更新。`,
      idempotencyKey: key,
    }
    emit('dataChanged')
  } catch (err) {
    const e = err as { code?: string }
    notice.value = {
      ...normalizeError(err),
      title: e.code === 'LOAN_ALREADY_RETURNED' ? '重复归还被拒绝（409 LOAN_ALREADY_RETURNED），数据不变' : '归还请求被拒绝',
      idempotencyKey: key,
    }
  }
}

async function testConcurrentCheckout() {
  const target = copies.value.find((c) => c.copyId === checkoutForm.copyId && c.status === 'available')
    || copies.value.find((c) => c.status === 'available')
  if (!target) {
    notice.value = { type: 'info', title: '当前没有可借册件，请先归还一册后再执行并发抢借测试' }
    return
  }
  const candidates = readers.value.filter((r) => !r.restricted)
  if (candidates.length < 2) {
    notice.value = { type: 'info', title: '需要至少两名未受限读者进行并发抢借对照' }
    return
  }
  concurrencyRunning.value = true
  try {
    const businessAt = checkoutForm.businessAt
    const results = await Promise.allSettled([
      api.checkoutLoan({ readerId: candidates[0].readerId, copyId: target.copyId, businessAt }, makeIdempotencyKey('race-a')),
      api.checkoutLoan({ readerId: candidates[1].readerId, copyId: target.copyId, businessAt }, makeIdempotencyKey('race-b')),
    ])
    await loadAll()
    const lines = results.map((r, idx) => {
      if (r.status === 'fulfilled') return `请求 ${idx + 1}：HTTP ${r.status} 成功，loanId=${r.value.data.loanId}`
      const e = r.reason as { code?: string; status?: number }
      return `请求 ${idx + 1}：HTTP ${e.status || 0}，错误码 ${e.code || 'UNKNOWN'}`
    })
    const successCount = results.filter((r) => r.status === 'fulfilled').length
    notice.value = {
      type: successCount === 1 ? 'success' : 'error',
      title: `并发抢借册 ${target.copyId} 结果：${successCount} 个成功（预期恰好 1 个）`,
      extraLines: lines,
    }
    emit('dataChanged')
  } finally {
    concurrencyRunning.value = false
  }
}

onMounted(() => {
  void loadAll()
  if (props.presetReaderId) checkoutForm.readerId = props.presetReaderId
})
</script>
