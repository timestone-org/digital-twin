<script setup lang="ts">
/** @fileoverview 提供公式样例值试算面板，用于展示公式计算结果及缺失或历史引用提示。 */
import { computed, onUnmounted, ref } from 'vue'
import type { DatasetFormulaColumn, DatasetFormulaPreview } from '@dt/contracts'
import { DtButton, DtInput } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = defineProps<{
  tableId: string
  columnKey: string
  formula: string
  /** 公式引用的本表列标识列表。 */
  sameRow: readonly string[]
  /** 可用于展示名称和单位的列定义列表。 */
  columns: readonly DatasetFormulaColumn[]
  /** 是否允许执行试算。 */
  ready: boolean
  unit: string
}>()

const values = ref<Record<string, string>>({})
const busy = ref(false)
const failure = ref('')
const result = ref<DatasetFormulaPreview | null>(null)
const tracedFor = ref<string | null>(null)
const raced = useRacedFetch()

const fields = computed(() =>
  props.sameRow.map((key) => {
    const column = props.columns.find((one) => one.key === key)
    return {
      key,
      label: column?.name ?? key,
      placeholder: column?.unit ?? '数值',
    }
  }),
)

const shown = computed(() =>
  tracedFor.value === props.formula ? result.value : null,
)

const missing = computed(() => shown.value?.missing ?? [])

/**
 * 根据列标识获取显示名称。
 * @param key 列标识
 */
function nameOf(key: string): string {
  return props.columns.find((one) => one.key === key)?.name ?? key
}

const shownValue = computed(() => {
  const value = shown.value?.value
  if (value === null || value === undefined) return '空'
  if (typeof value === 'boolean') return value ? '真' : '假'
  if (typeof value === 'number' || typeof value === 'string')
    return String(value)
  return JSON.stringify(value)
})

/** 将输入的样例值整理为试算请求参数。 */
function collect(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(values.value)) {
    const text = raw.trim()
    if (text === '') continue
    const parsed = Number(text)
    out[key] = Number.isFinite(parsed) ? parsed : text
  }
  return out
}

/** 发起公式试算并更新结果状态。 */
function run(): void {
  const formula = props.formula
  busy.value = true
  failure.value = ''
  void raced.run(
    (signal) =>
      dataset.previewDatasetFormula(
        props.tableId,
        {
          formula,
          column_key: props.columnKey || undefined,
          values: collect(),
        },
        signal,
      ),
    {
      ok: (preview) => {
        result.value = preview
        tracedFor.value = formula
      },
      fail: (caught) => {
        result.value = null
        tracedFor.value = null
        failure.value = describeError(caught)
      },
      settled: () => (busy.value = false),
    },
  )
}

onUnmounted(() => raced.cancel())
</script>

<template>
  <details class="text-2xs">
    <summary class="cursor-pointer text-text-disabled">公式试算</summary>
    <div class="mt-2 flex flex-col gap-2">
      <p v-if="!props.ready" class="text-text-disabled">
        公式校验通过之后才能试算。
      </p>
      <p v-else-if="fields.length === 0" class="text-text-disabled">
        当前公式未引用本表列，无需输入样例值，可直接试算。
      </p>
      <div v-else class="flex flex-wrap gap-2">
        <label
          v-for="field in fields"
          :key="field.key"
          class="flex flex-col gap-0.5"
        >
          <span class="text-text-disabled">{{ field.label }}</span>
          <div class="w-24">
            <DtInput
              :model-value="values[field.key] ?? ''"
              size="sm"
              inputmode="decimal"
              :aria-label="`${field.label} 的样例值`"
              :placeholder="field.placeholder"
              @update:model-value="values[field.key] = $event"
            />
          </div>
        </label>
      </div>

      <div>
        <DtButton size="sm" :disabled="!props.ready || busy" @click="run">
          {{ busy ? '试算中…' : '试算' }}
        </DtButton>
      </div>

      <p v-if="failure" class="text-state-danger">{{ failure }}</p>
      <div v-else-if="shown" class="flex flex-col gap-1">
        <p v-if="!shown.is_ok" class="text-state-danger">
          {{ shown.error ?? '公式计算失败' }}
        </p>
        <template v-else>
          <p class="text-text-secondary">
            结果：<span class="text-text-primary">{{ shownValue }}</span>
            <span v-if="props.unit" class="text-text-disabled">{{
              props.unit
            }}</span>
          </p>
          <p v-if="missing.length > 0" class="text-state-warning">
            以下列缺少输入值，导致试算结果为空：{{
              missing.map(nameOf).join('、')
            }}
          </p>
          <p v-if="shown.should_suggest_sum" class="text-text-disabled">
            加法遇到缺失就整条为空；想跳过缺失可以改用 SUM(…)。
          </p>
          <p v-if="shown.history_refs.length > 0" class="text-text-disabled">
            试算不读历史，下面这些引用一律按空算：{{
              shown.history_refs.join('、')
            }}
          </p>
        </template>
      </div>
    </div>
  </details>
</template>
