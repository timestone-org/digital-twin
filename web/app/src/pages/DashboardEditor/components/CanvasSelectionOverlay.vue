<script setup lang="ts">
/**
 * @fileoverview 画布顶层选中交互覆盖层，渲染悬停透视框、选中轮廓、边缘拖拽区、缩放手柄及单选操控栏。
 */
import type { GetModuleManifest } from '@dt/runtime'
import { DtIcon } from '@dt/ui'
import { computed, type CSSProperties } from 'vue'

import type { ResizeDir } from '@/features/dashboard/canvasSnap'
import type { PinnedEdge } from '@/features/dashboard/moduleLibrary'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import type { CanvasPlacement } from '../scripts/canvasLayers'
import type { HoverPreview } from '../scripts/canvasPicking'
import type { SelectedOverlayItem } from '../scripts/canvasWiring'

const props = defineProps<{
  overlays: readonly SelectedOverlayItem[]
  hoverPreview: HoverPreview | null
  getManifest: GetModuleManifest
  /** 是否显示缩放手柄与单选操控栏。 */
  hasHandles: boolean
  /** 画布当前生效倍率。 */
  scale: number
}>()

const emit = defineEmits<{
  drag: [placement: CanvasPlacement, event: PointerEvent]
  resize: [placement: CanvasPlacement, dir: ResizeDir, event: PointerEvent]
  'cycle-overlap': [nodeId: string]
  'toggle-lock': [nodeId: string]
}>()

/** 单个缩放手柄的位置与光标配置。 */
interface Handle {
  id: string
  dir: ResizeDir
  place: string
  cursor: string
}

// 八方向缩放手柄配置表
const HANDLES: readonly Handle[] = [
  {
    id: 'nw',
    dir: { x: -1, y: -1 },
    place: 'left-0 top-0',
    cursor: 'nwse-resize',
  },
  {
    id: 'n',
    dir: { x: 0, y: -1 },
    place: 'left-1/2 top-0',
    cursor: 'ns-resize',
  },
  {
    id: 'ne',
    dir: { x: 1, y: -1 },
    place: 'left-full top-0',
    cursor: 'nesw-resize',
  },
  {
    id: 'e',
    dir: { x: 1, y: 0 },
    place: 'left-full top-1/2',
    cursor: 'ew-resize',
  },
  {
    id: 'se',
    dir: { x: 1, y: 1 },
    place: 'left-full top-full',
    cursor: 'nwse-resize',
  },
  {
    id: 's',
    dir: { x: 0, y: 1 },
    place: 'left-1/2 top-full',
    cursor: 'ns-resize',
  },
  {
    id: 'sw',
    dir: { x: -1, y: 1 },
    place: 'left-0 top-full',
    cursor: 'nesw-resize',
  },
  {
    id: 'w',
    dir: { x: -1, y: 0 },
    place: 'left-0 top-1/2',
    cursor: 'ew-resize',
  },
]

const EDGES = ['top', 'bottom', 'left', 'right'] as const // 可用于拖拽移动的四条边框方向

const safeScale = computed(() => (props.scale > 0 ? props.scale : 1))
const invScale = computed(() => 1 / safeScale.value)

/**
 * 计算节点外框在设计坐标系下的定位样式。
 * @param placement 节点布局位置信息
 */
function boxStyleOf(placement: CanvasPlacement): CSSProperties {
  return {
    left: `${placement.frame.left}px`,
    top: `${placement.frame.top}px`,
    width: `${placement.frame.width}px`,
    height: `${placement.frame.height}px`,
  }
}

/**
 * 获取选中节点当前可用的缩放手柄列表。
 * @param item 选中覆盖项
 */
function handlesOf(item: SelectedOverlayItem): readonly Handle[] {
  if (!props.hasHandles || item.isLocked) return []
  if (item.pinnedEdge === null) return HANDLES
  const wanted = item.pinnedEdge === 'top' ? 1 : -1
  return HANDLES.filter(
    (handle) => handle.dir.x === 0 && handle.dir.y === wanted,
  )
}

/**
 * 计算缩放手柄的光标与视觉尺寸补偿样式。
 * @param cursor 光标样式名
 */
function handleStyleOf(cursor: string): CSSProperties {
  return {
    cursor,
    transform: `scale(${invScale.value})`,
  }
}

/**
 * 判断选中节点是否允许自由拖动位置。
 * @param item 选中覆盖项
 */
function canMove(item: SelectedOverlayItem): boolean {
  return !item.isLocked && item.pinnedEdge === null
}

/**
 * 判断节点是否贴近舞台上边界以便翻转浮标方向。
 * @param placement 节点布局位置信息
 */
