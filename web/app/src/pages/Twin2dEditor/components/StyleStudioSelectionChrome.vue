<script setup lang="ts">
/**
 * @fileoverview 选中图元的顶层分离操控栏，提供被遮挡时直拖手柄、排流调序与转自由定位、
 * 单手叠层切换胶囊及锁定透传按钮。
 */
import type { Twin2dPrim } from '@dt/twin2d'
import { DtButton, DtIcon } from '@dt/ui'
import { computed } from 'vue'

import type { Twin2dOrderMove } from '../scripts/nodeOps'
import { TWIN_2D_PRIM_KIND_LABELS } from '../scripts/primTreeRows'
import {
  isPrimBodyDraggable,
  type StudioOverlapContext,
} from '../scripts/styleStudioPicking'

const props = defineProps<{
  prim: Twin2dPrim
  isLocked: boolean
  overlap: StudioOverlapContext | null
}>()

const emit = defineEmits<{
  dragDown: [event: PointerEvent]
  cycleOverlap: [primId: string]
  toggleLock: [primId: string]
  orderPrim: [primId: string, move: Twin2dOrderMove]
  convertAbs: []
}>()

const isFlow = computed(() => props.prim.at.kind === 'flow')
const isFill = computed(() => props.prim.at.kind === 'fill')
const canDragBody = computed(
  () => !props.isLocked && isPrimBodyDraggable(props.prim),
)
const labelText = computed(
  () => `${props.prim.id} · ${TWIN_2D_PRIM_KIND_LABELS[props.prim.kind]}`,
)

const gripTitle = computed(() => {
  if (props.isLocked) return '图元已锁定，点击右侧锁图标解锁'
  if (isFlow.value) return '排流图元由父容器排布，可调序或转为自由定位'
  if (isFill.value) return '铺满图元请拖动四条内缩边调节边距'
  return '按住此处直接拖动图元（即使被上层遮挡）'
})

/**
 * 响应直拖手柄按下事件，仅在图元可自由拖动时启动移动。
 * @param event 指针按下事件
 */
function onGripDown(event: PointerEvent): void {
  if (canDragBody.value) emit('dragDown', event)
}
</script>

<template>
  <div class="t2sc-chrome-stack" @pointerdown.stop>
    <div
      v-if="isFlow && !isLocked"
      class="t2sc-flow-bar"
      data-test="studio-flow-bar"
    >
      <span class="t2sc-flow-label">排流</span>
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="chevron-up"
        aria-label="同级前移"
        title="同级前移"
        data-test="studio-flow-prev"
        @click="emit('orderPrim', prim.id, 'backward')"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="chevron-down"
        aria-label="同级后移"
        title="同级后移"
        data-test="studio-flow-next"
        @click="emit('orderPrim', prim.id, 'forward')"
      />
      <DtButton
        size="xs"
        variant="soft"
        intent="primary"
        data-test="studio-convert-abs"
        @click="emit('convertAbs')"
      >
        转为自由定位
      </DtButton>
    </div>

    <div
      class="t2sc-chrome"
      :class="{ 't2sc-chrome--locked': isLocked }"
      data-test="studio-selection-chrome"
    >
      <span
        class="t2sc-chrome__grip"
        :class="{ 't2sc-chrome__grip--movable': canDragBody }"
        :title="gripTitle"
        data-test="studio-selection-drag-grip"
        @pointerdown.stop="onGripDown"
      >
        <DtIcon v-if="canDragBody" name="move" :size="11" class="shrink-0" />
        <span class="t2sc-chrome__label">{{ labelText }}</span>
      </span>

      <button
        v-if="overlap !== null"
        type="button"
        class="t2sc-chrome__btn t2sc-chrome__btn--stack"
        :aria-label="`切换到此处重叠的下一层（当前第 ${overlap.index + 1}/${overlap.total} 层）`"
        title="单手切换此处重叠的下一层图元"
        data-test="studio-cycle-overlap"
        @pointerdown.stop
        @click.stop="emit('cycleOverlap', overlap.nextPrimId)"
      >
        <DtIcon name="layers" :size="11" />
        <span>{{ overlap.index + 1 }}/{{ overlap.total }}</span>
      </button>

      <button
        type="button"
        class="t2sc-chrome__btn"
        :class="{ 't2sc-chrome__btn--locked': isLocked }"
        :aria-label="isLocked ? '解锁图元' : '锁定图元（点击透传下层）'"
        :title="
          isLocked
            ? '解锁图元，恢复画布点选与拖动'
            : '锁定图元：画布点击透传下层，防误选误拖（L）'
        "
        data-test="studio-toggle-lock"
        @pointerdown.stop
        @click.stop="emit('toggleLock', prim.id)"
      >
        <DtIcon :name="isLocked ? 'lock' : 'lock-open'" :size="11" />
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2sc-chrome-stack {
  position: absolute;
  bottom: calc(100% + 6px * var(--t2ss-inv, 1));
  left: 0;
  z-index: 42;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  pointer-events: none;
  transform: scale(var(--t2ss-inv, 1));
  transform-origin: bottom left;
}

.t2sc-flow-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  white-space: nowrap;
  pointer-events: auto;
  box-shadow: var(--fx-shadow-menu);
}

.t2sc-flow-label {
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
}

.t2sc-chrome {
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

  &--locked {
    border-color: var(--state-warning);
  }
}

.t2sc-chrome__grip {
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

.t2sc-chrome__label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.t2sc-chrome__btn {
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
</style>
