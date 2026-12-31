<script setup lang="ts">
/** @fileoverview 颜色输入组件，组合取色块、文本或语义色标签与预设色板。 */
import { computed, ref, useAttrs, watch } from 'vue'
import { DT_CONTROL_DEFAULT_SIZE } from '@dt/contracts'
import type { DtSize } from '@dt/contracts'
import DtField from '../DtField/DtField.vue'
import DtInput from '../DtInput/DtInput.vue'
import { describeColorSpec, resolveColorToHex, toCssColor } from './color'

const UNRESOLVED_HEX = '#000000' // 无法解析色值时的回退颜色

const attrs = useAttrs()
const accessibleLabel = computed(
  () =>
    props.label ??
    (typeof attrs['aria-label'] === 'string' ? attrs['aria-label'] : '颜色'),
)

const props = withDefaults(
  defineProps<{
    modelValue: string
    label?: string | undefined
    hint?: string | undefined
    error?: string | undefined
    placeholder?: string | undefined
    size?: DtSize | undefined
    disabled?: boolean | undefined
    required?: boolean | undefined
    /** 预设色板颜色列表。 */
    swatches?: readonly string[] | undefined
    /** 是否显示文本输入区。 */
    allowText?: boolean | undefined
  }>(),
  {
    placeholder: '#RRGGBB / 变量',
    size: DT_CONTROL_DEFAULT_SIZE,
    disabled: false,
    required: false,
    allowText: true,
    swatches: () => [],
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const rootEl = ref<HTMLElement | null>(null)
const isEditingRaw = ref(false)

const previewCss = computed(() => toCssColor(props.modelValue))
const presets = computed<readonly string[]>(() => props.swatches ?? [])
const semanticLabel = computed(() => describeColorSpec(props.modelValue))
const showTokenPill = computed(
  () =>
    props.allowText === true &&
    semanticLabel.value !== null &&
    !isEditingRaw.value,
)

watch(semanticLabel, (next) => {
  if (next === null) isEditingRaw.value = false
})

const nativeHex = ref(UNRESOLVED_HEX)

watch(
  [() => props.modelValue, rootEl],
  ([value, host]) => {
    nativeHex.value = resolveColorToHex(value, host) ?? UNRESOLVED_HEX
  },
  { immediate: true },
)

/**
 * 判断预设色项是否与当前颜色值匹配。
 * @param spec 预设颜色规格
 */
function isActive(spec: string): boolean {
  return props.modelValue.trim() === spec.trim()
}

/**
 * 在未禁用时派发新的颜色值。
 * @param value 新的颜色取值
 */
function set(value: string): void {
  if (props.disabled === true) return
  emit('update:modelValue', value)
}

/**
 * 响应取色器输入并结束原始值编辑态。
 * @param event 原生输入事件
 */
function onPick(event: Event): void {
  isEditingRaw.value = false
  set((event.target as HTMLInputElement).value)
}

/** 切换至原始色值编辑态。 */
function startRawEdit(): void {
  if (props.disabled === true) return
  isEditingRaw.value = true
}

/** 退出原始色值编辑态。 */
function finishRawEdit(): void {
  isEditingRaw.value = false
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
    <template v-if="$slots['label-extra']" #label-extra
      ><slot name="label-extra"
    /></template>
    <template #default="{ id, describedby, invalid }">
      <div
        ref="rootEl"
        class="dt-color"
        :class="[`dt-color--${size}`, { 'dt-color--disabled': disabled }]"
      >
        <div class="dt-color__row">
          <label
            class="dt-color__swatch"
            :class="{ 'dt-color__swatch--invalid': invalid }"
          >
            <span class="dt-color__chip" :style="{ background: previewCss }" />
            <input
              :id="id"
              type="color"
              class="dt-color__native"
              :value="nativeHex"
              :disabled="disabled"
              :aria-label="accessibleLabel"
              :aria-invalid="invalid || undefined"
              :aria-describedby="describedby"
              @input="onPick"
            />
          </label>
          <button
            v-if="showTokenPill"
            type="button"
            class="dt-color__token"
            :disabled="disabled"
            :title="`${modelValue}（点击编辑原值）`"
            :aria-label="`${accessibleLabel}：${semanticLabel}，点击编辑原值`"
            data-test="color-token-pill"
            @click="startRawEdit"
          >
            <span class="dt-color__token-label">{{ semanticLabel }}</span>
            <span class="dt-color__token-action">原值</span>
          </button>
          <DtInput
            v-else-if="allowText"
            class="dt-color__text"
            :model-value="modelValue"
            :placeholder="placeholder"
            :size="size"
            :disabled="disabled"
            :aria-label="`${accessibleLabel}取值`"
            spellcheck="false"
            @update:model-value="set"
            @blur="finishRawEdit"
          />
        </div>
        <div v-if="presets.length > 0" class="dt-color__presets">
          <button
            v-for="swatch in presets"
            :key="swatch"
            type="button"
            class="dt-color__preset"
            :class="{ 'dt-color__preset--active': isActive(swatch) }"
            :style="{ background: toCssColor(swatch) }"
            :disabled="disabled"
            :aria-label="swatch"
            :aria-pressed="isActive(swatch)"
            @click="set(swatch)"
          />
        </div>
      </div>
    </template>
  </DtField>
</template>

<style scoped lang="scss">
@use 'sass:map';
@use '../../styles/control' as ctl;

$chip-insets: (
  sm: 2px,
  md: 3px,
  lg: 3px,
);

$preset-sizes: (
  sm: 20px,
  md: 24px,
  lg: 28px,
);

.dt-color {
  display: flex;
  flex-direction: column;
  gap: 8px;

  &--disabled {
    opacity: 0.5;
  }

  &__row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__swatch {
    position: relative;
    flex: none;
    overflow: hidden;
    background: var(--surface-sunken);
    border: 1px solid var(--border-default);
    cursor: pointer;
    transition:
      border-color 0.18s ease,
      box-shadow 0.18s ease;

    &::before {
      content: '';
      position: absolute;
      background: repeating-conic-gradient(
          rgba(var(--neutral-fg-rgb), 0.1) 0% 25%,
          transparent 0% 50%
        )
        0 0 / 10px 10px;
    }

    &--invalid {
      border-color: var(--state-danger);
    }

    &:focus-within {
      border-color: var(--border-focus);
      box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.18);
    }

    &--invalid:focus-within {
      box-shadow: 0 0 0 3px rgba(var(--state-danger-rgb), 0.2);
    }
  }

  &--disabled &__swatch {
    cursor: not-allowed;
  }

  &__chip {
    position: absolute;
  }

  &__native {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    border: none;
    opacity: 0;
    cursor: inherit;
  }

  &__text {
    flex: 1;
    min-width: 0;
  }

  &__token {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    border: 1px solid var(--border-default);
    background: var(--surface-sunken);
    color: var(--text-primary);
    cursor: pointer;
    text-align: left;
    transition: border-color 0.18s ease;

    &:hover:not(:disabled) {
      border-color: var(--border-hover);
    }

    &:disabled {
      cursor: not-allowed;
    }

    @include ctl.focus-ring;
  }

  &__token-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__token-action {
    flex: none;
    color: var(--text-disabled);
    font-size: var(--font-size-caption);
  }

  &__presets {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  &__preset {
    padding: 0;
    background-clip: padding-box;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition:
      border-color 0.18s ease,
      box-shadow 0.18s ease;

    &:hover:not(:disabled) {
      border-color: var(--border-hover);
      box-shadow: 0 0 8px -3px rgba(var(--accent-primary-rgb), 0.8);
    }

    &:disabled {
      cursor: not-allowed;
    }

    &--active {
      outline: 2px solid var(--accent-primary);
      outline-offset: 2px;
      box-shadow: 0 0 10px -2px rgba(var(--accent-primary-rgb), 0.7);
    }

    @include ctl.focus-ring;
  }
}

@each $size in ctl.$sizes {
  .dt-color--#{$size} .dt-color__swatch {
    width: var(--ctl-h-#{$size});
    height: var(--ctl-h-#{$size});
    border-radius: var(--ctl-r-#{$size});
  }

  .dt-color--#{$size} .dt-color__chip,
  .dt-color--#{$size} .dt-color__swatch::before {
    inset: map.get($chip-insets, $size);
    border-radius: calc(
      var(--ctl-r-#{$size}) - #{map.get($chip-insets, $size)}
    );
  }

  .dt-color--#{$size} .dt-color__token {
    height: var(--ctl-h-#{$size});
    padding: 0 var(--ctl-px-#{$size});
    border-radius: var(--ctl-r-#{$size});
    font-size: var(--ctl-fs-#{$size});
  }

  .dt-color--#{$size} .dt-color__preset {
    width: map.get($preset-sizes, $size);
    height: map.get($preset-sizes, $size);
  }
}

@include ctl.reduced-motion {
  .dt-color__swatch,
  .dt-color__preset {
    transition: none;
  }
}
</style>
