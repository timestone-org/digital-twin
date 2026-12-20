<script setup lang="ts">
/** @fileoverview 台账数据分区的管理面板，提供时间筛选、记录增删改、人工修正撤销及公式重算入口。 */
import { computed, onMounted, ref, watch } from 'vue'
import type { DatasetColumn, DatasetTable } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtDateTimeInput, DtIconButton } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

import PermGuard from '@/components/PermGuard.vue'
import OverrideBulkDialog from './OverrideBulkDialog.vue'
import RecordFormDialog from './RecordFormDialog.vue'
import RecordTable from './RecordTable.vue'
import {
  isRangeInverted,
  overrideStats,
  type RecordRow,
} from '../scripts/recordView'
import { useRecordOps } from '../scripts/useRecordOps'
import { useRecords } from '../scripts/useRecords'
import { useRecordRefresh } from '../scripts/useRecordRefresh'

const props = defineProps<{
  table: DatasetTable | null
  columns: readonly DatasetColumn[]
  /** 是否存在正在进行的列操作。 */
  busy: boolean
}>()

const records = useRecords(() => props.table?.id ?? '')
const ops = useRecordOps(() => props.table?.id ?? '', records)

const draftSince = ref('')
const draftUntil = ref('')
const rangeError = ref<string | null>(null)
const hasAppliedRange = computed(
  () => records.since.value !== '' || records.until.value !== '',
)
const hasDraftRange = computed(
  () => draftSince.value !== '' || draftUntil.value !== '',
)

const stats = computed(() => overrideStats(props.columns, records.rows.value))
const hasColumn = computed(() => props.columns.length > 0)
const hasFormulaColumn = computed(() =>
  props.columns.some((column) => column.source === 'formula'),
)
const isBusy = computed(
  () => props.busy || ops.busy.value || ops.recomputing.value,
)

useRecordRefresh({
  table: () => props.table,
  records,
  isBusy: () => isBusy.value || ops.isFormOpen.value || ops.isBulkOpen.value,
})

onMounted(() => {
  if (props.table !== null) void records.reload()
})

watch(
  () => props.table?.id ?? '',
  (id) => {
    draftSince.value = ''
    draftUntil.value = ''
    rangeError.value = null
    if (id !== '') void records.reload()
  },
)

/** 校验并应用时间范围筛选。 */
function applyRangeFilter(): void {
  if (isRangeInverted(draftSince.value, draftUntil.value)) {
    rangeError.value = '起始时间不能晚于结束时间'
    return
  }
  rangeError.value = null
  void records.applyRange(draftSince.value, draftUntil.value)
}

/** 清空时间范围筛选并刷新列表。 */
function clearRangeFilter(): void {
  draftSince.value = ''
  draftUntil.value = ''
  rangeError.value = null
  void records.clearRange()
}

/**
 * 撤销指定单元格的人工修正。
 * @param column 目标列定义
 * @param row 目标数据行
 */
function onRevoke(column: DatasetColumn, row: RecordRow): void {
  void ops.revokeCell({
    row,
    columnKey: column.key,
    columnName: column.name,
  })
}
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <PageWarning
      v-if="!hasColumn"
      title="台账缺少列配置"
      message="当前台账尚未配置数据列。请先在「列配置」中添加列，再录入数据或执行计算。"
    />

    <PageWarning
      v-if="records.isStale.value"
      title="公式结果需要重算"
      message="历史行已修改，后续行的 PREV 和时间窗公式仍是按旧数据算的，请重算。"
    />

    <div class="flex flex-wrap items-center gap-2">
      <form
        class="flex flex-wrap items-center gap-1.5"
        data-test="records-range-form"
        @submit.prevent="applyRangeFilter"
      >
        <DtDateTimeInput
          v-model="draftSince"
          class="w-44"
          size="sm"
          aria-label="筛选起始时间"
          placeholder="起始时间"
          data-test="records-range-since"
        />
        <span class="text-xs text-text-disabled">至</span>
        <DtDateTimeInput
          v-model="draftUntil"
          class="w-44"
          size="sm"
          aria-label="筛选结束时间"
          placeholder="结束时间"
          data-test="records-range-until"
        />
        <DtButton
          type="submit"
          size="sm"
          variant="outline"
          intent="neutral"
          :disabled="isBusy"
          data-test="records-range-apply"
        >
          按时间筛选
        </DtButton>
        <DtButton
          v-if="hasAppliedRange || hasDraftRange"
          type="button"
          size="sm"
          variant="ghost"
          intent="neutral"
          :disabled="isBusy"
          data-test="records-range-clear"
          @click="clearRangeFilter"
        >
          清空
        </DtButton>
        <span
          v-if="rangeError"
          role="alert"
          class="text-xs text-state-danger"
          data-test="records-range-error"
        >
          {{ rangeError }}
        </span>
      </form>

      <span v-if="stats.total > 0" class="text-xs text-text-secondary">
        本页有 {{ stats.total }} 格人工修正<template v-if="stats.migration > 0"
          >，其中
          {{ stats.migration }} 格由数据迁移带进来，不是本期的改动</template
        >
      </span>

      <div class="ml-auto flex items-center gap-2">
        <DtIconButton
          variant="ghost"
          intent="neutral"
          size="sm"
          :disabled="isBusy"
          icon="refresh-cw"
          label="刷新数据"
          @click="records.refresh()"
        />
        <PermGuard :codes="[PERMISSION_CODES.datasetOverride]">
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="undo"
            :disabled="isBusy"
            @click="ops.openBulk()"
          >
            批量撤销修正
          </DtButton>
        </PermGuard>
        <PermGuard
          v-if="hasFormulaColumn || records.isStale.value"
          :codes="[PERMISSION_CODES.datasetBackfill]"
        >
          <DtButton
            :variant="records.isStale.value ? 'solid' : 'ghost'"
            :intent="records.isStale.value ? 'primary' : 'neutral'"
            size="sm"
            icon="refresh-cw"
            :disabled="isBusy"
            :loading="ops.recomputing.value"
            @click="ops.recompute()"
          >
            {{
              ops.recomputing.value
                ? '重算中'
                : records.isStale.value
                  ? '立即重算'
                  : '重算公式列'
            }}
          </DtButton>
        </PermGuard>
        <PermGuard :codes="[PERMISSION_CODES.datasetRecordWrite]">
          <DtButton
            size="sm"
            icon="plus"
            :disabled="isBusy || !hasColumn"
            @click="ops.openCreate()"
          >
            录入数据
          </DtButton>
        </PermGuard>
      </div>
    </div>

    <RecordTable
      :rows="records.rows.value"
      :columns="props.columns"
      :loading="records.loading.value"
      :error="records.error.value"
      :page="records.page.value"
      :size="records.size.value"
      :has-next="records.hasNext.value"
      :busy="isBusy"
      @retry="records.refresh()"
      @update:page="records.goToPage"
      @update:size="records.setSize"
      @edit="ops.openEdit($event)"
      @remove="ops.removeRecord($event)"
      @revoke="onRevoke"
    />

    <RecordFormDialog
      v-model="ops.isFormOpen.value"
      :table-id="props.table?.id ?? ''"
      :columns="props.columns"
      :record="ops.editing.value"
      @saved="(message, hasStale) => ops.afterSaved(message, hasStale)"
    />

    <OverrideBulkDialog
      v-model="ops.isBulkOpen.value"
      :table-id="props.table?.id ?? ''"
      :columns="props.columns"
      :range="records.range.value"
      :badged-keys="stats.keys"
      @cleared="ops.afterBulk()"
    />
  </div>
</template>
