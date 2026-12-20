<script setup lang="ts">
/** @fileoverview 展示地址空间树并支持键盘导航与节点选择。 */
import { nextTick, ref, watch } from 'vue'

import { DtIcon, DtTag } from '@dt/ui'

import { iconOfClass } from '../scripts/nodeFacts'
import type { NodeTreeRow } from '../scripts/nodeTree'

const props = defineProps<{
  rows: readonly NodeTreeRow[]
  selectedId: string | null
}>()
const emit = defineEmits<{
  select: [nodeId: string]
  toggle: [nodeId: string]
  expand: [nodeId: string]
  collapse: [nodeId: string]
}>()

const activeIndex = ref(0)
const itemRefs = ref<HTMLElement[]>([])

/**
 * 获取树行对应的图标名称。
 * @param row 树节点行数据
 */
function iconOf(row: NodeTreeRow): string {
  return iconOfClass(row.node.node_class)
}

watch(
  () => props.rows.length,
  (length) => {
    if (activeIndex.value >= length) activeIndex.value = Math.max(0, length - 1)
  },
)

watch(
  () => props.selectedId,
  (id) => {
    if (id === null) return
    const index = props.rows.findIndex((row) => row.node.id === id)
    if (index >= 0) activeIndex.value = index
  },
)

/**
 * 将键盘焦点移动到指定行。
 * @param index 目标行索引
 */
async function focusRow(index: number): Promise<void> {
  activeIndex.value = index
  await nextTick()
  itemRefs.value[index]?.focus()
}

/**
 * 处理右方向键：展开节点或聚焦首个子节点。
 * @param row 当前行数据
 * @param index 当前行索引
 */
function onRight(row: NodeTreeRow, index: number): void {
  if (row.hasChildren && !row.isExpanded) emit('expand', row.node.id)
  else if (row.hasChildren) void focusRow(index + 1)
}

/**
 * 处理左方向键：折叠节点或聚焦父节点。
 * @param row 当前行数据
 * @param index 当前行索引
 */
function onLeft(row: NodeTreeRow, index: number): void {
  if (row.hasChildren && row.isExpanded) {
    emit('collapse', row.node.id)
    return
  }
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = props.rows[cursor]
    if (candidate !== undefined && candidate.depth < row.depth) {
      void focusRow(cursor)
      return
    }
  }
}

/**
 * 处理树节点行的键盘导航与选择操作。
 * @param event 键盘事件
 * @param row 当前行数据
 * @param index 当前行索引
 */
function onKeydown(
  event: KeyboardEvent,
  row: NodeTreeRow,
  index: number,
): void {
  const last = props.rows.length - 1
  const handlers: Record<string, () => void> = {
    ArrowDown: () => void focusRow(Math.min(index + 1, last)),
    ArrowUp: () => void focusRow(Math.max(index - 1, 0)),
    Home: () => void focusRow(0),
    End: () => void focusRow(last),
    ArrowRight: () => onRight(row, index),
    ArrowLeft: () => onLeft(row, index),
    Enter: () => emit('select', row.node.id),
    ' ': () => emit('select', row.node.id),
  }
  const handler = handlers[event.key]
  if (handler === undefined) return
  event.preventDefault()
  handler()
}

/**
 * 选中被点击的节点并同步焦点行。
 * @param row 当前行数据
 * @param index 当前行索引
 */
function onClick(row: NodeTreeRow, index: number): void {
  activeIndex.value = index
  emit('select', row.node.id)
}
</script>

<template>
  <div
    role="tree"
    aria-label="地址空间"
    class="flex flex-col gap-0.5 overflow-auto"
  >
    <div
      v-for="(row, index) in rows"
      :key="row.node.id"
      ref="itemRefs"
      role="treeitem"
      class="node-row"
      :class="{ 'is-active': row.node.id === selectedId }"
      :style="{ paddingLeft: `${row.depth * 1.05 + 0.375}rem` }"
      :aria-level="row.depth + 1"
      :aria-setsize="row.setSize"
      :aria-posinset="row.posInSet"
      :aria-selected="row.node.id === selectedId"
      :aria-expanded="row.hasChildren ? row.isExpanded : undefined"
      :tabindex="index === activeIndex ? 0 : -1"
      @click="onClick(row, index)"
      @keydown="onKeydown($event, row, index)"
    >
      <span
        v-if="row.hasChildren"
        class="node-caret"
        :aria-hidden="true"
        @click.stop="emit('toggle', row.node.id)"
      >
        <DtIcon
          :name="row.isExpanded ? 'chevron-down' : 'chevron-right'"
          :size="12"
        />
      </span>
      <span v-else class="node-caret-placeholder" :aria-hidden="true" />

      <DtIcon :name="iconOf(row)" :size="12" class="shrink-0" />
      <span class="truncate">{{ row.node.browse_name }}</span>

      <DtTag v-if="row.isOrphan" intent="warning" size="sm">
        父节点不在本页
      </DtTag>
    </div>
  </div>
</template>

<style scoped lang="scss">
.node-row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  padding-top: 0.25rem;
  padding-right: 0.5rem;
  padding-bottom: 0.25rem;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--surface-raised);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: -2px;
  }

  &.is-active {
    background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
    color: var(--text-primary);
  }
}

.node-caret,
.node-caret-placeholder {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 1rem;
  height: 1rem;
}

.node-caret {
  border-radius: var(--radius-sm);

  &:hover {
    background: var(--surface-raised);
  }
}
</style>
