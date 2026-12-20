<script setup lang="ts">
/** @fileoverview 对话时间线上的交互式 Mermaid 流程图卡片。 */
import AiMermaidDiagram from '@/components/ai/AiMermaidDiagram.vue'
import type { DiagramArtifact } from '@/features/knowledgeChat/visualTools'

defineProps<{
  diagram: DiagramArtifact
}>()
</script>

<template>
  <li class="chat-diagram-card" data-test="chat-diagram-card">
    <AiMermaidDiagram :title="diagram.title" :code="diagram.code" />
  </li>
</template>

<style scoped lang="scss">
.chat-diagram-card {
  width: 100%;
  min-width: 0;
  list-style: none;
}
</style>
