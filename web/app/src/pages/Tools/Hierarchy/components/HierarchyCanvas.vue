<script setup lang="ts">
/** @fileoverview 层级图自绘编辑画布与视口工具。 */
import { computed, ref, toRef, useId } from 'vue'
import { DtButton, DtCheckbox, DtEmpty, DtIconButton, DtPopover } from '@dt/ui'
import { canvasPoint, edgePath, fitViewport } from '../scripts/canvasGeometry'
import { editorSize } from '../scripts/geometry'
import { useCanvasPointer } from '../scripts/useCanvasPointer'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'
import type { NodeKind } from '../scripts/types'
import HierarchyNode from './HierarchyNode.vue'
import HierarchyEdges from './HierarchyEdges.vue'

const props = defineProps<{ editor: HierarchyEditor; readonly: boolean }>()
const emit = defineEmits<{ save: [] }>()

const edgeMarker = useId()
const frame = ref<HTMLElement | null>(null)
const pointer = useCanvasPointer(
  toRef(props, 'editor'),
  frame,
  () => !props.readonly,
)
const { nodes, guides, selectionBox, connection, snap, showGuides } = pointer

const view = computed(
  () => props.editor.document.value?.viewport ?? { x: 0, y: 0, zoom: 1 },
)

const transform = computed(
  () =>
    `translate(${view.value.x}px, ${view.value.y}px) scale(${view.value.zoom})`,
)

const edges = computed(() => {
  const byId = new Map(nodes.value.map((node) => [node.id, node]))
  return (props.editor.document.value?.edges ?? []).flatMap((edge) => {
    const source = byId.get(edge.source),
      target = byId.get(edge.target)
    return source && target
      ? [
          {
            ...edge,
            path: edgePath(source, target),
            label: `${source.code} → ${target.code}`,
          },
        ]
      : []
  })
})

const pendingPath = computed(() => {
  const source = nodes.value.find((node) => node.id === connection.value),
    end = pointer.cursor.value
  return source && end
    ? `M${source.position.x + 104} ${source.position.y + editorSize(source).height} L${end.x} ${end.y}`
    : ''
})

/**
 * 处理节点端口的指针按下事件以启动或完成连线。
 * @param id 端口所属节点 ID
 * @param side 端口方向
 * @param event 指针事件
 */
function onPort(id: string, side: 'in' | 'out', event: PointerEvent) {
  pointer.portDown(id, side, event)
}

/**
 * 更新当前文档的画布视口。
 * @param value 目标视口状态
 */
function setView(value: typeof view.value) {
  const document = props.editor.document.value
  if (document) props.editor.commit({ ...document, viewport: value }, false)
}

/**
 * 按倍率缩放画布视口，默认以画布中心为基准点。
 * @param factor 缩放倍率
 * @param x 缩放基准点 X 坐标
 * @param y 缩放基准点 Y 坐标
 */
function zoom(factor: number, x?: number, y?: number) {
  const bounds = frame.value?.getBoundingClientRect()
  if (!bounds) return
  const atX = x ?? bounds.width / 2,
    atY = y ?? bounds.height / 2
  const scale = Math.max(0.05, Math.min(4, view.value.zoom * factor)),
    ratio = scale / view.value.zoom
  setView({
    x: atX - (atX - view.value.x) * ratio,
    y: atY - (atY - view.value.y) * ratio,
    zoom: scale,
  })
}

/**
 * 根据滚轮事件以指针位置为基准缩放画布。
 * @param event 滚轮事件
 */
function wheel(event: WheelEvent) {
  const bounds = frame.value?.getBoundingClientRect()
  if (bounds)
    zoom(
      event.deltaY > 0 ? 0.9 : 1.1,
      event.clientX - bounds.left,
      event.clientY - bounds.top,
    )
}

/**
 * 调整视口以适应全部节点或当前选中节点。
 * @param selected 是否仅适应选中节点
 */
