<script setup lang="ts">
/** @fileoverview 台账与建模共用的 LaTeX 公式与 MathML 读屏内容。 */
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { ref, watchPostEffect } from 'vue'

const props = defineProps<{
  latex: string
  fallback: string
  hints?: ReadonlyMap<string, string> | undefined
}>()
const host = ref<HTMLElement | null>(null)

watchPostEffect(() => {
  const target = host.value
  if (!target) return
  try {
    katex.render(props.latex, target, {
      trust: false,
      strict: 'ignore',
      throwOnError: true,
      maxExpand: 1000,
      maxSize: 20,
    })
    if (props.hints) {
      for (const item of target.querySelectorAll<HTMLElement>(
        '.katex-html .text',
      )) {
        const title = props.hints.get(
          (item.textContent ?? '')
            .replaceAll('⋅', '·')
            .replaceAll(' ', ' ')
            .replace(/^【(.+)】$/u, '$1'),
        )
        if (title) item.title = title
      }
    }
  } catch {
    target.textContent = props.fallback
  }
})
</script>

<template>
  <span ref="host" class="dt-math-formula" />
</template>

<style scoped lang="scss">
.dt-math-formula {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  :deep(.katex) {
    font-size: 1.15em;
    white-space: normal;
  }
  :deep(.cjk_fallback) {
    font-family: var(--font-sans);
    font-size: 0.86em;
  }
}
</style>
