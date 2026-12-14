<script setup lang="ts">
/**
 * @fileoverview 回归这一屏的图：预测-残差、真值-预测两张散点 + 残差直方图
 * （设计规格 §5-20、§5-22）。指标卡在派发外壳 `MetricsView.vue` 上。
 *
 * ⚠ 主体图是**残差对预测值**那张：它答的是「错在哪、有没有系统性偏差」；真值
 * 预测散点只答「准不准」，那件事指标卡上的 R² 已经说过了，故它是辅图。
 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { HistogramMark, NormalCurve } from '../scripts/histogramGeometry'
import type { ScatterBand, ScatterSeries } from '../scripts/scatterGeometry'
import type { MetricsPreview } from '../scripts/preview'

import HistogramChart from './HistogramChart.vue'
import ScatterPlot from './ScatterPlot.vue'

const props = defineProps<{ preview: MetricsPreview }>()

/** 残差图上那条线；落在数据范围之外时直方图自己会改成一行字，不画到框外去。 */
const RESIDUAL_MARKS: HistogramMark[] = [
  { at: 0, label: '零误差', intent: 'warning' },
]

/**
 * 同均值同方差的正态参考曲线。
 *
 * ⚠ 两个参数就在同一份 metrics 里：残差分析算子产出的偏均值与离散度，今天只印
 * 成两个数字，与那张直方图互不相干（规格 §5-22）。
 */
const residualCurve = computed<NormalCurve | null>(() => {
  const table = new Map(props.preview.metrics)
  const mean = table.get('residual_mean')
  const sd = table.get('residual_std')
  if (typeof mean !== 'number' || typeof sd !== 'number') return null
  return { mean, sd }
})

/** 真值（横）对预测值（纵）：一路点，理想线由 pairs 态自己画。 */
const truthSeries = computed<ScatterSeries[]>(() => [
  { name: '预测值', points: props.preview.pairs },
])

/**
 * 预测值（横）对残差（纵）。
 *
 * ⚠ 这张图是回归诊断的第一张：残差随预测值变大而变大 = 异方差，R² 一点也
 * 看不出来（规格 §5-20）。数据就是同一份 pairs，不必再接一个评估算子。
 */
const residualSeries = computed<ScatterSeries[]>(() => [
  {
    name: '残差',
    points: props.preview.pairs.map(
      ([truth, guess]) => [guess, truth - guess] as const,
    ),
  },
])

/** ±1σ 带；两个参数就在同一份 metrics 里，缺一个就不画。 */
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

/** 空的区不摆：外层是带 gap 的纵向 flex，空 div 会留下一道无来由的白缝。 */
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
    <!-- 主体图：回归诊断的第一张，答的是「错在哪、有没有系统性偏差」 -->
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

  // 主体图独占一行，宽度是规格 §3.2 给主体图的那一档
  // ⚠ 上限必须由摆图的这一区给：图元件自己不焊死，`svg` 的 viewBox 会把 7px 的
  // 刻度字连同线宽一起等比缩，被挤窄的图上那些数字就成了糊掉的一团
  &__lead {
    --dt-ml-chart-max: min(44rem, 100%);
  }

  // 辅图格的列宽下限与主体图同档，摆得下两张 44rem 的图才排两列。
  // ⚠ 辅图不靠画小来分主次——`svg` 的 viewBox 把 7px 的刻度字按「渲染宽 ÷ 360」
  // 等比缩，28rem 的图上刻度字只有 8.7px，读不出数的图不是次要的图，是废图。
  // 主次改由摆放次序与图注承担
  &__aux {
    --dt-ml-chart-max: 100%;

    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(44rem, 100%), 44rem));
    gap: 1rem;
    align-items: start;
  }
}
</style>
