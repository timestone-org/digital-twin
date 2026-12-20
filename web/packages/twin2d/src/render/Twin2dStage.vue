<script setup lang="ts">
/**
 * @fileoverview 2D 孪生舞台组件，按适配模式缩放画布并组织背景、标注、连线、节点图层及空态展示。
 */
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'

import { twin2dIconUrl, twin2dImageUrl } from '../assets'
import { canvasBackdropStyles } from '../canvasBackdrop'
import {
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_FLOW_SPEED,
} from '../constants'
import { twin2dFitScales } from '../stageFit'
import Twin2dEdgeLayer from './Twin2dEdgeLayer.vue'
import Twin2dIconSprite from './Twin2dIconSprite.vue'
import Twin2dMarkLayer from './Twin2dMarkLayer.vue'
import Twin2dNodeBox from './Twin2dNodeBox.vue'
import { claimTwin2dSprite } from './spriteOwner'
import type { Twin2dEdgeState } from '../edgeView'
import type { Twin2dSlotValues } from '../expr'
import type { Twin2dFitMode, Twin2dStatus } from '../kinds'
import type { Twin2dIconResolver, Twin2dSlotRead } from '../paintText'
import type {
  Twin2dCanvas,
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeStyle,
} from '../types'

const EMPTY_TEXT = '这张 2D 孪生还没有画任何节点' // 画布空态提示文案
const EMPTY_SLOTS: Twin2dSlotValues = new Map<string, unknown>() // 共享空槽读数映射

/** 舞台适配与流动动画配置。 */
interface Twin2dStageView {
  fitMode: Twin2dFitMode
  fitPadding: number
  animateFlow: boolean
  flowSpeed: number
}

/** 舞台运行态注入数据。 */
interface Twin2dStageLive {
  /** 按节点 id 覆盖运行状态；null 表示不覆盖静态状态。 */
  status?: Readonly<Record<string, Twin2dStatus | null>>
  /** 按节点 id 提供的槽位读数映射。 */
  slots?: Readonly<Record<string, Twin2dSlotValues>>
  /** 按节点 id 与槽键读取槽位定义与实时读数的回调。 */
  readSlot?: (nodeId: string, key: string) => Twin2dSlotRead | null
  /** 按连线 id 提供的连线运行态。 */
  edges?: Readonly<Record<string, Twin2dEdgeState>>
  /** 图标素材地址解析函数。 */
  resolveIcon?: Twin2dIconResolver
  /** 背景图片素材地址解析函数。 */
  resolveImage?: Twin2dIconResolver
}

/** 容器尺寸（CSS 像素）。 */
interface Twin2dStageBox {
  w: number
  h: number
}

/** 一次缩放贴合的结果：两轴倍率与居中位移。 */
interface Twin2dStageFit {
  sx: number
  sy: number
  dx: number
  dy: number
}

/** 单个节点的渲染视图数据。 */
interface Twin2dNodeView {
  node: Twin2dNode
  style: Twin2dNodeStyle
  status: Twin2dStatus | null
  slots: Twin2dSlotValues
  readSlot: (key: string) => Twin2dSlotRead | null
}

const stageId = useId()
const props = withDefaults(
  defineProps<{
    /** 画布配置。 */
    canvas: Twin2dCanvas
    /** 节点实例列表。 */
    nodes: readonly Twin2dNode[]
    /** 连线实例列表。 */
    edges: readonly Twin2dEdge[]
    /** 标注实例列表。 */
    marks: readonly Twin2dMark[]
    /** 节点样式列表。 */
    nodeStyles: readonly Twin2dNodeStyle[]
    /** 连线样式列表。 */
    edgeStyles: readonly Twin2dEdgeStyle[]
    /** 舞台视图配置。 */
    view?: Twin2dStageView
    /** 运行态注入的状态、读数与素材解析配置。 */
    live?: Twin2dStageLive
    /** 容器尺寸，未指定时自动测量宿主容器尺寸。 */
    containerSize?: Twin2dStageBox | null
  }>(),
  {
    view: () => ({
      fitMode: 'contain',
      fitPadding: TWIN_2D_DEFAULT_FIT_PADDING,
      animateFlow: false,
      flowSpeed: TWIN_2D_DEFAULT_FLOW_SPEED,
    }),
    live: () => ({}),
    containerSize: null,
  },
)

const stageView = computed<Twin2dStageView>(() => props.view)

const host = ref<HTMLElement | null>(null)
const measured = ref<Twin2dStageBox>({ w: 0, h: 0 })
let observer: ResizeObserver | null = null

const spriteClaim = claimTwin2dSprite(document)
const ownsSprite = spriteClaim.isOwner

/**
 * 读取并记录宿主元素的布局宽高。
 * @param el 宿主容器元素
 */
