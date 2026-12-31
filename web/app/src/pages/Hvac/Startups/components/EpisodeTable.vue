<script setup lang="ts">
/** @fileoverview 开机事件游标分页列表，支持查看曲线、排除与撤销排除操作。 */
import type { DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtDataView, DtIconButton, DtPagination, DtTag } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import type { EpisodeRow } from '../scripts/startupView'

// 开机事件表格列配置
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'started', label: '起始时刻', width: '10.25rem', card: 'title' },
  { key: 'combination', label: '运行组合', width: '14%', card: 'meta' },
  { key: 'duration', label: '达标时长', width: '5.25rem', align: 'right' },
  { key: 'predicted', label: '预测时长', width: '6.25rem', align: 'right' },
  { key: 'outcome', label: '结果', width: '7.25rem' },
  { key: 'state', label: '排除' },
  {
    key: 'actions',
    label: '操作',
    width: '5rem',
    align: 'right',
    card: 'actions',
  },
]

const props = defineProps<{
  rows: readonly EpisodeRow[]
  loading: boolean
  /** 当前页码（从 1 开始）。 */
  page: number
  size: number
  hasNext: boolean
  error: string | null
}>()

const emit = defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  retry: []
  inspect: [row: EpisodeRow]
  exclude: [row: EpisodeRow]
  restore: [row: EpisodeRow]
}>()
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <DtDataView
      class="min-h-0 flex-1"
      view="table"
      :columns="COLUMNS"
      :rows="props.rows"
      :loading="props.loading"
      :error="props.error"
      :layout="{ toggle: false, minWidth: '47rem', fixedLayout: true }"
      :empty="{
        title: '当前房间暂无开机事件',
        hint: '请切换房间或执行开机事件抽取。',
      }"
      @retry="emit('retry')"
    >
      <template #cell-started="{ row }">
        <span
          class="whitespace-nowrap"
          :class="{ 'opacity-50': row.isExcluded }"
        >
          {{ row.started }}
        </span>
      </template>
      <template #cell-combination="{ row }">
        <span
          class="block text-xs leading-5"
          :class="{ 'opacity-50': row.isExcluded }"
          :title="row.combination"
        >
          {{ row.combination }}
        </span>
      </template>
      <template #cell-duration="{ row }">
        <span
          class="whitespace-nowrap tabular-nums"
          :class="{ 'opacity-50': row.isExcluded }"
        >
          {{ row.duration }}
        </span>
      </template>
      <template #cell-predicted="{ row }">
        <span
          class="inline-flex items-center justify-end gap-1 whitespace-nowrap tabular-nums"
          :class="{
            'opacity-50': row.isExcluded,
            'text-text-disabled': row.predictionSource === null,
          }"
          :title="row.predictionHint"
        >
          <span
            v-if="row.predictionSource !== null"
            class="size-1.5 shrink-0 rounded-full"
            :class="
              row.predictionSource === 'recorded'
                ? 'bg-accent-primary'
                : 'bg-state-warning'
            "
          />
          {{ row.predicted }}
        </span>
      </template>
      <template #cell-outcome="{ row }">
        <DtTag size="sm" :intent="row.intent">{{ row.outcome }}</DtTag>
      </template>
      <template #cell-state="{ row }">
        <span
          v-if="row.isExcluded"
          class="block truncate text-xs text-state-warning"
          :title="row.reason"
        >
          已排除 · {{ row.reason }}
        </span>
        <span v-else class="text-xs text-text-disabled">—</span>
      </template>
      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1 whitespace-nowrap">
          <DtIconButton
            icon="chart-line"
            intent="primary"
            label="曲线"
            tooltip="查看开机曲线"
            @click="emit('inspect', row)"
          />
          <PermGuard :codes="[PERMISSION_CODES.acManage]">
            <DtIconButton
              v-if="row.isExcluded"
              icon="undo"
              intent="primary"
              label="撤销排除"
              tooltip="撤销排除，允许本次事件参与训练"
              @click="emit('restore', row)"
            />
            <DtIconButton
              v-else
              icon="ban"
              label="排除"
              tooltip="从训练中排除本次开机事件"
              intent="danger"
              @click="emit('exclude', row)"
            />
          </PermGuard>
        </div>
      </template>
      <template #pagination>
        <DtPagination
          class="dt-data-view__pager shrink-0"
          aria-label="开机事件翻页"
          :page="props.page"
          :size="props.size"
          :cursor="{ count: props.rows.length, hasNext: props.hasNext }"
          :disabled="props.loading"
          @update:page="emit('update:page', $event)"
          @update:size="emit('update:size', $event)"
        />
      </template>
    </DtDataView>
  </div>
</template>