function fit(selected = false) {
  const bounds = frame.value?.getBoundingClientRect()
  if (bounds)
    setView(
      fitViewport(
        selected
          ? nodes.value.filter((node) =>
              props.editor.selectedIds.value.includes(node.id),
            )
          : nodes.value,
        bounds.width,
        bounds.height,
      ),
    )
}

/**
 * 选中指定节点并将其居中显示。
 * @param id 目标节点 ID
 */
function focus(id: string) {
  const node = nodes.value.find((item) => item.id === id),
    bounds = frame.value?.getBoundingClientRect()
  if (!node || !bounds) return
  props.editor.select([id])
  const size = editorSize(node)
  setView({
    x: (bounds.width - size.width) / 2 - node.position.x,
    y: (bounds.height - size.height) / 2 - node.position.y,
    zoom: 1,
  })
}

/**
 * 在拖拽落点或画布中心新增节点。
 * @param kind 节点类型
 * @param event 拖拽放置事件
 */
function add(kind: NodeKind, event?: DragEvent) {
  const bounds = frame.value?.getBoundingClientRect()
  if (!bounds || props.readonly) return
  const point = canvasPoint(
    event ?? {
      clientX: bounds.left + bounds.width / 2,
      clientY: bounds.top + bounds.height / 2,
    },
    bounds,
    view.value,
  )
  const size = editorSize({ kind })
  props.editor.add(kind, {
    x: point.x - size.width / 2,
    y: point.y - size.height / 2,
  })
}

/**
 * 处理画布拖放事件并添加对应类型节点。
 * @param event 拖放事件
 */
function drop(event: DragEvent) {
  const kind = event.dataTransfer?.getData('application/hierarchy-node')
  if (kind === 'meter' || kind === 'junction') add(kind, event)
}

/**
 * 判断键盘事件是否源自可输入元素。
 * @param event 键盘事件
 */
function typing(event: KeyboardEvent) {
  return (
    event.target instanceof HTMLElement &&
    event.target.closest('input,textarea,[contenteditable="true"]') !== null
  )
}

/**
 * 处理画布快捷键（取消操作、保存、撤销重做、删除与微调）。
 * @param event 键盘事件
 */
function keydown(event: KeyboardEvent) {
  if (typing(event)) return
  if (event.key === 'Escape') {
    pointer.cancel()
    return
  }
  if (props.readonly) return
  if (event.metaKey || event.ctrlKey) {
    const actions: Record<string, () => void> = {
      s: () => emit('save'),
      z: () => props.editor.undo(event.shiftKey),
      y: () => props.editor.undo(true),
    }
    const action = actions[event.key.toLowerCase()]
    if (action) {
      event.preventDefault()
      action()
    }
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    props.editor.remove()
    return
  }
  nudge(event)
}

/**
 * 根据方向键微调选中节点位置。
 * @param event 键盘事件
 */
function nudge(event: KeyboardEvent) {
  const amount = event.shiftKey ? 10 : 1
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [-amount, 0],
    ArrowRight: [amount, 0],
    ArrowUp: [0, -amount],
    ArrowDown: [0, amount],
  }
  const direction = directions[event.key]
  if (direction) {
    event.preventDefault()
    props.editor.nudge(...direction)
  }
}

defineExpose({ fit, focus, add })
</script>

