<script setup lang="ts">
/** @fileoverview 算子结果和逐列拟合的 LaTeX 公式、图例、数值代入与复制。 */
import { DtButton, DtHelpTip, DtNotice } from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import { copyText } from '@/utils/clipboard'

import MathFormula from '@/components/MathFormula.vue'
import { formulaText, type FormulaNode } from '../scripts/formula'
import { formulaLines, inlineParts, mathSymbol } from '../scripts/formulaLatex'
import type { FormulaSpec } from '../scripts/formulaCatalog'

const props = defineProps<{
  /** 一条完整的公式。带它才画标题、两态开关、复制键与变量表。 */
  spec?: FormulaSpec | undefined
  /** 逐列拟合用：只画这一串节点，不带外壳。 */
  nodes?: readonly FormulaNode[] | undefined
}>()

// 「已复制」这行字停留多久
const FLASH_MS = 2000

const title = computed(() => props.spec?.title ?? '')
const notes = computed(() =>
  (props.spec?.notes ?? []).map((text) => ({ text, parts: inlineParts(text) })),
)
const legend = computed(() =>
  (props.spec?.legend ?? []).map((one) => ({
    symbol: one.symbol,
    parts: inlineParts(one.text),
    latex: mathSymbol(one.symbol),
  })),
)
const fallback = computed(() => props.spec?.fallback ?? '')
const hasChrome = computed(() => props.spec !== undefined)
const filled = computed<FormulaNode[] | null>(() => props.spec?.filled ?? null)

// null = 还没人点过，跟着骨架表说的默认展开走
const picked = ref<boolean | null>(null)
watch(
  () => props.spec,
  () => {
    picked.value = null
  },
)
const flash = ref('')
let timer = 0

const isFilledView = computed(() => picked.value ?? props.spec?.isOpen === true)

const shown = computed<readonly FormulaNode[]>(() => {
  const spec = props.spec
  if (spec === undefined) return props.nodes ?? []
  const body = filled.value
  return isFilledView.value && body !== null ? body : spec.symbolic
})

const lines = computed(() => formulaLines(shown.value))

/** 复制当前这一态的纯 ASCII。⚠ 走 `copyText`：内网纯 HTTP 下没有剪贴板 API。 */
async function copy(): Promise<void> {
  const done = await copyText(formulaText(shown.value))
  flash.value = done ? '已复制' : '复制失败，请手动选中'
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    flash.value = ''
  }, FLASH_MS)
}

onUnmounted(() => {
  window.clearTimeout(timer)
})
</script>

<template>
  <div class="dt-fx" :class="{ 'dt-fx--boxed': hasChrome }">
    <div v-if="hasChrome" class="dt-fx__head">
      <h5 class="dt-fx__title">
        {{ title }}
        <DtHelpTip
          v-if="spec?.help"
          :label="`${title}说明`"
          :text="spec.help"
        />
      </h5>
      <span v-if="flash !== ''" class="dt-fx__flash" role="status">{{
        flash
      }}</span>
      <DtButton
        v-if="filled !== null"
        size="xs"
        :pressed="isFilledView"
        @click="picked = !isFilledView"
      >
        代入数值
      </DtButton>
      <DtButton
        size="xs"
        variant="ghost"
        icon="copy"
        aria-label="复制成纯文本"
        @click="copy"
      />
    </div>
    <div class="dt-fx__row">
      <MathFormula
        v-for="line in lines"
        :key="line.latex"
        :latex="line.latex"
        :fallback="line.fallback"
      />
    </div>
    <p v-if="fallback !== ''" class="dt-fx__fallback">{{ fallback }}</p>
    <ul v-if="legend.length > 0" class="dt-fx__legend">
      <li v-for="one in legend" :key="one.symbol">
        <MathFormula :latex="one.latex" :fallback="one.symbol" />
        <span>
          <template v-for="part in one.parts" :key="part.offset">
            <MathFormula
              v-if="part.latex"
              :latex="part.latex"
              :fallback="part.text"
            />
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
      </li>
    </ul>
    <DtNotice v-for="note in notes" :key="note.text" intent="info">
      <template v-for="part in note.parts" :key="part.offset">
        <MathFormula
          v-if="part.latex"
          :latex="part.latex"
          :fallback="part.text"
        />
        <template v-else>{{ part.text }}</template>
      </template>
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.dt-fx {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  min-width: 0;

  &--boxed {
    padding: 0.875rem 1rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }

  &__head {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  &__title {
    min-width: 0;
    flex: 1;
    overflow-wrap: anywhere;
    margin: 0;
    color: var(--text-title);
    font-size: var(--ctl-fs-sm);
  }

  &__flash {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.75rem 1.75rem;
    padding: 0.3rem 0;
    overflow-x: auto;
    color: var(--text-title);
    font-size: var(--font-size-body);
    line-height: 1.8;
  }

  &--boxed &__row {
    padding: 0.625rem 0.125rem;
    font-size: var(--font-size-section);
  }

  &__row :deep(.fbox) {
    color: var(--state-warning-on-surface);
  }

  &__fallback {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-fs-sm);
  }

  &__legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem 1.25rem;
    margin: 0;
    padding: 0.625rem 0 0;
    border-top: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    list-style: none;

    li {
      display: flex;
      align-items: baseline;
      gap: 0.4rem;
      overflow-wrap: anywhere;
    }

    li > .dt-math-formula {
      color: var(--text-title);
      flex-shrink: 0;
    }
  }
}
</style>