function isNearTop(placement: CanvasPlacement): boolean {
  return placement.frame.top * safeScale.value < 32
}

/**
 * 计算单选顶部操控胶囊的定位变换样式。
 * @param placement 节点布局位置信息
 */
function chromeBarStyle(placement: CanvasPlacement): CSSProperties {
  const inside = isNearTop(placement)
  return {
    transform: inside
      ? `scale(${invScale.value}) translate(6px, 6px)`
      : `scale(${invScale.value}) translate(0, calc(-100% - 6px))`,
  }
}

/**
 * 计算悬停预览标签的定位变换样式。
 * @param placement 节点布局位置信息
 */
function hoverTagStyle(placement: CanvasPlacement): CSSProperties {
  const inside = isNearTop(placement)
  return {
    transform: inside
      ? `scale(${invScale.value}) translate(4px, 4px)`
      : `scale(${invScale.value}) translate(0, calc(-100% - 4px))`,
  }
}

const hoverLabel = computed(() => {
  const preview = props.hoverPreview
  if (preview === null) return ''
  return nodeLabelOf(preview.placement.node, props.getManifest)
})

/**
 * 返回拖拽把手的提示文案。
 * @param pinnedEdge 节点钉住的边缘方向
 * @param isLocked 节点是否已锁定
 */
function dragGripTitle(pinnedEdge: PinnedEdge, isLocked: boolean): string {
  if (isLocked) return '节点已锁定，点击右侧锁图标解锁'
  if (pinnedEdge !== null) return '钉位模块仅支持拖拽边缘调高'
  return '按住此处直接移动模块（即使被上层遮挡）'
}
</script>

<template>
  <div class="dt-sel-layer" data-test="canvas-selection-overlay">
    <div
      v-if="hoverPreview !== null"
      class="dt-sel-hover"
      :class="{ 'dt-sel-hover--xray': hoverPreview.isXray }"
      :style="boxStyleOf(hoverPreview.placement)"
      data-test="canvas-hover-preview"
    >
      <div
        class="dt-sel-hover__tag"
        :style="hoverTagStyle(hoverPreview.placement)"
      >
        <span v-if="hoverPreview.isXray" class="dt-sel-hover__prefix">
          透视
        </span>
        <span class="dt-sel-hover__name">{{ hoverLabel }}</span>
        <span v-if="hoverPreview.total > 1" class="dt-sel-hover__stack">
          {{ hoverPreview.index + 1 }}/{{ hoverPreview.total }}
        </span>
      </div>
    </div>

    <div
      v-for="item in overlays"
      :key="item.placement.node.id"
      class="dt-sel-box"
      :class="{
        'dt-sel-box--occluded': item.isOccluded,
        'dt-sel-box--locked': item.isLocked,
      }"
      :style="boxStyleOf(item.placement)"
      :data-node-id="item.placement.node.id"
      data-test="selection-box"
    >
      <template v-if="canMove(item)">
        <div
          v-for="edge in EDGES"
          :key="edge"
          class="dt-sel-box__edge"
          :class="`dt-sel-box__edge--${edge}`"
          :title="`拖动边框移动「${item.label}」`"
          :data-test="`edge-grab-${edge}`"
          @pointerdown.stop="emit('drag', item.placement, $event)"
        ></div>
      </template>

      <div
        v-if="hasHandles"
        class="dt-sel-chrome"
        :style="chromeBarStyle(item.placement)"
        data-test="selection-chrome"
      >
        <span
          class="dt-sel-chrome__grip"
          :class="{ 'dt-sel-chrome__grip--movable': canMove(item) }"
          :title="dragGripTitle(item.pinnedEdge, item.isLocked)"
          data-test="selection-drag-grip"
          @pointerdown.stop="
            canMove(item) ? emit('drag', item.placement, $event) : undefined
          "
        >
          <DtIcon
            v-if="canMove(item)"
            name="move"
            :size="11"
            class="shrink-0"
          />
          <span class="dt-sel-chrome__label">{{ item.label }}</span>
        </span>

        <button
          v-if="item.overlap !== null"
          type="button"
          class="dt-sel-chrome__btn dt-sel-chrome__btn--stack"
          :aria-label="`切换到此处重叠的下一层（当前第 ${item.overlap.index + 1}/${item.overlap.total} 层）`"
          title="单手切换此处重叠的下一层模块"
          data-test="selection-cycle-overlap"
          @pointerdown.stop
          @click.stop="emit('cycle-overlap', item.overlap.nextNodeId)"
        >
          <DtIcon name="layers" :size="11" />
          <span>{{ item.overlap.index + 1 }}/{{ item.overlap.total }}</span>
        </button>

        <button
          type="button"
          class="dt-sel-chrome__btn"
          :class="{ 'dt-sel-chrome__btn--locked': item.isLocked }"
          :aria-label="item.isLocked ? '解锁节点' : '锁定节点（透传防误选）'"
          :title="
            item.isLocked
              ? '解锁节点，恢复画布点击与拖拽'
              : '锁定节点：画布点击直接透传，防误选误拖'
          "
          data-test="selection-toggle-lock"
          @pointerdown.stop
          @click.stop="emit('toggle-lock', item.placement.node.id)"
        >
          <DtIcon :name="item.isLocked ? 'lock' : 'lock-open'" :size="11" />
        </button>
      </div>

      <span
        v-for="handle in handlesOf(item)"
        :key="handle.id"
        class="dt-node__handle absolute"
        :class="handle.place"
        :data-test="`handle-${handle.id}`"
        :style="handleStyleOf(handle.cursor)"
        @pointerdown.stop="emit('resize', item.placement, handle.dir, $event)"
      ></span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-sel-layer {
  position: absolute;
  inset: 0;
  z-index: 90000;
  pointer-events: none;
}

