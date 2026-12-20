<script setup lang="ts">
/** @fileoverview 地址空间虚拟树的一行：层级、展开与选择。 */
import { computed } from 'vue'
import { DtButton, DtCheckbox, DtTag } from '@dt/ui'

import type { NodeSelection, TreeNode } from '../scripts/browseTree'

const props = defineProps<{
  node: TreeNode
  depth: number
  /** 每个节点的勾选态，按寻址串查。 */
  states: ReadonlyMap<string, NodeSelection>
  /** 已经建过点位的寻址串，标出来免得重复建。 */
  taken: ReadonlySet<string>
}>()
const emit = defineEmits<{
  expand: [address: string]
  toggle: [address: string]
}>()

const state = computed<NodeSelection>(
  () => props.states.get(props.node.address) ?? 'none',
)

/** 上层节点也给勾选框；没有子节点的非变量节点没什么可勾的。 */
const hasBox = computed(() => props.node.isVariable || props.node.hasChildren)

/** 已经建过点位的变量不必再勾。上层节点照常可勾——它会跳过这些。 */
const isLocked = computed(
  () => props.node.isVariable && props.taken.has(props.node.address),
)

const boxLabel = computed(() =>
  props.node.isVariable
    ? props.node.name
    : `全选「${props.node.name}」下的点位`,
)

/** 触发展开或收起当前节点。 */
function onExpand(): void {
  emit('expand', props.node.address)
}
</script>

<template>
  <li
    class="list-none"
    role="treeitem"
    :aria-level="depth + 1"
    :aria-expanded="node.hasChildren ? node.isOpen : undefined"
  >
    <div class="tree-row">
      <span
        v-for="level in depth"
        :key="level"
        class="tree-guide"
        aria-hidden="true"
      />

      <div class="tree-main">
        <DtButton
          v-if="node.hasChildren"
          class="tree-caret"
          variant="ghost"
          size="xs"
          :icon="node.isOpen ? 'chevron-down' : 'chevron-right'"
          :loading="node.isLoading"
          :aria-label="node.isOpen ? '收起' : '展开'"
          @click="onExpand"
        />
        <span v-else class="tree-caret" aria-hidden="true" />

        <DtCheckbox
          v-if="hasBox"
          class="tree-box"
          :model-value="state === 'all'"
          :indeterminate="state === 'some'"
          :disabled="isLocked"
          :aria-label="node.isVariable ? undefined : boxLabel"
          @update:model-value="emit('toggle', node.address)"
        >
          <span v-if="node.isVariable" class="tree-leaf-name truncate">
            {{ node.name }}
          </span>
        </DtCheckbox>
        <span
          v-if="!node.isVariable"
          class="truncate text-sm"
          :class="{ 'font-medium': node.hasChildren }"
        >
          {{ node.name }}
        </span>

        <DtTag v-if="node.isVariable" class="shrink-0" size="sm" intent="info">
          变量
        </DtTag>
        <DtTag v-if="taken.has(node.address)" class="shrink-0" size="sm">
          已建
        </DtTag>
        <span
          class="min-w-0 flex-1 truncate font-mono text-2xs text-text-secondary"
        >
          {{ node.address }}
        </span>
      </div>
    </div>
  </li>
</template>

<style scoped lang="scss">
.tree-row {
  --tree-caret: 1.25rem;

  display: flex;
  align-items: stretch;
  min-width: 0;
  height: 100%;
}

.tree-guide {
  position: relative;
  flex: 0 0 var(--tree-caret);

  &::before {
    content: '';
    position: absolute;
    inset-block: 0;
    inset-inline-start: calc(var(--tree-caret) / 2);
    border-inline-start: 1px solid var(--border-default);
  }
}

.tree-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  padding-block: 3px;
}

.tree-caret {
  flex: 0 0 var(--tree-caret);
}

.tree-box {
  min-width: 0;
}

.tree-leaf-name {
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
