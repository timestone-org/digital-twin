<script setup lang="ts">
/**
 * @fileoverview 台账列表行与卡片共用的操作入口组件。
 */
import { RouterLink } from 'vue-router'
import type { DatasetTableSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIcon, DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{ table: DatasetTableSummary }>()

const emit = defineEmits<{
  edit: [table: DatasetTableSummary]
  remove: [table: DatasetTableSummary]
}>()

defineOptions({ inheritAttrs: false })
</script>

<template>
  <div v-bind="$attrs" class="flex items-center justify-end gap-1">
    <RouterLink
      :to="`/datasets/${props.table.id}`"
      class="inline-flex h-8 w-8 items-center justify-center rounded-md text-accent-on-surface transition-colors hover:bg-accent-primary/10"
      aria-label="配置列与查看数据"
      title="配置列与查看数据"
    >
      <DtIcon name="list-checks" :size="16" />
    </RouterLink>

    <PermGuard :codes="[PERMISSION_CODES.datasetManage]">
      <DtIconButton
        intent="primary"
        icon="pencil"
        label="编辑台账"
        @click="emit('edit', props.table)"
      />
      <DtIconButton
        intent="danger"
        icon="trash"
        label="删除台账"
        @click="emit('remove', props.table)"
      />
    </PermGuard>
  </div>
</template>
