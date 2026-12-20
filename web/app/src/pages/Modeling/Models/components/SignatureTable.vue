<script setup lang="ts">
/** @fileoverview 展示模型版本调用所需的输入字段契约表。 */
import type { DtDataColumn, ModelingSignatureInput } from '@dt/contracts'
import { DtDataView, DtTag } from '@dt/ui'
import { computed } from 'vue'

// 输入字段表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'label', label: '输入字段名称', card: 'title' },
  { key: 'key', label: '字段标识', width: '12rem' },
  { key: 'dtype', label: '类型', width: '6rem' },
  { key: 'unit', label: '单位', width: '6rem' },
  { key: 'required', label: '必填', width: '9rem' },
]

// 输入字段表空状态文案
const EMPTY = {
  title: '当前版本缺少输入字段定义',
  hint: '请重新训练工作流并发布模型版本，以获取完整的输入字段定义。',
}

const props = defineProps<{ rows: readonly ModelingSignatureInput[] }>()

const listed = computed(() =>
  props.rows.map((row) => ({ ...row, id: row.key })),
)
</script>

<template>
  <DtDataView
    view="table"
    :columns="COLUMNS"
    :rows="listed"
    :empty="EMPTY"
    :layout="{ fixedLayout: true, minWidth: '44rem' }"
  >
    <template #cell-label="{ row }">
      <span class="block truncate" :title="row.label">{{ row.label }}</span>
    </template>
    <template #cell-key="{ row }">
      <code class="block truncate" :title="row.key">{{ row.key }}</code>
    </template>
    <template #cell-dtype="{ row }">
      <span class="block truncate" :title="row.dtype">{{ row.dtype }}</span>
    </template>
    <template #cell-unit="{ row }">
      <span class="block truncate" :title="row.unit || '—'">
        {{ row.unit || '—' }}
      </span>
    </template>
    <template #cell-required="{ row }">
      <DtTag v-if="row.is_required" intent="warning" size="sm">必填</DtTag>
      <span
        v-else
        class="dt-ml-sig__fill block truncate"
        :title="`可缺省 → ${row.default_on_missing}`"
      >
        可缺省 → {{ row.default_on_missing }}
      </span>
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-sig {
  &__fill {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }
}

code {
  font-family: var(--font-mono);
}
</style>
