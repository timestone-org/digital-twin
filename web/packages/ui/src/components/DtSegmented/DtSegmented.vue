<script setup lang="ts">
/** @fileoverview 分段切换器组件，用于视图切换与页内分区。 */
import type {
  DtSegmentedOption,
  DtSegmentedVariant,
  DtSize,
} from '@dt/contracts'
import DtIcon from '../DtIcon/DtIcon.vue'

withDefaults(
  defineProps<{
    modelValue: string
    options: readonly DtSegmentedOption[]
    size?: DtSize | undefined
    ariaLabel?: string | undefined
    /** 是否撑满可用宽度并等分各段。 */
    block?: boolean | undefined
    variant?: DtSegmentedVariant | undefined
  }>(),
  { size: 'sm', block: false, variant: 'control' },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
</script>

<template>
  <div
    class="dt-segmented"
    :class="[
      `dt-segmented--${size}`,
      `dt-segmented--${variant}`,
      { 'dt-segmented--block': block },
    ]"
    role="group"
    :aria-label="ariaLabel"
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="dt-segmented__item"
      :class="{ 'is-active': option.value === modelValue }"
      :aria-pressed="option.value === modelValue"
      :aria-label="option.iconOnly ? option.label : undefined"
      :title="option.iconOnly ? option.label : undefined"
      @click="emit('update:modelValue', option.value)"
    >
      <DtIcon v-if="option.icon" :name="option.icon" :size="14" />
      <span v-if="!option.iconOnly" class="dt-segmented__label">
        {{ option.label }}
      </span>
    </button>
  </div>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

$track-pad: 3px;

$tab-gap: 4px;
$tab-rule-gap: 8px;
$tab-py: 6px;
$tab-px: 12px;
$tab-fs: 13px;

.dt-segmented {
  display: inline-flex;
  align-items: center;

  &--block {
    display: flex;
    width: 100%;
  }

  &--block &__item {
    flex: 1 1 0;
    min-width: 0;
  }

  &__item {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-weight: 500;
    cursor: pointer;
    transition:
      background var(--motion-fast) ease,
      color var(--motion-fast) ease,
      box-shadow var(--motion-fast) ease;

    @include ctl.focus-ring;
  }

  &__label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &--control {
    gap: 2px;
    padding: $track-pad;
    background: var(--surface-sunken);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    box-shadow: var(--fx-shadow-inset);
  }

  &--control &__item {
    border-radius: calc(var(--radius-md) - #{$track-pad});

    &:hover:not(.is-active) {
      background: rgba(var(--accent-primary-rgb), 0.07);
      color: var(--text-primary);
    }

    &.is-active {
      color: var(--accent-on-surface);
      background: linear-gradient(
        180deg,
        rgba(var(--accent-primary-rgb), 0.22),
        rgba(var(--accent-primary-rgb), 0.07)
      );
      box-shadow: 0 0 10px -4px rgba(var(--accent-primary-rgb), 0.65);
    }

    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 50%;
      width: clamp(12px, 56%, 28px);
      height: 2px;
      border-radius: var(--radius-pill);
      background: var(--accent-primary);
      box-shadow: 0 0 6px var(--accent-primary);
      opacity: 0;
      transform: translateX(-50%) scaleX(0.5);
      transition:
        opacity var(--motion-fast) ease,
        transform var(--motion-enter) var(--motion-ease-enter);
    }

    &.is-active::after {
      opacity: 1;
      transform: translateX(-50%);
    }
  }

  @each $size in ctl.$sizes {
    &--control#{&}--#{$size} .dt-segmented__item {
      height: calc(var(--ctl-h-#{$size}) - #{$track-pad * 2} - 2px);
      padding: 0 var(--ctl-px-#{$size});
      font-size: var(--ctl-fs-#{$size});
    }
  }

  &--tabs {
    display: flex;
    flex-wrap: wrap;
    gap: $tab-gap;
    padding: 0 0 $tab-rule-gap;
    background: none;
    border: 0;
    border-bottom: 1px solid var(--border-subtle);
    border-radius: 0;
    box-shadow: none;
  }

  &--tabs#{&}--block {
    width: 100%;
  }

  &--tabs &__item {
    padding: $tab-py $tab-px;
    border-radius: var(--radius-md);
    font-size: $tab-fs;

    &:hover:not(.is-active) {
      background: rgba(var(--accent-primary-rgb), 0.1);
      color: var(--text-primary);
    }

    &.is-active {
      background: rgba(var(--accent-primary-rgb), 0.1);
      color: var(--accent-on-surface);
    }
  }

  @include ctl.reduced-motion {
    &__item {
      transition: none;
    }
  }
}
</style>
