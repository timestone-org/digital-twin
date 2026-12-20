<script setup lang="ts">
/**
 * @fileoverview 画布框选层，支持拖拽矩形批量选中同类实体或在点击空白处时清空选中。
 */
import type { Twin2dCanvas } from '@dt/twin2d'
import { computed, shallowRef, watch } from 'vue'

import type { Twin2dEntityBox } from '../scripts/entityBoxes'
import type { Twin2dPickKind } from '../scripts/editorSelection'
import type { Twin2dSnapBox } from '../scripts/snapping'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import { canvasViewBox } from '../scripts/viewportOps'

const PICK_ORDER: readonly Twin2dPickKind[] = ['nodes', 'edges', 'marks'] // 多类命中时的选取优先级

/** 单次框选命中的实体集合。 */
interface Twin2dMarqueeHit {
  kind: Twin2dPickKind
  ids: readonly string[]
}

const props = defineProps<{
  canvas: Twin2dCanvas
  /** 全部候选实体包围盒列表。 */
  targets: readonly Twin2dEntityBox[]
  /** 触发框选的指针按下事件，为空时未处于框选状态。 */
  source: PointerEvent | null
  /** 启动一次画布手势。 */
  startGesture: (spec: Twin2dGestureSpec) => boolean
}>()

const emit = defineEmits<{
  /** 框选命中同类实体后触发。 */
  pick: [kind: Twin2dPickKind, ids: readonly string[], additive: boolean]
  /** 非加选模式下点击空白处时触发清空选中。 */
  clear: []
  /** 框选手势结束时通知上层清理起手事件。 */
  done: []
}>()

/** 当前框选矩形包围盒。 */
const box = shallowRef<Twin2dSnapBox | null>(null)

/** 最近一次已启动手势的起手事件。 */
let started: PointerEvent | null = null

const viewBox = computed(() => canvasViewBox(props.canvas))

/**
 * 计算当前手势帧对应的框选矩形。
 * @param frame 当前手势帧
 */
function rectOf(frame: Twin2dGestureFrame): Twin2dSnapBox {
  return {
    x: Math.min(frame.from.x, frame.to.x),
    y: Math.min(frame.from.y, frame.to.y),
    w: Math.abs(frame.to.x - frame.from.x),
    h: Math.abs(frame.to.y - frame.from.y),
  }
}

/**
 * 判断两个矩形包围盒是否相交。
 * @param rect 框选矩形
 * @param target 候选实体包围盒
 */
function overlaps(rect: Twin2dSnapBox, target: Twin2dSnapBox): boolean {
  return (
    rect.x <= target.x + target.w &&
    rect.x + rect.w >= target.x &&
    rect.y <= target.y + target.h &&
    rect.y + rect.h >= target.y
  )
}

/**
 * 按优先级返回框选矩形命中的实体集合。
 * @param rect 框选矩形
 */
function hitsOf(rect: Twin2dSnapBox): Twin2dMarqueeHit | null {
  for (const kind of PICK_ORDER) {
    const ids = props.targets
      .filter((target) => target.kind === kind && overlaps(rect, target.box))
      .map((target) => target.id)
    if (ids.length > 0) return { kind, ids }
  }
  return null
}

/**
 * 结束框选手势并抛出命中选中或清空选中事件。
 * @param frame 结束时的手势帧
 * @param end 手势结束方式
 */
function settle(frame: Twin2dGestureFrame, end: Twin2dGestureEnd): void {
  const drawn = frame.moved ? rectOf(frame) : null
  box.value = null
  emit('done')
  if (end === 'cancelled') return
  const hit = drawn === null ? null : hitsOf(drawn)
  if (hit !== null) {
    emit('pick', hit.kind, hit.ids, frame.additive)
    return
  }
  if (end === 'done' && !frame.additive) emit('clear')
}

/**
 * 启动一次框选手势。
 * @param event 画布背景指针按下事件
 */
function begin(event: PointerEvent): void {
  props.startGesture({
    kind: 'marquee',
    event,
    onMove: (frame) => {
      box.value = frame.moved ? rectOf(frame) : null
    },
    onEnd: settle,
  })
}

watch(
  () => props.source,
  (next) => {
    if (next === null || next === started) return
    started = next
    begin(next)
  },
)
</script>

<template>
  <svg
    class="t2-marquee"
    data-test="marquee"
    :viewBox="viewBox"
    :width="canvas.width"
    :height="canvas.height"
    aria-hidden="true"
  >
    <rect
      v-if="box !== null"
      class="t2-marquee__box"
      data-test="marquee-box"
      :x="box.x"
      :y="box.y"
      :width="box.w"
      :height="box.h"
      vector-effect="non-scaling-stroke"
    />
  </svg>
</template>

<style scoped lang="scss">
.t2-marquee {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.t2-marquee__box {
  fill: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  stroke: var(--accent-primary);
  stroke-width: 1;
  stroke-dasharray: 4 3;
}
</style>
