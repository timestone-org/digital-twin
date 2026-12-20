<script setup lang="ts">
/**
 * @fileoverview DtTextarea 多行文本输入组件，封装字段外壳、字数统计与高度自适应。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import { useHostAttrs } from '../../composables/useHostAttrs'
import DtField from '../DtField/DtField.vue'

defineOptions({ inheritAttrs: false })

const { hostClass, hostStyle, nativeAttrs } = useHostAttrs()

const props = withDefaults(
  defineProps<{
    modelValue?: string
    label?: string
    hint?: string
    error?: string
    size?: DtSize
    disabled?: boolean
    required?: boolean
    maxlength?: number
    /** 是否随内容自动调整高度。 */
    autosize?: boolean
    /** 是否使用等宽字体展示内容。 */
    mono?: boolean
  }>(),
  {
    modelValue: '',
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    autosize: false,
    mono: false,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const ANNOUNCE_REMAINING_AT = 10 // 触发剩余字数播报的阈值

const textareaEl = ref<HTMLTextAreaElement | null>(null)
let isComposing = false

/** 根据当前文本内容同步文本框高度。 */
function resize(): void {
  const node = textareaEl.value
  if (node === null) return
  node.style.height = 'auto'
  node.style.height = `${node.scrollHeight}px`
}

/** 标记输入法组合输入开始。 */
function onCompositionStart(): void {
  isComposing = true
}

/**
 * 结束输入法组合输入并向外同步最终文本。
 * @param event 组合输入结束事件
 */
function onCompositionEnd(event: Event): void {
  isComposing = false
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}

/**
 * 响应输入事件，按需同步文本值并刷新自适应高度。
 * @param event 原生输入事件
 */
function onInput(event: Event): void {
  if (!isComposing) {
    emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
  }
  if (props.autosize) resize()
}

watch(
  () => props.modelValue,
  () => {
    if (props.autosize) resize()
  },
  { flush: 'post' },
)

watch(
  () => props.autosize,
  (on) => {
    if (on) {
      resize()
      return
    }
    if (textareaEl.value !== null) textareaEl.value.style.height = ''
  },
  { flush: 'post' },
)

onMounted(() => {
  if (props.autosize) resize()
})

/** 有效字符上限；未限制时为空。 */
const limit = computed<number | null>(() => {
  const max = props.maxlength
  return max === undefined || !Number.isFinite(max) ? null : max
})

/** 剩余可输入字符数。 */
const remaining = computed<number | null>(() =>
  limit.value === null
    ? null
    : Math.max(0, limit.value - props.modelValue.length),
)

const used = computed(() => props.modelValue.length)

const isOverLimit = computed(
  () => limit.value !== null && used.value > limit.value,
)

const announcement = computed(() => {
  const left = remaining.value
  if (left === null || left > ANNOUNCE_REMAINING_AT) return ''
  return `还剩 ${left} 个字符`
})

defineExpose({ textareaEl })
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
        class="dt-textarea"
        :class="[
          `dt-textarea--${size}`,
          {
            'dt-textarea--disabled': disabled,
            'dt-textarea--invalid': invalid,
            'dt-textarea--autosize': autosize,
            'dt-textarea--mono': mono,
          },
        ]"
      >
        <textarea
          :id="id"
          ref="textareaEl"
          v-bind="nativeAttrs"
          class="dt-textarea__el"
          :value="modelValue"
          :maxlength="maxlength"
          :disabled="disabled"
          :required="required"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedby"
          @input="onInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
        />
        <span class="dt-textarea__live" aria-live="polite">
          {{ announcement }}
        </span>
      </div>
      <span
        v-if="limit !== null"
        class="dt-textarea__count"
        :class="{ 'dt-textarea__count--over': isOverLimit }"
        aria-hidden="true"
      >
        {{ used }} / {{ limit }}
      </span>
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-textarea {
  position: relative;
  display: flex;
  padding: 8px 12px;
  background: var(--surface-sunken);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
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
    resize: vertical;
    color: var(--text-primary);
    font: inherit;
    line-height: 1.5;

    &::placeholder {
      color: var(--text-disabled);
    }
  }

  &--autosize &__el {
    resize: none;
    overflow: hidden;
  }

  &--mono &__el {
    font-family: var(--font-mono);
    line-height: 1.6;
  }

  &__count {
    align-self: flex-end;
    margin-top: -2px;
    font-size: var(--ctl-hint-fs-sm);
    line-height: var(--line-height-body);
    color: var(--text-disabled);
    font-variant-numeric: tabular-nums;

    &--over {
      color: var(--state-danger-on-surface);
    }
  }

  &__live {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}

@each $size in ctl.$sizes {
  .dt-textarea--#{$size} .dt-textarea__el {
    @include ctl.control-font($size);
  }
}

.dt-textarea--sm {
  border-radius: var(--ctl-r-sm);
}

@include ctl.reduced-motion {
  .dt-textarea {
    transition: none;
  }
}
</style>
