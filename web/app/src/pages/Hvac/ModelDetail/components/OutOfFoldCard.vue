<script setup lang="ts">
/** @fileoverview 折外预测总览卡片，展示散点对比、误差分布、按折稳定性与最大误差记录。 */
import { computed, ref } from 'vue'
import type { DtSegmentedOption, DtSelectOption } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtHelpTip,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtSpinner,
} from '@dt/ui'

import { formatSet } from '@/features/hvac/modelView'
import ErrorHistogram from './ErrorHistogram.vue'
import FoldStabilityBar from './FoldStabilityBar.vue'
import PredictionScatter from './PredictionScatter.vue'
import TopErrorList from './TopErrorList.vue'
import { SCATTER_MAX_ROWS, type OutOfFold } from '../scripts/useOutOfFold'

// 显示上限说明文案
const CAP_HELP =
  `为保证散点清晰和页面响应速度，图表最多显示 ${SCATTER_MAX_ROWS} 条记录。` +
  '完整记录可在明细表中分页查看。'

// 坐标刻度切换选项
const SCALE_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'linear', label: '线性' },
  { value: 'sqrt', label: '压缩' },
]

const props = defineProps<{
  outOfFold: OutOfFold
  /** 可选的服务组合列表。 */
  sets: readonly (readonly string[])[]
  /** 当前筛选的组合键，空串表示全部。 */
  filter: string
}>()

const emit = defineEmits<{ 'update:filter': [value: string] }>()

const scale = ref<'linear' | 'sqrt'>('linear')

const filterOptions = computed<DtSelectOption[]>(() => [
  { value: '', label: '全部组合' },
  ...props.sets.map((set) => ({
    value: formatSet(set),
    label: formatSet(set),
  })),
])

const loaded = computed(() => props.outOfFold.rows.value.length)
const total = computed(() => props.outOfFold.total.value)
const isCapped = computed(() => total.value > loaded.value)
const isBlank = computed(
  () =>
    !props.outOfFold.loading.value &&
    props.outOfFold.error.value === null &&
    loaded.value === 0,
)

/**
 * 切换散点图的坐标刻度模式。
 * @param value 选中的刻度值
 */
function onScale(value: string): void {
  if (value === 'linear' || value === 'sqrt') scale.value = value
}
</script>

<template>
  <DtCard class="min-w-0">
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-semibold text-text-primary">
        折外预测概览
        <DtHelpTip
          label="折外预测说明"
          text="交叉验证时，每条样本都由未使用该样本训练的模型进行预测。将这些预测值与实际达标时长对比，可评估模型对新样本的预测能力。"
        />
      </h2>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <DtSelect
          class="w-44"
          size="sm"
          :model-value="props.filter"
          :options="filterOptions"
          aria-label="按组合过滤"
          @update:model-value="emit('update:filter', $event)"
        />
        <DtSegmented
          :model-value="scale"
          :options="SCALE_OPTIONS"
          size="sm"
          aria-label="坐标刻度"
          @update:model-value="onScale"
        />
      </div>
    </div>

    <ul
      class="m-0 mb-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-2xs text-text-secondary"
    >
      <li class="flex items-center gap-1">
        <span class="size-2 rounded-full bg-accent-primary/70" />命中
      </li>
      <li class="flex items-center gap-1">
        <span class="size-2 rounded-full bg-state-warning" />漏盖
      </li>
      <li class="flex items-center gap-1">
        <span
          class="size-2 rounded-full bg-text-disabled/40"
        />零时长（预测为零）
      </li>
      <li class="flex items-center gap-1">
        <span class="h-2 w-4 rounded-sm bg-accent-primary/20" />±MAE 带
      </li>
    </ul>

    <DtNotice v-if="props.outOfFold.error.value" intent="danger">
      {{ props.outOfFold.error.value }}
      <DtButton
        class="ml-2"
        variant="outline"
        size="sm"
        @click="props.outOfFold.reload()"
      >
        重试
      </DtButton>
    </DtNotice>

    <DtEmpty
      v-else-if="isBlank"
      title="暂无折外预测"
      hint="训练完成后，可比较各次开机的预测时长与实际达标时长。"
    />

    <template v-else>
      <div class="grid min-w-0 gap-4 lg:grid-cols-[24rem_minmax(0,1fr)]">
        <PredictionScatter
          :rows="props.outOfFold.filtered.value"
          :hot-mae="props.outOfFold.hotMae.value"
          :scale="scale"
        />
        <div class="flex min-w-0 flex-col gap-4">
          <ErrorHistogram
            :rows="props.outOfFold.hotRows.value"
            :hot-mae="props.outOfFold.hotMae.value"
          />
          <FoldStabilityBar :stats="props.outOfFold.foldStats.value" />
        </div>
      </div>

      <div class="mt-3">
        <TopErrorList :rows="props.outOfFold.topErrors.value" />
      </div>
    </template>

    <p class="mt-2 flex items-center gap-1 text-2xs text-text-disabled">
      <template v-if="props.outOfFold.loading.value">
        <DtSpinner :size="12" />
        已载入 {{ loaded }} / {{ total }} 条…
      </template>
      <template v-else-if="isCapped">
        共 {{ total }} 条折外预测，图表仅显示 {{ loaded }} 条
        <DtHelpTip label="图表显示上限说明" :text="CAP_HELP" />
      </template>
      <template v-else>
        共 {{ total }} 条折外预测，图表显示 {{ loaded }} 条
      </template>
    </p>
  </DtCard>
</template>
