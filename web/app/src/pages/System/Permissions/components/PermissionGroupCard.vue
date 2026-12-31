<script setup lang="ts">
/** @fileoverview 权限目录分组卡片，按表格或卡片视图展示同组权限项。 */
import type { DtDataColumn, PermissionItem } from '@dt/contracts'
import { DtCard, DtDataView, DtTag } from '@dt/ui'
import type { DtDataViewLayout } from '@dt/ui'

import PermissionCard from './PermissionCard.vue'
import PermissionKindTag from './PermissionKindTag.vue'
import PermissionOriginTag from './PermissionOriginTag.vue'

// 权限分组表格列配置
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '名称', width: '11rem', card: 'title' },
  { key: 'code', label: '权限码', width: '11rem', card: 'meta' },
  { key: 'kind', label: '档位', width: '9rem' },
  { key: 'held', label: '我是否持有', width: '6rem' },
  { key: 'description', label: '说明' },
]

// 权限分组数据视图布局配置
const LAYOUT: DtDataViewLayout = {
  toggle: false,
  fill: false,
  fixedLayout: true,
  minWidth: '50rem',
  cardColumns: 3,
  cardMinWidth: '15rem',
}

defineProps<{
  title: string
  items: readonly PermissionItem[]
  view: 'table' | 'card'
  held: ReadonlySet<string>
}>()
</script>

<template>
  <DtCard :title="title" :subtitle="`${items.length} 个码`" padding="sm">
    <DtDataView :columns="COLUMNS" :rows="items" :view="view" :layout="LAYOUT">
      <template #cell-name="{ row }">
        <span class="block truncate" :title="row.name">{{ row.name }}</span>
      </template>

      <template #cell-code="{ row }">
        <DtTag mono size="sm" class="max-w-full" :title="row.code">
          <span class="min-w-0 truncate leading-normal">{{ row.code }}</span>
        </DtTag>
      </template>

      <template #cell-kind="{ row }">
        <span class="flex flex-wrap items-center gap-1.5">
          <PermissionKindTag :kind="row.kind" />
          <PermissionOriginTag :is-builtin="row.is_builtin" />
        </span>
      </template>

      <template #cell-held="{ row }">
        <DtTag v-if="held.has(row.code)" intent="success">持有</DtTag>
        <span v-else>—</span>
      </template>

      <template #cell-description="{ row }">
        {{ row.description || '—' }}
      </template>

      <template #card="{ row }">
        <PermissionCard :item="row" :held="held.has(row.code)" />
      </template>
    </DtDataView>
  </DtCard>
</template>
