<script setup lang="ts">
/** @fileoverview 精确到分钟的日期时间输入组件，支持手动输入与日历浮层选择。 */
import { computed } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE, DT_CONTROL_ICON_PX } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import { useHostAttrs } from '../../composables/useHostAttrs'
import DtField from '../DtField/DtField.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import DtPopover from '../DtPopover/DtPopover.vue'
import DateTimePanel from './DateTimePanel.vue'
import { fromLocalMinuteInput, toLocalMinuteInput } from '../../shared/datetime'

defineOptions({ inheritAttrs: false })

const { hostClass, hostStyle, nativeAttrs } = useHostAttrs()

const props = withDefaults(
  defineProps<{
    /** UTC RFC3339 时刻；空串表示没选。 */
    modelValue?: string
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    /** 最小可选时刻（UTC RFC3339）。 */
    min?: string | undefined
    /** 最大可选时刻（UTC RFC3339）。 */
    max?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
  }>(),
  {
    modelValue: '',
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const localValue = computed(() => toLocalMinuteInput(props.modelValue))
const localMin = computed(() => toLocalMinuteInput(props.min ?? ''))
const localMax = computed(() => toLocalMinuteInput(props.max ?? ''))
const iconPx = computed(() => DT_CONTROL_ICON_PX[props.size])

/**
 * 处理输入变化并向外派发规范化时刻值。
 * @param event 原生输入事件
 */
function onInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  emit('update:modelValue', fromLocalMinuteInput(raw))
}

/**
 * 接收面板选中的本地时刻并向外派发。
 * @param local 选中的本地日期时间字符串
 */
function onPick(local: string): void {
  emit('update:modelValue', fromLocalMinuteInput(local))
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
      <DtPopover :disabled="disabled" side="bottom" align="start">
        <template #default="{ toggle, isOpen, panelId }">
          <div
            class="dt-datetime"
            :class="[
              `dt-datetime--${size}`,
              {
                'dt-datetime--disabled': disabled,
                'dt-datetime--invalid': invalid,
              },
            ]"
          >
            <input
              :id="id"
              v-bind="nativeAttrs"
              class="dt-datetime__el"
              type="datetime-local"
              step="60"
              :value="localValue"
              :min="localMin || undefined"
              :max="localMax || undefined"
              :disabled="disabled"
              :required="required"
              :aria-invalid="invalid || undefined"
              :aria-describedby="describedby"
              @input="onInput"
            />
            <button
              type="button"
              class="dt-datetime__picker"
              aria-label="选择日期时间"
              tabindex="-1"
              :disabled="disabled"
              :aria-expanded="isOpen"
              :aria-controls="panelId"
              @click="toggle"
            >
              <DtIcon name="calendar" :size="iconPx" />
            </button>
          </div>
        </template>

        <template #content="{ close }">
          <DateTimePanel
            :value="localValue"
            :min="localMin"
            :max="localMax"
            :size="size"
            @pick="(onPick($event), close())"
            @change="onPick"
          />
        </template>
      </DtPopover>
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-popover {
  display: flex;
  width: 100%;
}

.dt-datetime {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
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

    &::-webkit-calendar-picker-indicator {
      display: none;
    }
  }

  &__picker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;

    &:hover:not(:disabled) {
      color: var(--text-primary);
    }

    &:disabled {
      cursor: not-allowed;
    }
  }
}

@each $size in ctl.$sizes {
  .dt-datetime--#{$size} {
    @include ctl.control-box($size);
  }

  .dt-datetime--#{$size} .dt-datetime__el {
    @include ctl.control-font($size);
  }

  .dt-datetime--#{$size} .dt-datetime__picker {
    width: var(--ctl-box-#{$size});
    height: var(--ctl-box-#{$size});
  }
}

@include ctl.reduced-motion {
  .dt-datetime {
    transition: none;
  }
}
</style>
