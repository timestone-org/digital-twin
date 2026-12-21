<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台的交互直操画布，提供节点缩放、平移、智能点选穿透、
 * 顶层直拖叠加层、右键重叠图层菜单与预览模拟控制功能。
 */
import { TWIN_2D_STATUSES, Twin2dIconSprite, Twin2dNodeBox } from '@dt/twin2d'
import type {
  Pt,
  Twin2dNodeStyle,
  Twin2dPrimKind,
  Twin2dState,
  Twin2dStatus,
} from '@dt/twin2d'
import { DtButton } from '@dt/ui'
import { computed, ref, watch } from 'vue'
import type { CSSProperties } from 'vue'

import type { Twin2dOrderMove } from '../scripts/nodeOps'
import type { Twin2dPointSeq } from '../scripts/shapeText'
import {
  TWIN_2D_PREVIEW_SAMPLE,
  twin2dPreviewShots,
} from '../scripts/stylePreview'
import type { StyleStudioMenuAction } from '../scripts/styleStudioContextMenu'
import { clampStudioZoom } from '../scripts/styleStudioMeasure'
import type {
  Twin2dLocalRect,
  Twin2dStudioTool,
} from '../scripts/styleStudioOps'
import type { Twin2dVariantPreviewSync } from '../scripts/styleStudioVariants'
import { useStyleStudioCanvas } from '../scripts/useStyleStudioCanvas'
import StyleStudioContextMenu from './StyleStudioContextMenu.vue'
import StyleStudioOverlay, {
  type StudioSelectionMeta,
} from './StyleStudioOverlay.vue'
import StyleStudioSimBar from './StyleStudioSimBar.vue'

const EMPTY_LOCKED: ReadonlySet<string> = new Set() // 未传入锁定集合时的默认空集

const props = withDefaults(
  defineProps<{
    nodeStyle: Twin2dNodeStyle
    selectedPrim: string
    selectedPort: string
    lockedPrims?: ReadonlySet<string>
    showOutline?: boolean
    showGrid?: boolean
    checkerboard?: boolean
    tool?: Twin2dStudioTool
    recordingLabel?: string
    recordingPreview?: Twin2dVariantPreviewSync | null
    pickedPoints?: Twin2dPointSeq | null
    pickingTarget?: 'poly' | 'path' | null
  }>(),
  {
    showOutline: true,
    showGrid: true,
    checkerboard: false,
    tool: 'select',
    recordingLabel: '',
    recordingPreview: null,
    pickedPoints: null,
    pickingTarget: null,
  },
)

const emit = defineEmits<{
  selectRoot: []
  pickPrim: [primId: string]
  pickPort: [portId: string]
  commitStyle: [style: Twin2dNodeStyle]
  orderPrim: [primId: string, move: Twin2dOrderMove]
  addPrim: [kind: Twin2dPrimKind]
  setTool: [tool: Twin2dStudioTool]
  toggleLock: [primId: string]
  toggleHiddenPrim: [primId: string]
  copyPrim: []
  removePrim: [primId: string]
  pickVecPoint: [local: Pt, snap: boolean]
  undoVecPoint: []
  endVecPick: []
}>()

const DEFAULT_ZOOM = 1.75 // 默认画布缩放倍率
const ZOOM_STEP = 0.25 // 单次缩放步长

const nodeHostEl = ref<HTMLElement | null>(null)
const zoom = ref(DEFAULT_ZOOM)
const pan = ref<Pt>({ x: 0, y: 0 })
const states = ref<Twin2dState[]>([])
const status = ref('')
const sample = ref<number | undefined>(TWIN_2D_PREVIEW_SAMPLE)
const slotOverrides = ref<Record<string, unknown>>({})
let savedSimBeforeRec: { status: string; states: Twin2dState[] } | null = null

const activeTool = computed<Twin2dStudioTool>(() => props.tool ?? 'select')
const outlineVisible = computed(() => props.showOutline ?? true)
const isRecording = computed(() => (props.recordingLabel ?? '') !== '')
const lockedSet = computed(() => props.lockedPrims ?? EMPTY_LOCKED)

