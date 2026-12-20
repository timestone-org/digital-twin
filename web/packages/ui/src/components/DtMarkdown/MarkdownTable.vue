<script setup lang="ts">
/** @fileoverview Markdown 表格渲染组件，用于展示正文中的表格块。 */
import { computed } from 'vue'

import MarkdownSpans from './MarkdownSpans.vue'
import type { MdSpan } from './inline'
import { markdownRows } from './renderKeys'

const props = defineProps<{
  head: readonly MdSpan[][]
  rows: readonly MdSpan[][][]
}>()
const columns = computed(() => markdownRows(props.head))
const rendered = computed(() =>
  markdownRows(props.rows).map(({ item, key }) => ({
    key,
    cells: markdownRows(item),
  })),
)
</script>

<template>
  <div class="md-table">
    <table>
      <thead>
        <tr>
          <th v-for="cell in columns" :key="cell.key">
            <MarkdownSpans :spans="cell.item" />
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rendered" :key="row.key">
          <td v-for="cell in row.cells" :key="cell.key">
            <MarkdownSpans :spans="cell.item" />
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped lang="scss">
.md-table {
  overflow-x: auto;
  margin: 0.5rem 0;
}

table {
  border-collapse: collapse;
  width: 100%;
  font-size: 0.8125rem;
}

th,
td {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border-subtle);
  text-align: left;
  white-space: nowrap;
}

th {
  background: var(--surface-raised);
  color: var(--text-title);
  font-weight: 600;
}
</style>
