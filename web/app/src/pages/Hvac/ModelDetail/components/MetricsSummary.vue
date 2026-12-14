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

const sampleScope = computed(() =>
  props.overall.hot ? '非零时长样本' : '全部样本',
)

const sampleText = computed(() => {
  if (props.overall.zero_count === null) return props.sample ?? '—'
  const hot = props.overall.hot?.count ?? 0
  return `非零时长 ${hot} / 零时长 ${props.overall.zero_count}`
})
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <DtCard>
      <p class="text-xs text-text-secondary">
        训练样本
        <DtHelpTip
          label="训练样本分类说明"
          text="按实际达标时长区分样本。零时长表示开机时已达标，非零时长表示开机后仍需等待达标。"
        />
      </p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ sampleText }}
      </p>
    </DtCard>
    <DtCard>
      <p class="flex items-center gap-1 text-xs text-text-secondary">
        R²（全部样本）
        <DtHelpTip label="R²（全部样本）" :text="R2_HELP" />
      </p>
      <p class="mt-1 text-lg font-semibold" :class="r2Class(props.overall.r2)">
        {{ formatR2(props.overall.r2) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="flex items-center gap-1 text-xs text-text-secondary">
        MSE（全部样本）
        <DtHelpTip label="MSE（全部样本）" :text="MSE_HELP" />
      </p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMse(meanSquaredError(props.overall)) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">
        {{ sampleScope }} MAE
        <DtHelpTip
          label="平均绝对误差说明"
          text="预测时长与实际达标时长之差的绝对值取平均，单位为分钟。数值越小，平均偏差越小。"
        />
      </p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMinutes(graded.mae) }}
      </p>
      <p v-if="props.overall.hot" class="text-xs text-text-secondary">
        全部样本 MAE {{ formatMinutes(props.overall.mae) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">{{ sampleScope }}绝对误差中位数</p>
      <p class="mt-1 text-lg font-semibold text-text-primary">
        {{ formatMinutes(graded.medae) }}
      </p>
    </DtCard>
    <DtCard>
      <p class="text-xs text-text-secondary">
        {{ sampleScope }}覆盖率
        <DtHelpTip
          label="预测区间覆盖率说明"
          text="实际达标时长落在预测区间内的样本比例。标称 80% 表示期望每 100 个样本中约有 80 个落在区间内。"
        />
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
        判零率 / 判出率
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
