<script setup lang="ts">
/** @fileoverview 通用按钮组件，支持多种变体、语义色、尺寸、加载态与开关态。 */
import { computed, useSlots } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE, DT_CONTROL_ICON_PX } from '@dt/contracts'
import type { DtButtonVariant, DtIntent, DtSize } from '@dt/contracts'
import DtIcon from '../DtIcon/DtIcon.vue'
import { INTENT_COLORS } from '../../shared/intentColors'

const props = withDefaults(
  defineProps<{
    variant?: DtButtonVariant
    intent?: DtIntent
    /** 行内微型档位或常规控件尺寸档。 */
    size?: DtSize | 'xs' | undefined
    type?: 'button' | 'submit' | 'reset'
    disabled?: boolean | undefined
    loading?: boolean
    block?: boolean
    icon?: string
    iconRight?: string
    /** 开关按钮的按下状态；传入时覆盖外观变体与语义色。 */
    pressed?: boolean | undefined
  }>(),
  {
    variant: 'solid',
    intent: 'primary',
    size: DT_CONTROL_DEFAULT_SIZE,
    type: 'button',
    disabled: false,
    loading: false,
    block: false,
    pressed: undefined,
  },
)

const emit = defineEmits<{ click: [event: MouseEvent] }>()

const slots = useSlots()
const isDisabled = computed(() => props.disabled || props.loading)

const XS_ICON_PX = 12 // xs 档内嵌图标边长

const iconSize = computed(() =>
  props.size === 'xs' ? XS_ICON_PX : DT_CONTROL_ICON_PX[props.size],
)

/** 根据开关态解析实际生效的按钮变体。 */
const effectiveVariant = computed<DtButtonVariant>(() => {
  if (props.pressed === undefined) return props.variant
  return props.pressed ? 'soft' : 'ghost'
})
const effectiveIntent = computed<DtIntent>(() => {
  if (props.pressed === undefined) return props.intent
  return props.pressed ? 'primary' : 'neutral'
})
/** 判断按钮是否为仅含图标的形态。 */
const isIconOnly = computed(
  () => !slots.default && Boolean(props.icon || slots.leading),
)

/** 取按钮填充、文字与描边使用的颜色。 */
const accentVars = computed<Record<string, string>>(() => {
  const { fill, tintRgb, foreground, onFill } =
    INTENT_COLORS[effectiveIntent.value]
  const neutral = effectiveIntent.value === 'neutral'
  return {
    '--_a': fill,
    '--_a-rgb': tintRgb,
    '--_on': onFill,
    '--_foreground': neutral ? 'var(--text-secondary)' : foreground,
    '--_tint-rgb': neutral ? 'var(--accent-primary-rgb)' : tintRgb,
    '--_lit': foreground,
  }
})

/**
 * 响应按钮点击并向父级派发点击事件。
 * @param event 原生鼠标点击事件
 */
function onClick(event: MouseEvent): void {
  if (isDisabled.value) return
  emit('click', event)
}
</script>

<template>
  <button
    :type="type"
    class="dt-btn"
    :class="[
      `dt-btn--${effectiveVariant}`,
      `dt-btn--${size}`,
      {
        'dt-btn--block': block,
        'dt-btn--icon-only': isIconOnly,
      },
    ]"
    :style="accentVars"
    :disabled="isDisabled"
    :aria-busy="loading || undefined"
    :aria-pressed="pressed"
    @click="onClick"
  >
    <span v-if="loading" class="dt-btn__spinner" aria-hidden="true" />
    <DtIcon
      v-else-if="icon && !$slots.leading"
      :name="icon"
      :size="iconSize"
      class="dt-btn__affix"
    />
    <span v-if="$slots.leading && !loading" class="dt-btn__affix">
      <slot name="leading" />
    </span>
    <span v-if="$slots.default" class="dt-btn__label"><slot /></span>
    <span v-if="$slots.trailing && !loading" class="dt-btn__affix">
      <slot name="trailing" />
    </span>
    <DtIcon
      v-if="iconRight && !loading"
      :name="iconRight"
      :size="iconSize"
      class="dt-btn__affix"
    />
  </button>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-family: inherit;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  cursor: pointer;
  user-select: none;
  transition:
    background-color var(--motion-fast) ease,
    border-color var(--motion-fast) ease,
    color var(--motion-fast) ease,
    box-shadow var(--motion-fast) ease,
    filter var(--motion-fast) ease,
    opacity var(--motion-fast) ease;

  @include ctl.focus-ring(var(--_a-rgb));

  &:active:not(:disabled) {
    opacity: 0.8;
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  &--icon-only {
    flex-shrink: 0;
  }

  &--block {
    width: 100%;
  }
}

@each $size in ctl.$sizes {
  .dt-btn--#{$size} {
    @include ctl.control-box($size, 'btn-px');
    min-height: var(--ctl-h-#{$size});
    @include ctl.control-font($size);
  }

  .dt-btn--icon-only.dt-btn--#{$size} {
    width: var(--ctl-h-#{$size});
    padding: 0;
  }
}

.dt-btn--xs {
  height: 20px;
  min-height: 20px;
  gap: 4px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  font-size: 12px;
}

.dt-btn--icon-only.dt-btn--xs {
  width: 20px;
  padding: 0;
}

.dt-btn--solid {
  background: var(--_a);
  color: var(--_on);
  box-shadow:
    inset 0 1px 0 var(--fx-sheen),
    0 2px 8px -4px rgba(var(--_a-rgb), 0.5);

  &:hover:not(:disabled) {
    filter: brightness(1.06);
    box-shadow:
      inset 0 1px 0 var(--fx-sheen),
      0 3px 12px -4px rgba(var(--_a-rgb), 0.65);
  }

  &:disabled:not([aria-busy='true']) {
    opacity: 1;
    background: rgba(var(--neutral-fg-rgb), 0.12);
    color: var(--text-disabled);
    box-shadow: none;
  }
}

.dt-btn--soft {
  background: rgba(var(--_a-rgb), 0.15);
  color: var(--_foreground);
  border-color: rgba(var(--_a-rgb), 0.25);

  &:hover:not(:disabled) {
    background: rgba(var(--_a-rgb), 0.24);
  }
}

.dt-btn--ghost {
  background: transparent;
  color: var(--_foreground);

  &:hover:not(:disabled) {
    background: rgba(var(--_a-rgb), 0.12);
  }
}

.dt-btn--outline {
  background: var(--surface-sunken);
  color: var(--_foreground);
  border-color: rgba(var(--_tint-rgb), 0.32);
  box-shadow: inset 0 1px 0 var(--fx-sheen);

  &:hover:not(:disabled) {
    background: rgba(var(--_tint-rgb), 0.12);
    color: var(--_lit);
    border-color: rgba(var(--_tint-rgb), 0.8);
    box-shadow:
      inset 0 1px 0 var(--fx-sheen),
      0 0 14px -4px rgba(var(--_tint-rgb), 0.6);
  }
}

.dt-btn__spinner,
.dt-btn__affix {
  flex-shrink: 0;
}

.dt-btn__spinner {
  width: 1em;
  height: 1em;
  border-radius: 50%;
  border: 2px solid currentColor;
  border-top-color: transparent;
  animation: dt-btn-spin 0.6s linear infinite;
}

.dt-btn__affix {
  display: inline-flex;
  align-items: center;
}

.dt-btn__label {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

@include ctl.reduced-motion {
  .dt-btn {
    transition: none;
  }

  .dt-btn__spinner {
    animation-duration: 1.4s;
  }
}
</style>
