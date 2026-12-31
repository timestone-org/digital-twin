<script setup lang="ts">
/**
 * @fileoverview 关机事件列表。游标翻页，被人工排除的行置灰保留、不移除。
 */
import type { DtDataColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtDataView, DtIconButton, DtPagination, DtTag } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import type { ShutdownEpisodeRow } from '../scripts/shutdownView'

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'started', label: '全停时刻', width: '10.25rem', card: 'title' },
  { key: 'combination', label: '停前组合', width: '13%', card: 'meta' },
  { key: 'lossDuration', label: '首次失标', width: '5.25rem', align: 'right' },
  { key: 'holdDuration', label: '维持达标', width: '5.25rem', align: 'right' },
  { key: 'predicted', label: '预测失标', width: '6rem', align: 'right' },
  { key: 'outcome', label: '结果', width: '7.5rem' },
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
  rows: readonly ShutdownEpisodeRow[]
  loading: boolean
  page: number
  size: number
  hasNext: boolean
  error: string | null
}>()

const emit = defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  retry: []
  inspect: [row: ShutdownEpisodeRow]
  exclude: [row: ShutdownEpisodeRow]
  restore: [row: ShutdownEpisodeRow]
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
      :layout="{ toggle: false, minWidth: '52rem', fixedLayout: true }"
      :empty="{
        title: '当前房间暂无关机事件',
        hint: '请切换房间或执行关机事件抽取。',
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
      <template #cell-lossDuration="{ row }">
        <span
          class="whitespace-nowrap tabular-nums"
          :class="{ 'opacity-50': row.isExcluded }"
        >
          {{ row.lossDuration }}
        </span>
      </template>
      <template #cell-holdDuration="{ row }">
        <span
          class="whitespace-nowrap tabular-nums"
          :class="{ 'opacity-50': row.isExcluded }"
        >
          {{ row.holdDuration }}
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
            label="曲线"
            tooltip="查看关机曲线"
            @click="emit('inspect', row)"
          />
          <PermGuard :codes="[PERMISSION_CODES.acManage]">
            <DtIconButton
              v-if="row.isExcluded"
              icon="undo"
              label="撤销排除"
              tooltip="撤销排除，允许本次事件参与训练"
              @click="emit('restore', row)"
            />
            <DtIconButton
              v-else
              icon="ban"
              label="排除"
              tooltip="从训练中排除本次关机事件"
              intent="danger"
              @click="emit('exclude', row)"
            />
          </PermGuard>
        </div>
      </template>
      <template #pagination>
        <DtPagination
          class="dt-data-view__pager shrink-0"
          aria-label="关机事件翻页"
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
