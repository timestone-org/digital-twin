<script setup lang="ts">
/**
 * @fileoverview 图层树组件，展示节点层级结构并提供筛选、选择、重命名、显隐、锁定与拖拽重排入口。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'
import { DtButton, DtIcon, DtInput } from '@dt/ui'
import { computed, ref } from 'vue'

import type { EditorFrame } from '@/features/dashboard/editorLayout'
import { filterLayerRows, layerRows } from '../scripts/layerTree'
import type { LayerRow } from '../scripts/layerTree'
import { useLayerDrag } from '../scripts/useLayerDrag'

const props = defineProps<{
  frames: readonly EditorFrame[]
  nodes: readonly DashboardNodePayload[]
  selectedIds: readonly string[]
  getManifest: GetModuleManifest
  design?: DesignSize | undefined
}>()

const emit = defineEmits<{
  select: [nodeId: string | null, additive: boolean]
  toggleEditorVisible: [nodeId: string]
  toggleLock: [nodeId: string]
  remove: [nodeId: string]
  rename: [nodeId: string, name: string]
  move: [nodeId: string, parentId: string | null, at?: number]
  center: [nodeId: string]
}>()

const drag = useLayerDrag(
  () => props.nodes,
  (nodeId, parentId, at) => {
    if (at === undefined) emit('move', nodeId, parentId)
    else emit('move', nodeId, parentId, at)
  },
)

const collapsed = ref<ReadonlySet<string>>(new Set())
const searchQuery = ref('')
const renamingId = ref<string | null>(null)
const renameDraft = ref('')
const isCanvasDropHover = ref(false)
let isComposing = false

const isSearching = computed(() => searchQuery.value.trim() !== '')
const isCanvasSelected = computed(() => props.selectedIds.length === 0)
const canvasSizeText = computed(() =>
  props.design === undefined
    ? ''
    : `${props.design.width}×${props.design.height}`,
)
const showCanvasRow = computed(() => {
  if (!isSearching.value) return true
  const needle = searchQuery.value.trim().toLowerCase()
  return (
    '画布'.includes(needle) ||
    canvasSizeText.value.toLowerCase().includes(needle)
  )
})

/** 选中画布根节点。 */
function selectCanvas(): void {
  emit('select', null, false)
}

/**
 * 处理节点拖到画布行上方的悬停状态。
 * @param event 拖拽事件
 */
function onCanvasDragOver(event: DragEvent): void {
  if (!drag.canDropRoot(event)) {
    isCanvasDropHover.value = false
    return
  }
  event.preventDefault()
  isCanvasDropHover.value = true
}

/** 清除画布行的拖拽悬停状态。 */
function onCanvasDragLeave(): void {
  isCanvasDropHover.value = false
}

/**
 * 将拖拽节点移至画布根层级。
 * @param event 拖拽事件
 */
function onCanvasDrop(event: DragEvent): void {
  isCanvasDropHover.value = false
  drag.onRootDrop(event)
}

/** 结束节点行拖拽并清除悬停状态。 */
function onRowDragEnd(): void {
  isCanvasDropHover.value = false
  drag.onDragEnd()
}

const rows = computed(() => {
  const base = layerRows(
    props.frames,
    props.nodes,
    props.getManifest,
    isSearching.value ? new Set() : collapsed.value,
  )
  return isSearching.value
    ? filterLayerRows(base, props.nodes, searchQuery.value)
    : base
})

/**
 * 判断节点行是否需要追加模块类型标识。
 * @param row 图层行数据
 */
function showTypeSuffix(row: LayerRow): boolean {
  return (
    row.label !== row.typeLabel && !row.label.startsWith(`${row.typeLabel} · `)
  )
}

/**
 * 判断指定节点是否处于选中状态。
 * @param nodeId 节点标识
 */
function isSelected(nodeId: string): boolean {
  return props.selectedIds.includes(nodeId)
}

/**
 * 切换指定容器节点的展开或折叠状态。
 * @param nodeId 节点标识
 */
function toggleFold(nodeId: string): void {
  const next = new Set(collapsed.value)
  if (!next.delete(nodeId)) next.add(nodeId)
  collapsed.value = next
}

/**
 * 选中指定节点并支持组合键多选。
 * @param nodeId 节点标识
 * @param event 鼠标事件
 */
