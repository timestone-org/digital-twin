<script setup lang="ts">
/**
 * @fileoverview 2D 孪生编辑器视口容器，负责平移缩放、坐标换算、手势分发及样式拖放接收。
 */
import { Twin2dIconSprite } from '@dt/twin2d'
import type { Pt, Twin2dCanvas } from '@dt/twin2d'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { TWIN_2D_STYLE_DRAG_MIME } from '../scripts/paletteDrag'
import { useCanvasPointer } from '../scripts/useCanvasPointer'
import type {
  Twin2dGestureFrame,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import {
  TWIN_2D_IDENTITY_VIEW,
  designPointAt,
  fitView,
  localPoint,
  panBy,
  stageStyle,
  toLocalPoint,
  zoomByFactor,
  zoomByWheel,
} from '../scripts/viewportOps'
import type {
  Twin2dClientPoint,
  Twin2dViewBox,
  Twin2dViewport,
} from '../scripts/viewportOps'
import CanvasGrid from './CanvasGrid.vue'

const LEFT_BUTTON = 0 // 鼠标左键按键码
const MIDDLE_BUTTON = 1 // 鼠标中键按键码

/** 视口容器向子层暴露的视口状态、坐标换算与手势接口。 */
interface Twin2dCanvasApi {
  view: Twin2dViewport
  /** 当前进行中的手势帧数据。 */
  gesture: Twin2dGestureFrame | null
  /** 将屏幕坐标转换为画布设计坐标。 */
  toDesign: (at: Twin2dClientPoint) => Pt | null
  /** 将画布设计坐标转换为宿主局部屏幕坐标。 */
  toLocal: (design: Pt) => Pt
  /** 启动一次画布手势。 */
  startGesture: (spec: Twin2dGestureSpec) => boolean
  /** 取消当前进行中的手势。 */
  cancelGesture: () => void
}

const props = withDefaults(
  defineProps<{
    /** 画布坐标系、栅格步长与网格开关配置。 */
    canvas: Twin2dCanvas
    /** 触发适应视口取景的递增信号。 */
    fitRequest?: number
    /** 是否启用手型平移模式。 */
    panMode?: boolean
    /** 外部指定的容器尺寸，未提供时自动测量。 */
    hostSize?: Twin2dViewBox | null
  }>(),
  { fitRequest: 0, panMode: false, hostSize: null },
)

const emit = defineEmits<{
  /** 视口平移、缩放或适应变化时触发。 */
  viewChange: [view: Twin2dViewport]
  /** 在画布空白区域按下左键时触发。 */
  backgroundDown: [event: PointerEvent]
  /** 从调色板拖入样式并在画布松手时触发。 */
  dropStyle: [styleId: string, at: Pt]
}>()

defineSlots<{
  /** 设计坐标系内的画布内容插槽。 */
  default: (props: Twin2dCanvasApi) => unknown
  /** 屏幕坐标系内的浮层插槽。 */
  overlay: (props: Twin2dCanvasApi) => unknown
}>()

const host = ref<HTMLElement | null>(null)
const view = ref<Twin2dViewport>({ ...TWIN_2D_IDENTITY_VIEW })
const measured = ref<Twin2dViewBox>({ width: 0, height: 0 })

let observer: ResizeObserver | null = null
/** 用户是否已手动调整过视口取景。 */
let adjusted = false

const box = computed<Twin2dViewBox>(() => props.hostSize ?? measured.value)

/**
 * 更新视口状态并通知上层。
 * @param next 最新视口状态
 */
function setView(next: Twin2dViewport): void {
  view.value = next
  emit('viewChange', next)
}

/**
 * 记录用户手动操作并更新视口状态。
 * @param next 最新视口状态
 */
function adjustView(next: Twin2dViewport): void {
  adjusted = true
  setView(next)
}

/** 将整张画布等比缩放并居中显示在当前容器内。 */
function fit(): void {
  adjusted = false
  setView(fitView(props.canvas, box.value))
}

/**
 * 以视口中心为锚点按指定倍率缩放画布。
 * @param factor 缩放倍率系数
 */
function zoomBy(factor: number): void {
  adjustView(zoomByFactor(view.value, box.value, factor))
}

/**
 * 将屏幕坐标转换为画布设计坐标。
 * @param at 屏幕坐标点
 */
function toDesign(at: Twin2dClientPoint): Pt | null {
  const el = host.value
  return el === null
    ? null
    : designPointAt(view.value, el.getBoundingClientRect(), at)
}

/**
 * 将画布设计坐标转换为宿主局部屏幕坐标。
 * @param design 画布设计坐标
 */
function toLocal(design: Pt): Pt {
  return toLocalPoint(view.value, design)
}

const pointer = useCanvasPointer({ toDesign })

const api = computed<Twin2dCanvasApi>(() => ({
  view: view.value,
  gesture: pointer.frame.value,
  toDesign,
  toLocal,
  startGesture: pointer.start,
  cancelGesture: pointer.cancel,
}))

const stage = computed(() => stageStyle(view.value, props.canvas))

const panning = computed(() => pointer.kind.value === 'pan')

/**
 * 启动画布平移手势。
 * @param event 起手指针事件
 */
function startPan(event: PointerEvent): void {
  const base = view.value
  /**
   * 根据当前手势帧位移计算平移后的视口。
   * @param frame 当前手势帧
   */
  const moved = (frame: Twin2dGestureFrame): Twin2dViewport =>
    panBy(base, frame.clientDx, frame.clientDy)
  pointer.start({
    kind: 'pan',
    event,
    onMove: (frame) => {
      adjustView(moved(frame))
    },
    onEnd: (frame, end) => {
      adjustView(end === 'cancelled' ? base : moved(frame))
    },
  })
}

/**
 * 判断当前指针按下事件是否应触发画布平移。
 * @param event 指针按下事件
 */
function isPanPress(event: PointerEvent): boolean {
  if (event.button === MIDDLE_BUTTON) return true
  return props.panMode && event.button === LEFT_BUTTON
}

/**
 * 在捕获阶段拦截平移操作并启动画布平移手势。
 * @param event 指针按下事件
 */
function onCaptureDown(event: PointerEvent): void {
  if (!isPanPress(event)) return
  event.stopPropagation()
  event.preventDefault()
  startPan(event)
}

/**
 * 处理画布空白区域的左键按下事件。
 * @param event 指针按下事件
 */
function onHostDown(event: PointerEvent): void {
  if (event.button !== LEFT_BUTTON) return
  if (isPanPress(event) || pointer.kind.value !== null) return
  emit('backgroundDown', event)
}

/**
 * 以当前指针位置为锚点响应滚轮缩放。
 * @param event 滚轮事件
 */
function onWheel(event: WheelEvent): void {
  const el = host.value
  if (el === null) return
  const anchor = localPoint(el.getBoundingClientRect(), event)
  adjustView(zoomByWheel(view.value, event.deltaY, anchor))
}

/**
 * 判断拖拽事件是否携带调色板样式数据。
 * @param event 拖拽事件
 */
function isStyleDrag(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes(TWIN_2D_STYLE_DRAG_MIME) === true
}

/**
 * 处理样式拖拽悬停画布时的放置反馈。
 * @param event 拖拽进入或悬停事件
 */
function onDragHover(event: DragEvent): void {
  if (!isStyleDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
}

/**
 * 处理样式拖放到画布上的事件并抛出目标设计坐标。
 * @param event 拖放完成事件
 */
function onDrop(event: DragEvent): void {
  if (!isStyleDrag(event)) return
  event.preventDefault()
  const styleId = event.dataTransfer?.getData(TWIN_2D_STYLE_DRAG_MIME) ?? ''
  const at = toDesign(event)
  if (styleId === '' || at === null) return
  emit('dropStyle', styleId, at)
}

/**
 * 测量并记录宿主容器当前尺寸。
 * @param el 宿主 DOM 元素
 */
function measure(el: HTMLElement): void {
  const rect = el.getBoundingClientRect()
  measured.value = { width: rect.width, height: rect.height }
}

onMounted(() => {
  const el = host.value
  if (el === null) return
  measure(el)
  observer = new ResizeObserver(() => {
    measure(el)
  })
  observer.observe(el)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

watch(() => props.fitRequest, fit)

watch(
  box,
  (current) => {
    if (adjusted || current.width <= 0 || current.height <= 0) return
    fit()
  },
  { immediate: true },
)

/** 若存在进行中的指针手势则按取消收场并返回 true。 */
function cancelGesture(): boolean {
  if (pointer.kind.value === null) return false
  pointer.cancel()
  return true
}

defineExpose({ view, fit, zoomBy, cancelGesture })
</script>

<template>
  <div
    ref="host"
    class="dt-twin2d-canvas"
    :class="{
      'dt-twin2d-canvas--pan': panMode,
      'dt-twin2d-canvas--panning': panning,
    }"
    data-test="canvas-host"
    @wheel.prevent="onWheel"
    @pointerdown.capture="onCaptureDown"
    @pointerdown="onHostDown"
    @dragenter="onDragHover"
    @dragover="onDragHover"
    @drop="onDrop"
  >
    <Twin2dIconSprite />
    <CanvasGrid :canvas="canvas" :view="view" />
    <div
      class="dt-twin2d-canvas__stage"
      :style="stage"
      data-test="canvas-stage"
    >
      <slot v-bind="api" />
    </div>
    <slot name="overlay" v-bind="api" />
  </div>
</template>

<style scoped lang="scss">
.dt-twin2d-canvas {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--surface-base);
  touch-action: none;
}

.dt-twin2d-canvas--pan {
  cursor: grab;
}

.dt-twin2d-canvas--panning {
  cursor: grabbing;
}

.dt-twin2d-canvas__stage {
  position: absolute;
  top: 0;
  left: 0;
}
</style>
