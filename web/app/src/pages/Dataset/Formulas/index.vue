<script setup lang="ts">
/** @fileoverview 公式库管理页面，提供可复用公式的查询、分组展示、增删改、启停、恢复预设与引用反查。 */
import { computed, onMounted, ref } from 'vue'
import type { DatasetFormulaDef, DtSegmentedOption } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtIcon,
  DtInput,
  DtNotice,
  DtPageState,
  DtSegmented,
} from '@dt/ui'

import * as formulas from '@/api/datasetFormulas'
import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { useAsyncList } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { listEmptyState } from '@/utils/listEmpty'
import FormulaFormDialog from './components/FormulaFormDialog.vue'
import FormulaGroupCard from './components/FormulaGroupCard.vue'
import FormulaUsagesDialog from './components/FormulaUsagesDialog.vue'
import { groupFormulas } from './scripts/formulaView'
import { useFormulaOps } from './scripts/useFormulaOps'
import { useFormulaUsages } from './scripts/useFormulaUsages'

// 页面顶部公式修改影响提示
const PAGE_HINT =
  '修改公式会影响所有引用该公式的台账列。修改前请先查看引用范围。历史数据需在相应台账中重算后才会更新。'

// 列表展示模式选项
const VIEW_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'table', label: '表格视图', icon: 'table', iconOnly: true },
  { value: 'card', label: '卡片视图', icon: 'layout-grid', iconOnly: true },
]

// 暂无公式时的空状态文案
const BLANK_EMPTY = {
  title: '暂无可用公式',
  hint: '可创建供多个台账列复用的公式。系统预设公式也会在此列出。',
}

const keyword = ref('')
const view = useViewMode('dataset-formulas')

const list = useAsyncList<DatasetFormulaDef>(async () => {
  const items = await formulas.listDatasetFormulas()
  return { items, page: 1, size: items.length, total: items.length }
})

const ops = useFormulaOps(() => list.reload())
const usages = useFormulaUsages()

const groups = computed(() => groupFormulas(list.items.value, keyword.value))

const emptyState = computed(() =>
  listEmptyState({
    isFiltered: keyword.value.trim() !== '',
    subject: '公式',
    keyword: keyword.value,
    blank: BLANK_EMPTY,
  }),
)

onMounted(() => {
  void list.reload()
})
</script>

<template>
  <AppShell title="公式库" subtitle="在台账列中使用 @标识(实参) 调用公式">
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.formulaManage]" explain>
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          icon="plus"
          @click="ops.openCreate"
        >
          新建公式
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <p class="text-xs leading-relaxed text-text-secondary">
        {{ PAGE_HINT }}
      </p>

      <DtNotice v-if="ops.blocked.value" intent="danger" icon="alert-triangle">
        {{ ops.blocked.value }}
        <DtButton
          variant="ghost"
          intent="neutral"
          size="sm"
          @click="ops.dismissBlocked"
        >
          知道了
        </DtButton>
      </DtNotice>

      <div class="flex flex-wrap items-center gap-3">
        <DtInput
          v-model="keyword"
          class="w-72"
          size="sm"
          type="search"
          placeholder="搜索标识、名称、说明或公式体"
          aria-label="搜索公式"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtSegmented
          v-model="view"
          class="ml-auto"
          :options="VIEW_OPTIONS"
          aria-label="切换展示方式"
        />
      </div>

      <div class="min-h-0 flex-1">
        <DtPageState
          :loading="list.loading.value"
          :error="list.error.value"
          :empty="groups.length === 0"
          :empty-title="emptyState.title"
          :empty-hint="emptyState.hint"
          empty-icon="type"
          @retry="list.reload()"
        >
          <div class="flex h-full min-h-0 flex-col gap-4 overflow-y-auto pr-1">
            <FormulaGroupCard
              v-for="group in groups"
              :key="group.key"
              :title="group.label"
              :items="group.items"
              :view="view"
              @usages="usages.open($event)"
              @edit="ops.openEdit($event)"
              @toggle="ops.toggleEnabled($event)"
              @restore="ops.restorePreset($event)"
              @remove="ops.removeFormula($event)"
            />
          </div>
        </DtPageState>
      </div>
    </div>

    <FormulaFormDialog
      v-model="ops.isFormOpen.value"
      :formula="ops.editing.value"
      @saved="ops.afterSaved($event)"
    />

    <FormulaUsagesDialog
      :model-value="usages.target.value !== null"
      :title="usages.target.value?.name ?? ''"
      :rows="usages.rows.value"
      :loading="usages.loading.value"
      :error="usages.error.value"
      @update:model-value="usages.close()"
      @retry="usages.reload()"
    />
  </AppShell>
</template>
