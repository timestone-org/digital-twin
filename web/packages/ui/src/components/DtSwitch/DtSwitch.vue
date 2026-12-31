<script setup lang="ts">
/** @fileoverview 布尔开关组件。 */
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    label?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    /** 无可见标签时供读屏使用的名称。 */
    ariaLabel?: string | undefined
  }>(),
  { size: DT_CONTROL_DEFAULT_SIZE, disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

/** 切换开关状态。 */
function toggle(): void {
  if (props.disabled) return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="dt-switch"
    :class="[`dt-switch--${size}`, { 'dt-switch--on': modelValue }]"
    :aria-checked="modelValue"
    :aria-label="ariaLabel"
    :disabled="disabled"
    @click="toggle"
  >
    <span class="dt-switch__track" aria-hidden="true">
      <span class="dt-switch__thumb" />
    </span>
    <span v-if="label" class="dt-switch__label">{{ label }}</span>
  </button>
</template>

<style scoped lang="scss">
@use 'sass:map';
@use '../../styles/control' as ctl;

$tracks: (
  sm: (
    width: 28px,
    height: 16px,
    thumb: 12px,
  ),
  md: (
    width: 36px,
    height: 20px,
    thumb: 16px,
  ),
  lg: (
    width: 44px,
    height: 24px,
    thumb: 20px,
  ),
);
$inset: 2px;

.dt-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: none;
  background: transparent;
  font-family: inherit;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;

  &:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  &:focus-visible {
    outline: none;
  }

  &:focus-visible &__track {
    border-color: var(--border-focus);
    box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.35);
  }

  &__track {
    position: relative;
    flex-shrink: 0;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-pill);
    background: var(--surface-sunken);
    transition:
      background-color 0.3s ease,
      border-color 0.3s ease,
      box-shadow 0.3s ease;
  }

  &__thumb {
    position: absolute;
    top: 50%;
    left: $inset;
    border-radius: 50%;
    background: var(--text-secondary);
    transform: translateY(-50%);
    transition:
      left 0.3s ease,
      background-color 0.3s ease,
      box-shadow 0.3s ease;
  }

  &--on &__track {
    border-color: rgba(var(--accent-primary-rgb), 0.6);
    background: rgba(var(--accent-primary-rgb), 0.25);
    box-shadow: 0 0 10px -3px var(--accent-primary);
  }

  &--on &__thumb {
    background: var(--accent-primary);
    box-shadow: 0 0 6px var(--accent-primary);
  }

  &__label {
    color: var(--text-secondary);
  }
}

@each $size, $track in $tracks {
  $width: map.get($track, width);
  $height: map.get($track, height);
  $thumb: map.get($track, thumb);

  .dt-switch--#{$size} {
    @include ctl.control-font($size);

    .dt-switch__track {
      width: $width;
      height: $height;
    }

    .dt-switch__thumb {
      width: $thumb;
      height: $thumb;
    }
  }

  .dt-switch--#{$size}.dt-switch--on .dt-switch__thumb {
    left: $width - $thumb - $inset - 2px;
  }
}

@include ctl.reduced-motion {
  .dt-switch__track,
  .dt-switch__thumb {
    transition: none;
  }
}
</style>
