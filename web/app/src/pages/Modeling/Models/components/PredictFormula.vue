<script setup lang="ts">
/** @fileoverview 台账 PREDICT 预览，按入口签名顺序展示并复制原表达式。 */
import { DtButton, useToast } from '@dt/ui'
import { computed } from 'vue'
import { copyText } from '@/utils/clipboard'
import MathFormula from '@/components/MathFormula.vue'
import { mathText } from '@/utils/mathText'

const props = defineProps<{
  code: string
  parameters: readonly string[]
  expression?: string | undefined
}>()
const toast = useToast()
const args = computed(() => [
  `'${props.code}'`,
  ...props.parameters.map((name) =>
    name.startsWith('{') && name.endsWith('}') ? name : `{${name}}`,
  ),
])
const generated = computed(() => `PREDICT(${args.value.join(', ')})`)
const source = computed(() => props.expression ?? generated.value)
const latex = computed(() =>
  source.value !== generated.value
    ? mathText(source.value)
    : `\\operatorname{PREDICT}(${args.value.map(mathText).join(', \\allowbreak ')})`,
)

/** 复制当前展示的台账公式表达式并提示结果。 */
async function copy(): Promise<void> {
  if (await copyText(source.value)) toast.success('公式已复制')
  else toast.error('复制失败，请手动选中公式')
}
</script>

<template>
  <div class="dt-predict-formula">
    <MathFormula :latex="latex" :fallback="source" />
    <DtButton
      size="xs"
      variant="ghost"
      icon="copy"
      aria-label="复制台账公式"
      @click="copy"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-predict-formula {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-title);
  font-size: var(--font-size-body);
  .dt-math-formula {
    overflow-x: auto;
    padding-block: 0.25rem;
  }
}
</style>