function measure(el: HTMLElement): void {
  measured.value = { w: el.offsetWidth, h: el.offsetHeight }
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
  spriteClaim.release()
})

const fit = computed<Twin2dStageFit | null>(() => {
  const box = props.containerSize ?? measured.value
  if (box.w <= 0 || box.h <= 0) return null
  const view = props.view
  const [sx, sy] = twin2dFitScales(view, props.canvas, {
    width: box.w,
    height: box.h,
  })
  const centered = view.fitMode === 'contain' || view.fitMode === 'none'
  return {
    sx,
    sy,
    dx: centered ? (box.w - props.canvas.width * sx) / 2 : 0,
    dy: centered ? (box.h - props.canvas.height * sy) / 2 : 0,
  }
})

const viewportStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    width: `${props.canvas.width}px`,
    height: `${props.canvas.height}px`,
  }
  const placed = fit.value
  if (placed === null) {
    style['visibility'] = 'hidden'
    return style
  }
  const move = `translate(${placed.dx}px, ${placed.dy}px)`
  style['transform'] = `${move} scale(${placed.sx}, ${placed.sy})`
  return style
})

const iconResolver = computed<Twin2dIconResolver>(
  () => props.live.resolveIcon ?? twin2dIconUrl,
)

const backdrop = computed(() =>
  canvasBackdropStyles(props.canvas, props.live.resolveImage ?? twin2dImageUrl),
)

const marksBelow = computed(() =>
  props.marks.filter((mark) => mark.zOrder === 'below'),
)

const marksAbove = computed(() =>
  props.marks.filter((mark) => mark.zOrder === 'above'),
)

const emptyEdgeStates: Record<string, Twin2dEdgeState> = {}
Object.setPrototypeOf(emptyEdgeStates, null)
// 共享空连线运行态映射
const EMPTY_EDGE_STATES: Readonly<Record<string, Twin2dEdgeState>> =
  Object.freeze(emptyEdgeStates)

const edgeStates = computed<Readonly<Record<string, Twin2dEdgeState>>>(
  () => props.live.edges ?? EMPTY_EDGE_STATES,
)

const nodeViews = computed<Twin2dNodeView[]>(() => {
  const styles = new Map(props.nodeStyles.map((style) => [style.id, style]))
  const live = props.live
  const views: Twin2dNodeView[] = []
  for (const node of props.nodes) {
    const style = styles.get(node.styleId)
    if (style === undefined) continue
    views.push({
      node,
      style,
      status:
        live.status !== undefined && Object.hasOwn(live.status, node.id)
          ? (live.status[node.id] ?? null)
          : null,
      slots:
        live.slots !== undefined && Object.hasOwn(live.slots, node.id)
          ? (live.slots[node.id] ?? EMPTY_SLOTS)
          : EMPTY_SLOTS,
      readSlot: (key) => live.readSlot?.(node.id, key) ?? null,
    })
  }
  return views
})

const empty = computed(
  () => props.nodes.length === 0 && props.marks.length === 0,
)
</script>

<template>
  <div ref="host" class="t2-stage">
    <Twin2dIconSprite v-if="ownsSprite" />
    <div class="t2-stage__viewport" :style="viewportStyle">
      <div
        class="t2-stage__layer t2-backdrop"
        data-layer="background"
        :style="backdrop.background"
      />
      <div
        class="t2-stage__layer t2-backdrop-pattern"
        data-layer="pattern"
        :style="backdrop.pattern"
      />
      <Twin2dMarkLayer
        data-layer="marks-below"
        :marks="marksBelow"
        :width="canvas.width"
        :height="canvas.height"
      />
      <Twin2dEdgeLayer
        data-layer="edges"
        :edges="edges"
        :edge-styles="edgeStyles"
        :nodes="nodes"
        :node-styles="nodeStyles"
        :states="edgeStates"
        :animate-flow="stageView.animateFlow"
        :flow-speed="stageView.flowSpeed"
        :width="canvas.width"
        :height="canvas.height"
      />
      <div class="t2-stage__layer" data-layer="nodes">
        <Twin2dNodeBox
          v-for="item in nodeViews"
          :key="item.node.id"
          :node="item.node"
          :node-style="item.style"
          :status="item.status"
          :slot-values="item.slots"
          :read-slot="item.readSlot"
          :resolve-icon="iconResolver"
          :id-prefix="`${stageId}-${item.node.id}`"
        />
      </div>
      <Twin2dMarkLayer
        data-layer="marks-above"
        :marks="marksAbove"
        :width="canvas.width"
        :height="canvas.height"
      />
    </div>
    <p v-if="empty" class="t2-stage__empty">{{ EMPTY_TEXT }}</p>
  </div>
</template>
