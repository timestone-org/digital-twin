<script setup lang="ts">
/** @fileoverview Markdown 行内片段渲染组件，支持粗体、斜体、删除线、行内代码与链接。 */
import { computed } from 'vue'

import type { MdSpan } from './inline'
import { markdownRows } from './renderKeys'

const props = defineProps<{ spans: readonly MdSpan[] }>()
const rendered = computed(() => markdownRows(props.spans))
</script>

<template>
  <span class="md-spans">
    <template v-for="{ item: span, key } in rendered" :key="key">
      <code v-if="span.kind === 'code'" class="md-code">{{ span.text }}</code>
      <a
        v-else-if="span.kind === 'link'"
        :href="span.href"
        target="_blank"
        rel="noopener noreferrer"
      >
        <MarkdownSpans :spans="span.spans" />
      </a>
      <strong v-else-if="span.kind === 'strong'">
        <MarkdownSpans :spans="span.spans" />
      </strong>
      <em v-else-if="span.kind === 'em'">
        <MarkdownSpans :spans="span.spans" />
      </em>
      <del v-else-if="span.kind === 'del'">
        <MarkdownSpans :spans="span.spans" />
      </del>
      <template v-else>{{ span.text }}</template>
    </template>
  </span>
</template>

<style scoped lang="scss">
.md-spans {
  display: inline;
}

.md-code {
  padding: 0.05em 0.3em;
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  border: 1px solid var(--border-subtle);
  color: var(--text-title);
  font-family: var(--font-mono, monospace);
  font-size: 0.9em;
  word-break: break-all;
}

a {
  color: var(--accent-on-surface);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
