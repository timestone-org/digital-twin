<script setup lang="ts">
/**
 * @fileoverview 按评估算子身份派发指标、分类、回归、交叉验证和重要性结果。
 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import {
  metricHintOf,
  labelOf,
  metricSpaceOf,
  unitOf,
} from '../scripts/metricBands'
import { metricNumber } from '../scripts/numbers'
import type { MetricsPreview } from '../scripts/preview'

import ClassificationMetricsView from './ClassificationMetricsView.vue'
import FoldScoreView from './FoldScoreView.vue'
import ImportanceView from './ImportanceView.vue'
import RegressionMetricsView from './RegressionMetricsView.vue'

const props = withDefaults(
  defineProps<{
    preview: MetricsPreview
    code?: string | undefined
    positiveLabel?: number | null | undefined
    classificationAverage?: string | undefined
    /**
     * 这一路还带回了讲解块。
     *
     * ⚠ 「没有产出任何指标」要 metrics 与 blocks **双空**才成立（规格 §4.3）：
     * 重要性与基线分早已搬进块里，只看 metrics 的话，那句话会印在一整屏数的
     * 正下方。
     */
    hasBlocks?: boolean
  }>(),
  { hasBlocks: false, code: '', positiveLabel: null },
)

type MetricsShape =
  'folds' | 'importance' | 'classification' | 'regression' | 'plain'

// 交叉验证的四个标量一起来一起走（`diagnostics._summary`），认一个就够
const FOLD_KEY = 'score_mean'
const SHAPES_BY_CODE: Readonly<Record<string, MetricsShape>> = {
  feature_importance: 'importance',
  cross_validate: 'folds',
  classification_metrics: 'classification',
  regression_metrics: 'regression',
  residual_analysis: 'regression',
}

const keys = computed(() => props.preview.metrics.map(([key]) => key))

/** 键是指标名还是列名。列名按原样显示（规格 R-34）。 */
const space = computed(() => {
  if (props.code === 'feature_importance') return 'column'
  if (props.code !== '') return 'metric'
  return metricSpaceOf(keys.value)
})

/** 四种「有没有东西可看」的判据都不成立时，这份摘要里没有可画的。 */
const isBlank = computed(() => {
  const preview = props.preview
  return (
    preview.metrics.length === 0 &&
    preview.pairs.length === 0 &&
    preview.residualBins.length === 0 &&
    preview.labels.length === 0 &&
    preview.matrix.length === 0
  )
})

/**
 * 真的一个数都没有：摘要与块双空（规格 §4.3）。
 *
 * ⚠ 只看摘要的话，这句话会印在一整屏块里的数正下方——重要性与基线分早就搬进
 * 块里了，`metrics` 空着是常态。
 */
const isSilent = computed(() => isBlank.value && !props.hasBlocks)

/**
 * 这份摘要该画成哪一屏。
 *
 * ⚠ 折数那一档要排在分类前面：交叉验证在分类模型上跑出来的 `task` 也是
 * `classification`，按 task 先判会把四个标量画成一张空混淆矩阵。
 */
const isPlainShape = computed(
  () => isBlank.value || props.code === 'clustering_analysis',
)
const shape = computed<MetricsShape>(() => {
  const preview = props.preview
  if (isPlainShape.value) return 'plain'
  const declared = SHAPES_BY_CODE[props.code]
  if (declared !== undefined) return declared
  if (space.value === 'column') return 'importance'
  if (keys.value.includes(FOLD_KEY)) return 'folds'
  if (preview.task === 'classification' || preview.labels.length > 0) {
    return 'classification'
  }
  const hasPlots = preview.pairs.length > 0 || preview.residualBins.length > 0
  return hasPlots || preview.task === 'regression' ? 'regression' : 'plain'
})

const OPTIONAL_CLUSTERING_METRICS = new Set([
  'inertia',
  'aic',
  'bic',
  'noise_rows',
  'noise_ratio',
])

/** 指标卡只在键是指标名时摆：列名建的键摆成一排灰标签正是这次要治的病。 */
const cards = computed(() =>
  space.value === 'column'
    ? []
    : props.preview.metrics
        .filter(([key, value]) => {
          if (
            props.code === 'clustering_analysis' &&
            value === null &&
            OPTIONAL_CLUSTERING_METRICS.has(key)
          ) {
            return false
          }
          const aggregate =
            props.classificationAverage &&
            props.classificationAverage !== 'binary'
          const hasExplicit = keys.value.some(
            (name) => name === 'precision_macro',
          )
          return !(
            aggregate &&
            hasExplicit &&
            ['precision', 'recall', 'f1'].includes(key)
          )
        })
        .map(([key, value]) => ({
          key,
          label: labelOf(key),
          text:
            value === null
              ? '无定义'
              : `${metricNumber(key, value)}${unitOf(key)}`,
          hint: metricHintOf(key),
        })),
)
</script>

<template>
  <div class="dt-ml-metrics">
    <ul v-if="cards.length > 0" class="dt-ml-metrics__list">
      <li v-for="card in cards" :key="card.key" :title="card.hint">
        <span class="dt-ml-metrics__name">{{ card.label }}</span>
        <span class="font-mono font-semibold tabular-nums text-text-title">{{
          card.text
        }}</span>
      </li>
    </ul>
    <DtNotice v-if="isSilent" intent="warning"> 当前步骤暂无评估指标 </DtNotice>
    <ClassificationMetricsView
      v-if="shape === 'classification'"
      :preview="props.preview"
      :positive-label="props.positiveLabel"
      :average="props.classificationAverage"
    />
    <RegressionMetricsView
      v-else-if="shape === 'regression'"
      :preview="props.preview"
    />
    <FoldScoreView
      v-else-if="shape === 'folds'"
      :metrics="props.preview.metrics"
      :has-fold-blocks="props.hasBlocks"
    />
    <ImportanceView
      v-else-if="shape === 'importance'"
      :metrics="props.preview.metrics"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-ml-metrics {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin: 0;
    padding: 0;
    list-style: none;

    li {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 6rem;
      padding: 0.5rem 0.75rem;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      background: var(--surface-raised);
    }
  }

  &__name {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
