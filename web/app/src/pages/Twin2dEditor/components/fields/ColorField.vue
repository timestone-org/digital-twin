<script setup lang="ts">
/**
 * @fileoverview 一格 CSS 颜色串：取色块 + 文本 + 预置色板 + 语义动态色快捷条 +
 * `color-mix()` 透明度滑杆。写回文档之前一律经 `@dt/twin2d` 的 `sanitizeCssValue`
 * （拒 `url(` / `@import` / 反斜杠 / 控制字符 / 超长），被拒回落本格缺省。
 *
 * ⚠ 判据只借 `sanitizeCssValue` 一份，绝不在这里另写一条：另写的那份一旦比它松，
 *   文档里就会存下一个渲染层照样会拒掉的取值——表现是「配了不生效」，零报错。
 * ⚠ 控件自己不碰文档，只 emit；连续输入并成一帧撤销的时机由检查器定：
 *   逐键 `commitMerged(next, key)`，收到本控件的 `blur` 时 `endMerge()`。
 * ⚠ 逐键写出去的是**消毒后**的值，框里留的是用户敲的原文（含空白）：不这么做，
 *   `rgb(0, 255, 0)` 里的空格会被 trim 后回写进 DOM，那个空格就永远打不出来。
 *   失焦时把框拨回文档里的值——框里绝不留下一个文档里并不存在的取值。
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

/** 七色调色板加一个语义 token：前者与预置样式同色，后者跟随换肤。 */
const DEFAULT_SWATCHES: readonly string[] = Object.freeze([
  ...Object.values(TWIN_2D_PALETTE),
  'var(--accent-primary)',
])

// ⚠ 缺省值走 computed 不走 withDefaults：exactOptionalPropertyTypes 下
// withDefaults 出来的仍是 `string | undefined`，往下传会在每个调用点报错
const fallback = computed(() => props.fallback ?? '')
const swatches = computed(() => props.swatches ?? DEFAULT_SWATCHES)

const rootEl = ref<HTMLElement | null>(null)

/** 框里的原文；文档里存的是它消毒之后的样子。 */
const draft = ref('')

/** 焦点还在本控件里；在里面时不拿文档里的值去盖用户正敲着的那半截。 */
const focused = ref(false)

// immediate 兼作初值：在 setup 根作用域直接读 props 会丢响应性
watch(
  () => props.modelValue,
  (value) => {
    if (!focused.value) draft.value = value
  },
  { immediate: true },
)

const mix = computed(() => parseColorMix(props.modelValue))
const showAlpha = computed(() => canAdjustColorAlpha(mix.value.base))

/** 色板、语义色与滑杆也走这里，所以框里的原文跟着一起换。 */
function write(raw: string): void {
  draft.value = raw
  emit('update:modelValue', sanitizeCssValue(raw, fallback.value))
}

function pickSemantic(token: string): void {
  if (token === 'transparent') {
    write('transparent')
    return
  }
  write(formatColorMix(token, mix.value.alpha))
}

function onAlphaInput(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const nextAlpha = Number(input.value)
  if (!Number.isFinite(nextAlpha)) return
  write(formatColorMix(mix.value.base, nextAlpha))
}

function onFocusIn(): void {
  focused.value = true
}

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
