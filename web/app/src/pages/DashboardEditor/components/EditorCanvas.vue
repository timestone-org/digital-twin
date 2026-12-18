<script setup lang="ts">
/**
 * @fileoverview 编辑器画布：设计坐标系整块一次 `transform: scale`，节点按排版好的
 * 绝对矩形摆上去。装配（视口/拖动/框选/拖放/菜单落点）在 `useCanvasWiring`，
 * 这里只剩 props/emits 与模板。
 */
import type { CardChrome, DashboardNodePayload } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'
import { DtIcon } from '@dt/ui'
import { computed } from 'vue'

import type {
  EditorGridConfig,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import type { EditorFrame } from '@/features/dashboard/editorLayout'
import { useDashboardTheme } from '@/features/dashboard/useDashboardTheme'
import { rectStyleOf } from '../scripts/canvasViewport'
import { useCanvasWiring, type CanvasEmit } from '../scripts/useCanvasWiring'
import CanvasGuides from './CanvasGuides.vue'
import CanvasNode from './CanvasNode.vue'
import CanvasSelectionOverlay from './CanvasSelectionOverlay.vue'

const props = defineProps<{
  design: DesignSize
  frames: readonly EditorFrame[]
  nodes: readonly DashboardNodePayload[]
  selectedIds: readonly string[]
  getManifest: GetModuleManifest
  /** 大屏级卡片外观缺省，透传给每一格；不传设计态就与运行态两套观感。 */
  cardChrome: CardChrome
  snap: SnapConfig
  grid: EditorGridConfig
  zoom: CanvasZoom
  highlightedNodeId?: string | null | undefined
}>()

const emit = defineEmits<CanvasEmit>()

const {
  viewportRef,
  stageRef,
  fitScale,
  effScale,
  isPanMode,
  stageStyle,
  wrapStyle,
  items,
  selectedOverlays,
  hoverPreview,
  guides,
  readout,
  marqueeBox,
  highlight,
  gridStyle,
  palette,
  onWheel,
  onViewportDown,
  onBackgroundDown,
  onStageMove,
  onStageLeave,
  onNodeGrab,
  onOverlayDrag,
  onNodeResize,
  onCycleOverlap,
  onToggleLock,
  onMenu,
  centerOn,
} = useCanvasWiring(props, emit)

useDashboardTheme(stageRef)

const isCanvasSelected = computed(() => props.selectedIds.length === 0)

function selectCanvas(): void {
  emit('select', null, false)
}

// stageRef 给保存后截图用：舞台元素是设计坐标系的根
defineExpose({ centerOn, fitScale, stageRef })
</script>

<template>
  <div
    ref="viewportRef"
    class="dt-canvas"
    :class="{ 'dt-canvas--pan': isPanMode, 'dt-canvas--fit': zoom === null }"
    @wheel="onWheel"
    @pointerdown.capture="onViewportDown"
    @pointerdown.self="onBackgroundDown"
    @contextmenu.self.prevent="onMenu($event, null)"
  >
    <div class="dt-canvas__wrap" :style="wrapStyle">
      <!-- 画板标签挂在缩放变换与舞台之外：文字不随倍率缩放、不进截图，满画布时仍一键选中画布 -->
      <button
        type="button"
        class="dt-canvas__artboard"
        :class="{ 'dt-canvas__artboard--selected': isCanvasSelected }"
        :aria-pressed="isCanvasSelected"
        :title="
          isCanvasSelected
            ? '当前已选中画布，可在右侧配置页面与外观'
            : '点击选中画布并配置页面 (Esc)'
        "
        data-test="canvas-select-header"
        @pointerdown.stop
        @click="selectCanvas"
        @contextmenu.prevent.stop="onMenu($event, null)"
      >
        <DtIcon name="layout-template" :size="12" class="shrink-0" />
        <span>画布</span>
        <span class="dt-canvas__artboard-size">
          {{ design.width }} × {{ design.height }}
        </span>
      </button>
      <div
        ref="stageRef"
        class="dt-canvas__stage dt-dashboard-stage text-text-primary"
        :class="{ 'dt-canvas__stage--selected': isCanvasSelected }"
        :style="stageStyle"
        @pointermove="onStageMove"
        @pointerleave="onStageLeave"
        @dragover="palette.onDragOver"
        @dragleave="palette.onDragLeave"
        @drop="palette.onDrop"
      >
        <div
          class="dt-canvas__grid absolute inset-0"
          :style="gridStyle"
          @pointerdown.self="onBackgroundDown"
          @contextmenu.self.prevent="onMenu($event, null)"
        ></div>
        <div
          v-if="highlight !== null"
          class="dt-canvas__drop"
          :style="rectStyleOf(highlight)"
        ></div>
        <CanvasNode
          v-for="item in items"
          :key="item.placement.node.id"
          :frame="item.placement.frame"
          :node="item.placement.node"
          :get-manifest="getManifest"
          :card-chrome="cardChrome"
          :is-selected="item.isSelected"
          :is-locked="item.isLocked"
          :pinned-edge="item.pinnedEdge"
          :z-index="item.zIndex"
          @grab="onNodeGrab(item.placement, $event)"
          @menu="onMenu($event, item.placement)"
        />
        <CanvasSelectionOverlay
          :overlays="selectedOverlays"
          :hover-preview="hoverPreview"
          :get-manifest="getManifest"
          :has-handles="selectedIds.length === 1"
          :scale="effScale"
          @drag="onOverlayDrag"
          @resize="onNodeResize"
          @cycle-overlap="onCycleOverlap"
          @toggle-lock="onToggleLock"
        />
        <CanvasGuides
          :guides="guides"
          :marquee="marqueeBox"
          :design="design"
          :readout="readout"
          :scale="effScale"
        />
      </div>
      <!-- 空态引导挂在缩放变换之外：文字不随画布缩放，任何倍率下都可读 -->
      <div v-if="nodes.length === 0" class="dt-canvas__empty">
        <DtIcon name="layout-grid" :size="26" />
        <p class="dt-canvas__empty-title">从左侧模块库拖入模块开始搭建</p>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-canvas {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  // 四周保留工作区底板（顶侧略宽容纳画板标签），画布铺满模块时外围仍可点击/框选/右键
  padding: 36px 20px 20px;
  overflow: auto;
  background: var(--surface-sunken);
}

// 适应窗口档舞台恰好铺满内容区，开滚动只会因为亚像素多出两条滚动条
.dt-canvas--fit {
  overflow: hidden;
}

.dt-canvas--pan {
  cursor: grab;
}

// 居中用 margin:auto：flex 居中在内容超出视口时会裁掉上/左边缘且滚不回去
.dt-canvas__wrap {
  position: relative;
  flex: none;
  margin: auto;
}

.dt-canvas__artboard {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-caption);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color 0.15s ease,
    border-color 0.15s ease,
    background-color 0.15s ease;

  &:hover {
    border-color: var(--border-hover);
    color: var(--text-primary);
    background: var(--surface-raised);
  }

  &--selected {
    border-color: var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.12);
    color: var(--accent-on-surface);
  }
}

.dt-canvas__artboard-size {
  color: var(--text-disabled);
  font-variant-numeric: tabular-nums;

  .dt-canvas__artboard--selected & {
    color: var(--accent-on-surface);
    opacity: 0.85;
  }
}

.dt-canvas__stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: top left;
  background-color: var(--surface-base);
  box-shadow: 0 0 0 1px var(--border-default);

  &--selected {
    box-shadow: 0 0 0 1.5px var(--accent-primary);
  }
}

.dt-canvas__drop {
  position: absolute;
  z-index: 90;
  pointer-events: none;
  border: 1px dashed var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
}

// 不吃指针：拖放、框选与右键都要照常落在底下的舞台上
.dt-canvas__empty {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  color: var(--text-disabled);
  pointer-events: none;
}

.dt-canvas__empty-title {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