function onSelect(nodeId: string, event: MouseEvent): void {
  emit('select', nodeId, event.shiftKey || event.metaKey || event.ctrlKey)
}

/**
 * 更新输入法组合输入状态。
 * @param value 是否处于组合输入中
 */
function setComposing(value: boolean): void {
  isComposing = value
}

/**
 * 进入指定节点的重命名编辑态。
 * @param row 图层行数据
 */
function startRename(row: LayerRow): void {
  renamingId.value = row.id
  renameDraft.value = row.label
}

/**
 * 提交节点重命名结果。
 * @param nodeId 节点标识
 */
function commitRename(nodeId: string): void {
  if (renamingId.value !== nodeId || isComposing) return
  renamingId.value = null
  emit('rename', nodeId, renameDraft.value)
}

/**
 * 处理重命名输入框的键盘取消操作。
 * @param event 键盘事件
 */
function onRenameKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || isComposing) return
  event.preventDefault()
  renamingId.value = null
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <DtInput
      v-if="nodes.length > 0"
      v-model="searchQuery"
      size="sm"
      clearable
      placeholder="筛选图层…"
      aria-label="筛选图层"
      data-test="layer-search"
    />
    <button
      v-if="showCanvasRow"
      type="button"
      class="dt-layer__row dt-layer__canvas"
      :class="{
        'dt-layer__row--on': isCanvasSelected,
        'dt-layer__row--inside': isCanvasDropHover,
      }"
      :aria-pressed="isCanvasSelected"
      aria-label="画布"
      title="点击选中画布并配置页面；拖入子节点可移出容器"
      data-test="layer-canvas-row"
      @click="selectCanvas"
      @dragover="onCanvasDragOver"
      @dragleave="onCanvasDragLeave"
      @drop="onCanvasDrop"
    >
      <DtIcon name="layout-template" :size="13" class="shrink-0" />
      <span class="dt-layer__canvas-label truncate">画布</span>
      <span v-if="canvasSizeText !== ''" class="dt-layer__size">
        {{ canvasSizeText }}
      </span>
    </button>
    <p
      v-if="isSearching && rows.length === 0 && !showCanvasRow"
      class="py-3 text-center text-2xs text-text-disabled"
      data-test="layer-search-empty"
    >
      没有匹配的图层
    </p>
    <ul v-else class="m-0 list-none p-0">
      <li v-for="row in rows" :key="row.id">
        <div
          class="dt-layer__row"
          :class="[
            isSelected(row.id) ? 'dt-layer__row--on' : '',
            row.isDimmed ? 'dt-layer__row--dim' : '',
            drag.dropAt.value !== null && drag.dropAt.value.id === row.id
              ? `dt-layer__row--${drag.dropAt.value.pos}`
              : '',
          ]"
          :style="{ paddingLeft: `${row.depth * 12 + 6}px` }"
          draggable="true"
          data-test="layer-row"
          @click="onSelect(row.id, $event)"
          @dragstart="drag.onDragStart($event, row.id)"
          @dragover="drag.onDragOver($event, row)"
          @dragleave="drag.onDragLeave($event, row.id)"
          @dragend="onRowDragEnd"
          @drop="drag.onDrop($event, row)"
        >
          <button
            v-if="row.hasChildren"
            type="button"
            class="dt-layer__fold"
            :aria-label="collapsed.has(row.id) ? '展开子层' : '折叠子层'"
            :aria-expanded="!collapsed.has(row.id)"
            @click.stop="toggleFold(row.id)"
          >
            <DtIcon
              :name="collapsed.has(row.id) ? 'chevron-right' : 'chevron-down'"
              :size="12"
            />
          </button>
          <span v-else class="dt-layer__fold" />
          <DtIcon :name="row.icon" :size="13" class="shrink-0" />
          <DtInput
            v-if="renamingId === row.id"
            size="sm"
            class="min-w-0 flex-1"
            aria-label="重命名节点"
            :model-value="renameDraft"
            @update:model-value="renameDraft = $event"
            @click.stop
            @enter="commitRename(row.id)"
            @blur="commitRename(row.id)"
            @keydown="onRenameKeydown"
            @compositionstart="setComposing(true)"
            @compositionend="setComposing(false)"
          />
          <template v-else>
            <span
              class="dt-layer__name truncate"
              title="单击选中（Shift 累积），双击重命名"
              @dblclick.stop="startRename(row)"
            >
              {{ row.label }}
            </span>
            <span
              v-if="showTypeSuffix(row)"
              class="dt-layer__type"
              :title="row.typeLabel"
            >
              {{ row.typeLabel }}
            </span>
          </template>
          <DtButton
            size="xs"
            variant="ghost"
            intent="neutral"
            icon="home"
            class="dt-layer__act"
            aria-label="定位到此节点"
            title="定位到此节点"
            @click.stop="emit('center', row.id)"
          />
          <DtButton
            size="xs"
            variant="ghost"
            :intent="
              row.isLocked || row.isAncestorLocked ? 'warning' : 'neutral'
            "
            :icon="row.isLocked ? 'lock' : 'lock-open'"
            class="dt-layer__act"
            :class="{
              'dt-layer__act--pinned': row.isLocked || row.isAncestorLocked,
            }"
            :aria-label="
              row.isLocked ? '解锁节点' : '锁定节点（画布透传防误选）'
            "
            :title="
              row.isLocked
                ? '点击解锁，恢复画布点击与拖拽'
                : row.isAncestorLocked
                  ? '父容器已锁定；点击可单独锁定本节点'
                  : '锁定后画布点击直接透传，避免误选背景大模块'
            "
            data-test="layer-lock-btn"
            @click.stop="emit('toggleLock', row.id)"
          />
          <DtButton
            size="xs"
            variant="ghost"
            :intent="row.node.isVisible ? 'neutral' : 'warning'"
            :icon="row.node.isVisible ? 'eye' : 'eye-off'"
            class="dt-layer__act"
            :class="{ 'dt-layer__act--pinned': !row.node.isVisible }"
            :aria-label="`在编辑画布${row.node.isVisible ? '隐藏' : '显示'}节点`"
            title="仅控制编辑画布，初始可见请在右侧设置"
            @click.stop="emit('toggleEditorVisible', row.id)"
          />
          <DtButton
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            class="dt-layer__act"
            aria-label="删除节点"
            title="删除节点"
            @click.stop="emit('remove', row.id)"
          />
        </div>
      </li>
      <li
        v-if="!isSearching"
        class="dt-layer__root text-2xs"
        data-test="layer-root-drop"
        @dragover="drag.onRootDragOver"
        @drop="drag.onRootDrop"
      >
        拖到此处移出容器
      </li>
    </ul>
  </div>
