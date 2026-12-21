<script setup lang="ts">
/** @fileoverview 计量节点卡片与输入输出端口。 */
import { DtButton, DtTag } from '@dt/ui'
import type { GraphNode } from '../scripts/types'

const props = defineProps<{
  node: GraphNode
  selected: boolean
  readonly: boolean
}>()

const emit = defineEmits<{
  keyPort: [id: string, side: 'in' | 'out']
  down: [event: PointerEvent]
  port: [id: string, side: 'in' | 'out', event: PointerEvent]
  select: []
}>()
</script>

<template>
  <div
    class="hierarchy-node"
    :class="{ selected, junction: node.kind === 'junction' }"
    :style="{ left: `${node.position.x}px`, top: `${node.position.y}px` }"
    :data-node-id="node.id"
    role="group"
    tabindex="0"
    :aria-label="`${node.code} ${node.name}`"
    :data-selected="selected"
    @pointerdown.stop="emit('down', $event)"
    @keydown.enter.stop="emit('select')"
    @keydown.space.prevent.stop="emit('select')"
  >
    <DtButton
      v-if="!readonly"
      class="port port-in"
      variant="ghost"
      size="sm"
      :aria-label="`${props.node.code} 输入端口`"
      data-port="in"
      :data-node-id="node.id"
      @pointerdown.stop="emit('port', node.id, 'in', $event)"
      @keydown.enter.prevent.stop="emit('keyPort', node.id, 'in')"
      @keydown.space.prevent.stop="emit('keyPort', node.id, 'in')"
    >
      <span class="port-dot" aria-hidden="true" />
    </DtButton>

    <div class="node-code truncate" :title="node.code">
      {{ node.code }}
    </div>

    <template v-if="node.kind === 'meter'">
      <div class="node-parameter truncate" :title="node.parameter">
        {{ node.parameter || '圆内下栏' }}
      </div>
      <div class="node-name" :title="node.name">
        <span class="line-clamp-2">{{ node.name }}</span>
      </div>
    </template>
    <DtTag v-else size="sm" class="junction-label">汇流点</DtTag>

    <DtButton
      v-if="!readonly"
      class="port port-out"
      variant="ghost"
      size="sm"
      :aria-label="`${props.node.code} 输出端口`"
      data-port="out"
      :data-node-id="node.id"
      @pointerdown.stop="emit('port', node.id, 'out', $event)"
      @keydown.enter.prevent.stop="emit('keyPort', node.id, 'out')"
      @keydown.space.prevent.stop="emit('keyPort', node.id, 'out')"
    >
      <span class="port-dot" aria-hidden="true" />
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.hierarchy-node {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 208px;
  height: 148px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background:
    linear-gradient(var(--surface-panel), var(--surface-panel)),
    var(--surface-base);
  color: var(--text-primary);
  cursor: move;
  user-select: none;
  text-align: center;
  box-shadow: 0 3px 12px rgba(var(--neutral-fg-rgb), 0.08);
  transition:
    border-color var(--motion-fast) ease,
    box-shadow var(--motion-fast) ease;

  &:hover {
    border-color: var(--border-hover);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
}

.selected {
  border-color: var(--accent-primary);
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
  box-shadow: 0 0 14px -4px rgba(var(--accent-primary-rgb), 0.55);
}

.junction {
  height: 56px;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
}

.node-code {
  padding: 10px 10px 6px;
  border-radius: calc(var(--radius-md) - 1px) calc(var(--radius-md) - 1px) 0 0;
  background: var(--surface-raised);
  color: var(--text-title);
  font-size: var(--font-size-body);
  font-weight: 600;
  line-height: 1.3;
}

.junction .node-code {
  padding: 0;
  border-radius: 0;
  background: transparent;
}

.node-parameter {
  min-height: 30px;
  padding: 6px 10px 8px;
  background: var(--surface-raised);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.35;
}

.node-name {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  border-top: 1px solid var(--border-subtle);
  padding: 8px 10px;
  font-size: var(--font-size-compact);
  color: var(--text-primary);
  white-space: pre-line;
  overflow-wrap: anywhere;
  line-height: 1.4;
}

.junction-label {
  flex: none;
}

.port {
  position: absolute;
  left: 89px;
  min-width: 30px;
  width: 30px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border-radius: var(--radius-pill);
  cursor: crosshair;

  &:hover .port-dot,
  &:focus-visible .port-dot {
    background: var(--accent-primary);
    transform: scale(1.25);
    box-shadow: 0 0 8px rgba(var(--accent-primary-rgb), 0.7);
  }
}

.port-dot {
  display: block;
  width: 10px;
  height: 10px;
  border: 2px solid var(--accent-primary);
  border-radius: var(--radius-pill);
  background: var(--surface-base);
  transition:
    background-color var(--motion-fast) ease,
    transform var(--motion-fast) ease,
    box-shadow var(--motion-fast) ease;
}

.port-in {
  top: -13px;
}

.port-out {
  bottom: -13px;
}
</style>
