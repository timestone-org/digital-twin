<script setup lang="ts">
/** @fileoverview 台账公式的行内展示、展开核对与原文复制。 */
import { computed, ref, watch } from 'vue'
import { DtButton, DtModal, useToast } from '@dt/ui'
import MathFormula from '@/components/MathFormula.vue'
import { copyText } from '@/utils/clipboard'
import { sourceLatex, columnText, type VariablePrinter } from './ledgerLatex'

const props = defineProps<{
  source: string
  renderNotation?: (variable: VariablePrinter) => {
    latex: string | null
    hints: ReadonlyMap<string, string>
  }
  preview?: boolean
}>()
const open = ref(false)
const toast = useToast()
const shortened = ref(false)
const presentation = computed(() => props.renderNotation?.(columnText))
/**
 * 为非空公式片段附加块级展示前缀。
 * @param latex 原始公式表达式
 */
function display(latex: string | null) {
  return latex ? '\\displaystyle ' + latex : null
}
const latex = computed(() =>
  display(
    presentation.value ? presentation.value.latex : sourceLatex(props.source),
  ),
)
const compact = computed(() => {
  const variables = new Map<
    string,
    { name: string; symbol: string; key: string }
  >()
  /**
   * 为变量分配或复用简写符号。
   * @param name 变量展示名
   * @param key 变量唯一键
   */
  const variable: VariablePrinter = (name, key) => {
    const existing = variables.get(key)
    if (existing) return existing.symbol
    const symbol = `x_{${variables.size + 1}}`
    variables.set(key, { name, key, symbol })
    return symbol
  }
  const body = props.renderNotation
    ? props.renderNotation(variable).latex
    : sourceLatex(props.source, variable)
  return { latex: display(body), variables: [...variables.values()] }
})
const canShorten = computed(
  () =>
    compact.value.variables.some((item) => item.name.length > 10) ||
    compact.value.variables.length > 8,
)
const detailLatex = computed(() =>
  shortened.value ? compact.value.latex : latex.value,
)
watch(
  () => [open.value, props.source],
  () => {
    shortened.value = false
  },
)

/** 复制公式原文并提示操作结果。 */
async function copy(): Promise<void> {
  if (await copyText(props.source)) toast.success('公式原文已复制')
  else toast.error('复制失败，请手动选中原文')
}
</script>
<template>
  <div
    class="dt-ledger-formula"
    :class="{ 'is-preview': preview }"
    :title="source"
  >
    <div
      class="ledger-math-scroll"
      tabindex="0"
      role="group"
      aria-label="公式预览"
    >
      <MathFormula
        v-if="latex"
        :latex="latex"
        :fallback="source || '?'"
        :hints="presentation?.hints"
      />
      <code v-else>{{ source }}</code>
    </div>
    <DtButton
      v-if="source"
      icon="maximize"
      size="xs"
      variant="ghost"
      intent="neutral"
      aria-label="展开查看公式"
      title="展开查看公式"
      @click="open = true"
    />
    <DtModal
      v-if="open"
      v-model="open"
      title="公式详情"
      width="min(76rem, 92vw)"
    >
      <div class="ledger-detail">
        <div v-if="canShorten" class="flex items-center justify-between gap-3">
          <span class="text-xs text-text-secondary">
            共 {{ compact.variables.length }} 个变量
          </span>
          <DtButton
            variant="outline"
            size="sm"
            :pressed="shortened"
            @click="shortened = !shortened"
          >
            {{ shortened ? '显示完整变量名' : '变量简写' }}
          </DtButton>
        </div>
        <div
          v-if="detailLatex"
          :key="shortened ? 'short' : 'full'"
          class="ledger-math-scroll"
          role="group"
          aria-label="完整公式"
          tabindex="0"
        >
          <MathFormula
            :latex="detailLatex"
            :fallback="source"
            :hints="presentation?.hints"
          />
        </div>
        <ul v-if="shortened" class="ledger-variables" aria-label="变量对照">
          <li v-for="item in compact.variables" :key="item.key">
            <MathFormula :latex="item.symbol" :fallback="item.symbol" />
            <span :title="item.key">{{ item.name }}</span>
          </li>
        </ul>
        <div class="flex items-center justify-between">
          <span class="text-compact text-text-secondary">公式原文</span>
          <DtButton variant="ghost" size="sm" icon="copy" @click="copy">
            复制原文
          </DtButton>
        </div>
        <code>{{ source }}</code>
      </div>
    </DtModal>
  </div>
</template>
<style scoped lang="scss">
.dt-ledger-formula {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  min-width: 0;
  color: var(--text-primary);
  font-size: var(--font-size-body);
  &.is-preview {
    padding: 0.5rem 0.75rem;
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
    border: 1px solid var(--border-subtle);
    font-size: var(--font-size-section);
  }
}
.ledger-math-scroll {
  min-width: 0;
  flex: 1;
  overflow: auto;
  max-height: 8rem;
  padding: 0.35rem 0.125rem;
  white-space: normal;
  line-height: 1.85;
  scrollbar-width: thin;
  &:focus-visible {
    outline: 2px solid var(--border-focus);
    outline-offset: -2px;
  }
  :deep(.katex-html .text[title]) {
    color: var(--accent-on-surface);
    cursor: help;
  }
}
.is-preview .ledger-math-scroll {
  max-height: 15rem;
}
.ledger-detail {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  color: var(--text-title);
  .ledger-math-scroll {
    flex: none;
    font-size: var(--font-size-dialog);
    max-height: 52vh;
    padding: 1rem;
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }
}
.ledger-variables {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(22rem, 100%), 1fr));
  gap: 0.5rem 1rem;
  list-style: none;
  max-height: 25vh;
  overflow: auto;
  font-size: var(--font-size-compact);
  li {
    display: flex;
    gap: 0.75rem;
    align-items: baseline;
    overflow-wrap: anywhere;
  }
  .dt-math-formula {
    min-width: 2.5rem;
    color: var(--accent-on-surface);
  }
}
code {
  font-size: var(--font-size-compact);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
}
</style>
