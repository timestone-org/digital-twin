<script setup lang="ts">
/**
 * @fileoverview 知识库文档表格：展示摄取状态、块数与失败提示，并提供预览、重新解析和删除操作。
 */
import { computed } from 'vue'
import type {
  DtDataColumn,
  DtIntent,
  KnowledgeDocumentStatus,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtPaginationState } from '@dt/ui'
import { DtButton, DtCard, DtDataView, DtIconButton, DtTag } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import type { KnowledgeDocument } from '@/api/knowledge'
import { useViewMode } from '@/composables/useViewMode'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'

const props = defineProps<{
  documents: readonly KnowledgeDocument[]
  loading: boolean
  pagination?: DtPaginationState | null | undefined
  busy?: boolean | undefined
}>()

const emit = defineEmits<{
  preview: [document: KnowledgeDocument]
  reparse: [document: KnowledgeDocument]
  remove: [document: KnowledgeDocument]
  'update:page': [page: number]
  'update:size': [size: number]
}>()

// 文档表格列配置
const DOCUMENT_COLUMNS: readonly DtDataColumn[] = [
  { key: 'title', label: '文档', card: 'title' },
  { key: 'status', label: '状态', width: '7rem', card: 'meta' },
  { key: 'chunks', label: '块数', width: '4.5rem', align: 'right' },
  {
    key: 'actions',
    label: '操作',
    width: '10rem',
    align: 'right',
    card: 'actions',
  },
]

// 空文档列表提示文案
const DOCUMENT_EMPTY = {
  title: '暂无文档',
  hint: '点右上角「传文档」，传完后台会解析、切块、嵌入。',
}

// 文档摄取状态显示文案
const LABELS: Record<KnowledgeDocumentStatus, string> = {
  pending: '待处理',
  parsing: '解析中',
  chunking: '切块中',
  embedding: '嵌入中',
  indexing: '建索引中',
  ready: '已就绪',
  failed: '失败',
}

// 文档摄取状态标签语义
const INTENTS: Record<KnowledgeDocumentStatus, DtIntent> = {
  pending: 'neutral',
  parsing: 'info',
  chunking: 'info',
  embedding: 'info',
  indexing: 'info',
  ready: 'success',
  failed: 'danger',
}

// 允许重新解析的文档状态集合
const REPARSEABLE = new Set<KnowledgeDocumentStatus>([
  'pending',
  'ready',
  'failed',
])

const view = useViewMode('knowledge-documents')

const readyCount = computed(
  () => props.documents.filter((one) => one.status === 'ready').length,
)

const totalCount = computed(
  () => props.pagination?.total ?? props.documents.length,
)

const summaryText = computed(() => {
  const total = totalCount.value
  const ready = readyCount.value
  if (total > props.documents.length) {
    return `共 ${total} 份 · 本页 ${props.documents.length} 份（${ready} 份已就绪）`
  }
  return `共 ${total} 份 · ${ready} 份已就绪`
})

/**
 * 格式化文档大小与上传时间摘要。
 * @param row 文档记录
 */
function metaOf(row: KnowledgeDocument): string {
  return `${formatSize(row.sizeBytes)} · ${formatDateTime(row.createdAt)}`
}

/**
 * 判断指定状态下是否禁用重新解析操作。
 * @param status 文档摄取状态
 */
function isReparseDisabled(status: KnowledgeDocumentStatus): boolean {
  return !REPARSEABLE.has(status)
}
</script>

<template>
  <DtCard icon="table" title="文档" class="flex min-h-0 flex-col">
    <DtDataView
      v-model:view="view"
      class="min-h-0 flex-1"
      :columns="DOCUMENT_COLUMNS"
      :rows="props.documents"
      :loading="props.loading"
      :empty="DOCUMENT_EMPTY"
      :pagination="props.pagination"
      :layout="{
        minWidth: '28rem',
        fixedLayout: true,
        cardColumns: 2,
        cardMinWidth: '18rem',
        fill: true,
      }"
      @update:page="emit('update:page', $event)"
      @update:size="emit('update:size', $event)"
    >
      <template #summary>{{ summaryText }}</template>

      <template #cell-title="{ row }">
        <button
          v-if="row.hasRaw"
          type="button"
          class="block w-full truncate text-left font-medium text-accent-on-surface hover:underline"
          :title="`预览 ${row.title}`"
          @click="emit('preview', row)"
        >
          {{ row.title }}
        </button>
        <span v-else class="block truncate" :title="row.title">
          {{ row.title }}
        </span>
        <span
          v-if="row.failureReason !== ''"
          class="block truncate text-xs"
          :class="
            row.status === 'failed'
              ? 'text-state-danger'
              : 'text-text-secondary'
          "
          :title="row.failureReason"
        >
          {{ row.failureReason }}
        </span>
        <span v-else class="block truncate text-xs text-text-secondary">
          {{ metaOf(row) }}
        </span>
      </template>

      <template #cell-status="{ row }">
        <DtTag :intent="INTENTS[row.status]" size="sm">
          {{ LABELS[row.status] }}
        </DtTag>
      </template>

      <template #cell-chunks="{ row }">{{ row.chunkCount }}</template>

      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1">
          <DtIconButton
            v-if="row.hasRaw"
            intent="primary"
            icon="eye"
            label="预览原件"
            @click="emit('preview', row)"
          />
          <PermGuard :codes="[PERMISSION_CODES.knowledgeWrite]">
            <DtButton
              variant="ghost"
              size="sm"
              :disabled="props.busy || isReparseDisabled(row.status)"
              :title="
                isReparseDisabled(row.status)
                  ? '当前解析完成后才能重新解析'
                  : undefined
              "
              @click="emit('reparse', row)"
            >
              重新解析
            </DtButton>
            <DtIconButton
              intent="danger"
              icon="trash"
              label="删除文档"
              :disabled="props.busy"
              @click="emit('remove', row)"
            />
          </PermGuard>
        </div>
      </template>
    </DtDataView>
  </DtCard>
</template>
