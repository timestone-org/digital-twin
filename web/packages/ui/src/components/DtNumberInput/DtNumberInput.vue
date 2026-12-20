<script setup lang="ts">
/**
 * @fileoverview 数字步进输入组件，提供文本解析、范围限制与步进控制。
 */
import { computed, nextTick, ref, useAttrs, watch } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE, DT_CONTROL_ICON_PX } from '@dt/contracts'
import type { DtNumberRange, DtSize } from '@dt/contracts'
import { useHostAttrs } from '../../composables/useHostAttrs'
import DtField from '../DtField/DtField.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import { formatValue, normalize, parseInput, stepFrom } from './number'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue?: number | undefined
    /** 上下限、步长与小数位。 */
    range?: DtNumberRange | undefined
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    unit?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
    /** 是否显示增减步进按钮。 */
    steppers?: boolean | undefined
  }>(),
  {
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    steppers: true,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: number | undefined] }>()

const range = computed<DtNumberRange>(() => props.range ?? {})
const display = ref('')

watch(
  () => props.modelValue,
  (value) => {
    if (parseInput(display.value) !== value) {
      display.value = formatValue(value, range.value)
    }
  },
  { immediate: true },
)

const stepBase = computed(() => {
  const typed = parseInput(display.value) ?? props.modelValue
  return typed ?? range.value.min ?? 0
})

const attrs = useAttrs()

const { hostClass, hostStyle, nativeAttrs } = useHostAttrs()

const isLocked = computed(
  () => props.disabled === true || (attrs.readonly ?? false) !== false,
)

const canDecrease = computed(() => {
  const { min } = range.value
  return !isLocked.value && (min === undefined || stepBase.value > min)
})

const canIncrease = computed(() => {
  const { max } = range.value
  return !isLocked.value && (max === undefined || stepBase.value < max)
})

const iconPx = computed(() => DT_CONTROL_ICON_PX[props.size])

/** 在下一轮更新后按外部实际绑定的值同步显示文本。 */
function settle(): void {
  void nextTick(() => {
    display.value = formatValue(props.modelValue, range.value)
  })
}

/**
 * 归一化并提交新数值。
 * @param raw 原始数值
 */
function commit(raw: number): void {
  const next = normalize(raw, range.value)
  display.value = formatValue(next, range.value)
  emit('update:modelValue', next)
  settle()
}

/**
 * 按指定方向步进一格。
 * @param direction 步进方向（1 增加，-1 减少）
 */
function step(direction: 1 | -1): void {
  if (isLocked.value) return
  commit(stepFrom(stepBase.value, direction, range.value))
}

/**
 * 同步输入框当前文本。
 * @param event 输入事件对象
 */
function onInput(event: Event): void {
  display.value = (event.target as HTMLInputElement).value
}

/** 提交当前输入文本并完成值归一化或回滚。 */
function onChange(): void {
  const parsed = parseInput(display.value)
  if (parsed !== undefined) {
    commit(parsed)
    return
  }
  if (display.value.trim() === '') {
    emit('update:modelValue', undefined)
    settle()
    return
  }
  display.value = formatValue(props.modelValue, range.value)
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
    <template v-if="$slots['label-extra']" #label-extra
      ><slot name="label-extra"
    /></template>
    <template #default="{ id, describedby, invalid }">
      <div
        class="dt-number"
        :class="[
          `dt-number--${size}`,
          { 'dt-number--disabled': disabled, 'dt-number--invalid': invalid },
        ]"
      >
        <button
          v-if="steppers"
          type="button"
          class="dt-number__step"
          aria-label="减少"
          tabindex="-1"
          :disabled="!canDecrease"
          @click="step(-1)"
        >
          <DtIcon name="minus" :size="iconPx" />
        </button>
        <input
          :id="id"
          v-bind="nativeAttrs"
          class="dt-number__el"
          type="text"
          inputmode="decimal"
          role="spinbutton"
          :value="display"
          :disabled="disabled"
          :required="required"
          :aria-valuenow="modelValue"
          :aria-valuemin="range?.min"
          :aria-valuemax="range?.max"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedby"
          @input="onInput"
          @change="onChange"
          @keydown.up.prevent="step(1)"
          @keydown.down.prevent="step(-1)"
        />
        <span v-if="unit" class="dt-number__unit">{{ unit }}</span>
        <button
          v-if="steppers"
          type="button"
          class="dt-number__step"
          aria-label="增加"
          tabindex="-1"
          :disabled="!canIncrease"
          @click="step(1)"
        >
          <DtIcon name="plus" :size="iconPx" />
        </button>
      </div>
    </template>
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-number {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px;
  background: var(--surface-sunken);
  border: 1px solid var(--border-default);
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease;

  &:focus-within {
    border-color: var(--border-focus);
    box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.18);
  }

  &--invalid {
    border-color: var(--state-danger);

    &:focus-within {
      box-shadow: 0 0 0 3px rgba(var(--state-danger-rgb), 0.2);
    }
  }

  &--disabled {
    opacity: 0.5;
  }

  &__el {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
    font: inherit;
    text-align: center;

    &::placeholder {
      color: var(--text-disabled);
    }
  }

  &__unit {
    flex-shrink: 0;
    color: var(--text-secondary);
  }

  &__step {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition:
      background-color 0.18s ease,
      color 0.18s ease;

    &:hover:not(:disabled) {
      background: rgba(var(--neutral-fg-rgb), 0.12);
      color: var(--text-primary);
    }

    &:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
  }
}

@each $size in ctl.$sizes {
  .dt-number--#{$size} .dt-number__unit {
    font-size: var(--ctl-hint-fs-#{$size});
  }

  .dt-number--#{$size} {
    height: var(--ctl-h-#{$size});
    border-radius: var(--ctl-r-#{$size});
  }

  .dt-number--#{$size} .dt-number__el {
    @include ctl.control-font($size);
  }
}

@include ctl.reduced-motion {
  .dt-number,
  .dt-number__step {
    transition: none;
  }
}
@container dt-number-cell (max-width: 9rem) {
  .dt-number:has(> .dt-number__step) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 1.25rem;
    grid-template-rows: repeat(2, minmax(0, 1fr));
    gap: 0;
    padding-inline: 6px 0;
    overflow: hidden;

    .dt-number__el,
    .dt-number__unit {
      grid-row: 1 / -1;
    }

    .dt-number__el {
      grid-column: 1;
      width: 100%;
      padding-right: 4px;
      text-align: left;
    }

    .dt-number__unit {
      grid-column: 2;
      padding-right: 4px;
    }

    .dt-number__step {
      grid-column: 3;
      width: 100%;
      height: 100%;
      border-left: 1px solid var(--border-subtle);
      border-radius: 0;

      :deep(.dt-icon) {
        width: 10px;
        height: 10px;
      }
    }

    .dt-number__step:first-child {
      grid-row: 2;
    }

    .dt-number__step:last-child {
      grid-row: 1;
      border-bottom: 1px solid var(--border-subtle);
    }
  }
}
</style>