watch(
  () => props.nodeStyle.id,
  () => {
    slotOverrides.value = {}
  },
)

watch(
  () => props.recordingPreview ?? null,
  (next, prev) => {
    if (next !== null) {
      if (prev === null || prev === undefined) {
        savedSimBeforeRec = { status: status.value, states: [...states.value] }
      }
      status.value = next.status
      states.value = [...next.states]
      return
    }
    if (savedSimBeforeRec !== null) {
      status.value = savedSimBeforeRec.status
      states.value = [...savedSimBeforeRec.states]
      savedSimBeforeRec = null
    }
  },
  { immediate: true },
)

const canvas = useStyleStudioCanvas({
  nodeStyle: () => props.nodeStyle,
  selectedPrim: () => props.selectedPrim,
  lockedPrims: () => lockedSet.value,
  isRecording: () => isRecording.value,
  tool: () => activeTool.value,
  nodeHostEl,
  zoom,
  pan,
  onSelectRoot: () => emit('selectRoot'),
  onPickPrim: (id) => emit('pickPrim', id),
  onPickPort: (id) => emit('pickPort', id),
  onCommitStyle: (style) => emit('commitStyle', style),
  onSetTool: (tool) => emit('setTool', tool),
  onPickVecPoint: (local, snap) => emit('pickVecPoint', local, snap),
  onUndoVecPoint: () => emit('undoVecPoint'),
  onEndVecPick: () => emit('endVecPick'),
})

const selectionMeta = computed<StudioSelectionMeta>(() => ({
  isLocked: canvas.selectedIsLocked.value,
  isOccluded: canvas.selectedIsOccluded.value,
  overlap: canvas.selectedOverlap.value,
}))

const statusOverride = computed<Twin2dStatus | null>(
  () => TWIN_2D_STATUSES.find((item) => item === status.value) ?? null,
)

const shots = computed(() =>
  twin2dPreviewShots(canvas.activeStyle.value, {
    size: null,
    flipped: states.value.includes('flipped'),
    sample: sample.value ?? null,
    slotOverrides: slotOverrides.value,
  }),
)

const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

const stageTransform = computed<CSSProperties>(() => ({
  width: `${canvas.activeStyle.value.size.w}px`,
  height: `${canvas.activeStyle.value.size.h}px`,
  transform: `translate(${pan.value.x}px, ${pan.value.y}px) scale(${zoom.value})`,
  '--t2ss-inv': String(1 / zoom.value),
}))

/**
 * 调整画布缩放倍率并限制在合法范围内。
 * @param next 目标缩放倍率
 */
function adjustZoom(next: number): void {
  zoom.value = clampStudioZoom(next)
}

/** 重置画布缩放倍率与平移偏移。 */
function resetView(): void {
  zoom.value = DEFAULT_ZOOM
  pan.value = { x: 0, y: 0 }
}

/** 按单步倍率放大画布。 */
function zoomIn(): void {
  adjustZoom(zoom.value + ZOOM_STEP)
}

/** 按单步倍率缩小画布。 */
function zoomOut(): void {
  adjustZoom(zoom.value - ZOOM_STEP)
}

/** 获取当前选中图元的局部矩形区域。 */
function selectedPrimRect(): Twin2dLocalRect | null {
  return canvas.selectedRect.value
}

defineExpose({ zoomIn, zoomOut, resetView, selectedPrimRect })

/**
 * 响应鼠标滚轮缩放画布。
 * @param event 滚轮事件对象
 */
