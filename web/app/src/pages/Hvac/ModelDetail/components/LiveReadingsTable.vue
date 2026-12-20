<script setup lang="ts">
/** @fileoverview 展示房间内各空调机组的最新工况读数并支持就地微调。 */
import { computed } from 'vue'
import type {
  AcUnitLiveReading,
  AcUnitReadingValues,
  DtDataColumn,
  DtIntent,
} from '@dt/contracts'
import { DtDataView, DtHelpTip, DtNumberInput, DtTag } from '@dt/ui'

import { formatDateTime, formatSince } from '@/utils/datetime'
import {
  hasAnyReading,
  isStaleReading,
  type ReadingDraft,
} from '@/features/hvac/liveTest'

// 运行状态指标说明文案
const RUNNING_HELP =
  '查询时段内无读数时，运行状态显示为「未知」，不能据此判定空调已停机。' +
  '运行状态仅供评估读数可靠性，不参与推荐计算。'

// 机组读数表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'serial', label: '机组', width: '4.5rem', card: 'title' },
  { key: 'sampled', label: '采样', width: '6.5rem' },
  { key: 'running', label: '运行', width: '5rem' },
  { key: 'room', label: '房间温/湿', width: '13rem', align: 'right' },
  { key: 'fresh', label: '新风温/湿', width: '13rem', align: 'right' },
  { key: 'chilled', label: '冷冻水供水', width: '8.5rem', align: 'right' },
]

/**
 * 将机组运行状态映射为标签文案与语义色。
 * @param state 机组运行状态
 */
function runningView(state: boolean | null): {
  label: string
  intent: DtIntent
} {
  if (state === null) return { label: '未知', intent: 'warning' }
  return { label: state ? '运行' : '停机', intent: 'neutral' }
}

const props = defineProps<{
  units: readonly AcUnitLiveReading[]
  asOf: string
  now?: Date
  draft: Readonly<ReadingDraft>
  isTuning: boolean
}>()

const emit = defineEmits<{
  edit: [serial: string, key: keyof AcUnitReadingValues, value: number | null]
}>()

const rows = computed(() =>
  props.units.map((unit) => {
    const values = props.draft[unit.serial] ?? unit.readings
    return {
      id: unit.serial,
      serial: unit.serial,
      sampled:
        unit.sampled_at === null
          ? '—'
          : formatSince(unit.sampled_at, props.now),
      sampledTitle: formatDateTime(unit.sampled_at),
      isStale: isStaleReading(props.asOf, unit.sampled_at),
      running: runningView(unit.is_running),
      isBlank: !hasAnyReading(values),
      values,
    }
  }),
)

/**
 * 将单个工况读数格式化为展示文本。
 * @param value 工况读数
 */
function show(value: number | null): string {
  return value === null ? '—' : String(Number(value.toFixed(1)))
}

/**
 * 向上派发单项机组读数的编辑值。
 * @param serial 机组编号
 * @param key 读数字段键
 * @param value 编辑后的数值
 */
function onEdit(
  serial: string,
  key: keyof AcUnitReadingValues,
  value: number | undefined,
): void {
  emit('edit', serial, key, value ?? null)
}
</script>

<template>
  <DtDataView
    view="table"
    :columns="COLUMNS"
    :rows="rows"
    :loading="false"
    :error="null"
    :layout="{
      toggle: false,
      minWidth: '51rem',
      fill: false,
      fixedLayout: true,
    }"
    :empty="{ title: '当前房间暂无已绑定数据源的空调' }"
  >
    <template #toolbar>
      <span class="inline-flex items-center gap-1 text-2xs text-text-secondary">
        运行状态
        <DtHelpTip label="运行状态" :text="RUNNING_HELP" />
      </span>
    </template>

    <template #cell-serial="{ row }">
      <span class="font-mono text-xs" :class="{ 'opacity-60': row.isBlank }">
        {{ row.serial }}
      </span>
    </template>
    <template #cell-sampled="{ row }">
      <span
        class="whitespace-nowrap"
        :class="row.isStale ? 'text-state-warning' : ''"
        :title="row.sampledTitle"
      >
        {{ row.sampled }}
      </span>
    </template>
    <template #cell-running="{ row }">
      <DtTag size="sm" :intent="row.running.intent">
        {{ row.running.label }}
      </DtTag>
    </template>
    <template #cell-room="{ row }">
      <div
        v-if="props.isTuning"
        class="grid min-w-0 grid-cols-2 items-center gap-1.5"
      >
        <DtNumberInput
          class="min-w-0"
          :model-value="row.values.workshop_temp_avg ?? undefined"
          size="sm"
          :steppers="false"
          aria-label="房间温度"
          @update:model-value="onEdit(row.serial, 'workshop_temp_avg', $event)"
        />
        <DtNumberInput
          class="min-w-0"
          :model-value="row.values.workshop_humidity_avg ?? undefined"
          size="sm"
          :steppers="false"
          aria-label="房间湿度"
          @update:model-value="
            onEdit(row.serial, 'workshop_humidity_avg', $event)
          "
        />
      </div>
      <span v-else-if="row.isBlank" class="text-text-disabled">无数据</span>
      <span v-else>
        {{ show(row.values.workshop_temp_avg) }} /
        {{ show(row.values.workshop_humidity_avg) }}
      </span>
    </template>
    <template #cell-fresh="{ row }">
      <div
        v-if="props.isTuning"
        class="grid min-w-0 grid-cols-2 items-center gap-1.5"
      >
        <DtNumberInput
          class="min-w-0"
          :model-value="row.values.fresh_air_temp ?? undefined"
          size="sm"
          :steppers="false"
          aria-label="新风温度"
          @update:model-value="onEdit(row.serial, 'fresh_air_temp', $event)"
        />
        <DtNumberInput
          class="min-w-0"
          :model-value="row.values.fresh_air_humidity ?? undefined"
          size="sm"
          :steppers="false"
          aria-label="新风湿度"
          @update:model-value="onEdit(row.serial, 'fresh_air_humidity', $event)"
        />
      </div>
      <span v-else-if="row.isBlank" class="text-text-disabled">无数据</span>
      <span v-else>
        {{ show(row.values.fresh_air_temp) }} /
        {{ show(row.values.fresh_air_humidity) }}
      </span>
    </template>
    <template #cell-chilled="{ row }">
      <DtNumberInput
        v-if="props.isTuning"
        class="min-w-0"
        :model-value="row.values.chilled_water_supply_temp ?? undefined"
        size="sm"
        :steppers="false"
        aria-label="冷冻水供水温度"
        @update:model-value="
          onEdit(row.serial, 'chilled_water_supply_temp', $event)
        "
      />
      <span v-else-if="row.isBlank" class="text-text-disabled">无数据</span>
      <span v-else>{{ show(row.values.chilled_water_supply_temp) }}</span>
    </template>
  </DtDataView>
</template>
