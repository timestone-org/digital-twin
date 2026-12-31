<script setup lang="ts">
/**
 * @fileoverview 编辑器连线层，渲染连线并提供点击选中、高亮光晕与双击插入拐点的交互能力。
 */
import {
  TWIN_2D_DEFAULT_FLOW_SPEED,
  Twin2dEdgeLayer,
  buildEdgeViews,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dCanvas,
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dWaypoint,
} from '@dt/twin2d'
import { computed } from 'vue'

import { twin2dClaimPointer } from '../scripts/gestureFrame'
import { edgePolyline, insertWaypointOnPath } from '../scripts/waypointOps'
import type { Twin2dSnapOptions } from '../scripts/snapping'
import { canvasViewBox, screenToDesignPx } from '../scripts/viewportOps'
import type { Twin2dClientPoint } from '../scripts/viewportOps'

const HIT_BAND_PX = 14 // 命中带屏幕宽度
const HALO_PX = 7 // 选中连线光晕的屏幕宽度

const props = defineProps<{
  canvas: Twin2dCanvas
  edges: readonly Twin2dEdge[]
  edgeStyles: readonly Twin2dEdgeStyle[]
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  /** 当前选中的连线 ID 列表。 */
  selectedIds: readonly string[]
  snap: Twin2dSnapOptions
  /** 当前视口缩放倍率。 */
  scale: number
  /** 将屏幕坐标转换为画布设计坐标的函数。 */
  toDesign: (at: Twin2dClientPoint) => Pt | null
}>()

const emit = defineEmits<{
  /** 点击连线命中带时触发选中事件。 */
  pick: [edgeId: string, event: PointerEvent]
  /** 双击连线插入拐点后抛出更新后的拐点列表。 */
  insert: [edgeId: string, waypoints: readonly Twin2dWaypoint[]]
}>()

const viewBox = computed(() => canvasViewBox(props.canvas))

/** 用于渲染光晕与命中带的连线路径数据。 */
const bands = computed(() =>
  buildEdgeViews({
    edges: props.edges,
    edgeStyles: props.edgeStyles,
    nodes: props.nodes,
    nodeStyles: props.nodeStyles,
    states: {},
    flow: { animate: false, speed: TWIN_2D_DEFAULT_FLOW_SPEED },
  }).map((view) => ({
    id: view.id,
    path: view.path,
    picked: props.selectedIds.includes(view.id),
  })),
)

const halos = computed(() => bands.value.filter((band) => band.picked))

const bandWidth = computed(() => screenToDesignPx(HIT_BAND_PX, props.scale))

const haloWidth = computed(() => screenToDesignPx(HALO_PX, props.scale))

/**
 * 处理连线命中带按下事件并向上抛出选中意图。
 * @param edgeId 连线 ID
 * @param event 指针按下事件
 */
function onPick(edgeId: string, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  emit('pick', edgeId, event)
}

/**
 * 处理连线双击事件并在点击位置插入新拐点。
 * @param edgeId 连线 ID
 * @param event 鼠标双击事件
 */
function onInsert(edgeId: string, event: MouseEvent): void {
  const edge = props.edges.find((item) => item.id === edgeId)
  const at = props.toDesign(event)
  if (edge === undefined || at === null) return
  const points = edgePolyline(
    edge,
    props.nodes,
    props.nodeStyles,
    props.edgeStyles,
  )
  const next = insertWaypointOnPath(edge.waypoints, points, at, props.snap)
  emit('insert', edgeId, next)
}
</script>

<template>
  <div class="dt-edges" data-test="edge-layer">
    <svg
      class="dt-edges__hits"
      :viewBox="viewBox"
      :width="canvas.width"
      :height="canvas.height"
      aria-hidden="true"
    >
      <path
        v-for="halo in halos"
        :key="halo.id"
        class="dt-edges__halo"
        :d="halo.path"
        :stroke-width="haloWidth"
        data-test="edge-halo"
        :data-id="halo.id"
      />
      <path
        v-for="band in bands"
        :key="band.id"
        class="dt-edges__band"
        :d="band.path"
        :stroke-width="bandWidth"
        data-test="edge-hit"
        :data-id="band.id"
        @pointerdown="onPick(band.id, $event)"
        @dblclick="onInsert(band.id, $event)"
      />
    </svg>
    <Twin2dEdgeLayer
      :edges="edges"
      :edge-styles="edgeStyles"
      :nodes="nodes"
      :node-styles="nodeStyles"
      :width="canvas.width"
      :height="canvas.height"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-edges {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.dt-edges__hits {
  position: absolute;
  inset: 0;
  overflow: visible;
}

.dt-edges__halo {
  fill: none;
  stroke: var(--accent-primary);
  stroke-linecap: round;
  opacity: 0.35;
  pointer-events: none;
}

.dt-edges__band {
  fill: none;
  stroke: transparent;
  stroke-linecap: round;
  pointer-events: stroke;
  cursor: pointer;
}
</style>