function onWheel(event: WheelEvent): void {
  adjustZoom(zoom.value + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
}

/**
 * 切换指定预览交互态的启用状态。
 * @param item 交互态标识
 */
function toggleState(item: Twin2dState): void {
  states.value = states.value.includes(item)
    ? states.value.filter((cur) => cur !== item)
    : [...states.value, item]
}

/**
 * 从右键重叠菜单选中目标图层；若已锁定则一并解锁。
 * @param primId 目标图元 ID
 */
function onPickOverlapMenu(primId: string): void {
  canvas.closeContextMenu()
  if (lockedSet.value.has(primId)) emit('toggleLock', primId)
  emit('pickPrim', primId)
}

/**
 * 执行右键上下文菜单中的图元快捷操作。
 * @param action 菜单操作类型
 * @param primId 目标图元 ID
 */
function onContextMenuAction(
  action: StyleStudioMenuAction,
  primId: string,
): void {
  canvas.closeContextMenu()
  if (primId === '') return
  if (action === 'toggle-lock') {
    emit('toggleLock', primId)
    return
  }
  if (action === 'toggle-hidden') {
    emit('toggleHiddenPrim', primId)
    return
  }
  if (action === 'order-forward') {
    emit('orderPrim', primId, 'forward')
    return
  }
  if (action === 'order-backward') {
    emit('orderPrim', primId, 'backward')
    return
  }
  if (action === 'convert-abs') {
    if (props.selectedPrim !== primId) emit('pickPrim', primId)
    canvas.onConvertToAbs(primId)
    return
  }
  if (action === 'copy') {
    if (props.selectedPrim !== primId) emit('pickPrim', primId)
    emit('copyPrim')
    return
  }
  if (action === 'remove') {
    emit('removePrim', primId)
  }
}

watch([states, status, slotOverrides], () => {
  canvas.refreshRects()
})
</script>

<template>
  <section
    class="t2sc-root"
    :class="{
      't2sc-root--grid': showGrid,
      't2sc-root--checker': checkerboard,
      't2sc-root--add-port': tool === 'add-port' || tool === 'pick-vec',
      't2sc-root--recording': isRecording,
    }"
    aria-label="节点样式可视化画布"
    data-test="style-studio-canvas"
    @pointerdown="canvas.onStageDown"
    @dblclick="canvas.onStageDblClick"
    @contextmenu="tool === 'pick-vec' && $event.preventDefault()"
    @wheel.prevent="onWheel"
  >
    <Twin2dIconSprite />

    <div class="t2sc-topbar" @pointerdown.stop>
      <div class="flex min-w-0 flex-wrap items-center gap-1.5">
        <span
          class="t2sc-hint"
          :class="{ 't2sc-hint--recording': isRecording }"
          data-test="studio-canvas-hint"
        >
          {{
            tool === 'pick-vec'
              ? `取点模式（已取 ${pickedPoints?.length ?? 0} 点）· 左键落点（Alt 关吸附）· 右键退一点 · 双击/Enter 完成`
              : tool === 'add-port'
                ? '点击节点轮廓附近添加新引脚（按住 Alt 关闭磁吸）'
                : isRecording
                  ? `录制中「${recordingLabel}」· 拖动或改属性仅写入此变体差异`
                  : '点选拖动 · 重叠处再点/Alt 穿透 · 右键选层 · 拖边框或顶栏直拖'
          }}
        </span>
        <template v-if="tool === 'pick-vec'">
          <DtButton
            size="xs"
            variant="soft"
            intent="neutral"
            icon="undo"
            :disabled="(pickedPoints?.length ?? 0) === 0"
            data-test="studio-vec-pick-undo"
            @click="emit('undoVecPoint')"
          >
            退一点
          </DtButton>
          <DtButton
            size="xs"
            variant="soft"
            intent="primary"
            icon="check"
            data-test="studio-vec-pick-done"
            @click="emit('endVecPick')"
          >
            完成取点
          </DtButton>
        </template>
      </div>

      <div class="t2sc-zoom">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="zoom-out"
          aria-label="缩小画布"
          data-test="studio-zoom-out"
          @click="adjustZoom(zoom - ZOOM_STEP)"
        />
        <span class="t2sc-zoom-val" data-test="studio-zoom-val">{{
          zoomPercent
        }}</span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="zoom-in"
          aria-label="放大画布"
          data-test="studio-zoom-in"
          @click="adjustZoom(zoom + ZOOM_STEP)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="focus"
          aria-label="重置视图"
          title="重置缩放与居中"
          data-test="studio-zoom-reset"
          @click="resetView"
        />
      </div>
    </div>

    <div class="t2sc-viewport">
      <div class="t2sc-stage" :style="stageTransform">
        <div
          ref="nodeHostEl"
          class="t2sc-node-host"
          data-test="studio-node-host"
          @pointerdown="canvas.onNodePointerDown"
          @pointermove="canvas.onNodePointerMove"
          @pointerleave="canvas.onNodePointerLeave"
          @contextmenu="canvas.onNodeContextMenu"
        >
          <Twin2dNodeBox
            v-for="shot in shots"
            :key="shot.node.id"
            :node="shot.node"
            :node-style="canvas.activeStyle.value"
            :status="statusOverride"
            :states="states"
            :slot-values="shot.slots"
            :read-slot="shot.readSlot"
            :track-hover="false"
          />
        </div>

        <StyleStudioOverlay
          :node-style="canvas.activeStyle.value"
          :selected-prim-node="canvas.selectedPrimNode.value"
          :selected-rect="canvas.selectedRect.value"
          :hover-preview="canvas.hoverPreview.value"
          :selection-meta="selectionMeta"
          :selected-port="selectedPort"
          :show-outline="outlineVisible"
          :guides="canvas.guides.value"
          :picked-points="pickedPoints ?? null"
          :picking-target="pickingTarget ?? null"
          @order-prim="(id, move) => emit('orderPrim', id, move)"
          @convert-abs="canvas.onConvertToAbs"
          @prim-drag-down="canvas.startOverlayPrimDrag"
          @cycle-overlap="emit('pickPrim', $event)"
          @toggle-lock="emit('toggleLock', $event)"
          @prim-resize-down="canvas.startPrimResize"
          @fill-edge-down="canvas.startFillEdgeDrag"
          @pick-anchor="canvas.pickAnchorSpot"
          @port-down="canvas.startPortDrag"
          @node-resize-down="canvas.startNodeResize"
          @vec-vertex-down="canvas.startVecVertexDrag"
          @vec-vertex-remove="canvas.removeVecVertex"
        />
      </div>
    </div>

    <StyleStudioContextMenu
      :menu="canvas.contextMenu.value"
      @pick-overlap="onPickOverlapMenu"
      @hover-prim="canvas.highlightedPrim.value = $event"
      @action="onContextMenuAction"
      @close="canvas.closeContextMenu"
    />

    <StyleStudioSimBar
      :node-style="canvas.activeStyle.value"
      :shots="shots"
      :tool="activeTool"
      :states="states"
      :status="status"
      :sample="sample"
      :slot-overrides="slotOverrides"
      @set-tool="emit('setTool', $event)"
      @add-prim="emit('addPrim', $event)"
      @toggle-state="toggleState"
      @update:status="status = $event"
      @update:sample="sample = $event"
      @update:slot-overrides="slotOverrides = $event"
    />
  </section>