<template>
  <div class="canvas-editor">
    <div
      ref="frame"
      class="hierarchy-canvas"
      tabindex="0"
      aria-label="层级图编辑画布"
      @pointerdown.self="pointer.backgroundDown"
      @pointermove="pointer.move"
      @pointerup="pointer.finish"
      @pointercancel="pointer.cancel"
      @wheel.prevent="wheel"
      @keydown="keydown"
      @dragover.prevent
      @drop.prevent="drop"
    >
      <div class="canvas-world" :style="{ transform }">
        <HierarchyEdges
          :edges="edges"
          :edge-id="editor.edgeId.value"
          :marker="edgeMarker"
          :pending="pendingPath"
          :box="selectionBox"
          @select="editor.selectEdge"
        />
        <HierarchyNode
          v-for="node in nodes"
          :key="node.id"
          :node="node"
          :selected="editor.selectedIds.value.includes(node.id)"
          :readonly="readonly"
          @down="pointer.nodeDown(node, $event)"
          @select="editor.select([node.id])"
          @port="onPort"
          @key-port="pointer.keyPort"
        />
      </div>
      <div
        v-for="guide in guides"
        :key="guide.axis"
        class="guide"
        :class="guide.axis"
        :style="
          guide.axis === 'x'
            ? { left: `${guide.value * view.zoom + view.x}px` }
            : { top: `${guide.value * view.zoom + view.y}px` }
        "
      />
      <div v-if="!nodes.length" class="canvas-empty">
        <DtEmpty
          icon="network"
          title="空白画布"
          hint="添加计量节点或汇流点，然后连接上下游。"
        >
          <DtButton
            v-if="!readonly"
            size="sm"
            variant="solid"
            intent="primary"
            icon="plus"
            @click="add('meter')"
          >
            添加计量节点
          </DtButton>
        </DtEmpty>
      </div>
    </div>

    <div class="canvas-statusbar">
      <div class="canvas-hint" :class="{ connecting: connection }">
        {{
          connection
            ? '点击目标输入端口完成连接 · Esc 取消'
            : '拖动空白处平移 · 滚轮缩放 · Shift 多选'
        }}
      </div>
      <div class="canvas-controls" role="group" aria-label="画布视图">
        <DtPopover side="top" align="end" panel-label="画布辅助设置">
          <template #default="{ toggle, isOpen }">
            <DtIconButton
              icon="magnet"
              label="画布辅助"
              :pressed="isOpen"
              @click="toggle"
            />
          </template>
          <template #content>
            <div class="flex flex-col gap-2.5 p-1">
              <strong class="text-sm font-semibold text-text-title"
                >画布辅助</strong
              >
              <DtCheckbox v-model="snap" label="网格吸附" />
              <DtCheckbox v-model="showGuides" label="对齐辅助线" />
            </div>
          </template>
        </DtPopover>
        <span class="canvas-controls__sep" aria-hidden="true" />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="zoom-out"
          label="缩小画布"
          @click="zoom(0.8)"
        />
        <span class="canvas-controls__zoom">
          {{ Math.round(view.zoom * 100) }}%
        </span>
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="zoom-in"
          label="放大画布"
          @click="zoom(1.25)"
        />
        <span class="canvas-controls__sep" aria-hidden="true" />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="maximize"
          label="适应全部"
          @click="fit()"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          :disabled="!editor.selectedIds.value.length"
          intent="neutral"
          icon="focus"
          label="定位选中"
          @click="fit(true)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.canvas-editor {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
  container-type: inline-size;
}

.hierarchy-canvas {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  outline: none;
  background-color: var(--surface-sunken);
  background-image: radial-gradient(var(--border-default) 1px, transparent 1px);
  background-size: 20px 20px;

  &:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent-primary);
  }
}

.canvas-world {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  pointer-events: none;
}

.canvas-world :deep(.hierarchy-node) {
  pointer-events: auto;
}

.canvas-statusbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 4px 10px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-panel);
  font-size: var(--font-size-caption);
}

.canvas-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;

  &__zoom {
    min-width: 2.75rem;
    text-align: center;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
  }

  &__sep {
    width: 1px;
    height: 14px;
    margin: 0 4px;
    background: var(--border-subtle);
  }
}

.canvas-hint {
  color: var(--text-disabled);

  &.connecting {
    color: var(--accent-on-surface);
    font-weight: 500;
  }
}

@container (max-width: 30rem) {
  .canvas-hint:not(.connecting) {
    display: none;
  }
}

.canvas-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.guide {
  position: absolute;
  background: var(--accent-primary);
  pointer-events: none;
}

.guide.x {
  top: 0;
  bottom: 0;
  width: 1px;
}

.guide.y {
  left: 0;
  right: 0;
  height: 1px;
}
</style>
