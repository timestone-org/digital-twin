<script setup lang="ts">
/** @fileoverview 开机达标时长模型的折外评估摘要。 */
import { computed } from 'vue'
import type { ModelMetricsBlock } from '@dt/contracts'
import { DtCard, DtHelpTip, DtTag } from '@dt/ui'

import {
  COVERAGE_LOW,
  HIT_RATE_HELP,
  R2_HELP,
  MSE_HELP,
  formatMse,
  meanSquaredError,
  RELIABILITY_VIEW,
  formatCoverage,
  formatMinutes,
  formatR2,
  formatRate,
  r2Class,
} from '@/features/hvac/modelView'

const props = defineProps<{
  overall: ModelMetricsBlock
  sample: number | null
}>()

/** 误差与区间的口径：有热行统计用热行，老评估退回整体。 */
const graded = computed(() => props.overall.hot ?? props.overall)

const sampleText = computed(() => {
  if (props.overall.zero_count === null) return props.sample ?? '—'
  const hot = props.overall.hot?.count ?? 0
  return `热 ${hot} / 零 ${props.overall.zero_count}`
})
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <DtCard>
      <p class="text-xs text-text-secondary">训练样本</p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ sampleText }}
      </p>
    </DtCard>
    <DtCard>
      <p class="flex items-center gap-1 text-xs text-text-secondary">
        R²（含零行）
        <DtHelpTip label="R²（含零行）" :text="R2_HELP" />
      </p>
      <p class="mt-1 text-lg font-semibold" :class="r2Class(props.overall.r2)">
        {{ formatR2(props.overall.r2) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="flex items-center gap-1 text-xs text-text-secondary">
        MSE（含零行）
        <DtHelpTip label="MSE（含零行）" :text="MSE_HELP" />
      </p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMse(meanSquaredError(props.overall)) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">热行 MAE</p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMinutes(graded.mae) }}
      </p>
      <p class="text-xs text-text-secondary">
        含零行 MAE {{ formatMinutes(props.overall.mae) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">热行中位误差</p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMinutes(graded.medae) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">
        热行覆盖率
        <span class="text-text-disabled">（标称 80%）</span>
      </p>
      <p
        class="mt-1 text-lg font-semibold"
        :class="
          graded.coverage < COVERAGE_LOW
            ? 'text-state-warning'
            : 'text-text-primary'
        "
      >
        {{ formatCoverage(graded.coverage) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">平均区间宽度</p>
      <p class="mt-1 flex items-center gap-2">
        <span class="text-lg font-semibold text-text-primary">
          {{ formatMinutes(graded.mean_width) }}
        </span>
        <DtTag size="sm" :intent="RELIABILITY_VIEW[graded.reliability].intent">
          {{ RELIABILITY_VIEW[graded.reliability].label }}
        </DtTag>
      </p>
    </DtCard>
    <DtCard>
      <p class="flex items-center gap-1 text-xs text-text-secondary">
        判零 / 判出
        <DtHelpTip label="判零率与判出率" :text="HIT_RATE_HELP" />
      </p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatRate(props.overall.zero_hit_rate) }}
        <span class="text-text-disabled">/</span>
        {{ formatRate(props.overall.hot_hit_rate) }}
      </p>
    </DtCard>
  </div>
</template>
