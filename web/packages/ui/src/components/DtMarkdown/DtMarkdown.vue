<script setup lang="ts">
/** @fileoverview Markdown 内容渲染组件，将文本或已解析块结构安全渲染为页面节点。 */
import { computed } from 'vue'

import MarkdownTable from './MarkdownTable.vue'
import MarkdownSpans from './MarkdownSpans.vue'
import { parseMarkdown, type MdBlock } from './blocks'
import { markdownRows } from './renderKeys'

const props = defineProps<{
  /** 原文内容；同时提供块列表时忽略。 */
  text?: string
  /** 已解析的块列表。 */
  blocks?: readonly MdBlock[]
}>()

const rendered = computed(() =>
  markdownRows(props.blocks ?? parseMarkdown(props.text ?? '')).map((row) => ({
    ...row,
    items: row.item.kind === 'list' ? markdownRows(row.item.items) : [],
  })),
)

/**
 * 计算降级后的标题标签名。
 * @param level 原始标题层级
 */
function headingTag(level: number): string {
  return `h${String(Math.min(level + 2, 6))}`
}
</script>

<template>
  <div class="md">
    <template v-for="{ item: block, key, items } in rendered" :key="key">
      <component
        :is="headingTag(block.level)"
        v-if="block.kind === 'heading'"
        class="md__heading"
      >
        <MarkdownSpans :spans="block.spans" />
      </component>
      <p v-else-if="block.kind === 'paragraph'" class="md__p">
        <MarkdownSpans :spans="block.spans" />
      </p>
      <slot
        v-else-if="block.kind === 'code'"
        name="code"
        :lang="block.lang"
        :text="block.text"
      >
        <pre
          class="md__pre"
          :data-lang="block.lang"
        ><code>{{ block.text }}</code></pre>
      </slot>
      <hr v-else-if="block.kind === 'rule'" class="md__rule" />
      <MarkdownTable
        v-else-if="block.kind === 'table'"
        :head="block.head"
        :rows="block.rows"
      />
      <blockquote v-else-if="block.kind === 'quote'" class="md__quote">
        <DtMarkdown :blocks="block.blocks" />
      </blockquote>
      <ol v-else-if="block.ordered" class="md__list" :start="block.start">
        <li v-for="one in items" :key="one.key">
          <DtMarkdown :blocks="one.item" />
        </li>
      </ol>
      <ul v-else class="md__list">
        <li v-for="one in items" :key="one.key">
          <DtMarkdown :blocks="one.item" />
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped lang="scss">
.md {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  min-width: 0;
}

.md__p {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.md__heading {
  margin: 0.25rem 0 0;
  color: var(--text-title);
  font-size: 0.9375rem;
  font-weight: 600;
  line-height: 1.4;
}

.md__pre {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  overflow-x: auto;
  font-family: var(--font-mono, monospace);
  font-size: 0.75rem;
  line-height: 1.5;
}

.md__list {
  margin: 0;
  padding-left: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

ol.md__list {
  list-style-type: decimal;
}

ul.md__list {
  list-style-type: disc;
}

.md__quote {
  margin: 0;
  padding: 0.125rem 0 0.125rem 0.625rem;
  border-left: 2px solid var(--border-default);
  color: var(--text-secondary);
}

.md__rule {
  margin: 0.25rem 0;
  border: 0;
  border-top: 1px solid var(--border-subtle);
}
</style>
