<script setup lang="ts">
/**
 * @fileoverview 选中标注的编辑把手层，为矩形和文本标注提供八向缩放手柄，为辅助线提供端点手柄。
 */
import type { Pt, Twin2dMark } from '@dt/twin2d'
import { computed } from 'vue'

import { twin2dClaimPointer } from '../scripts/gestureFrame'
import { screenToDesignPx } from '../scripts/viewportOps'

const HANDLE_PX = 9 // 缩放手柄屏幕边长
const ENDPOINT_PX = 5 // 端点手柄屏幕半径

// 八个缩放方向向量（左上起顺时针，0 表示该轴固定）
const DIRECTIONS: readonly Pt[] = [
  { x: -1, y: -1 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
]

/** 单枚缩放手柄的位置与光标配置。 */
interface BoxHandle {
  id: string
  dir: Pt
  x: number
  y: number
  cursor: string
}

/** 单枚端点手柄的索引与位置。 */
interface EndpointHandle {
  index: number
  x: number
  y: number
}

const props = defineProps<{
  /** 当前选中的标注。 */
  mark: Twin2dMark
  /** 当前视口缩放倍率。 */
  scale: number
}>()

const emit = defineEmits<{
  /** 开始拖拽指定方向的缩放手柄。 */
  resize: [dir: Pt, event: PointerEvent]
  /** 开始拖拽辅助线端点手柄。 */
  endpoint: [index: number, event: PointerEvent]
}>()

const handleSide = computed(() => screenToDesignPx(HANDLE_PX, props.scale))

const endpointRadius = computed(() =>
  screenToDesignPx(ENDPOINT_PX, props.scale),
)

const isLine = computed(() => props.mark.kind === 'line')

/**
 * 根据缩放方向返回对应的鼠标指针样式。
 * @param dir 缩放方向向量
 */
function cursorOf(dir: Pt): string {
  if (dir.x === 0) return 'ns-resize'
  if (dir.y === 0) return 'ew-resize'
  return dir.x === dir.y ? 'nwse-resize' : 'nesw-resize'
}

/**
 * 计算手柄在单轴上的绘制起始坐标。
 * @param start 标注在该轴上的起点
 * @param size 标注在该轴上的尺寸
 * @param dir 该轴的缩放方向
 */
function handleAt(start: number, size: number, dir: number): number {
  return start + ((dir + 1) / 2) * size - handleSide.value / 2
}

const boxHandles = computed<readonly BoxHandle[]>(() => {
  if (isLine.value) return []
  const mark = props.mark
  return DIRECTIONS.map((dir) => ({
    id: `${dir.x},${dir.y}`,
    dir,
    x: handleAt(mark.x, mark.w, dir.x),
    y: handleAt(mark.y, mark.h, dir.y),
    cursor: cursorOf(dir),
  }))
})

const endpoints = computed<readonly EndpointHandle[]>(() => {
  const mark = props.mark
  if (!isLine.value) return []
  return [
    { index: 0, x: mark.x, y: mark.y },
    { index: 1, x: mark.x2, y: mark.y2 },
  ]
})

/**
 * 发起一次缩放手柄拖拽事件。
 * @param dir 缩放方向向量
 * @param event 指针按下事件
 */
function grabResize(dir: Pt, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  event.preventDefault()
  emit('resize', dir, event)
}

/**
 * 发起一次端点手柄拖拽事件。
 * @param index 端点索引
 * @param event 指针按下事件
 */
function grabEndpoint(index: number, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  event.preventDefault()
  emit('endpoint', index, event)
}
</script>

<template>
  <g class="t2m-handles" data-test="mark-handles" :data-id="mark.id">
    <line
      v-if="isLine"
      class="t2m-outline"
      data-test="mark-outline"
      :x1="mark.x"
      :y1="mark.y"
      :x2="mark.x2"
      :y2="mark.y2"
      vector-effect="non-scaling-stroke"
    />
    <rect
      v-else
      class="t2m-outline"
      data-test="mark-outline"
      :x="mark.x"
      :y="mark.y"
      :width="mark.w"
      :height="mark.h"
      vector-effect="non-scaling-stroke"
    />
    <circle
      v-for="point in endpoints"
      :key="point.index"
      class="t2m-handle"
      data-test="mark-endpoint"
      :data-index="point.index"
      :cx="point.x"
      :cy="point.y"
      :r="endpointRadius"
      @pointerdown="grabEndpoint(point.index, $event)"
    />
    <rect
      v-for="handle in boxHandles"
      :key="handle.id"
      class="t2m-handle"
      data-test="mark-handle"
      :data-dir="handle.id"
      :x="handle.x"
      :y="handle.y"
      :width="handleSide"
      :height="handleSide"
      :style="{ cursor: handle.cursor }"
      @pointerdown="grabResize(handle.dir, $event)"
    />
  </g>
</template>

<style scoped lang="scss">
.t2m-outline {
  fill: none;
  stroke: var(--accent-primary);
  stroke-width: 1;
  stroke-dasharray: 4 3;
  pointer-events: none;
}

.t2m-handle {
  fill: var(--surface-base);
  stroke: var(--accent-primary);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  pointer-events: auto;
  cursor: move;
}
</style>
