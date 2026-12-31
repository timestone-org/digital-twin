<script setup lang="ts">
/** @fileoverview 绘制画布上的连线、观察连线、待连接预览线及删除入口，并派发连线交互事件。 */
import { computed } from 'vue'

import type { DrawnEdge } from '../scripts/edgeCurve'
import { arrowOf, curveOf, midOf } from '../scripts/edgeCurve'

const props = defineProps<{
  observations?: readonly DrawnEdge[] | undefined
  edges: readonly DrawnEdge[]
  pending: DrawnEdge | null
  selectedIds: readonly string[]
  isReadonly: boolean
}>()

const emit = defineEmits<{
  pick: [id: string, event: PointerEvent]
  menu: [id: string, at: { x: number; y: number }]
  remove: [id: string]
}>()

const selected = computed(() => new Set(props.selectedIds))

/**
 * 阻止默认菜单并向外派发连线右键菜单事件。
 * @param id 连线标识
 * @param event 鼠标事件
 */
function onMenu(id: string, event: MouseEvent): void {
  event.preventDefault()
  emit('menu', id, { x: event.clientX, y: event.clientY })
}
</script>

<template>
  <svg class="dt-ml-edges" width="1" height="1" aria-hidden="true">
    <path
      v-for="item in props.observations"
      :key="item.id"
      class="dt-ml-edges__line dt-ml-edges__line--pending"
      :d="curveOf(item.from, item.to)"
      :data-observer-edge="item.id"
    />
    <g v-for="edge in props.edges" :key="edge.id">
      <path
        class="dt-ml-edges__hit"
        :d="curveOf(edge.from, edge.to)"
        @pointerdown="emit('pick', edge.id, $event)"
        @contextmenu="onMenu(edge.id, $event)"
      />
      <path
        class="dt-ml-edges__line"
        :class="{ 'dt-ml-edges__line--on': selected.has(edge.id) }"
        :d="curveOf(edge.from, edge.to)"
      />
      <path
        class="dt-ml-edges__arrow"
        :class="{ 'dt-ml-edges__arrow--on': selected.has(edge.id) }"
        :d="arrowOf(edge.to)"
      />
      <g
        v-if="selected.has(edge.id) && !props.isReadonly"
        class="dt-ml-edges__cut"
        role="button"
        aria-label="删除连线"
        @pointerdown.stop="emit('remove', edge.id)"
      >
        <circle
          :cx="midOf(edge.from, edge.to).left"
          :cy="midOf(edge.from, edge.to).top"
          r="9"
        />
        <path
          :d="`M ${midOf(edge.from, edge.to).left - 4} ${midOf(edge.from, edge.to).top} h 8`"
        />
      </g>
    </g>
    <path
      v-if="props.pending"
      class="dt-ml-edges__line dt-ml-edges__line--pending"
      :d="curveOf(props.pending.from, props.pending.to)"
    />
  </svg>
</template>

<style scoped lang="scss">
.dt-ml-edges {
  position: absolute;
  top: 0;
  left: 0;
  overflow: visible;
  pointer-events: none;

  &__line {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 2;
    pointer-events: none;

    &--on {
      stroke: var(--accent-primary);
      stroke-width: 3;
    }

    &--pending {
      stroke: var(--accent-primary);
      stroke-dasharray: 6 4;
    }
  }

  &__hit {
    fill: none;
    stroke: transparent;
    stroke-width: 14;
    pointer-events: stroke;
    cursor: pointer;
  }

  &__arrow {
    fill: var(--border-strong);
    pointer-events: none;

    &--on {
      fill: var(--accent-primary);
    }
  }

  &__cut {
    pointer-events: all;
    cursor: pointer;

    circle {
      fill: var(--surface-panel);
      stroke: var(--state-danger);
      stroke-width: 1.5;
    }

    path {
      stroke: var(--state-danger);
      stroke-width: 2;
    }
  }
}
</style>