</template>

<style scoped lang="scss">
.t2sc-root {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background-color: var(--surface-base);
  user-select: none;
  touch-action: none;
}

.t2sc-root--grid {
  background-image: radial-gradient(var(--border-default) 1px, transparent 1px);
  background-size: 16px 16px;
}

.t2sc-root--checker {
  background-image:
    linear-gradient(45deg, var(--surface-raised) 25%, transparent 25%),
    linear-gradient(-45deg, var(--surface-raised) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--surface-raised) 75%),
    linear-gradient(-45deg, transparent 75%, var(--surface-raised) 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}

.t2sc-root--add-port {
  cursor: crosshair;
}

.t2sc-root--recording {
  box-shadow: inset 0 0 0 2px var(--state-warning);
}

.t2sc-topbar {
  position: relative;
  z-index: 15;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  pointer-events: none;
}

.t2sc-hint {
  padding: 4px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  pointer-events: auto;
}

.t2sc-hint--recording {
  border-color: var(--state-warning);
  color: var(--text-primary);
}

.t2sc-zoom {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  pointer-events: auto;
}

.t2sc-zoom-val {
  min-width: 40px;
  text-align: center;
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.t2sc-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.t2sc-stage {
  position: relative;
  transform-origin: center center;
}

.t2sc-node-host {
  position: relative;
  width: 100%;
  height: 100%;
  cursor: move;
}
</style>
