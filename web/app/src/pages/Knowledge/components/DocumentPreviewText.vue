<script setup lang="ts">
/** @fileoverview 知识库原件的文本类预览组件，支持纯文本、日志、JSON 与 Markdown 展示。 */
import { computed } from 'vue'
import { DtMarkdown } from '@dt/ui'

const props = defineProps<{
  text: string
  kind: 'markdown' | 'text' | 'json'
}>()

const JSON_INDENT = 2 // JSON 格式化缩进空格数

const shown = computed(() =>
  props.kind === 'json' ? prettyJson(props.text) : props.text,
)

/**
 * 格式化 JSON 文本，解析失败时返回原文。
 * @param text 原始文本内容
 */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, JSON_INDENT)
  } catch {
    return text
  }
}
</script>

<template>
  <div class="doc-text">
    <DtMarkdown v-if="props.kind === 'markdown'" :text="props.text" />
    <pre v-else>{{ shown }}</pre>
  </div>
</template>

<style scoped lang="scss">
.doc-text {
  min-height: 0;
  flex: 1;
  padding: 16px 20px;
  overflow: auto;
  background: var(--surface-panel);

  pre {
    margin: 0;
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}
</style>
