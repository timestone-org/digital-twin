<script setup lang="ts">
/**
 * @fileoverview 历史/线上开机预测对比双图：实际 vs 预测散点图 + 误差随时间趋势图。
 * 使用轻量主题变量 SVG（不拉整包 ScatterChart），明确区分「真实记录」与「历史补全」。
 */
import { computed } from 'vue'
import { DtEmpty, DtNotice } from '@dt/ui'

import {
  CHART_HEIGHT,
  CHART_PAD_X,
  CHART_PAD_Y,
  CHART_WIDTH,
  buildErrorTrendGeometry,
  buildScatterGeometry,
  type AnyPredictionPoint,
} from './startupPredictionComparison'
import type { PredictionKind } from './usePredictionBackfill'

const props = withDefaults(
  defineProps<{
    kind?: PredictionKind
    points: readonly AnyPredictionPoint[]
    isTruncated: boolean
  }>(),
  { kind: 'startup' },
)

const isShutdown = computed(() => props.kind === 'shutdown')
const actionLabel = computed(() => (isShutdown.value ? '关机' : '开机'))

const scatter = computed(() => buildScatterGeometry(props.points))
const trend = computed(() => buildErrorTrendGeometry(props.points))

const plotWidth = CHART_WIDTH - CHART_PAD_X * 2
const plotHeight = CHART_HEIGHT - CHART_PAD_Y * 2
</script>

<template>
  <DtNotice v-if="isTruncated" intent="info">
    图表仅展示筛选范围内最近 {{ points.length }} 次已预测{{
      actionLabel
    }}，完整明细可在下表翻页查看。
  </DtNotice>

  <ul
    class="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-text-secondary"
  >
    <li class="flex items-center gap-1.5">
      <span class="size-2.5 rounded-full bg-accent-primary/80" />
      真实记录（{{ actionLabel }}当时生效模型）
    </li>
    <li class="flex items-center gap-1.5">
      <span class="size-2.5 rounded-full bg-state-warning/80" />
      历史补全（当前生效模型回填）
    </li>
  </ul>

  <DtEmpty
    v-if="points.length === 0"
    :title="`当前筛选条件下暂无已预测${actionLabel}样本`"
    :hint="`可调整筛选条件，或使用上方「补全历史预测」为存量${actionLabel}事件生成预测值。`"
  />

  <div v-else class="grid gap-4 lg:grid-cols-2">
    <figure
      class="m-0 flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-surface-base p-3"
    >
      <figcaption class="text-xs font-medium text-text-primary">
        {{
          isShutdown
            ? '实际首次失标时长 vs 预测失标时长（分钟）'
            : '实际达标时长 vs 预测时长（分钟）'
        }}
      </figcaption>
      <svg
        :viewBox="`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`"
        class="h-auto w-full select-none"
        role="img"
        :aria-label="
          isShutdown
            ? '实际首次失标时长与预测失标时长散点图'
            : '实际达标时长与预测时长散点图'
        "
      >
        <line
          v-for="tick in scatter.ticks"
          :key="`sy-${tick.value}`"
          :x1="CHART_PAD_X"
          :x2="CHART_WIDTH - CHART_PAD_X"
          :y1="CHART_HEIGHT - CHART_PAD_Y - tick.position * plotHeight"
          :y2="CHART_HEIGHT - CHART_PAD_Y - tick.position * plotHeight"
          class="stroke-border-subtle"
          stroke-width="1"
          stroke-dasharray="2 3"
        />
        <line
          :x1="CHART_PAD_X"
          :y1="CHART_HEIGHT - CHART_PAD_Y"
          :x2="CHART_WIDTH - CHART_PAD_X"
          :y2="CHART_PAD_Y"
          class="stroke-text-disabled"
          stroke-width="1"
          stroke-dasharray="4 4"
        />
        <text
          v-for="tick in scatter.ticks"
          :key="`sly-${tick.value}`"
          :x="CHART_PAD_X - 6"
          :y="CHART_HEIGHT - CHART_PAD_Y - tick.position * plotHeight + 3"
          class="fill-text-secondary text-[10px] tabular-nums"
          text-anchor="end"
        >
          {{ tick.value }}
        </text>
        <text
          v-for="tick in scatter.ticks"
          :key="`slx-${tick.value}`"
          :x="CHART_PAD_X + tick.position * plotWidth"
          :y="CHART_HEIGHT - 6"
          class="fill-text-secondary text-[10px] tabular-nums"
          text-anchor="middle"
        >
          {{ tick.value }}
        </text>
        <circle
          v-for="dot in scatter.dots"
          :key="dot.id"
          :cx="dot.x"
          :cy="dot.y"
          :r="dot.isRecorded ? 3.5 : 3"
          :class="
            dot.isRecorded ? 'fill-accent-primary/80' : 'fill-state-warning/80'
          "
        >
          <title>{{ dot.title }}</title>
        </circle>
      </svg>
    </figure>

    <figure
      class="m-0 flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-surface-base p-3"
    >
      <figcaption class="text-xs font-medium text-text-primary">
        预测偏差随时间变化（预测 − 实际，分钟）
      </figcaption>
      <svg
        :viewBox="`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`"
        class="h-auto w-full select-none"
        role="img"
        aria-label="预测偏差随时间变化趋势图"
      >
        <line
          v-for="tick in trend.ticks"
          :key="`ty-${tick.value}`"
          :x1="CHART_PAD_X"
          :x2="CHART_WIDTH - CHART_PAD_X"
          :y1="tick.y"
          :y2="tick.y"
          class="stroke-border-subtle"
          stroke-width="1"
          stroke-dasharray="2 3"
        />
        <line
          :x1="CHART_PAD_X"
          :x2="CHART_WIDTH - CHART_PAD_X"
          :y1="trend.zeroY"
          :y2="trend.zeroY"
          class="stroke-text-secondary"
          stroke-width="1.2"
        />
        <polyline
          v-if="trend.dots.length > 1"
          :points="trend.polyline"
          fill="none"
          class="stroke-border-strong"
          stroke-width="1"
        />
        <text
          v-for="tick in trend.ticks"
          :key="`tly-${tick.value}`"
          :x="CHART_PAD_X - 6"
          :y="tick.y + 3"
          class="fill-text-secondary text-[10px] tabular-nums"
          text-anchor="end"
        >
          {{ tick.value > 0 ? `+${tick.value}` : tick.value }}
        </text>
        <circle
          v-for="dot in trend.dots"
          :key="dot.id"
          :cx="dot.x"
          :cy="dot.y"
          :r="dot.isRecorded ? 3.5 : 3"
          :class="
            dot.isRecorded ? 'fill-accent-primary/80' : 'fill-state-warning/80'
          "
        >
          <title>{{ dot.title }}</title>
        </circle>
      </svg>
    </figure>
  </div>
</template>
