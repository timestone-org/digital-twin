<script setup lang="ts">
/**
 * @fileoverview 「按项的一组数」这一块的画法：标量档走 ② 区那套指标卡，成组的
 * 数摆横条，概率侧那四块（ROC / PR / 校准 / 阈值网格）另有各自的画法。
 *
 * ⚠ 两档不能合并：标量档那几个数量纲各不相同（棵 / 层 / 个 / R²），共用一根轴
 * 之后 R²=0.99 会缩成叶子总数旁边看不见的一丝——而那两个数正是这一块要说的事。
 * ⚠ 按时刻分格的那一档（残差随时间）走序列散点：横条把每格的名字印成一串裸 ISO
 * 时刻，且条与条之间没有时间距离，整段偏移在上面看不出来（规格 §5-22）。
 * ⚠ 分位点那一档（正态 QQ）走 qq 态散点：这张图要读的是「点偏离对角线多远」，
 * 而横条上一根都没有对角线可偏，51 个分位点会摊成 51 根谁也不看的横条。
 * ⚠ 单位只认 payload 给的那个，一处都不查阈值表与单位表——指标卡也按 `column`
 * 档摆：列名当指标键塞进扁平字典是键空间冲突，某列恰好叫 `mape` 时无量纲的数会
 * 被印上百分号，叫 `r2` 时还会被套上回归阈值染色（规格 §4.3、R-34）。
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

/** 概率侧那四块按逐项的键认；认不出的一律走横条那条老路。 */
const kind = computed(() => curveKindOf(props.block.payload))

const curve = computed(() => {
  const found = kind.value
  if (found === null || found === 'grid') return null
  return buildCurve(props.block.payload, found)
})

/** 按时刻分格的那一档；不是这一档就给 null，交回原来的横条画法。 */
const drift = computed(() =>
  isDrift(props.block.payload)
    ? buildDrift(props.block.payload, props.block.title)
    : null,
)

/** 分位点那一档（正态 QQ）；不是这一档就给 null，交回原来的横条画法。 */
const quantiles = computed(() =>
  isQq(props.block.payload) ? buildQq(props.block.payload) : null,
)

/**
 * 横条那套算料只服务横条。
 *
 * ⚠ 曲线上照搬那几句会句句是错话：那行结论会把「最高的一档 F1」说成这张图的
 * 结论，而顶格告警在 ROC 上恒真——它的点数按构造就是上限那么多，后端一个点都
 * 没截（`evalcurves.py::GRID_POINTS` 特意给锚点让了一格）。
 */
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

  // 会让人读出错误结论的那一句整条摆出来，不收进小问号（规格 §11 的 R-24）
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
