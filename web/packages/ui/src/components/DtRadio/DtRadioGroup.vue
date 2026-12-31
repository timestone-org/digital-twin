<script setup lang="ts">
/**
 * @fileoverview 单选框组组件，提供表单字段外壳、方向键循环导航与 roving tabindex 管理。
 */
import { computed, ref } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtRadioOption, DtSize } from '@dt/contracts'
import DtField from '../DtField/DtField.vue'
import DtRadio from './DtRadio.vue'

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: readonly DtRadioOption[]
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
    orientation?: 'vertical' | 'horizontal' | undefined
    /** 可见 label 由宿主画在别处时用它命名整组。 */
    ariaLabel?: string | undefined
  }>(),
  {
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    orientation: 'vertical',
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

// 方向键对应的索引移动步长
const ARROW_STEP: Record<string, 1 | -1> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
}

const groupEl = ref<HTMLElement | null>(null)

/**
 * 判断指定单选项是否处于禁用状态。
 * @param option 单选项配置
 */
function isDisabled(option: DtRadioOption | undefined): boolean {
  if (option === undefined) return true
  return Boolean(props.disabled) || Boolean(option.disabled)
}

const rovingIndex = computed(() => {
  const selected = props.options.findIndex(
    (option) => option.value === props.modelValue && !isDisabled(option),
  )
  if (selected >= 0) return selected
  return props.options.findIndex((option) => !isDisabled(option))
})

/** 获取组内所有单选角色元素。 */
function radioElements(): HTMLElement[] {
  const root = groupEl.value
  if (root === null) return []
  return [...root.querySelectorAll<HTMLElement>('[role="radio"]')]
}

/** 返回当前导航起点索引。 */
function currentIndex(): number {
  const active = document.activeElement
  const focused = radioElements().findIndex((node) => node === active)
  return focused >= 0 ? focused : Math.max(rovingIndex.value, 0)
}

/**
 * 从指定索引出发沿步长环绕查找下一个可用选项索引。
 * @param from 起始索引
 * @param step 查找步长（1 向后，-1 向前）
 */
function nextEnabled(from: number, step: 1 | -1): number {
  const total = props.options.length
  if (total === 0) return -1
  let index = from
  for (let moved = 0; moved < total; moved += 1) {
    index = (index + step + total) % total
    if (!isDisabled(props.options[index])) return index
  }
  return -1
}

/**
 * 选中指定值并在发生变化时通知父级更新。
 * @param value 目标选项值
 */
function select(value: string): void {
  if (value !== props.modelValue) emit('update:modelValue', value)
}

/**
 * 处理组内方向键切换焦点与选中项。
 * @param event 键盘事件对象
 */
function onKeydown(event: KeyboardEvent): void {
  const step = ARROW_STEP[event.key]
  if (step === undefined) return
  event.preventDefault()
  const target = nextEnabled(currentIndex(), step)
  const option = props.options[target]
  if (option === undefined) return
  select(option.value)
  radioElements()[target]?.focus()
}
</script>

<template>
  <DtField
    :label="label"
    :hint="hint"
    :error="error"
    :required="required"
    :size="size"
  >
    <template #default="{ describedby, invalid }">
      <div
        ref="groupEl"
        class="dt-radio-group"
        :class="`dt-radio-group--${orientation}`"
        role="radiogroup"
        :aria-label="ariaLabel ?? label"
        :aria-orientation="orientation"
        :aria-describedby="describedby"
        :aria-invalid="invalid || undefined"
        :aria-required="required || undefined"
        :aria-disabled="disabled || undefined"
        @keydown="onKeydown"
      >
        <DtRadio
          v-for="(option, index) in options"
          :key="option.value"
          :value="option.value"
          :label="option.label"
          :checked="option.value === modelValue"
          :disabled="isDisabled(option)"
          :size="size"
          :tabindex="index === rovingIndex ? 0 : -1"
          @select="select"
        />
      </div>
    </template>
  </DtField>
</template>

<style scoped lang="scss">
.dt-radio-group {
  display: flex;
  gap: 10px;
  outline: none;

  &--vertical {
    flex-direction: column;
  }

  &--horizontal {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 20px;
  }
}
</style>
