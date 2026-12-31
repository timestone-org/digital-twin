<script setup lang="ts">
/**
 * @fileoverview 离线点位绑定对话框，提供模板导出、文件导入、校验预览与保存确认。
 */
import type { DtTableColumn } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtFilePicker,
  DtModal,
  DtNotice,
  DtPagination,
  DtTable,
  DtTag,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { OfflineBindingPlan } from '../scripts/offlineBindingTypes'

const props = defineProps<{
  open: boolean
  working: 'xlsx' | 'csv' | 'preview' | 'save' | null
  blocked: string
  error: string
  review: { fileName: string; plan: OfflineBindingPlan } | null
  canApply: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  export: [format: 'xlsx' | 'csv']
  preview: [file: File]
  apply: []
}>()

const columns: readonly DtTableColumn[] = [
  { key: 'slot', label: '行号与绑定槽', width: '25%' },
  { key: 'before', label: '原来源', width: '23%' },
  { key: 'after', label: '目标来源', width: '27%' },
  { key: 'result', label: '校验结果', width: '25%' },
]

const page = ref(1)
const size = ref(20)
const busy = computed(() => props.working !== null || props.blocked !== '')
const ordered = computed(() =>
  [...(props.review?.plan.rows ?? [])].sort(
    (a, b) => Number(b.status === 'error') - Number(a.status === 'error'),
  ),
)
const shown = computed(() => {
  const offset = (page.value - 1) * size.value
  return ordered.value.slice(offset, offset + size.value).map((row) => ({
    ...row,
    id: String(row.rowNumber),
  }))
})
watch(
  () => props.review,
  () => {
    page.value = 1
  },
)

/**
 * 选择待导入的绑定表文件并触发预览。
 * @param files 用户选中的文件列表
 */
function select(files: File[]): void {
  const file = files[0]
  if (file !== undefined) emit('preview', file)
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="离线点位绑定"
    width="54rem"
    :close-on-backdrop="false"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="flex flex-col gap-4">
      <p class="text-sm text-text-secondary">
        同一份表可回填采集实时值、采集历史和台账最新值。Excel
        附带可读取的服务器目录。 每行填写一组目标编码，空白行保留原绑定。使用
        CSV 时请保存为 UTF-8，并将编码列设为文本。
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <DtButton
          icon="download"
          variant="outline"
          :loading="working === 'xlsx'"
          :disabled="busy"
          @click="emit('export', 'xlsx')"
        >
          导出 Excel 模板
        </DtButton>
        <DtButton
          icon="download"
          variant="outline"
          :loading="working === 'csv'"
          :disabled="busy"
          @click="emit('export', 'csv')"
        >
          导出 CSV 模板
        </DtButton>
        <DtFilePicker
          accept=".xlsx,.csv"
          label="导入绑定表"
          :disabled="busy"
          @select="select"
        />
      </div>

      <DtNotice v-if="error" intent="danger" icon="alert-circle">
        {{ error }}
      </DtNotice>
      <DtNotice v-else-if="blocked && working !== 'save'" intent="warning">
        {{ blocked }}
      </DtNotice>
      <DtNotice v-else-if="working === 'preview'">
        正在核对大屏版本、绑定槽和服务器目录…
      </DtNotice>

      <div v-if="review" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1" role="status">
          <span class="min-w-0 break-all text-sm">{{ review.fileName }}</span>
          <DtTag v-if="review.plan.changeCount" intent="info">
            {{ review.plan.changeCount }} 条变更
          </DtTag>
          <DtTag v-if="review.plan.errorCount" intent="danger">
            {{ review.plan.errorCount }} 条需修正
          </DtTag>
        </div>
        <DtNotice v-if="review.plan.errorCount" intent="warning">
          修正表格中的错误后重新导入。
        </DtNotice>
        <DtNotice v-else-if="review.plan.changeCount === 0" intent="neutral">
          表格没有需要保存的绑定变更。
        </DtNotice>
        <DtCard v-if="shown.length" padding="none" class="overflow-hidden">
          <DtTable
            :columns="columns"
            :rows="shown"
            min-width="40rem"
            fixed-layout
            caption="点位绑定导入预览"
          >
            <template #cell-slot="{ row }">
              <div class="break-words">{{ row.nodeLabel }}</div>
              <div class="break-words text-text-secondary">
                第 {{ row.rowNumber }} 行 · {{ row.slotLabel }}
              </div>
            </template>
            <template #cell-before="{ row }">
              <span class="break-all">{{ row.before || '—' }}</span>
            </template>
            <template #cell-after="{ row }">
              <span class="break-all">{{ row.after || '—' }}</span>
            </template>
            <template #cell-result="{ row }">
              <span
                class="break-words"
                :class="row.status === 'error' ? 'text-state-danger' : ''"
              >
                {{ row.message }}
              </span>
            </template>
          </DtTable>
        </DtCard>
        <DtPagination
          v-if="ordered.length > 20 || ordered.length > size"
          v-model:page="page"
          v-model:size="size"
          :total="ordered.length"
          aria-label="绑定预览分页"
        />
      </div>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        :disabled="working === 'save'"
        @click="emit('update:open', false)"
      >
        关闭
      </DtButton>
      <DtButton
        v-if="review"
        icon="check"
        :loading="working === 'save'"
        :disabled="!canApply"
        @click="emit('apply')"
      >
        确认并保存
      </DtButton>
    </template>
  </DtModal>
</template>
