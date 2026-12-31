<script setup lang="ts">
/** @fileoverview 批量撤销指定列在选定时段内的人工修正，恢复自动采集值。 */
import { computed, ref, watch } from 'vue'
import type { DatasetColumn, DatasetOverrideBulkClear } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtDateTimeInput,
  DtModal,
  DtNotice,
} from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { isRangeInverted, type RecordRange } from '../scripts/recordView'

const props = defineProps<{
  modelValue: boolean
  tableId: string
  columns: readonly DatasetColumn[]
  /** 当前页数据的默认起止时间范围。 */
  range: RecordRange
  /** 当前页默认预选的列标识列表。 */
  badgedKeys: readonly string[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  cleared: []
}>()

const picked = ref<Record<string, boolean>>({})
const since = ref('')
const until = ref('')
const error = ref<string | null>(null)
const receipt = ref<DatasetOverrideBulkClear | null>(null)
const busy = ref(false)

const candidates = computed(() =>
  props.columns.filter((column) => column.source === 'point'),
)

const chosen = computed(() =>
  candidates.value
    .filter((column) => picked.value[column.key] === true)
    .map((column) => column.key),
)

const rangeHint = computed(() =>
  since.value === '' && until.value === ''
    ? '未指定起止时间，将撤销所选列在全部时间范围内的人工修正。'
    : '仅撤销指定时段内的人工修正。起止时间均留空时，范围为全部历史记录。',
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) reset()
  },
  { immediate: true },
)

/** 重置弹窗表单与回执状态。 */
function reset(): void {
  const seeded: Record<string, boolean> = {}
  for (const key of props.badgedKeys) seeded[key] = true
  picked.value = seeded
  since.value = props.range.since
  until.value = props.range.until
  error.value = null
  receipt.value = null
}

/**
 * 将空字符串时间边界转换为未指定值。
 * @param value 时间边界文本
 */
function boundOf(value: string): string | undefined {
  return value === '' ? undefined : value
}

/** 校验当前批量撤销参数是否合法。 */
function problemOf(): string | null {
  if (chosen.value.length === 0) return '请至少选择一列'
  if (isRangeInverted(since.value, until.value)) {
    return '起始时间晚于结束时间'
  }
  return null
}

/** 提交批量撤销人工修正请求。 */
async function onSubmit(): Promise<void> {
  if (busy.value) return
  const problem = problemOf()
  error.value = problem
  if (problem !== null) return
  busy.value = true
  receipt.value = null
  try {
    receipt.value = await dataset.clearDatasetOverridesInRange(props.tableId, {
      column_keys: chosen.value,
      since: boundOf(since.value),
      until: boundOf(until.value),
    })
    emit('cleared')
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
    :prevent-close="busy"
    title="批量撤销人工修正"
    description="撤销所选列在指定时段内的全部人工修正，恢复自动采集值。"
    width="36rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-4 text-sm">
      <p class="text-xs leading-5 text-text-secondary">
        撤销后将恢复原始采集值。未采集到数据的单元格将留空。通过数据迁移导入的人工修正也会一并撤销。
      </p>

      <div v-if="candidates.length === 0" class="text-xs text-text-disabled">
        当前台账未配置点位汇总列，无可撤销的人工修正。
      </div>

      <div v-else class="flex flex-col gap-1.5">
        <span class="text-xs text-text-disabled">要撤销的列</span>
        <div class="grid grid-cols-1 gap-1 sm:grid-cols-2">
          <DtCheckbox
            v-for="column in candidates"
            :key="column.id"
            :model-value="picked[column.key] === true"
            :label="column.name"
            @update:model-value="picked[column.key] = $event"
          />
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DtDateTimeInput v-model="since" label="起始时间" size="sm" />
        <DtDateTimeInput v-model="until" label="结束时间" size="sm" />
      </div>
      <p class="text-xs text-text-secondary">{{ rangeHint }}</p>

      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>

      <DtNotice
        v-if="receipt"
        :intent="receipt.is_truncated ? 'warning' : 'info'"
      >
        <span v-if="receipt.cleared_cells === 0">
          所选范围内无可撤销的人工修正，未修改任何数据。
        </span>
        <span v-else>
          已撤销 {{ receipt.cleared_rows }} 行、{{
            receipt.cleared_cells
          }}
          格人工修正<template v-if="receipt.recomputed > 0">
            ，同步重算 {{ receipt.recomputed }} 行公式</template
          ><template v-if="receipt.failed > 0">
            ，其中 {{ receipt.failed }} 行公式计算失败</template
          >。
        </span>
        <span v-if="receipt.is_truncated">
          单次最多处理
          {{ receipt.limit }}
          行。本次已按时间顺序处理最早的一批记录，仍有未处理的修正。请缩小时间范围后继续撤销。
        </span>
      </DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
      <DtButton
        intent="danger"
        icon="undo"
        :loading="busy"
        :disabled="candidates.length === 0"
        @click="onSubmit"
      >
        撤销修正
      </DtButton>
    </template>
  </DtModal>
</template>
