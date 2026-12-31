<script setup lang="ts">
/** @fileoverview 复选框组件，支持受控布尔值与半选显示态。 */
import { onMounted, ref, useId, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    label?: string | undefined
    disabled?: boolean | undefined
    /** 是否显示为半选状态。 */
    indeterminate?: boolean | undefined
    /** 无可见标签时的可访问名称。 */
    ariaLabel?: string | undefined
  }>(),
  { disabled: false, indeterminate: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const id = useId()
const inputEl = ref<HTMLInputElement | null>(null)

/** 同步输入控件的选中与半选显示状态。 */
function sync(): void {
  const element = inputEl.value
  if (element === null) return
  element.checked = props.modelValue
  element.indeterminate = props.indeterminate
}

onMounted(sync)
watch(() => [props.modelValue, props.indeterminate], sync)

/**
 * 处理复选框变更并派发更新后的勾选值。
 * @param event 原生变更事件
 */
function onChange(event: Event): void {
  const next = (event.target as HTMLInputElement).checked
  sync()
  emit('update:modelValue', next)
}
</script>

<template>
  <label class="dt-checkbox" :class="{ 'dt-checkbox--disabled': disabled }">
    <input
      :id="id"
      ref="inputEl"
      type="checkbox"
      class="dt-checkbox__input"
      :checked="modelValue"
      :disabled="disabled"
      :aria-label="ariaLabel"
      @change="onChange"
    />
    <span class="dt-checkbox__box" aria-hidden="true" />
    <span v-if="label" class="dt-checkbox__label">{{ label }}</span>
    <slot />
  </label>
</template>

<style scoped lang="scss">
.dt-checkbox {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;

  &--disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  &__input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
  }

  &__box {
    position: relative;
    width: var(--ctl-box-sm);
    height: var(--ctl-box-sm);
    flex-shrink: 0;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    transition:
      background 0.15s ease,
      border-color 0.15s ease;
  }

  &__input:checked + &__box {
    background: var(--accent-primary);
    border-color: var(--accent-primary);

    &::after {
      content: '';
      position: absolute;
      left: 4px;
      top: 1px;
      width: 5px;
      height: 9px;
      border: solid var(--text-on-emphasis);
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
  }

  &__input:indeterminate + &__box {
    background: var(--accent-primary);
    border-color: var(--accent-primary);

    &::after {
      content: '';
      position: absolute;
      left: 3px;
      top: 6px;
      width: 8px;
      height: 2px;
      background: var(--text-on-emphasis);
    }
  }

  &__input:focus-visible + &__box {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }

  &__label {
    font-size: var(--ctl-fs-sm);
    color: var(--text-secondary);
  }
}
</style>
