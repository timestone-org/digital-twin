<script setup lang="ts">
/**
 * @fileoverview 录入 / 编辑一行数据的弹窗。公式列只读展示，保存后由后端算。
 *
 * ⚠ 点位汇总列填进去的值会被记成**人工修正**（盖住采集原值）而不是改采集值，
 * 所以只提交用户真的动过的那几格——理由与做法见 `scripts/recordForm.ts`。
 * ⚠ 查询用原时刻定位。只有在表单里改了数据时间，才提交新时刻。
 */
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
  /** 正在改的那一行；`null` 即录入新行。 */
  record: DatasetRecord | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string, hasStale: boolean]
}>()

const form = ref<RecordFormState>(recordFormOf(null, []))
// 打开那一刻的取值：认「哪几格被动过」的基准，见 scripts/recordForm.ts
const opened = ref<RecordFormState>(recordFormOf(null, []))
const busy = ref(false)
const error = ref<string | null>(null)
const tsError = ref('')

const { isDirty } = useFormDirty(
  () => form.value,
  () => props.modelValue,
)

const isEdit = computed(() => props.record !== null)
// ⚠ 采集行的 row_id 由桶派生，挪走数据时间后原桶会再长出一行，故后端拒改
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
  // ⚠ immediate：组件挂载时就已经是打开态的那种，只监听变化的 watch 一次都不跑
  { immediate: true },
)

// 开着的时候被换成另一行（表格里点了别的行的编辑）同样要重播种
watch(
  () => props.record,
  () => {
    if (props.modelValue) reset()
  },
)

function reset(): void {
  form.value = recordFormOf(props.record, props.columns)
  opened.value = recordFormOf(props.record, props.columns)
  error.value = null
  tsError.value = ''
}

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
 * 输入框的标签：单位跟在列名后面，不放占位符里——一填值就看不见了。
 * @param column 列定义
 */
function labelOf(column: DatasetColumn): string {
  return column.unit ? `${column.name}（${column.unit}）` : column.name
}

/**
 * 这一列要不要打必填星号；点位汇总列的必填由采集兜着，不拦手填。
 * @param column 列定义
 */
function isRequired(column: DatasetColumn): boolean {
  return column.source === 'manual' && column.is_required
}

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
    // ⚠ 取值的类型转换与必填校验一概由后端裁定，这里只如实转述它那一句：
    // 两处各写一份规则，迟早漂成两种口径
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

      <!-- 公式列只读摆着：改原始值时能立刻看到会影响到哪几个派生指标 -->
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
