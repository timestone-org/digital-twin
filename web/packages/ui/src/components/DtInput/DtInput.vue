<script setup lang="ts">
/** @fileoverview 文本输入组件，支持双向绑定与前后置插槽。 */
import { computed, ref } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import { useHostAttrs } from '../../composables/useHostAttrs'
import { isImeKeydown } from '../../shared/ime'
import DtField from '../DtField/DtField.vue'

defineOptions({ inheritAttrs: false })

withDefaults(
  defineProps<{
    modelValue?: string | undefined
    label?: string | undefined
    help?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    type?: 'text' | 'password' | 'email' | 'search' | 'tel'
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
  }>(),
  {
    modelValue: '',
    type: 'text',
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  enter: []
  keystate: [event: KeyboardEvent]
}>()

const { hostClass, hostStyle, nativeAttrs } = useHostAttrs()

const inputEl = ref<HTMLInputElement | null>(null)
let isComposing = false

/** 标记组合输入开始。 */
function onCompositionStart(): void {
  isComposing = true
}

/**
 * 结束组合输入并派发当前输入值。
 * @param event 组合输入结束事件
 */
function onCompositionEnd(event: Event): void {
  isComposing = false
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

/**
 * 处理输入变更并在非组合输入期间派发值。
 * @param event 输入事件
 */
function onInput(event: Event): void {
  if (isComposing) return
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

/**
 * 转发按键状态并在有效回车时派发提交事件。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  emit('keystate', event)
  if (event.key === 'Enter' && !isComposing && !isImeKeydown(event)) {
    emit('enter')
  }
}

const exposed = computed(() => inputEl.value)
defineExpose({ inputEl: exposed })
</script>

<template>
  <DtField
    :class="hostClass"
    :style="hostStyle"
    :label="label"
    :help="help"
    :hint="hint"
    :error="error"
    :required="required"
    :size="size"
  >
    <template #default="{ id, describedby, invalid }">
      <div
        class="dt-input"
        :class="[
          `dt-input--${size}`,
          { 'dt-input--disabled': disabled, 'dt-input--invalid': invalid },
        ]"
      >
        <span v-if="$slots.leading" class="dt-input__affix">
          <slot name="leading" />
        </span>
        <input
          :id="id"
          ref="inputEl"
          v-bind="nativeAttrs"
          class="dt-input__el"
          :type="type"
          :value="modelValue"
          :disabled="disabled"
          :required="required"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedby"
          @input="onInput"
          @keydown="onKeydown"
          @keyup="emit('keystate', $event)"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
        />
        <span v-if="$slots.trailing" class="dt-input__affix">
          <slot name="trailing" />
        </span>
      </div>
    </template>
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-input {
  display: flex;
  align-items: center;
  gap: 8px;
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

    &::placeholder {
      color: var(--text-disabled);
    }
  }

  &__affix {
    display: inline-flex;
    color: var(--text-secondary);
  }
}

@each $size in ctl.$sizes {
  .dt-input--#{$size} {
    @include ctl.control-box($size);
  }

  .dt-input--#{$size} .dt-input__el {
    @include ctl.control-font($size);
  }
}
</style>
