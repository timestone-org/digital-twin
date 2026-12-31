<script setup lang="ts">
/**
 * @fileoverview 历史/线上开机预测误差摘要三卡（全部 / 真实记录 / 历史补全）。
 * 分别展示样本量、MAE、RMSE、有符号偏差，以及 0 分钟与等待事件子指标。
 */
import { computed } from 'vue'
import type {
  PredictionAccuracyBlock,
  ShutdownPredictionSummary,
  StartupPredictionSummary,
} from '@dt/contracts'

import {
  formatMinutesValue,
  formatSignedMinutes,
} from './startupPredictionComparison'
import type { PredictionKind } from './usePredictionBackfill'

const props = withDefaults(
  defineProps<{
    kind?: PredictionKind
    summary: StartupPredictionSummary | ShutdownPredictionSummary
  }>(),
  { kind: 'startup' },
)

const isShutdown = computed(() => props.kind === 'shutdown')
const actionLabel = computed(() => (isShutdown.value ? '关机' : '开机'))

interface MetricCardItem {
  key: string
  title: string
  hint: string
  block: PredictionAccuracyBlock
}

const cards = computed<MetricCardItem[]>(() => [
  {
    key: 'overall',
    title: '全部已预测',
    hint: `当前筛选下全部可用且未排除的已预测${actionLabel.value}`,
    block: props.summary.overall,
  },
  {
    key: 'recorded',
    title: '真实记录',
    hint: `${actionLabel.value}当时生效模型记录的真实预测（绝不覆盖）`,
    block: props.summary.recorded,
  },
  {
    key: 'backfilled',
    title: '历史补全',
    hint: `使用当前生效模型对存量历史${actionLabel.value}回填的预测`,
    block: props.summary.backfilled,
  },
])
</script>

<template>
  <div class="grid gap-3 md:grid-cols-3 tabular-nums">
    <article
      v-for="card in cards"
      :key="card.key"
      class="flex flex-col gap-2 rounded-lg border border-border-subtle bg-surface-base p-3"
    >
      <div class="flex items-center justify-between gap-2">
        <h3 class="m-0 text-sm font-semibold text-text-primary">
          {{ card.title }}
        </h3>
        <span class="text-xs text-text-secondary">
          {{ card.block.sample_count }} 条
        </span>
      </div>
      <p class="m-0 text-2xs text-text-disabled">{{ card.hint }}</p>
      <dl class="m-0 grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt class="text-text-secondary">MAE</dt>
          <dd class="m-0 mt-0.5 font-semibold text-text-primary">
            {{ formatMinutesValue(card.block.mae) }}
          </dd>
        </div>
        <div>
          <dt class="text-text-secondary">RMSE</dt>
          <dd class="m-0 mt-0.5 font-semibold text-text-primary">
            {{ formatMinutesValue(card.block.rmse) }}
          </dd>
        </div>
        <div>
          <dt class="text-text-secondary">偏差</dt>
          <dd class="m-0 mt-0.5 font-semibold text-text-primary">
            {{ formatSignedMinutes(card.block.bias) }}
          </dd>
        </div>
      </dl>
      <div
        class="flex flex-wrap justify-between gap-x-3 gap-y-1 border-t border-border-subtle pt-2 text-2xs text-text-secondary"
      >
        <span>
          0 分钟（{{ card.block.zero_count }}）：MAE
          {{ formatMinutesValue(card.block.zero_mae) }}
        </span>
        <span>
          {{ isShutdown ? '延迟失标' : '等待事件' }}（{{
            card.block.waiting_count
          }}）：MAE
          {{ formatMinutesValue(card.block.waiting_mae) }}
        </span>
      </div>
    </article>
  </div>
</template>
