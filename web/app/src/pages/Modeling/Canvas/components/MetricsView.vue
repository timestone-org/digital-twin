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
    /** 是否同时存在可展示的结果块内容。 */
    hasBlocks?: boolean
  }>(),
  { hasBlocks: false, code: '', positiveLabel: null },
)

/** 评估指标展示视图类型。 */
type MetricsShape =
  'folds' | 'importance' | 'classification' | 'regression' | 'plain'

const FOLD_KEY = 'score_mean' // 交叉验证标识指标键名
// 算子编码到视图类型的映射
const SHAPES_BY_CODE: Readonly<Record<string, MetricsShape>> = {
  feature_importance: 'importance',
  cross_validate: 'folds',
  classification_metrics: 'classification',
  regression_metrics: 'regression',
  residual_analysis: 'regression',
}

const keys = computed(() => props.preview.metrics.map(([key]) => key))

const space = computed(() => {
  if (props.code === 'feature_importance') return 'column'
  if (props.code !== '') return 'metric'
  return metricSpaceOf(keys.value)
})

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

const isSilent = computed(() => isBlank.value && !props.hasBlocks)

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

// 聚类分析可选指标集合
const OPTIONAL_CLUSTERING_METRICS = new Set([
  'inertia',
  'aic',
  'bic',
  'noise_rows',
  'noise_ratio',
])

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
