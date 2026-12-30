<template>
  <div class="management-view">
    <div class="section-header">
      <div>
        <h2 id="readers-heading">读者档案管理（模拟读者）</h2>
        <p class="muted small">读者仅为档案与分析对象；所有姓名均为模拟标识。档案编辑通过契约的受限状态接口完成，逾期不会自动触发受限（BR-1）。</p>
      </div>
      <el-button size="small" @click="loadReaders">刷新读者</el-button>
    </div>

    <ResultNotice :notice="notice" @close="notice = null" />

    <div class="two-col">
      <section class="panel">
        <h3>读者注册（POST /readers）</h3>
        <form class="stack-form" data-testid="reader-create-form" @submit.prevent="submitCreate">
          <label class="field">
            <span class="field-label">读者证号 cardNo（6..32 位，唯一）</span>
            <el-input v-model="form.cardNo" data-testid="reader-cardNo" />
          </label>
          <div class="btn-row">
            <el-button size="small" @click="fillDuplicateCard">填入已有证号（测 409）</el-button>
          </div>
          <label class="field">
            <span class="field-label">模拟读者显示名（禁止真实个人信息）</span>
            <el-input v-model="form.displayName" data-testid="reader-name" />
          </label>
          <label class="field">
            <span class="field-label">读者类型（A-12 假设枚举）</span>
            <el-select v-model="form.readerType" data-testid="reader-type">
              <el-option value="student" label="student · 学生" />
              <el-option value="staff" label="staff · 教职工" />
              <el-option value="public" label="public · 社会公众" />
            </el-select>
          </label>
          <label class="field">
            <span class="field-label">可借上限 loanLimit（0..50）</span>
            <el-input-number v-model="form.loanLimit" :min="0" :max="50" style="width: 100%" />
          </label>
          <label class="field">
            <span class="field-label">注册业务时间 businessAt</span>
            <el-input v-model="form.businessAt" />
          </label>
          <el-button type="primary" native-type="submit" :loading="submitting" data-testid="reader-submit">注册读者</el-button>
        </form>
      </section>

      <section class="panel">
        <h3>读者档案列表与编辑</h3>
        <div class="list-filter-row">
          <el-select v-model="filterType" placeholder="全部读者类型" clearable style="width: 170px" @change="reloadPage1">
            <el-option value="student" label="student · 学生" />
            <el-option value="staff" label="staff · 教职工" />
            <el-option value="public" label="public · 社会公众" />
          </el-select>
          <el-select v-model="filterRestricted" placeholder="全部受限状态" clearable style="width: 160px" @change="reloadPage1">
            <el-option value="false" label="正常（未受限）" />
            <el-option value="true" label="受限" />
          </el-select>
        </div>

        <div v-if="loading" class="loading-line">加载读者档案中…</div>
        <template v-else>
          <div class="table-wrap">
            <el-table :data="readers" size="small" border stripe style="width: 100%" data-testid="readers-table">
              <el-table-column prop="readerId" label="ID" width="70" />
              <el-table-column prop="cardNo" label="读者证" width="122" />
              <el-table-column prop="displayName" label="模拟读者" min-width="118" />
              <el-table-column label="类型" width="94">
                <template #default="scope">{{ readerTypeText(scope.row.readerType) }}</template>
              </el-table-column>
              <el-table-column prop="loanLimit" label="可借上限" width="86" />
              <el-table-column label="受限状态" width="104">
                <template #default="scope">
                  <el-tag size="small" :type="scope.row.restricted ? 'danger' : 'success'">
                    {{ scope.row.restricted ? '受限' : '正常' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="操作" min-width="190">
                <template #default="scope">
                  <div class="row-actions">
                    <el-button size="small" plain type="primary" :data-testid="`edit-reader-${scope.row.readerId}`" @click="openEdit(scope.row)">
                      编辑档案
                    </el-button>
                    <el-button size="small" text type="warning" @click="verifyBorrowConflict(scope.row)">试借出（受限拦截）</el-button>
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
              @current-change="(p: number) => { page = p; void loadReaders() }"
            />
          </div>
        </template>
      </section>
    </div>

    <el-dialog v-model="editVisible" title="编辑读者档案（受限状态接口）" width="min(520px, 94vw)" data-testid="reader-edit-dialog">
      <form class="stack-form" @submit.prevent="saveRestriction">
        <p class="field-hint">
          读者：{{ editTarget?.readerId }} · {{ editTarget?.cardNo }} · {{ editTarget?.displayName }}<br />
          说明：草案契约未提供通用资料 PATCH，档案编辑仅开放契约已有的受限设置（PUT /readers/{id}/restriction）。
        </p>
        <label class="field">
          <span class="field-label">设为受限状态 restricted</span>
          <el-switch v-model="editForm.restricted" active-text="受限（禁止新增借阅）" inactive-text="正常" data-testid="restriction-switch" />
        </label>
        <label class="field">
          <span class="field-label">受限原因 reason</span>
          <el-input v-model="editForm.reason" placeholder="如：证件核验暂缓 / 馆员手工解除" />
        </label>
        <label class="field">
          <span class="field-label">业务时间 businessAt</span>
          <el-input v-model="editForm.businessAt" data-testid="restriction-time" />
        </label>
      </form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" data-testid="save-restriction" @click="saveRestriction">保存档案修改</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { api, ApiError, makeIdempotencyKey, type Reader, type ReaderType } from '../api'
import { readerTypeText } from '../labels'
import ResultNotice, { type NoticeModel } from './ResultNotice.vue'



const readers = ref<Reader[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 8
const filterType = ref('')
const filterRestricted = ref('')
const loading = ref(false)
const submitting = ref(false)
const notice = ref<NoticeModel | null>(null)
let cardSeq = 100

const form = reactive({
  cardNo: nextCardNo(),
  displayName: '模拟读者 新增A',
  readerType: 'student' as ReaderType,
  loanLimit: 5,
  businessAt: '2026-11-30T11:00:00+08:00',
})

const editVisible = ref(false)
const editTarget = ref<Reader | null>(null)
const editForm = reactive({
  restricted: false,
  reason: '',
  businessAt: '2026-11-30T17:00:00+08:00',
})

function nextCardNo(): string {
  cardSeq += 1
  return `RC2099${cardSeq}`
}

function reloadPage1() {
  page.value = 1
  void loadReaders()
}

function fillDuplicateCard() {
  if (readers.value[0]) form.cardNo = readers.value[0].cardNo
}

async function loadReaders() {
  loading.value = true
  try {
    const r = await api.listReaders({
      readerType: filterType.value || undefined,
      restricted: filterRestricted.value || undefined,
      page: page.value,
      pageSize,
    })
    readers.value = r.data.items
    total.value = r.data.total
  } catch (err) {
    notice.value = toNotice(err, '读者档案加载失败')
  } finally {
    loading.value = false
  }
}

async function submitCreate() {
  submitting.value = true
  const key = makeIdempotencyKey('reader-create')
  try {
    const r = await api.createReader({ ...form }, key)
    notice.value = {
      type: 'success',
      title: `读者注册成功：${r.data.readerId} · ${r.data.displayName}`,
      idempotencyKey: key,
    }
    form.cardNo = nextCardNo()
    await loadReaders()
  } catch (err) {
    notice.value = { ...toNotice(err, '读者注册失败'), idempotencyKey: key }
  } finally {
    submitting.value = false
  }
}

function openEdit(row: Reader) {
  editTarget.value = row
  editForm.restricted = row.restricted
  editForm.reason = row.restrictedReason || ''
  editForm.businessAt = '2026-11-30T17:00:00+08:00'
  editVisible.value = true
}

async function saveRestriction() {
  if (!editTarget.value) return
  submitting.value = true
  const key = makeIdempotencyKey('reader-restr')
  try {
    const r = await api.setReaderRestriction(
      editTarget.value.readerId,
      { restricted: editForm.restricted, reason: editForm.reason || null, businessAt: editForm.businessAt },
      key,
    )
    editVisible.value = false
    notice.value = {
      type: 'success',
      title: `档案已更新：${r.data.readerId} 当前状态为「${r.data.restricted ? '受限' : '正常'}」`,
      detail: r.data.restrictedReason ? `受限原因：${r.data.restrictedReason}` : '已解除受限，可正常办理借出。',
      idempotencyKey: key,
    }
    await loadReaders()
  } catch (err) {
    notice.value = { ...toNotice(err, '档案保存失败'), idempotencyKey: key }
  } finally {
    submitting.value = false
  }
}

async function verifyBorrowConflict(row: Reader) {
  const key = makeIdempotencyKey('verify-restr')
  try {
    // 用 R 自己的借阅 ID 选一个馆册由后端校验读者状态优先级：服务端先校验受限再校验册状态。
    const copiesPage = await api.listCopies({ status: 'available', pageSize: 1 })
    const copyId = copiesPage.data.items[0]?.copyId || 'K01'
    await api.checkoutLoan(
      { readerId: row.readerId, copyId, businessAt: '2026-11-30T18:30:00+08:00' },
      key,
    )
    notice.value = { type: 'info', title: `${row.readerId} 借出未被拦截（若该读者未受限则属正常成功）` }
    await loadReaders()
  } catch (err) {
    notice.value = { ...toNotice(err, `${row.readerId} 借出验证返回错误`), idempotencyKey: key }
  }
}

function toNotice(err: unknown, title: string): NoticeModel {
  const e = err instanceof ApiError ? err : new ApiError({ message: String(err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
  return { type: 'error', title, error: e }
}

onMounted(() => {
  void loadReaders()
})
</script>
