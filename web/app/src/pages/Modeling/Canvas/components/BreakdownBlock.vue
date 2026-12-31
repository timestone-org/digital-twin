<script setup lang="ts">
/**
 * @fileoverview 展示分项统计报告块，根据内容形态自动切换为指标卡、横条列表、
 * 概率曲线、阈值滑块、时间漂移散点或正态分位散点视图。
 */
import { DtEmpty } from '@dt/ui'
import { computed } from 'vue'

import { buildBreakdown } from '../scripts/breakdownParts'
import { buildDrift, isDrift } from '../scripts/driftSeries'
import { buildCurve } from '../scripts/probabilityCurves'
import { buildQq, isQq } from '../scripts/qqPoints'
import type { ReportBlock } from '../scripts/reportBlocks'
import { curveKindOf } from '../scripts/reportBlocks'

import BarList from './BarList.vue'
import ScatterPlot from './ScatterPlot.vue'
import StatCards from './StatCards.vue'
import ThresholdSlider from './ThresholdSlider.vue'

const props = defineProps<{ block: ReportBlock }>()

const view = computed(() =>
  buildBreakdown(props.block.payload, props.block.tier),
)

const kind = computed(() => curveKindOf(props.block.payload))

const curve = computed(() => {
  const found = kind.value
  if (found === null || found === 'grid') return null
  return buildCurve(props.block.payload, found)
})

const drift = computed(() =>
  isDrift(props.block.payload)
    ? buildDrift(props.block.payload, props.block.title)
    : null,
)

const quantiles = computed(() =>
  isQq(props.block.payload) ? buildQq(props.block.payload) : null,
)

const isPlain = computed(
  () => kind.value === null && drift.value === null && quantiles.value === null,
)
</script>

<template>
  <section class="dt-ml-breakdown">
    <p class="dt-ml-breakdown__title">{{ props.block.title }}</p>
    <p v-if="view.caption !== ''" class="dt-ml-breakdown__caption">
      {{ view.caption }}
    </p>
    <DtEmpty
      v-if="view.isEmpty"
      size="inline"
      title="暂无分项统计"
      hint="当前步骤未生成统计项，缺失结果不计为零。"
    />
    <ThresholdSlider
      v-else-if="kind === 'grid'"
      :payload="props.block.payload"
    />
    <ScatterPlot
      v-else-if="drift !== null"
      mode="series"
      :series="drift.series"
      :x-label="drift.xLabel"
      :y-label="drift.yLabel"
      :note="drift.note"
    />
    <ScatterPlot
      v-else-if="quantiles !== null"
      mode="qq"
      :series="quantiles.series"
      :x-label="quantiles.xLabel"
      :y-label="quantiles.yLabel"
      :note="quantiles.note"
    />
    <ScatterPlot
      v-else-if="curve !== null"
      mode="curve"
      :series="curve.series"
      :rules="curve.rules"
      :x-label="curve.xLabel"
      :y-label="curve.yLabel"
      :diagonal="curve.diagonal"
      :note="curve.note"
    />
    <StatCards v-else-if="view.isCards" :items="view.cards" space="column" />
    <BarList
      v-else
      :items="view.rows"
      :mode="view.isPairs ? 'pairs' : 'single'"
      :pair-labels="view.pairLabels"
      :unit="view.unit"
      :reference="view.reference"
      empty-text="暂无分项统计"
    />
    <p v-if="isPlain && view.summary !== ''" class="dt-ml-breakdown__summary">
      {{ view.summary }}
    </p>
    <p v-if="isPlain && view.strayNote !== ''" class="dt-ml-breakdown__note">
      {{ view.strayNote }}
    </p>
    <p v-if="isPlain && view.capNote !== ''" class="dt-ml-breakdown__cut">
      {{ view.capNote }}
    </p>
    <p
      v-for="note in view.notes"
      :key="note.text"
      class="dt-ml-breakdown__note"
      :class="`dt-ml-breakdown__note--${note.level}`"
    >
      {{ note.text }}
    </p>
  </section>
</template>

<style scoped lang="scss">
.dt-ml-breakdown {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__caption,
  &__summary,
  &__note {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__note--alert {
    padding: 0.375rem 0.5rem;
    border: 1px solid var(--state-warning);
    border-radius: var(--radius-sm);
    background: rgba(var(--state-warning-rgb), 0.08);
    color: var(--text-primary);
  }

  &__caption,
  &__summary,
  &__note,
  &__cut {
    margin: 0;
  }

  &__summary {
    color: var(--text-primary);
  }

  &__cut {
    color: var(--state-warning-on-surface);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
