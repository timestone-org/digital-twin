<script setup lang="ts">
/** @fileoverview 运行参数数据视图：表格/卡片双呈现、搜索与仅看自定义筛选。 */
import { computed } from 'vue'
import type {
  DtDataColumn,
  DtDataViewEmpty,
  DtDataViewMode,
  RuntimeParamItem,
} from '@dt/contracts'
import {
  DtCard,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtSwitch,
  DtTag,
} from '@dt/ui'

import { listEmptyState } from '@/utils/listEmpty'
import {
  formatParamAudit,
  splitEnvNameSegments,
} from '../scripts/runtimeParamsMeta'
import ParamTierTag from './ParamTierTag.vue'
import ParamValueDisplay from './ParamValueDisplay.vue'
import ParameterCard from './ParameterCard.vue'

/** 运行参数列表展示行数据。 */
interface ParamRow extends RuntimeParamItem {
  id: string
  auditText: string | null
}

const props = defineProps<{
  items: readonly RuntimeParamItem[]
  totalCount: number
  loading: boolean
  error: string | null
  canEdit: boolean
}>()

const view = defineModel<DtDataViewMode>('view', { required: true })
const query = defineModel<string>('query', { required: true })
const overridesOnly = defineModel<boolean>('overridesOnly', { required: true })

const emit = defineEmits<{
  edit: [key: string]
  retry: []
}>()

// 基础列定义
const BASE_COLUMNS: readonly DtDataColumn[] = [
  { key: 'parameter', label: '参数', card: 'title' },
  { key: 'configured', label: '当前生效值', width: '9.5rem' },
  { key: 'baseline', label: '环境默认值', width: '6.5rem' },
  { key: 'timing', label: '生效方式', width: '7.5rem' },
]

// 操作列定义
const ACTION_COLUMNS: readonly DtDataColumn[] = [
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '4.5rem',
    card: 'actions',
  },
]

const columns = computed<readonly DtDataColumn[]>(() =>
  props.canEdit ? [...BASE_COLUMNS, ...ACTION_COLUMNS] : BASE_COLUMNS,
)

const rows = computed<ParamRow[]>(() =>
  props.items.map((item) => ({
    ...item,
    id: item.key,
    auditText: formatParamAudit(item),
  })),
)

const isFiltered = computed(
  () => query.value.trim() !== '' || overridesOnly.value,
)

const emptyState = computed<DtDataViewEmpty>(() => {
  if (overridesOnly.value && query.value.trim() === '') {
    return {
      icon: 'settings',
      title: '暂无已自定义的参数',
      hint: '当前分组的所有参数均跟随部署环境变量，关闭「仅看自定义」可查看全部参数。',
    }
  }
  return listEmptyState({
    isFiltered: isFiltered.value,
    subject: '参数',
    keyword: query.value,
    blank: {
      icon: 'settings',
      title: '暂无可配置参数',
      hint: '当前模块未登记运行期参数。',
    },
  })
})
</script>

<template>
  <DtCard
    icon="table"
    title="参数列表"
    padding="sm"
    class="flex min-h-0 flex-1 flex-col"
  >
    <template #actions>
      <DtTag v-if="!loading && error === null && totalCount > 0" size="sm">
        {{ totalCount }}
      </DtTag>
    </template>

    <DtDataView
      v-model:view="view"
      class="min-h-0 flex-1"
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :error="error"
      :empty="emptyState"
      :layout="{
        fixedLayout: true,
        minWidth: '42.5rem',
        cardColumns: 4,
        cardMinWidth: '21rem',
      }"
      @retry="emit('retry')"
    >
      <template #toolbar>
        <DtInput
          v-model="query"
          class="w-72"
          size="sm"
          type="search"
          aria-label="搜索本组参数"
          placeholder="搜索参数名、环境变量或说明"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtSwitch v-model="overridesOnly" label="仅看自定义" size="sm" />
      </template>

      <template #summary>
        <span class="tabular-nums">
          {{
            isFiltered
              ? `匹配 ${rows.length} / ${totalCount} 项`
              : `共 ${totalCount} 项`
          }}
        </span>
      </template>

      <template #cell-parameter="{ row }">
        <div
          class="flex flex-wrap items-center gap-2 font-medium text-text-primary"
        >
          <span>{{ row.label }}</span>
          <DtTag v-if="row.overridden" size="sm" intent="info">自定义</DtTag>
        </div>
        <code
          class="my-1 block break-words whitespace-normal font-mono text-2xs text-accent-secondary"
          ><template
            v-for="segment in splitEnvNameSegments(row.envName)"
            :key="segment.key"
            >{{ segment.text }}<wbr v-if="segment.hasBreak" /></template
        ></code>
        <p
          class="m-0 text-xs leading-relaxed whitespace-normal text-text-secondary"
        >
          {{ row.hint }}
        </p>
      </template>

      <template #cell-configured="{ row }">
        <div class="flex flex-col items-start gap-1">
          <ParamValueDisplay :item="row" mode="current" />
          <span
            v-if="row.auditText"
            class="break-words whitespace-normal text-2xs text-text-disabled"
          >
            {{ row.auditText }}
          </span>
        </div>
      </template>

      <template #cell-baseline="{ row }">
        <ParamValueDisplay :item="row" mode="default" />
      </template>

      <template #cell-timing="{ row }">
        <ParamTierTag :tier="row.tier" />
      </template>

      <template #cell-actions="{ row }">
        <DtIconButton
          v-if="canEdit"
          intent="primary"
          icon="pencil"
          :label="'编辑' + row.label"
          tooltip="编辑参数"
          @click="emit('edit', row.key)"
        />
      </template>

      <template #card="{ row }">
        <ParameterCard
          :item="row"
          :can-edit="canEdit"
          @edit="emit('edit', $event)"
        />
      </template>
    </DtDataView>
  </DtCard>
</template>
