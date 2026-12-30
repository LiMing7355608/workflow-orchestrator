<template>
  <div class="management-view">
    <div class="section-header">
      <div>
        <h2 id="books-heading">图书书目与入藏编目</h2>
        <p class="muted small">书目与实体馆藏册分表管理；馆员可新增书目、检索书目并跳转到馆藏册登记。</p>
      </div>
      <el-button size="small" @click="loadBooks">刷新书目</el-button>
    </div>

    <ResultNotice :notice="notice" @close="notice = null" />

    <div class="two-col">
      <section class="panel">
        <h3>新增书目编目（POST /books）</h3>
        <form class="stack-form" data-testid="book-create-form" @submit.prevent="submitCreate">
          <label class="field">
            <span class="field-label">ISBN（10..13 位字符，唯一）</span>
            <el-input v-model="form.isbn" data-testid="book-isbn" />
          </label>
          <div class="btn-row">
            <el-button size="small" @click="fillDuplicateIsbn">填入已有 ISBN（测 409）</el-button>
          </div>
          <label class="field">
            <span class="field-label">书名</span>
            <el-input v-model="form.title" data-testid="book-title" />
          </label>
          <label class="field">
            <span class="field-label">作者（模拟标识）</span>
            <el-input v-model="form.author" />
          </label>
          <label class="field">
            <span class="field-label">一级分类</span>
            <el-select v-model="form.categoryId">
              <el-option v-for="c in dims?.categories || []" :key="c.categoryId" :label="`${c.categoryId} · ${c.name}`" :value="c.categoryId" />
            </el-select>
          </label>
          <label class="field">
            <span class="field-label">出版年份（1900..2026）</span>
            <el-input-number v-model="form.publishYear" :min="1900" :max="2026" controls-position="right" style="width: 100%" />
          </label>
          <el-button type="primary" native-type="submit" :loading="submitting" data-testid="book-submit">提交编目</el-button>
        </form>
      </section>

      <section class="panel">
        <h3>书目列表（GET /books）</h3>
        <form class="list-filter-row" @submit.prevent="searchBooks">
          <el-input v-model="q" placeholder="按书名/作者/ISBN 搜索" clearable style="max-width: 240px" data-testid="book-q" />
          <el-select v-model="catFilter" placeholder="全部分类" clearable style="max-width: 180px" @change="searchBooks">
            <el-option v-for="c in dims?.categories || []" :key="c.categoryId" :label="c.name" :value="c.categoryId" />
          </el-select>
          <el-button type="primary" plain native-type="submit" @click="searchBooks">查询</el-button>
        </form>
        <div v-if="loading" class="loading-line">加载书目中…</div>
        <template v-else>
          <div class="table-wrap">
            <el-table :data="books" size="small" border stripe style="width: 100%" data-testid="books-table">
              <el-table-column prop="bookId" label="书目 ID" width="88" />
              <el-table-column prop="isbn" label="ISBN" width="132" />
              <el-table-column prop="title" label="书名" min-width="170" show-overflow-tooltip />
              <el-table-column prop="author" label="作者" min-width="120" />
              <el-table-column prop="categoryId" label="分类" width="70" />
              <el-table-column prop="publishYear" label="年份" width="74" />
              <el-table-column label="册件" width="110">
                <template #default="scope">
                  <el-button size="small" link type="primary" @click="$emit('openCopies', scope.row.bookId)">查看馆藏册</el-button>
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
              @current-change="(p: number) => { page = p; void loadBooks() }"
            />
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { api, ApiError, makeIdempotencyKey, type Book, type Dimensions } from '../api'
import ResultNotice, { type NoticeModel } from './ResultNotice.vue'

const props = defineProps<{ dims: Dimensions | null }>()
defineEmits<{ openCopies: [bookId: string] }>()

const books = ref<Book[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 10
const q = ref('')
const catFilter = ref('')
const loading = ref(false)
const submitting = ref(false)
const notice = ref<NoticeModel | null>(null)
let isbnSeq = 1

const form = reactive({
  isbn: nextSuggestedIsbn(),
  title: '模拟新增编目图书',
  author: '模拟作者 新编',
  categoryId: 'C01',
  publishYear: 2024,
})

function nextSuggestedIsbn(): string {
  isbnSeq += 1
  return `97870088${String(isbnSeq).padStart(4, '0')}`
}

async function loadBooks() {
  loading.value = true
  try {
    const r = await api.listBooks({ q: q.value || undefined, categoryId: catFilter.value || undefined, page: page.value, pageSize })
    books.value = r.data.items
    total.value = r.data.total
  } catch (err) {
    notice.value = toNotice(err)
  } finally {
    loading.value = false
  }
}

function searchBooks() {
  page.value = 1
  void loadBooks()
}

function fillDuplicateIsbn() {
  if (books.value[0]) form.isbn = books.value[0].isbn
}

async function submitCreate() {
  submitting.value = true
  const key = makeIdempotencyKey('book')
  try {
    const r = await api.createBook({ ...form }, key)
    notice.value = {
      type: 'success',
      title: `编目成功：${r.data.bookId} · ${r.data.title}`,
      detail: '新书目已进入书目列表，可前往馆藏册页为其登记实体册件。',
      idempotencyKey: key,
    }
    form.isbn = nextSuggestedIsbn()
    await loadBooks()
  } catch (err) {
    notice.value = { ...toNotice(err), idempotencyKey: key }
  } finally {
    submitting.value = false
  }
}

function toNotice(err: unknown): NoticeModel {
  const e = err instanceof ApiError ? err : new ApiError({ message: String(err), status: 0, code: 'UNKNOWN_ERROR', requestId: 'unknown' })
  return { type: 'error', title: '编目失败（未写入）', error: e }
}

onMounted(() => {
  void loadBooks()
})
</script>
