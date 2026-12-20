<script setup lang="ts">
/** @fileoverview 展示非零达标时长样本的有符号预测误差分布与中位偏差提示。 */
import { computed } from 'vue'
import type { ModelPrediction } from '@dt/contracts'

import { signedError } from '@/features/hvac/modelView'

const WIDTH = 320 // 图表逻辑宽度
const HEIGHT = 176 // 图表逻辑高度
const PAD_X = 8 // 图表水平内边距
const PAD_BOTTOM = 22 // 图表底部坐标轴预留高度
const EDGE = 5 // 单侧分箱数量上限
const NEUTRAL_BIAS = 0.1 // 视为无系统偏差的中位误差阈值

const props = defineProps<{
  rows: readonly ModelPrediction[]
  hotMae: number | null
}>()

const binWidth = computed(() => Math.max(1, Math.ceil((props.hotMae ?? 1) / 2)))

const bins = computed(() => {
  const width = binWidth.value
  const counts = new Map<number, number>()
  for (const row of props.rows) {
    const raw = Math.round(signedError(row) / width)
    const index = Math.max(-EDGE, Math.min(EDGE, raw))
    counts.set(index, (counts.get(index) ?? 0) + 1)
  }
  const top = Math.max(1, ...counts.values())
  const slot = (WIDTH - PAD_X * 2) / (EDGE * 2 + 1)
  return range().map((index) => {
    const count = counts.get(index) ?? 0
    const height = (count / top) * (HEIGHT - PAD_BOTTOM - 4)
    return {
      index,
      count,
      x: PAD_X + (index + EDGE) * slot + slot * 0.15,
      y: HEIGHT - PAD_BOTTOM - height,
      width: slot * 0.7,
      height,
      paint: paintOf(index),
      title: `${labelOf(index, width)}：${count} 条`,
    }
  })
})

const medianBias = computed(() => {
  if (props.rows.length === 0) return 0
  const sorted = props.rows.map(signedError).sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
})

const biasText = computed(() => {
  const bias = medianBias.value
  if (Math.abs(bias) < NEUTRAL_BIAS) return '基本无系统偏差'
  const value = `${bias > 0 ? '+' : '−'}${Math.abs(bias).toFixed(1)}`
  return bias < 0
    ? `中位偏差 ${value} 分钟（预测偏短，提前量会不够）`
    : `中位偏差 ${value} 分钟（预测偏长）`
})

const edgeLabel = computed(() => (EDGE - 0.5) * binWidth.value)

/** 生成对称的分箱索引序列。 */
function range(): number[] {
  return Array.from({ length: EDGE * 2 + 1 }, (_, at) => at - EDGE)
}

/**
 * 获取指定分箱索引对应的填充样式类。
 * @param index 分箱索引
 */
function paintOf(index: number): string {
  if (index < 0) return 'fill-state-warning'
  return index === 0 ? 'fill-accent-primary' : 'fill-accent-primary/50'
}

/**
 * 生成指定分箱的误差区间提示文本。
 * @param index 分箱索引
 * @param width 分箱宽度
 */
function labelOf(index: number, width: number): string {
  if (index === -EDGE) return `误差 ≤ −${(EDGE - 0.5) * width} 分钟`
  if (index === EDGE) return `误差 ≥ +${(EDGE - 0.5) * width} 分钟`
  const low = (index - 0.5) * width
  const high = (index + 0.5) * width
  return `误差 ${low > 0 ? '+' : ''}${low} ~ ${high > 0 ? '+' : ''}${high} 分钟`
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <p class="text-xs font-medium text-text-primary">
      非零时长样本误差分布（P50 − 实际值）
    </p>
    <p v-if="props.rows.length === 0" class="text-xs text-text-secondary">
      当前组合暂无需要等待达标的样本，无法展示误差分布。
    </p>
    <template v-else>
      <svg
        :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
        preserveAspectRatio="xMinYMid meet"
        class="h-44 w-full"
        role="img"
        aria-label="非零时长样本的有符号误差直方图"
      >
        <line
          :x1="PAD_X"
          :y1="HEIGHT - PAD_BOTTOM"
          :x2="WIDTH - PAD_X"
          :y2="HEIGHT - PAD_BOTTOM"
          class="stroke-border-strong"
        />
        <rect
          v-for="bin in bins"
          :key="bin.index"
          :x="bin.x"
          :y="bin.y"
          :width="bin.width"
          :height="bin.height"
          :class="bin.paint"
        >
          <title>{{ bin.title }}</title>
        </rect>
        <text :x="PAD_X" :y="HEIGHT - 5" class="fill-text-secondary text-xs">
          ≤ −{{ edgeLabel }}
        </text>
        <text
          :x="WIDTH / 2"
          :y="HEIGHT - 5"
          text-anchor="middle"
          class="fill-text-secondary text-xs"
        >
          0
        </text>
        <text
          :x="WIDTH - PAD_X"
          :y="HEIGHT - 5"
          text-anchor="end"
          class="fill-text-secondary text-xs"
        >
          ≥ +{{ edgeLabel }}
        </text>
      </svg>
      <p class="text-2xs text-text-secondary">{{ biasText }}</p>
    </template>
  </div>
</template>
