<script setup lang="ts">
/** @fileoverview 批量编辑先预览差异，再逐条保存并列出失败项。 */
import { computed, ref } from 'vue'
import type { CollectPoint, DtDataColumn } from '@dt/contracts'
import {
  DtButton,
  DtDataView,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTag,
} from '@dt/ui'
import {
  BATCH_FIELD_GUIDES,
  BATCH_FIELDS,
  previewPointEdits,
  type PointEditPreview,
} from '../scripts/batchPointEdit'
import { useBatchPointEdit } from '../scripts/useBatchPointEdit'

const props = defineProps<{ points: readonly CollectPoint[] }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const field = ref('unit')
const value = ref('')
const preview = ref<PointEditPreview[] | null>(null)
const error = ref('')
const submitted = ref(false)
const batch = useBatchPointEdit()
const isDirty = computed(
  () =>
    !submitted.value && (value.value.trim() !== '' || preview.value !== null),
)
const fieldGuide = computed(
  () =>
    BATCH_FIELD_GUIDES[field.value] ?? {
      placeholder: '请输入新值',
      hint: '点击「预览修改」确认变更前后差异后再保存。',
    },
)
const rows = computed(() =>
  submitted.value ? batch.failures.value : (preview.value ?? []),
)
// 预览与失败列表表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '点位' },
  { key: 'before', label: '修改前', width: '10rem' },
  { key: 'after', label: '修改后', width: '10rem' },
]

/** 切换待修改字段时清空当前预览与错误提示。 */
function onFieldChange(): void {
  preview.value = null
  error.value = ''
}

/** 生成当前输入对应的批量修改预览。 */
function prepare(): void {
  error.value = ''
  try {
    preview.value = previewPointEdits(props.points, field.value, value.value)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '输入无效'
  }
}

/** 提交当前预览或失败项并通知刷新。 */
async function save(): Promise<void> {
  const items = submitted.value ? [...batch.failures.value] : preview.value
  if (items === null || items.length === 0) return
  await batch.save(items)
  submitted.value = true
  emit('saved')
}
</script>

<template>
  <DtModal
    :model-value="true"
    :dirty="isDirty"
    title="批量编辑点位"
    :description="`已选中 ${points.length} 个点位，先预览变更差异再逐条保存`"
    width="56rem"
    :close-on-backdrop="!batch.busy.value"
    @update:model-value="!batch.busy.value && emit('close')"
  >
    <div class="flex flex-col gap-3">
      <div
        v-if="!submitted"
        class="flex flex-col gap-2 rounded-md border border-border-subtle bg-surface-sunken/40 p-3"
      >
        <div
          class="grid grid-cols-1 items-end gap-3 sm:grid-cols-[13rem_minmax(0,1fr)_auto]"
        >
          <DtSelect
            v-model="field"
            :options="BATCH_FIELDS"
            label="修改字段"
            :disabled="batch.busy.value"
            @update:model-value="onFieldChange"
          />
          <DtInput
            v-model="value"
            label="新值"
            :placeholder="fieldGuide.placeholder"
            :disabled="batch.busy.value"
            @update:model-value="preview = null"
            @enter="prepare"
          />
          <DtButton
            variant="outline"
            intent="primary"
            :disabled="batch.busy.value"
            @click="prepare"
          >
            预览修改
          </DtButton>
        </div>
        <p class="m-0 text-xs text-text-secondary">{{ fieldGuide.hint }}</p>
      </div>

      <DtNotice v-if="error" role="alert" intent="danger" icon="alert-circle">
        {{ error }}
      </DtNotice>
      <DtNotice
        v-if="submitted"
        :intent="batch.failures.value.length ? 'warning' : 'success'"
        :icon="batch.failures.value.length ? 'alert-triangle' : 'check'"
      >
        已处理 {{ batch.completed.value }} 项，失败
        {{ batch.failures.value.length }} 项。成功项不会重复提交。
      </DtNotice>
      <DtNotice
        v-if="preview?.length === 0 && !submitted"
        intent="info"
        icon="alert-circle"
      >
        没有需要修改的点位。
      </DtNotice>

      <div
        v-if="preview && preview.length > 0 && !submitted"
        class="flex items-center gap-2 text-xs text-text-secondary"
      >
        <DtTag intent="primary" size="sm">待更新 {{ preview.length }} 项</DtTag>
        <span>
          共 {{ points.length }} 个已选点位，其中
          {{ points.length - preview.length }} 个取值已相同将自动跳过。
        </span>
      </div>

      <DtDataView
        v-if="rows.length"
        view="table"
        :rows="rows"
        :columns="COLUMNS"
        :layout="{
          toggle: false,
          minWidth: '36rem',
          fill: false,
          fixedLayout: true,
        }"
        class="max-h-80 overflow-auto"
      >
        <template #cell-before="{ row }">
          <span class="font-mono text-xs text-text-secondary">
            {{ row.before || '未设置' }}
          </span>
        </template>
        <template #cell-after="{ row }">
          <span class="font-mono text-xs text-text-primary">
            {{ row.after || '清空' }}
          </span>
        </template>
        <template #cell-name="{ row }">
          <span>{{ row.name }}</span>
          <p v-if="'error' in row" class="m-0 text-xs text-state-danger">
            {{ row.error }}
          </p>
        </template>
      </DtDataView>
      <p v-if="batch.busy.value" class="m-0 text-sm" role="status">
        已处理 {{ batch.completed.value }} 项，请等待本批完成。
      </p>
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="batch.busy.value"
        @click="emit('close')"
      >
        关闭
      </DtButton>
      <DtButton
        :loading="batch.busy.value"
        :disabled="rows.length === 0"
        @click="save"
      >
        {{ submitted ? '重试失败项' : '保存以上修改' }}
      </DtButton>
    </template>
  </DtModal>
</template>
