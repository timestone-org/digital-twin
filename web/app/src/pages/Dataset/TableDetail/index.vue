<script setup lang="ts">
/** @fileoverview 台账详情主页面，展示台账基础信息、分区页签及子路由出口。 */
import { computed, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtPageState, DtTag } from '@dt/ui'

import AiDock from '@/components/ai/AiDock.vue'
import PermGuard from '@/components/PermGuard.vue'
import type { AppTabItem } from '@/components/layout'
import { AppShell, AppTabNav, PageWarning } from '@/components/layout'
import ColumnFormDialog from './components/ColumnFormDialog.vue'
import DatasetBackfill from './components/DatasetBackfill.vue'
import FormulaProposalCard from './components/FormulaProposalCard.vue'
import { collectSummary } from '../scripts/collectSummary'
import { useColumnOps } from './scripts/useColumnOps'
import { useTableAi } from './scripts/useTableAi'
import { useTableDetail } from './scripts/useTableDetail'

const route = useRoute()

const tableId = computed(() => String(route.params.tableId ?? ''))
const detail = useTableDetail(() => tableId.value)
const ops = useColumnOps({
  tableId: () => tableId.value,
  columns: detail.columns,
  setColumns: detail.setColumns,
  reloadColumns: detail.reloadColumns,
})

const ai = useTableAi({
  tableId: () => tableId.value,
  tableName: () => detail.table.value?.name ?? '',
  columns: () => detail.columns.value,
  isFormOpen: ops.isFormOpen,
  openCreate: ops.openCreate,
  openEdit: ops.openEdit,
})

const tabs = computed<AppTabItem[]>(() => [
  {
    key: 'columns',
    label: '列配置',
    icon: 'list-checks',
    to: `/datasets/${tableId.value}/columns`,
  },
  {
    key: 'records',
    label: '数据',
    icon: 'table',
    to: `/datasets/${tableId.value}/records`,
  },
  {
    key: 'trend',
    label: '趋势',
    icon: 'chart-line',
    to: `/datasets/${tableId.value}/trend`,
  },
])

// 判定是否具备台账写权限的权限码列表
const WRITE_CODES: readonly string[] = [
  PERMISSION_CODES.datasetManage,
  PERMISSION_CODES.datasetRecordWrite,
  PERMISSION_CODES.datasetOverride,
  PERMISSION_CODES.datasetBackfill,
]

const isColumnsTab = computed(() => route.name === 'dataset-table-columns')

const collect = computed(() => {
  const table = detail.table.value
  return table === null ? null : collectSummary(table)
})

watch(
  tableId,
  (id) => {
    if (id !== '') void detail.load()
  },
  { immediate: true },
)
</script>

<template>
  <AppShell
    :title="detail.table.value?.name ?? '台账详情'"
    subtitle="列配置 · 数据 · 趋势"
    back-to="/datasets"
    back-label="返回台账列表"
  >
    <template #actions>
      <DtButton
        v-if="detail.columnsError.value && detail.table.value"
        size="sm"
        variant="ghost"
        icon="refresh-cw"
        @click="detail.reloadColumns()"
      >
        重新读取列
      </DtButton>
      <PermGuard
        v-if="isColumnsTab && detail.table.value"
        :codes="[PERMISSION_CODES.datasetManage]"
      >
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="ops.openCreate"
        >
          新增列
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col">
      <DtPageState
        :loading="detail.loading.value"
        :error="detail.error.value"
        :empty="
          detail.table.value === null &&
          !detail.loading.value &&
          detail.error.value === null
        "
        empty-title="台账不存在"
        empty-hint="台账可能已删除，请返回列表核对。"
        @retry="detail.load()"
      >
        <div
          v-if="detail.table.value"
          class="flex h-full min-h-0 flex-col gap-3"
        >
          <div
            class="flex flex-wrap items-center justify-between gap-2 text-xs"
            data-test="table-identity-bar"
          >
            <div class="flex flex-wrap items-center gap-2">
              <DtTag mono size="sm">{{ detail.table.value.code }}</DtTag>
              <DtTag
                size="sm"
                :intent="detail.table.value.is_enabled ? 'success' : 'neutral'"
              >
                {{ detail.table.value.is_enabled ? '启用' : '停用' }}
              </DtTag>
              <PermGuard :codes="WRITE_CODES" mode="any" explain />
              <span class="text-text-secondary">
                {{ detail.columns.value.length }} 列
              </span>
              <span
                v-if="collect"
                class="text-text-secondary"
                :title="collect.hint"
              >
                · {{ collect.label }}
              </span>
            </div>

            <DatasetBackfill :table="detail.table.value" />
          </div>

          <PageWarning
            v-if="detail.columnsError.value"
            title="列已保存，列清单刷新失败"
            :message="detail.columnsError.value"
          />

          <AppTabNav :items="tabs" label="台账详情分区" />

          <RouterView v-slot="{ Component }">
            <component
              :is="Component"
              class="min-h-0 flex-1"
              :table="detail.table.value"
              :columns="detail.columns.value"
              :busy="ops.busy.value"
              @edit="ops.openEdit"
              @remove="ops.removeColumn"
              @move="ops.moveColumn"
            />
          </RouterView>
        </div>
      </DtPageState>
    </div>

    <ColumnFormDialog
      v-model="ops.isFormOpen.value"
      :table-id="tableId"
      :column="ops.editing.value"
      :seed="ai.seed.value"
      @saved="ops.afterSaved($event)"
    />

    <FormulaProposalCard
      v-if="ai.proposal.value"
      :proposal="ai.proposal.value"
      @adopt="ai.adopt"
      @dismiss="ai.dismiss"
    />
    <AiDock
      :ai="ai.panel"
      surface-label="台账详情"
      hint="助手提供公式建议。请核对并确认后再保存。"
      :starters="[
        '帮「综合能耗」这类计算列提一条公式',
        '检查这张表现有公式的口径对不对',
      ]"
    />
  </AppShell>
</template>