.dt-sel-hover {
  position: absolute;
  pointer-events: none;
  border: 1.5px dashed var(--accent-primary);
  background: rgba(var(--accent-primary-rgb), 0.05);

  &--xray {
    border: 2px dashed var(--state-warning);
    background: rgba(var(--state-warning-rgb), 0.1);
  }
}

.dt-sel-hover__tag {
  position: absolute;
  top: 0;
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 240px;
  padding: 2px 7px;
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-primary);
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  transform-origin: top left;

  .dt-sel-hover--xray & {
    border-color: var(--state-warning);
  }
}

.dt-sel-hover__prefix {
  color: var(--state-warning-on-surface);
  font-weight: 600;
}

.dt-sel-hover__name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.dt-sel-hover__stack {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(var(--accent-primary-rgb), 0.16);
  color: var(--accent-on-surface);
  font-variant-numeric: tabular-nums;

  .dt-sel-hover--xray & {
    background: rgba(var(--state-warning-rgb), 0.18);
    color: var(--state-warning-on-surface);
  }
}

.dt-sel-box {
  position: absolute;
  pointer-events: none;
  outline: 2px solid var(--accent-primary);

  &--occluded {
    box-shadow:
      0 0 0 1px var(--surface-base),
      0 0 12px rgba(var(--accent-primary-rgb), 0.35);
  }

  &--locked {
    outline: 1.5px dashed var(--state-warning);
  }
}

.dt-sel-box__edge {
  position: absolute;
  pointer-events: auto;
  cursor: grab;

  &:active {
    cursor: grabbing;
  }

  &--top {
    top: -5px;
    right: 8px;
    left: 8px;
    height: 10px;
  }

  &--bottom {
    right: 8px;
    bottom: -5px;
    left: 8px;
    height: 10px;
  }

  &--left {
    top: 8px;
    bottom: 8px;
    left: -5px;
    width: 10px;
  }

  &--right {
    top: 8px;
    right: -5px;
    bottom: 8px;
    width: 10px;
  }
}

.dt-sel-chrome {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 260px;
  padding: 2px 4px;
  border: 1px solid var(--accent-primary);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-primary);
  font-size: 11px;
  line-height: 1.25;
  white-space: nowrap;
  pointer-events: auto;
  box-shadow: var(--fx-shadow-menu);
  transform-origin: top left;

  .dt-sel-box--locked & {
    border-color: var(--state-warning);
  }
}

.dt-sel-chrome__grip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px 5px;
  border-radius: 3px;
  color: var(--text-primary);
  font-weight: 500;

  &--movable {
    color: var(--accent-on-surface);
    cursor: grab;

    &:hover {
      background: rgba(var(--accent-primary-rgb), 0.14);
    }

    &:active {
      cursor: grabbing;
    }
  }
}

.dt-sel-chrome__label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.dt-sel-chrome__btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 5px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;

  &:hover {
    background: var(--surface-raised);
    color: var(--text-primary);
  }

  &--stack {
    background: rgba(var(--state-warning-rgb), 0.15);
    color: var(--state-warning-on-surface);
    font-variant-numeric: tabular-nums;

    &:hover {
      background: rgba(var(--state-warning-rgb), 0.25);
      color: var(--state-warning-on-surface);
    }
  }

  &--locked {
    color: var(--state-warning-on-surface);
  }
}

.dt-node__handle {
  z-index: 3;
  width: 10px;
  height: 10px;
  margin-top: -5px;
  margin-left: -5px;
  border: 1px solid var(--accent-primary);
  border-radius: 2px;
  background: var(--surface-base);
  pointer-events: auto;
}
</style>
