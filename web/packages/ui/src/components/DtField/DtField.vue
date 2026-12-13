<script setup lang="ts">
/**
 * @fileoverview DtField —— 表单字段外壳：标签、提示、错误与 a11y 关联。
 * 默认插槽拿到 id / describedby / invalid，由具体控件绑到自己的元素上。
 */
import { computed, useId } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import DtHelpTip from '../DtHelpTip/DtHelpTip.vue'

const props = withDefaults(
  // ⚠ 显式写出 `| undefined`：开着 exactOptionalPropertyTypes 时
  // 「没有这个属性」与「属性值是 undefined」是两回事，透传方传下来的是后者。
  defineProps<{
    controlId?: string | undefined
    group?: boolean
    inline?: boolean
    label?: string | undefined
    /** 标签旁的按需说明；需要常驻显示的短提示仍用 hint。 */
    help?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    required?: boolean | undefined
    size?: DtSize | undefined
  }>(),
  { required: false, size: DT_CONTROL_DEFAULT_SIZE },
)

const uid = useId()
const inputId = computed(() => props.controlId ?? uid)
const labelId = `${uid}-label`
const hintId = `${uid}-hint`
const errorId = `${uid}-error`

const invalid = computed(() => Boolean(props.error))
/** error 与 hint 同传时只渲染 error，否则 describedby 会指向未渲染的节点。 */
const shownHint = computed(() => (props.error ? undefined : props.hint))
const describedby = computed(() => {
  if (props.error) return errorId
  return props.hint ? hintId : undefined
})
</script>

<template>
  <div
    class="dt-field"
    :role="group ? 'group' : undefined"
    :aria-labelledby="group && label ? labelId : undefined"
    :class="[
      `dt-field--${size}`,
      { 'dt-field--actions': !!$slots.actions, 'dt-field--inline': inline },
    ]"
  >
    <div
      v-if="label || help || $slots['label-extra']"
      class="dt-field__label-row"
    >
      <component
        :is="group ? 'span' : 'label'"
        v-if="label"
        :id="labelId"
        class="dt-field__label"
        :for="group ? undefined : inputId"
      >
        {{ label }}
        <span v-if="required" class="dt-field__required" aria-hidden="true">
          *
        </span>
      </component>
      <DtHelpTip
        v-if="help"
        :text="help"
        :label="label ? `${label}说明` : '字段说明'"
      />
      <slot name="label-extra" />
    </div>
    <slot :id="inputId" :describedby="describedby" :invalid="invalid" />
    <div v-if="$slots.actions" class="dt-field__actions">
      <slot name="actions" />
    </div>
    <p v-if="shownHint" :id="hintId" class="dt-field__hint">{{ shownHint }}</p>
    <p v-if="error" :id="errorId" class="dt-field__error" role="alert">
      {{ error }}
    </p>
  </div>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-field {
  display: flex;
  flex-direction: column;
  gap: 6px;

  &--inline {
    flex-direction: row;
    min-height: var(--ctl-h-sm);
    align-items: center;
    justify-content: space-between;
  }

  &--actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 8px;

    > :deep(*) {
      min-width: 0;
    }

    > .dt-field__label-row,
    > .dt-field__hint,
    > .dt-field__error {
      grid-column: 1 / -1;
    }
  }

  &__actions {
    display: flex;
    grid-column: 2;
    align-items: center;
    gap: 8px;
  }

  &__label-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }

  &__label,
  &__hint,
  &__error {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  &__label {
    color: var(--text-secondary);
    transition: color var(--motion-fast) ease;
    line-height: var(--line-height-body);
  }

  &:focus-within > .dt-field__label-row .dt-field__label {
    color: var(--accent-on-surface);
  }

  &__required {
    color: var(--state-danger-on-surface);
  }

  &__hint,
  &__error {
    margin: 0;
    line-height: var(--line-height-body);
  }

  &__hint {
    color: var(--text-disabled);
  }

  &__error {
    color: var(--state-danger-on-surface);
    --dt-overlay-y: -2px;
    animation: dt-overlay-enter var(--motion-fast) var(--motion-ease-enter);
  }
}

@each $size in ctl.$sizes {
  .dt-field--#{$size} .dt-field__hint,
  .dt-field--#{$size} .dt-field__error {
    font-size: var(--ctl-hint-fs-#{$size});
  }

  .dt-field--#{$size} .dt-field__label {
    font-size: var(--ctl-label-fs-#{$size});
  }
}
</style>
