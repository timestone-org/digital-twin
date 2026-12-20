<script setup lang="ts">
/** @fileoverview 公式与模型版本的绑定列表，支持启停、解绑与孤儿绑定标记展示。 */
import type {
  DtDataColumn,
  DtDataViewMode,
  ModelingBinding,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataViewSelection, DtPaginationState } from '@dt/ui'
import { DtIconButton, DtDataView, DtSwitch, DtTag } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

// 绑定列表列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'fx_code', label: '公式编码', card: 'title' },
  { key: 'version', label: '绑的版本', width: '15rem' },
  { key: 'params', label: '形参对应', width: '18rem' },
  { key: 'enabled', label: '启用', width: '6rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '6rem',
    card: 'actions',
  },
]

// 绑定列表空状态文案
const EMPTY = {
  title: '暂无公式绑定',
  hint: '将公式编码绑定到可用的模型版本后，可在台账列中通过 PREDICT() 调用。',
}

const props = defineProps<{
  rows: readonly ModelingBinding[]
  versionLabels: ReadonlyMap<string, string>
  isLoading: boolean
  error: string | null
  pagination: DtPaginationState
  selection?: DtDataViewSelection<ModelingBinding> | undefined
  actionsDisabled?: boolean | undefined
}>()

const view = defineModel<DtDataViewMode>('view', { required: true })

defineEmits<{
  'update:page': [page: number]
  'update:size': [size: number]
  'update:selectedIds': [ids: string[]]
  retry: []
  toggle: [row: ModelingBinding, isOn: boolean]
  unbind: [row: ModelingBinding]
}>()

/**
 * 将绑定的形参映射格式化为按位置排列的展示文本。
 * @param row 公式绑定记录
 */
function paramsOf(row: ModelingBinding): string {
  if (row.param_map.length === 0) return '—'
  return row.param_map.map((item, at) => `${at + 1}→${item.feature}`).join('、')
}
/**
 * 获取绑定对应的模型版本展示名称。
 * @param row 公式绑定记录
 */
function versionLabel(row: ModelingBinding): string {
  if (row.model_name != null && row.model_version != null)
    return `${row.model_name} v${row.model_version}`
  return props.versionLabels.get(row.model_version_id) ?? row.model_version_id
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
      minWidth: '60rem',
      cardColumns: 3,
      cardMinWidth: '20rem',
    }"
    @update:page="$emit('update:page', $event)"
    @update:size="$emit('update:size', $event)"
    @update:selected-ids="$emit('update:selectedIds', $event)"
    @retry="$emit('retry')"
  >
    <template #toolbar><slot name="toolbar" /></template>
    <template #summary>共 {{ props.pagination.total }} 条绑定</template>
    <template #cell-fx_code="{ row }">
      <span class="dt-ml-bindings__code">
        <DtTag mono size="sm" class="max-w-full" :title="row.fx_code">
          <span class="min-w-0 truncate leading-normal">{{ row.fx_code }}</span>
        </DtTag>
        <DtTag v-if="row.is_orphaned" class="shrink-0" intent="danger" size="sm"
          >公式已删</DtTag
        >
      </span>
    </template>
    <template #cell-version="{ row }">
      <span class="dt-ml-bindings__clip" :title="versionLabel(row)">
        {{ versionLabel(row) }}
      </span>
    </template>
    <template #cell-params="{ row }">
      <span class="dt-ml-bindings__clip" :title="paramsOf(row)">
        {{ paramsOf(row) }}
      </span>
    </template>
    <template #cell-enabled="{ row }">
      <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
        <DtSwitch
          :model-value="row.is_enabled"
          aria-label="启用这条绑定"
          :disabled="props.actionsDisabled"
          @update:model-value="$emit('toggle', row, $event)"
        />
        <template #fallback>
          <DtTag :intent="row.is_enabled ? 'success' : 'neutral'" size="sm">
            {{ row.is_enabled ? '启用' : '停用' }}
          </DtTag>
        </template>
      </PermGuard>
    </template>
    <template #cell-actions="{ row }">
      <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
        <DtIconButton
          icon="trash"
          label="解绑"
          tooltip="解除公式绑定"
          intent="danger"
          :disabled="props.actionsDisabled"
          @click="$emit('unbind', row)"
        />
      </PermGuard>
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-bindings {
  &__code {
    display: flex;
    gap: 0.375rem;
    align-items: center;
    min-width: 0;
  }

  &__clip {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
