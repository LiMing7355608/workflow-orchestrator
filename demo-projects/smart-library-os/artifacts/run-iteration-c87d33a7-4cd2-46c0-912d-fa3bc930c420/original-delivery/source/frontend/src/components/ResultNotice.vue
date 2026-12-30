<template>
  <div
    v-if="notice"
    class="result-notice"
    :class="`notice-${notice.type}`"
    :data-testid="notice.type === 'error' ? 'error-notice' : 'success-notice'"
    :data-notice-code="notice.error?.code || ''"
    role="status"
  >
    <div class="notice-main">
      <strong>{{ notice.title }}</strong>
      <el-tag v-if="notice.error" type="danger" size="small">{{ notice.error.code }}</el-tag>
      <el-tag v-if="notice.error?.isConflict" type="warning" size="small">HTTP 409 · 数据未变更</el-tag>
      <el-tag v-if="notice.replayed" type="success" size="small" data-testid="replayed-tag">Idempotent-Replayed: true</el-tag>
      <button type="button" class="notice-close" aria-label="关闭提示" @click="$emit('close')">×</button>
    </div>
    <p v-if="notice.detail" class="notice-text">{{ notice.detail }}</p>
    <p v-if="notice.error" class="notice-text">{{ explainError(notice.error) }}</p>
    <div v-if="notice.error" class="notice-meta mono">
      <span>HTTP {{ notice.error.status }}</span>
      <span>requestId: {{ notice.error.requestId }}</span>
      <span v-if="notice.idempotencyKey">Idempotency-Key: {{ notice.idempotencyKey }}</span>
    </div>
    <p v-else-if="notice.idempotencyKey" class="notice-meta mono">Idempotency-Key: {{ notice.idempotencyKey }}</p>
    <ul v-if="notice.extraLines?.length" class="notice-lines">
      <li v-for="(line, i) in notice.extraLines" :key="i">{{ line }}</li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { explainError, type ApiError } from '../api'

export interface NoticeModel {
  type: 'success' | 'error' | 'info'
  title: string
  detail?: string
  error?: ApiError | null
  replayed?: boolean
  idempotencyKey?: string
  extraLines?: string[]
}

defineProps<{ notice: NoticeModel | null }>()
defineEmits<{ close: [] }>()
</script>
