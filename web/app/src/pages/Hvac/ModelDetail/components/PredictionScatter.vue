<script setup lang="ts">
/** @fileoverview 折外预测与实际达标时长的散点对比图。 */
import { computed } from 'vue'
import type { ModelPrediction } from '@dt/contracts'
import { DtEmpty } from '@dt/ui'

import { isCovered } from '@/features/hvac/modelView'

const SIZE = 384 // 画布边长
const PAD = 40 // 画布内边距
const BAND_STEPS = 32 // 参考带采样分段数

const props = defineProps<{
  rows: readonly ModelPrediction[]
  /** 参考带半宽（分钟），为空时不展示。 */
  hotMae: number | null
  scale: 'linear' | 'sqrt'
}>()

/** 散点绘制数据。 */
interface Dot {
  /** 事件起始时刻标识。 */
  id: string
  x: number
  y: number
  radius: number
  /** 点的样式类名。 */
  paint: string
  title: string
}

const limit = computed(() => {
  const values = props.rows.flatMap((row) => [row.actual_minutes, row.p50])
  const top = values.length === 0 ? 1 : Math.max(...values)
  return Math.max(10, Math.ceil(top / 10) * 10)
})

const missedCount = computed(
  () => props.rows.filter((row) => !isCovered(row)).length,
)

const summary = computed(() => {
  const total = props.rows.length
  if (total === 0) return ''
  const share = Math.round((missedCount.value / total) * 100)
  return `共 ${total} 点，其中 ${missedCount.value} 点的 80% 区间未覆盖实际值（${share}%）。`
})

const dots = computed<Dot[]>(() =>
  props.rows.map((row) => ({
    id: row.started_at,
    x: at(row.actual_minutes),
    y: SIZE - at(row.p50),
    radius: row.actual_minutes === 0 ? 2 : 2.5,
    paint: paintOf(row),
    title:
      `实际 ${row.actual_minutes} 分钟 · 预测 ${row.p50.toFixed(1)}` +
      `（${row.p10.toFixed(1)}–${row.p90.toFixed(1)}）`,
  })),
)

/**
 * 获取单条预测记录对应的点样式。
 * @param row 折外预测记录
 */
function paintOf(row: ModelPrediction): string {
  if (!isCovered(row)) return 'fill-state-warning'
  if (row.actual_minutes === 0 && row.p50 === 0) return 'fill-text-disabled/40'
  return 'fill-accent-primary/70'
}

const ticks = computed(() => {
  const step = limit.value / 4
  return [0, 1, 2, 3, 4].map((index) => ({
    value: Math.round(step * index),
    at: at(step * index),
  }))
})

const band = computed(() => {
  const mae = props.hotMae
  if (mae === null || props.rows.length === 0) return ''
  const upper: string[] = []
  const lower: string[] = []
  for (let step = 0; step <= BAND_STEPS; step += 1) {
    const x = (limit.value * step) / BAND_STEPS
    upper.push(`${at(x)},${SIZE - at(Math.min(limit.value, x + mae))}`)
    lower.push(`${at(x)},${SIZE - at(Math.max(0, x - mae))}`)
  }
  return [...upper, ...lower.reverse()].join(' ')
})

/**
 * 将达标时长换算为画布坐标位置。
 * @param minutes 达标时长（分钟）
 */
function at(minutes: number): number {
  const span = SIZE - PAD * 2
  const ratio =
    props.scale === 'sqrt'
      ? Math.sqrt(Math.max(0, minutes)) / Math.sqrt(limit.value)
      : minutes / limit.value
  return PAD + ratio * span
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <DtEmpty
      v-if="props.rows.length === 0"
      title="当前组合暂无折外预测"
      hint="请切换运行组合，或重新训练模型。"
    />
    <template v-else>
      <svg
        :viewBox="`0 0 ${SIZE} ${SIZE}`"
        class="h-96 w-96 max-w-full shrink-0"
        role="img"
        aria-label="折外预测与实际的散点对比"
      >
        <polygon v-if="band" :points="band" class="fill-accent-primary/8" />
        <line
          :x1="PAD"
          :y1="SIZE - PAD"
          :x2="SIZE - PAD"
          :y2="SIZE - PAD"
          class="stroke-border-strong"
        />
        <line
          :x1="PAD"
          :y1="PAD"
          :x2="PAD"
          :y2="SIZE - PAD"
          class="stroke-border-strong"
        />
        <line
          :x1="PAD"
          :y1="SIZE - PAD"
          :x2="SIZE - PAD"
          :y2="PAD"
          class="stroke-border-strong"
          stroke-dasharray="4 4"
        />
        <g v-for="tick in ticks" :key="tick.value">
          <text
            :x="tick.at"
            :y="SIZE - PAD + 14"
            text-anchor="middle"
            class="fill-text-secondary text-xs"
          >
            {{ tick.value }}
          </text>
          <text
            :x="PAD - 6"
            :y="SIZE - tick.at + 3"
            text-anchor="end"
            class="fill-text-secondary text-xs"
          >
            {{ tick.value }}
          </text>
        </g>
        <text
          :x="SIZE / 2"
          :y="SIZE - 4"
          text-anchor="middle"
          class="fill-text-secondary text-xs"
        >
          实际达标时长（分钟）
        </text>
        <text
          :x="14"
          :y="SIZE / 2"
          text-anchor="middle"
          class="fill-text-secondary text-xs"
          :transform="`rotate(-90 14 ${SIZE / 2})`"
        >
          折外预测 p50（分钟）
        </text>
        <circle
          v-for="dot in dots"
          :key="dot.id"
          :cx="dot.x"
          :cy="dot.y"
          :r="dot.radius"
          :class="dot.paint"
        >
          <title>{{ dot.title }}</title>
        </circle>
      </svg>
      <p class="text-2xs text-text-secondary">{{ summary }}</p>
    </template>
  </div>
</template>
