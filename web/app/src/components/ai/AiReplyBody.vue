<script setup lang="ts">
/** @fileoverview 助手与知识库回复正文展示组件，支持 Markdown 与内嵌流程图渲染。 */
import { DtMarkdown } from '@dt/ui'
import AiMermaidDiagram from '@/components/ai/AiMermaidDiagram.vue'

defineProps<{
  text: string
  streaming?: boolean
}>()
</script>

<template>
  <DtMarkdown :text="text">
    <template #code="{ lang, text: code }">
      <AiMermaidDiagram
        v-if="!streaming && lang.trim().toLowerCase() === 'mermaid'"
        :code="code"
        compact
      />
      <pre v-else class="ai-reply__code" :data-lang="lang"><code>{{
        code
      }}</code></pre>
    </template>
  </DtMarkdown>
</template>

<style scoped lang="scss">
.ai-reply__code {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.5;
}
</style>
