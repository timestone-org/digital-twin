<script setup lang="ts">
/**
 * @fileoverview 跨流水线的运行记录表。
 *
 * ⚠ 失败要**说出原因**：一次运行可能因为取数取不到、也可能因为某个算子的参数
 * 配错了，两者的补救办法完全不同。只标一个「失败」等于让用户去逐个节点找。
 */
import type {
  DtDataColumn,
  DtDataViewMode,
  ModelingRunSummary,
} from '@dt/contracts'
import { DtDataView } from '@dt/ui'
import type { DtDataViewSelection, DtPaginationState } from '@dt/ui'
import { RouterLink } from 'vue-router'

import RunActions from './RunActions.vue'
import RunStatus from './RunStatus.vue'
import { formatDateTime } from '@/utils/datetime'

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'pipeline', label: '工作流', card: 'title' },
  { key: 'status', label: '状态', width: '7.5rem' },
  { key: 'trigger', label: '触发', width: '4.5rem' },
  { key: 'row_count', label: '取到的行数', width: '6rem', align: 'right' },
  { key: 'duration', label: '耗时', width: '5.5rem', align: 'right' },
  { key: 'created_at', label: '发起时间', width: '10rem' },
  { key: 'why', label: '结果摘要' },
  {
    key: 'actions',
    label: '操作',
    width: '11rem',
    align: 'right',
    card: 'actions',
  },
]

const EMPTY = {
  title: '暂无训练记录',
  hint: '打开工作流配置数据和算子，然后点击「开始训练」或「训练并发布」。',
}

const TRIGGER_LABELS: Record<string, string> = {
  manual: '手动',
  api: '接口',
  schedule: '定时',
}

const props = defineProps<{
  rows: readonly ModelingRunSummary[]
  pipelineNames: ReadonlyMap<string, string>
  publishedRunIds: ReadonlySet<string>
  canPublish: boolean
  isLoading: boolean
  error: string | null
  pagination?: DtPaginationState
  selection?: DtDataViewSelection<ModelingRunSummary> | undefined
}>()

const view = defineModel<DtDataViewMode>('view', { required: true })

defineEmits<{
  detail: [row: ModelingRunSummary]
  publish: [row: ModelingRunSummary]
  cancel: [row: ModelingRunSummary]
  remove: [row: ModelingRunSummary]
  'update:page': [page: number]
  'update:size': [size: number]
  'update:selectedIds': [ids: string[]]
  retry: []
}>()

/** 耗时。还没跑完时给空，不显示成 0 秒。 */
function duration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms} 毫秒`
  return `${(ms / 1000).toFixed(1)} 秒`
}

/** 结果摘要：失败或发布失败优先给出原因；成功记录展示产物与创建者，避免整列空白。 */
function summaryOf(row: ModelingRunSummary): {
  text: string
  isError: boolean
} {
  if (row.error_text) return { text: row.error_text, isError: true }
  if (row.publication_status === 'failed' && row.publication_error) {
    return { text: `发布：${row.publication_error}`, isError: true }
  }
  if (row.status === 'succeeded') {
    const base = row.published_version_id
      ? '已保存模型版本'
      : row.is_keeping_frames
        ? '已保留全量结果'
        : '训练已完成'
    const text = row.created_by_name ? `${base} · ${row.created_by_name}` : base
    return { text, isError: false }
  }
  if (row.status === 'cancelled') return { text: '已取消', isError: false }
  if (['pending', 'running', 'cancelling'].includes(row.status)) {
    return { text: '执行中…', isError: false }
  }
  return { text: '', isError: false }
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
      minWidth: '63.5rem',
      cardColumns: 2,
      cardMinWidth: '24rem',
    }"
    @update:page="$emit('update:page', $event)"
    @update:size="$emit('update:size', $event)"
    @update:selected-ids="$emit('update:selectedIds', $event)"
    @retry="$emit('retry')"
  >
    <template #toolbar><slot name="toolbar" /></template>
    <template #summary>
      {{
        props.pagination
          ? `共 ${props.pagination.total} 条记录 · 本页 ${props.rows.length} 条`
          : `本页 ${props.rows.length} 条记录`
      }}
    </template>
    <template v-if="$slots['pagination']" #pagination
      ><slot name="pagination"
    /></template>
    <template #cell-pipeline="{ row }">
      <RouterLink
        class="dt-ml-runs__link block truncate"
        :to="`/modeling/pipelines/${row.pipeline_id}?run_id=${row.id}`"
        :title="
          row.pipeline_name ??
          props.pipelineNames.get(row.pipeline_id) ??
          row.pipeline_id
        "
      >
        {{
          row.pipeline_name ??
          props.pipelineNames.get(row.pipeline_id) ??
          row.pipeline_id
        }}
      </RouterLink>
    </template>
    <template #cell-status="{ row }">
      <RunStatus
        :run="row"
        :is-saved-model="props.publishedRunIds.has(row.id)"
      />
    </template>
    <template #cell-trigger="{ row }">
      {{ TRIGGER_LABELS[row.trigger] ?? row.trigger }}
    </template>
    <template #cell-row_count="{ row }">
      <span :title="row.is_source_truncated ? '取数被行数上限截断过' : ''">
        {{ row.row_count ?? '—' }}{{ row.is_source_truncated ? '+' : '' }}
      </span>
    </template>
    <template #cell-duration="{ row }">{{
      duration(row.duration_ms)
    }}</template>
    <template #cell-created_at="{ row }">
      {{ formatDateTime(row.created_at) }}
    </template>
    <template #cell-why="{ row }">
      <span
        class="dt-ml-runs__why"
        :class="{ 'is-error': summaryOf(row).isError }"
        :title="summaryOf(row).text"
      >
        {{ summaryOf(row).text }}
      </span>
    </template>
    <template #cell-actions="{ row }">
      <RunActions
        :run="row"
        :can-publish="props.canPublish"
        @detail="$emit('detail', $event)"
        @publish="$emit('publish', $event)"
        @cancel="$emit('cancel', $event)"
        @remove="$emit('remove', $event)"
      />
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-runs {
  &__link {
    color: var(--accent-on-surface);
    font-weight: 500;
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  &__why {
    display: block;
    overflow: hidden;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    text-overflow: ellipsis;
    white-space: nowrap;

    &.is-error {
      color: var(--state-danger-on-surface);
    }
  }
}
</style>
