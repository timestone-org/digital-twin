<script setup lang="ts">
/**
 * @fileoverview 回归评估图表视图，展示残差散点图、真值与预测值散点图及残差分布直方图。
 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { HistogramMark, NormalCurve } from '../scripts/histogramGeometry'
import type { ScatterBand, ScatterSeries } from '../scripts/scatterGeometry'
import type { MetricsPreview } from '../scripts/preview'

import HistogramChart from './HistogramChart.vue'
import ScatterPlot from './ScatterPlot.vue'

const props = defineProps<{ preview: MetricsPreview }>()

// 残差直方图参考线标记
const RESIDUAL_MARKS: HistogramMark[] = [
  { at: 0, label: '零误差', intent: 'warning' },
]

const residualCurve = computed<NormalCurve | null>(() => {
  const table = new Map(props.preview.metrics)
  const mean = table.get('residual_mean')
  const sd = table.get('residual_std')
  if (typeof mean !== 'number' || typeof sd !== 'number') return null
  return { mean, sd }
})

const truthSeries = computed<ScatterSeries[]>(() => [
  { name: '预测值', points: props.preview.pairs },
])

const residualSeries = computed<ScatterSeries[]>(() => [
  {
    name: '残差',
    points: props.preview.pairs.map(
      ([truth, guess]) => [guess, truth - guess] as const,
    ),
  },
])

const residualBand = computed<ScatterBand | null>(() => {
  const curve = residualCurve.value
  if (curve === null || !(curve.sd > 0)) return null
  return {
    low: curve.mean - curve.sd,
    high: curve.mean + curve.sd,
    label: '±1σ',
  }
})

const hasPairs = computed(() => props.preview.pairs.length > 0)

const hasAux = computed(
  () => hasPairs.value || props.preview.residualBins.length > 0,
)
</script>

<template>
  <div class="dt-ml-regress">
    <DtNotice v-if="props.preview.isPairsTrimmed" intent="info">
      结果摘要超出容量上限，未包含绘制散点图所需的样本。
      缺少预览样本不影响指标计算结果。
    </DtNotice>
    <div v-if="hasPairs" class="dt-ml-regress__lead">
      <ScatterPlot
        mode="residual"
        :series="residualSeries"
        caption="横轴为预测值，纵轴为残差。若残差的离散程度随预测值增大而增大，可能存在异方差。"
        x-label="预测值"
        y-label="残差（真值 − 预测值）"
        :band="residualBand"
        :is-truncated="props.preview.isPairsTruncated"
      />
    </div>
    <div v-if="hasAux" class="dt-ml-regress__aux">
      <ScatterPlot
        v-if="hasPairs"
        mode="pairs"
        :series="truthSeries"
        caption="横轴为实际值，纵轴为预测值。散点越接近参考虚线，预测误差越小。"
        x-label="真值"
        y-label="预测值"
        :is-truncated="props.preview.isPairsTruncated"
      />
      <HistogramChart
        v-if="props.preview.residualBins.length > 0"
        :bins="props.preview.residualBins"
        caption="残差分布（真值 − 预测值）—— 越集中在 0 附近越好"
        axis-label="残差"
        :marks="RESIDUAL_MARKS"
        :curve="residualCurve"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-regress {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__lead {
    --dt-ml-chart-max: min(44rem, 100%);
  }

  &__aux {
    --dt-ml-chart-max: 100%;

    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(44rem, 100%), 44rem));
    gap: 1rem;
    align-items: start;
  }
}
</style>
