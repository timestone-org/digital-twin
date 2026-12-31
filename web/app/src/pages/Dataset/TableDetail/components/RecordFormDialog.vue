<script setup lang="ts">
/** @fileoverview 录入或编辑台账数据行的弹窗，展示只读公式列并提交修改。 */
import { computed, ref, watch } from 'vue'
import type { DatasetColumn, DatasetRecord } from '@dt/contracts'
import {
  DtButton,
  DtDateTimeInput,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
} from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import { formatCell, recordRowRef } from '../scripts/recordView'
import {
  BOOL_OPTIONS,
  formulaColumns,
  isBlankInput,
  recordFormOf,
  toRecordInput,
  writableColumns,
  writeHint,
  type RecordFormState,
} from '../scripts/recordForm'

const props = defineProps<{
  modelValue: boolean
  tableId: string
  columns: readonly DatasetColumn[]
  /** 正在编辑的数据行；为空表示录入新行。 */
  record: DatasetRecord | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string, hasStale: boolean]
}>()

const form = ref<RecordFormState>(recordFormOf(null, []))
const opened = ref<RecordFormState>(recordFormOf(null, []))
const busy = ref(false)
const error = ref<string | null>(null)
const tsError = ref('')

const { isDirty } = useFormDirty(
  () => form.value,
  () => props.modelValue,
)

const isEdit = computed(() => props.record !== null)
const isCollected = computed(() => props.record?.source === 'collect')
const editable = computed(() => writableColumns(props.columns))
const derived = computed(() => formulaColumns(props.columns))
const hasPointColumn = computed(() =>
  editable.value.some((column) => column.source === 'point'),
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    reset()
  },
  { immediate: true },
)

watch(
  () => props.record,
  () => {
    if (props.modelValue) reset()
  },
)

/** 根据当前目标行重置表单状态与错误提示。 */
function reset(): void {
  form.value = recordFormOf(props.record, props.columns)
  opened.value = recordFormOf(props.record, props.columns)
  error.value = null
  tsError.value = ''
}

/** 保存录入或编辑的数据行并通知父级。 */
async function save(): Promise<void> {
  const input = toRecordInput(form.value, opened.value, props.columns)
  const target = props.record
  if (target === null) {
    const created = await dataset.createDatasetRecord(props.tableId, input)
    emit('saved', '数据行已录入', created.has_stale_downstream)
    return
  }
  const saved = await dataset.updateDatasetRecord(
    recordRowRef(props.tableId, target),
    input.ts === opened.value.ts ? { values: input.values } : input,
  )
  emit('saved', '数据行已更新', saved.has_stale_downstream)
}

/**
 * 生成列输入项的显示标签。
 * @param column 列定义
 */
function labelOf(column: DatasetColumn): string {
  return column.unit ? `${column.name}（${column.unit}）` : column.name
}

/**
 * 判断该列在表单中是否必填。
 * @param column 列定义
 */
function isRequired(column: DatasetColumn): boolean {
  return column.source === 'manual' && column.is_required
}

/** 校验并提交数据行表单。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  if (form.value.ts === '') {
    tsError.value = '请选择数据时间'
    return
  }
  if (
    props.record === null &&
    isBlankInput(toRecordInput(form.value, opened.value, props.columns))
  ) {
    error.value = '请至少填写一个单元格后再保存'
    return
  }
  busy.value = true
  error.value = null
  try {
    await save()
    emit('update:modelValue', false)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    :title="isEdit ? '编辑数据行' : '录入数据'"
    description="每行记录对应一个数据周期，保存时自动计算公式列。"
    width="46rem"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSubmit">
      <DtDateTimeInput
        v-model="form.ts"
        label="数据时间"
        required
        :disabled="isCollected"
        :error="tsError"
        :hint="
          isCollected
            ? '采集记录的时间由汇总周期确定，无法修改。'
            : '补录历史记录可能影响后续记录的跨行公式结果。请在保存后按提示重算。'
        "
      />

      <DtNotice v-if="hasPointColumn" intent="warning" icon="alert-triangle">
        修改点位汇总值将生成「人工修正」标记，原始采集值仍保留。可撤销修正以恢复原值。未修改的单元格不会提交。
      </DtNotice>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <template v-for="column in editable" :key="column.id">
          <DtSelect
            v-if="column.data_type === 'bool'"
            :model-value="form.texts[column.key] ?? ''"
            :options="BOOL_OPTIONS"
            :label="labelOf(column)"
            :required="isRequired(column)"
            :hint="writeHint(column, props.record)"
            @update:model-value="form.texts[column.key] = $event"
          />
          <DtInput
            v-else
            :model-value="form.texts[column.key] ?? ''"
            :label="labelOf(column)"
            :required="isRequired(column)"
            :hint="writeHint(column, props.record)"
            @update:model-value="form.texts[column.key] = $event"
          />
        </template>
      </div>

      <div
        v-if="derived.length > 0"
        class="flex flex-col gap-1.5 rounded-md border border-border-subtle p-3 text-xs"
      >
        <span class="text-text-disabled">公式列（保存后自动计算）</span>
        <div
          v-for="column in derived"
          :key="column.id"
          class="flex items-center justify-between gap-2"
        >
          <span class="truncate text-text-secondary">{{ column.name }}</span>
          <span class="text-text-primary">
            {{
              props.record === null
                ? '保存后计算'
                : formatCell(props.record.computed[column.key], column)
            }}
          </span>
        </div>
      </div>

      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="
          () => {
            if (!busy) emit('update:modelValue', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton :loading="busy" @click="onSubmit">保存</DtButton>
    </template>
  </DtModal>
</template>
