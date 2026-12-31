<script setup lang="ts">
/** @fileoverview 数值滑块组件。 */
import { computed, nextTick } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtNumberRange, DtSize } from '@dt/contracts'
import { useHostAttrs } from '../../composables/useHostAttrs'
import DtField from '../DtField/DtField.vue'

defineOptions({ inheritAttrs: false })

const { hostClass, hostStyle, nativeAttrs } = useHostAttrs()

const DEFAULT_BOUNDS = { min: 0, max: 100, step: 1 } as const // 默认数值范围与步长。

const props = withDefaults(
  defineProps<{
    modelValue: number
    /** 上下限与步长配置。 */
    range?: DtNumberRange | undefined
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    unit?: string | undefined
    size?: DtSize
    disabled?: boolean
    required?: boolean
    /** 右侧数值读出。 */
    showValue?: boolean
  }>(),
  {
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    showValue: true,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const bounds = computed(() => ({
  min: props.range?.min ?? DEFAULT_BOUNDS.min,
  max: props.range?.max ?? DEFAULT_BOUNDS.max,
  step: props.range?.step ?? DEFAULT_BOUNDS.step,
}))

const filledPercent = computed(() => {
  const { min, max } = bounds.value
  const value = props.modelValue
  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    !Number.isFinite(value)
  ) {
    return 0
  }
  const span = max - min
  if (span <= 0) return 0
  return ((Math.min(max, Math.max(min, value)) - min) / span) * 100
})

const trackStyle = computed(() => {
  const stop = `${filledPercent.value}%`
  return {
    background:
      `linear-gradient(to right, var(--accent-primary) 0%, ` +
      `var(--accent-secondary) ${stop}, var(--surface-sunken) ${stop})`,
  }
})

const readout = computed(() => `${props.modelValue}${props.unit ?? ''}`)

/**
 * 处理滑块输入事件并同步受控值。
 * @param event 输入事件
 */
function onInput(event: Event): void {
  if (props.disabled === true) return
  const el = event.target as HTMLInputElement
  emit('update:modelValue', Number(el.value))
  void nextTick(() => {
    const authoritative = String(props.modelValue)
    if (el.value !== authoritative) el.value = authoritative
  })
}
</script>

<template>
  <DtField
    :class="hostClass"
    :style="hostStyle"
    :label="label"
    :hint="hint"
    :error="error"
    :required="required"
    :size="size"
  >
    <template #default="{ id, describedby, invalid }">
      <div
        class="dt-slider"
        :class="[`dt-slider--${size}`, { 'dt-slider--disabled': disabled }]"
      >
        <input
          :id="id"
          v-bind="nativeAttrs"
          class="dt-slider__el"
          type="range"
          :min="bounds.min"
          :max="bounds.max"
          :step="bounds.step"
          :value="modelValue"
          :disabled="disabled"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedby"
          :style="trackStyle"
          @input="onInput"
        />
        <output v-if="showValue" class="dt-slider__readout">
          {{ readout }}
        </output>
      </div>
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

$rails: (
  sm: 4px,
  md: 6px,
  lg: 8px,
);
$thumb: 16px;

.dt-slider {
  display: flex;
  align-items: center;
  gap: 12px;

  &--disabled {
    opacity: 0.5;

    .dt-slider__el {
      cursor: not-allowed;
    }
  }

  &__el {
    flex: 1;
    min-width: 0;
    border-radius: var(--radius-pill);
    appearance: none;
    outline: none;
    cursor: pointer;

    &:focus-visible {
      box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.25);
    }

    &::-webkit-slider-thumb {
      appearance: none;
      width: $thumb;
      height: $thumb;
      border: 2px solid var(--surface-base);
      border-radius: 50%;
      background: var(--accent-primary);
      box-shadow: 0 0 8px rgba(var(--accent-primary-rgb), 0.8);
      cursor: inherit;
    }

    &::-moz-range-thumb {
      width: $thumb;
      height: $thumb;
      border: 2px solid var(--surface-base);
      border-radius: 50%;
      background: var(--accent-primary);
      box-shadow: 0 0 8px rgba(var(--accent-primary-rgb), 0.8);
      cursor: inherit;
    }
  }

  &__readout {
    min-width: 4ch;
    text-align: right;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-title);
  }
}

@each $size, $rail in $rails {
  .dt-slider--#{$size} .dt-slider__readout {
    font-size: var(--ctl-hint-fs-#{$size});
  }

  .dt-slider--#{$size} .dt-slider__el {
    height: $rail;
  }
}

@include ctl.reduced-motion {
  .dt-slider__el {
    transition: none;
  }
}
</style>
