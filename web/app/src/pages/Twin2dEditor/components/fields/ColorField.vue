<script setup lang="ts">
/**
 * @fileoverview CSS 颜色字段编辑器，支持取色块、文本输入、预置色板、语义动态色与透明度调节。
 */
import { TWIN_2D_PALETTE, sanitizeCssValue } from '@dt/twin2d'
import { DtColorInput } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  TWIN_2D_SEMANTIC_COLORS,
  canAdjustColorAlpha,
  formatColorMix,
  parseColorMix,
} from '../../scripts/colorMix'

const props = defineProps<{
  modelValue: string
  /** 被拒或清空时回落到什么；`''` = 「留空」本身就是合法的一档（跟随上层取色）。 */
  fallback?: string
  label?: string
  hint?: string
  /** 预置色板；不给就用 2D 孪生那七色加一个跟随换肤的强调色。 */
  swatches?: readonly string[]
}>()

const emit = defineEmits<{ 'update:modelValue': [string]; blur: [] }>()

// 默认预置色板（含强调色变量）
const DEFAULT_SWATCHES: readonly string[] = Object.freeze([
  ...Object.values(TWIN_2D_PALETTE),
  'var(--accent-primary)',
])

const fallback = computed(() => props.fallback ?? '')
const swatches = computed(() => props.swatches ?? DEFAULT_SWATCHES)

const rootEl = ref<HTMLElement | null>(null)

/** 输入框当前的原始文本。 */
const draft = ref('')

/** 当前控件是否处于聚焦状态。 */
const focused = ref(false)

watch(
  () => props.modelValue,
  (value) => {
    if (!focused.value) draft.value = value
  },
  { immediate: true },
)

const mix = computed(() => parseColorMix(props.modelValue))
const showAlpha = computed(() => canAdjustColorAlpha(mix.value.base))

/**
 * 更新颜色输入并向父级发出校验后的颜色值。
 * @param raw 原始颜色字符串
 */
function write(raw: string): void {
  draft.value = raw
  emit('update:modelValue', sanitizeCssValue(raw, fallback.value))
}

/**
 * 选择语义动态色快捷项。
 * @param token 语义色值或 transparent
 */
function pickSemantic(token: string): void {
  if (token === 'transparent') {
    write('transparent')
    return
  }
  write(formatColorMix(token, mix.value.alpha))
}

/**
 * 处理透明度滑杆输入并更新混合颜色。
 * @param event 滑杆输入事件
 */
function onAlphaInput(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const nextAlpha = Number(input.value)
  if (!Number.isFinite(nextAlpha)) return
  write(formatColorMix(mix.value.base, nextAlpha))
}

/** 标记控件进入聚焦状态。 */
function onFocusIn(): void {
  focused.value = true
}

/**
 * 处理控件失焦事件，焦点移出后同步显示值并通知父级结束输入合并。
 * @param event 失焦事件
 */
function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget
  if (next instanceof Node && rootEl.value?.contains(next)) return
  focused.value = false
  draft.value = props.modelValue
  emit('blur')
}
</script>

<template>
  <div
    ref="rootEl"
    class="dt-t2-color flex flex-col gap-1"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <DtColorInput
      :model-value="draft"
      :label="label"
      :hint="hint"
      :swatches="swatches"
      size="sm"
      @update:model-value="write"
    />

    <div class="t2c-tokens" role="group" aria-label="语义动态色">
      <button
        v-for="item in TWIN_2D_SEMANTIC_COLORS"
        :key="item.key"
        type="button"
        class="t2c-token"
        :class="{ 't2c-token--active': mix.base === item.value }"
        :title="item.value"
        :data-test="`color-token-${item.key}`"
        @click="pickSemantic(item.value)"
      >
        <span
          class="t2c-dot"
          :class="{ 't2c-dot--clear': item.value === 'transparent' }"
          :style="
            item.value === 'transparent'
              ? undefined
              : { backgroundColor: item.swatch }
          "
        />
        <span>{{ item.label }}</span>
      </button>
    </div>

    <label v-if="showAlpha" class="t2c-alpha">
      <span class="t2c-alpha-label">不透明度</span>
      <input
        class="t2c-alpha-range"
        type="range"
        min="0"
        max="100"
        step="5"
        :value="mix.alpha"
        aria-label="颜色不透明度"
        data-test="color-alpha"
        @input="onAlphaInput"
      />
      <span class="t2c-alpha-val" data-test="color-alpha-val">
        {{ mix.alpha }}%
      </span>
    </label>
  </div>
</template>

<style scoped lang="scss">
.t2c-tokens {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.t2c-token {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-size: 10px;
  line-height: 1.4;
  cursor: pointer;

  &:hover {
    border-color: var(--border-default);
    color: var(--text-primary);
  }
}

.t2c-token--active {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  color: var(--text-primary);
}

.t2c-dot {
  width: 7px;
  height: 7px;
  border: 1px solid var(--border-default);
  border-radius: 50%;
  flex-shrink: 0;
}

.t2c-dot--clear {
  background:
    linear-gradient(45deg, var(--border-default) 25%, transparent 25%),
    linear-gradient(-45deg, var(--border-default) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--border-default) 75%),
    linear-gradient(-45deg, transparent 75%, var(--border-default) 75%);
  background-size: 6px 6px;
}

.t2c-alpha {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  color: var(--text-secondary);
}

.t2c-alpha-label {
  flex-shrink: 0;
}

.t2c-alpha-range {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: var(--accent-primary);
  cursor: pointer;
}

.t2c-alpha-val {
  min-width: 28px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}
</style>
