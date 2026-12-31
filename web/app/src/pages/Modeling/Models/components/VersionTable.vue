<script setup lang="ts">
/** @fileoverview 展示已发布的模型版本列表及其可用状态与操作入口。 */
import type {
  DtDataColumn,
  DtDataViewMode,
  DtMenuItem,
  ModelingVersionSummary,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataViewSelection, DtPaginationState } from '@dt/ui'
import {
  DtButton,
  DtDataView,
  DtDropdownMenu,
  DtIconButton,
  DtTag,
} from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import { formatDateTime } from '@/utils/datetime'
import { algoLabel, taskLabel } from '../../scripts/taskPresentation'

// 模型版本表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '名称', card: 'title' },
  {
    key: 'version',
    label: '版本',
    width: '3.25rem',
    align: 'right',
    card: 'meta',
  },
  { key: 'algo', label: '算法', width: '7.5rem' },
  { key: 'task', label: '模型类型', width: '5rem' },
  { key: 'target_key', label: '目标列', width: '11rem' },
  { key: 'servable', label: '可用于取数', width: '6.5rem' },
  { key: 'created_at', label: '生成时间', width: '10.5rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '13.5rem',
    card: 'actions',
  },
]

// 模型版本空状态文案
const EMPTY = {
  title: '暂无已训练的模型',
  hint: '成功训练后自动保存可服务模型，可直接发布或绑定公式。',
}

const props = defineProps<{
  rows: readonly ModelingVersionSummary[]
  isLoading: boolean
  error: string | null
  pagination: DtPaginationState
  selection?: DtDataViewSelection<ModelingVersionSummary> | undefined
  actionsDisabled?: boolean | undefined
}>()

const view = defineModel<DtDataViewMode>('view', { required: true })

const emit = defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  'update:selectedIds': [ids: string[]]
  retry: []
  detail: [row: ModelingVersionSummary]
  bind: [row: ModelingVersionSummary]
  retire: [row: ModelingVersionSummary]
  rename: [row: ModelingVersionSummary]
  move: [row: ModelingVersionSummary]
  remove: [row: ModelingVersionSummary]
  deploy: [row: ModelingVersionSummary]
}>()

// 更多操作菜单项
const MORE_ITEMS: readonly DtMenuItem[] = [
  { value: 'rename', label: '改名', icon: 'pencil' },
  { value: 'move', label: '移动到文件夹', icon: 'folder' },
  { value: 'retire', label: '下线', icon: 'power-off' },
  { value: 'remove', label: '删除', icon: 'trash', danger: true },
]

/**
 * 分发模型版本的更多操作菜单事件。
 * @param row 目标模型版本
 * @param item 被选中的菜单项
 */
function onMoreAction(row: ModelingVersionSummary, item: DtMenuItem): void {
  if (item.value === 'rename') emit('rename', row)
  else if (item.value === 'move') emit('move', row)
  else if (item.value === 'retire') emit('retire', row)
  else if (item.value === 'remove') emit('remove', row)
}
</script>

<template>
  <DtDataView
    v-model:view="view"
    :columns="COLUMNS"
    :rows="props.rows"
    :loading="props.isLoading"
    :error="props.error"
    :empty="EMPTY"
    :pagination="props.pagination"
    :selection="props.selection"
    :layout="{
      fixedLayout: true,
      minWidth: '68rem',
      cardColumns: 3,
      cardMinWidth: '30rem',
    }"
    @update:page="$emit('update:page', $event)"
    @update:size="$emit('update:size', $event)"
    @update:selected-ids="$emit('update:selectedIds', $event)"
    @retry="$emit('retry')"
  >
    <template #toolbar><slot name="toolbar" /></template>
    <template #summary>共 {{ props.pagination.total }} 条模型</template>
    <template #cell-name="{ row }">
      <span class="block truncate" :title="row.name">{{ row.name }}</span>
    </template>
    <template #cell-version="{ row }">v{{ row.version }}</template>
    <template #cell-algo="{ row }">
      <DtTag size="sm" class="max-w-full" :title="row.algo">
        <span class="min-w-0 truncate leading-normal">{{
          algoLabel(row.algo)
        }}</span>
      </DtTag>
    </template>
    <template #cell-task="{ row }">{{ taskLabel(row.task) }}</template>
    <template #cell-target_key="{ row }">
      <code class="dt-ml-versions__code" :title="row.target_key ?? undefined">
        {{
          row.target_key ??
          (row.task === 'rule_calculation'
            ? '规则计算（无目标列）'
            : '无监督（无目标列）')
        }}
      </code>
    </template>
    <template #cell-servable="{ row }">
      <DtTag v-if="row.is_servable" intent="success" size="sm">可用</DtTag>
      <span v-else class="dt-ml-versions__why max-w-full">
        <DtTag class="shrink-0" intent="danger" size="sm">不可用</DtTag>
        <span
          class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]"
          :title="row.unservable_reason ?? ''"
        >
          {{ row.unservable_reason }}
        </span>
      </span>
    </template>
    <template #cell-created_at="{ row }">
      {{ formatDateTime(row.created_at) }}
    </template>
    <template #cell-actions="{ row }">
      <div class="dt-ml-versions__actions">
        <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
          <DtButton
            variant="ghost"
            size="sm"
            :disabled="props.actionsDisabled || !row.is_servable"
            @click="$emit('deploy', row)"
            >发布模型</DtButton
          >
          <DtButton
            variant="ghost"
            size="sm"
            :disabled="
              props.actionsDisabled ||
              !row.is_servable ||
              row.task === 'rule_calculation'
            "
            @click="$emit('bind', row)"
          >
            绑公式
          </DtButton>
        </PermGuard>
        <DtIconButton
          icon="eye"
          intent="primary"
          label="详情"
          tooltip="查看模型详情"
          @click="$emit('detail', row)"
        />
        <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
          <DtDropdownMenu
            :items="MORE_ITEMS"
            label="模型更多操作"
            size="sm"
            :disabled="props.actionsDisabled"
            @select="onMoreAction(row, $event)"
          />
        </PermGuard>
      </div>
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-versions {
  &__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    align-items: center;
    justify-content: flex-end;

    > .dt-btn {
      padding-inline: 6px;
    }
  }

  &__code {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__why {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    align-items: flex-start;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }
}
</style>