</template>

<style scoped lang="scss">
.dt-layer__canvas {
  width: 100%;
  border: none;
  background: transparent;
  font-family: inherit;
  font-weight: 500;
  text-align: left;
}

.dt-layer__canvas-label {
  flex: 1 1 auto;
  min-width: 0;
}

.dt-layer__row {
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;

  &:hover {
    background: var(--surface-raised);
  }

  &--on {
    background: var(--surface-raised);
    color: var(--accent-on-surface);
  }

  &--dim {
    opacity: 0.55;
  }

  &--before {
    box-shadow: inset 0 2px 0 var(--accent-primary);
  }

  &--after {
    box-shadow: inset 0 -2px 0 var(--accent-primary);
  }

  &--inside {
    box-shadow: inset 0 0 0 1px var(--accent-primary);
  }
}

.dt-layer__fold {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
  cursor: pointer;

  &:hover {
    color: var(--accent-primary);
  }
}

.dt-layer__act {
  flex: none;
  opacity: 0;
  transition: opacity 0.15s ease;

  &--pinned {
    opacity: 1;
  }
}

.dt-layer__row:hover .dt-layer__act,
.dt-layer__row:focus-within .dt-layer__act,
.dt-layer__row--on .dt-layer__act {
  opacity: 1;
}

.dt-layer__name {
  flex: 1 1 auto;
  min-width: 2em;
}

.dt-layer__type {
  flex: 0 10000 auto;
  min-width: 0;
  max-width: 40%;
  overflow: hidden;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dt-layer__root {
  margin-top: 4px;
  padding: 6px;
  border: 1px dashed var(--border-default);
  border-radius: var(--radius-sm);
  color: var(--text-disabled);
  text-align: center;
}

.dt-layer__size {
  flex: none;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
</style>
