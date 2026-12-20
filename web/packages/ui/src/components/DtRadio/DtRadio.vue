<script setup lang="ts">
/**
 * @fileoverview 单个受控单选框项组件，负责呈现与触发选择事件。
 */
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'

const props = withDefaults(
  defineProps<{
    value: string
    checked: boolean
    label?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    /** roving tabindex：组内只有一项是 0，其余 -1。 */
    tabindex?: number | undefined
  }>(),
  { size: DT_CONTROL_DEFAULT_SIZE, disabled: false, tabindex: 0 },
)

const emit = defineEmits<{ select: [value: string] }>()

/** 在未禁用状态下触发当前选项选中事件。 */
function pick(): void {
  if (props.disabled) return
  emit('select', props.value)
}
</script>

<template>
  <div
    class="dt-radio"
    :class="[
      `dt-radio--${size}`,
      { 'dt-radio--checked': checked, 'dt-radio--disabled': disabled },
    ]"
    role="radio"
    :aria-checked="checked"
    :aria-disabled="disabled || undefined"
    :tabindex="disabled ? -1 : tabindex"
    @click="pick"
    @keydown.space.prevent="pick"
    @keydown.enter.prevent="pick"
  >
    <span class="dt-radio__dot" aria-hidden="true" />
    <span v-if="label" class="dt-radio__label">{{ label }}</span>
  </div>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-radio {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
  line-height: 1;
  cursor: pointer;
  user-select: none;
  outline: none;

  &--disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  &__dot {
    position: relative;
    flex-shrink: 0;
    border: 1px solid var(--border-strong);
    border-radius: 50%;
    background: var(--surface-sunken);
    transition:
      border-color 0.18s ease,
      box-shadow 0.18s ease;

    &::after {
      content: '';
      position: absolute;
      inset: 0;
      margin: auto;
      width: 0;
      height: 0;
      border-radius: 50%;
      background: var(--accent-primary);
      transition:
        width 0.18s ease,
        height 0.18s ease;
    }
  }

  &:hover:not(&--disabled) &__dot {
    border-color: var(--border-hover);
  }

  &--checked &__dot {
    border-color: var(--accent-primary);
    box-shadow: 0 0 8px -2px rgba(var(--accent-primary-rgb), 0.7);

    &::after {
      width: 50%;
      height: 50%;
    }
  }

  &:focus-visible &__dot {
    outline: 2px solid rgba(var(--accent-primary-rgb), 0.6);
    outline-offset: 2px;
  }

  &__label {
    line-height: 1.2;
  }
}

@each $size in ctl.$sizes {
  .dt-radio--#{$size} {
    @include ctl.control-font($size);

    .dt-radio__dot {
      width: var(--ctl-box-#{$size});
      height: var(--ctl-box-#{$size});
    }
  }
}

@include ctl.reduced-motion {
  .dt-radio__dot,
  .dt-radio__dot::after {
    transition: none;
  }
}
</style>
