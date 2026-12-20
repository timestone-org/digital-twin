<script setup lang="ts">
/** @fileoverview 公式引用反查弹窗，展示引用当前公式的台账列并支持跳转查看。 */
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { RouterLink } from 'vue-router'
import type { DtDataColumn } from '@dt/contracts'
import { DtButton, DtDataView, DtModal, DtTag } from '@dt/ui'
import type { DtDataViewLayout } from '@dt/ui'

import type { FormulaUsageRow } from '../scripts/formulaView'

// 引用反查弹窗顶部说明文案
const USAGES_HINT =
  '公式修改后，以下台账列将按新规则计算。标为「间接」的列通过其他公式引用当前公式，如需解除引用，请修改相应公式。历史记录需在各台账详情页重算后更新。'

// 引用列表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'table_name', label: '台账', width: '12rem', card: 'title' },
  { key: 'column_name', label: '列', width: '10rem', card: 'meta' },
  { key: 'formula', label: '列公式' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
  },
]

// 引用列表视图布局配置
const LAYOUT: DtDataViewLayout = {
  toggle: false,
  fill: false,
  fixedLayout: true,
  minWidth: '38rem',
}

// 无引用时的空状态文案
const EMPTY = {
  title: '暂无台账列引用此公式',
  hint: '当前公式未关联台账列。',
}

const props = defineProps<{
  modelValue: boolean
  title: string
  rows: readonly FormulaUsageRow[]
  loading: boolean
  error: string | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  retry: []
}>()
</script>

<template>
  <DtModal
    :model-value="props.modelValue"
    :title="`引用「${props.title}」的台账列`"
    description="修改后新计算立即生效，历史数据需在对应台账中重算。"
    width="52rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <p class="text-xs leading-relaxed text-text-secondary">
        {{ USAGES_HINT }}
      </p>

      <DtDataView
        :columns="COLUMNS"
        :rows="props.rows"
        view="table"
        :loading="props.loading"
        :error="props.error"
        :empty="EMPTY"
        :layout="LAYOUT"
        @retry="emit('retry')"
      >
        <template #cell-table_name="{ row }">
          <span class="block truncate" :title="row.table_name">
            {{ row.table_name }}
          </span>
        </template>

        <template #cell-column_name="{ row }">
          <span class="flex min-w-0 items-center gap-1">
            <span class="min-w-0 truncate" :title="row.column_name">
              {{ row.column_name }}
            </span>
            <DtTag v-if="!row.is_direct" size="sm" intent="warning">间接</DtTag>
          </span>
        </template>

        <template #cell-formula="{ row }">
          <FormulaDisplay :source="row.formula" />
        </template>

        <template #cell-actions="{ row }">
          <RouterLink
            :to="`/datasets/${row.table_id}`"
            class="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-accent-on-surface transition-colors hover:bg-accent-primary/10 hover:underline"
          >
            去台账
          </RouterLink>
        </template>
      </DtDataView>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
