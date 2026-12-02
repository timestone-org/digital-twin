<script setup lang="ts">
/** @fileoverview 工作流表格和卡片共用的列表视图。 */
import type {
  DtDataColumn,
  DtDataViewEmpty,
  DtDataViewMode,
  ModelingPipelineSummary,
} from '@dt/contracts'
import { DtDataView, DtIcon, type DtDataViewSelection } from '@dt/ui'
import { RouterLink } from 'vue-router'
import type { AsyncList } from '@/composables/useAsyncList'
import { formatDateTime } from '@/utils/datetime'
import type { WorkflowFolder } from '../scripts/pipelineFolderTree'
import PipelineCard from './PipelineCard.vue'

defineProps<{
  list: AsyncList<ModelingPipelineSummary>
  empty: DtDataViewEmpty
  selection?: DtDataViewSelection<ModelingPipelineSummary> | undefined
  folders: ReadonlyMap<string, WorkflowFolder>
  showFolder: boolean
}>()
const view = defineModel<DtDataViewMode>('view', { required: true })
const emit = defineEmits<{ select: [ids: string[]] }>()

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '工作流', card: 'title' },
  { key: 'node_count', label: '算子', width: '4rem', align: 'right' },
  { key: 'sources', label: '数据来源', width: '7rem' },
  { key: 'updated_at', label: '更新时间', width: '10rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '12.5rem',
    card: 'actions',
  },
]
</script>

<template>
  <DtDataView
    v-model:view="view"
    class="min-h-0 flex-1"
    :columns="COLUMNS"
    :rows="list.items.value"
    :loading="list.loading.value"
    :error="list.error.value"
    :empty="empty"
    :selection="selection"
    :pagination="list.pager.value"
    :layout="{
      fixedLayout: true,
      tableCard: false,
      minWidth: '43rem',
      cardColumns: 3,
      cardMinWidth: '18rem',
    }"
    @retry="void list.reload()"
    @update:page="void list.goToPage($event)"
    @update:size="void list.setSize($event)"
    @update:selected-ids="emit('select', $event)"
  >
    <template #toolbar><slot name="toolbar" /></template>
    <template #card="{ row }">
      <PipelineCard :row="row">
        <template #actions><slot name="actions" :row="row" /></template>
      </PipelineCard>
    </template>
    <template #cell-name="{ row }">
      <div class="dt-ml-list__row">
        <RouterLink
          class="dt-ml-list__link"
          :to="`/modeling/pipelines/${row.id}`"
          :title="row.name"
          >{{ row.name }}</RouterLink
        >
        <div class="dt-ml-list__meta">
          <span class="dt-ml-list__code" :title="row.code">{{ row.code }}</span>
          <span
            v-if="showFolder && row.folder_id && folders.has(row.folder_id)"
            class="dt-ml-list__location"
          >
            <DtIcon name="folder" :size="12" />
            <span>{{ folders.get(row.folder_id)?.name }}</span>
          </span>
        </div>
      </div>
    </template>
    <template #cell-node_count="{ row }">{{ row.node_count }}</template>
    <template #cell-sources="{ row }">
      <span v-if="row.source_table_codes.length === 0">—</span>
      <span v-else class="dt-ml-list__sources">
        {{ row.source_table_codes.join('、') }}
      </span>
    </template>
    <template #cell-updated_at="{ row }">
      {{ formatDateTime(row.updated_at) }}
    </template>
    <template #cell-actions="{ row }">
      <slot name="actions" :row="row" />
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-list {
  &__meta,
  &__location {
    display: flex;
    align-items: center;
  }

  &__row {
    display: grid;
    gap: 0.15rem;
    min-inline-size: 0;
  }

  &__link {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    color: var(--text-primary);
    font-weight: 600;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  &__link:hover {
    color: var(--accent-primary);
    text-decoration: underline;
  }

  &__meta {
    gap: 0.625rem;
    min-inline-size: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }

  &__location {
    gap: 0.2rem;
    min-inline-size: 0;
  }

  &__code {
    font-family: var(--font-mono);
  }

  &__code,
  &__location span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__sources {
    display: block;
    overflow: hidden;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
