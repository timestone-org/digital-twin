<script setup lang="ts">
/**
 * @fileoverview 右栏点位绑定面板，默认仅展示当前选中实体的绑定行，并支持切换查看全部绑定。
 */
import type { BindingPayload } from '@dt/contracts'
import {
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_VIEW_BINDINGS,
  twinRowCounts,
  twinRowLabels,
  twinRowsOfEntity,
  twinRowsOfModel,
  type TwinConfig,
} from '@dt/twin-config'
import { DtButton, DtNotice, DtTag } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import BindingPanel from '@/components/binding/BindingPanel.vue'
import { TWIN_ENTITY_LABELS, type TwinSelection } from '../scripts/types'

const props = defineProps<{
  config: TwinConfig
  bindings: readonly BindingPayload[]
  /** 当前选中实体，用于筛选其关联绑定。 */
  selection: TwinSelection
  /** 是否存在尚未保存的场景改动。 */
  isDirty: boolean
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  drop: [fieldKey: string]
  bind: [fieldKey: string]
  pick: [fieldKey: string]
  removeRow: [slotKey: string, rowIndex: number]
}>()

const rowLabels = computed(() => twinRowLabels(props.config))
const rowCounts = computed(() => twinRowCounts(props.config))

/** 是否展示当前场景的全部绑定行。 */
const isShowingAll = ref(false)
watch(
  () => props.selection,
  () => {
    isShowingAll.value = false
  },
)

/** 当前选中实体对应的绑定行集合。 */
const ownRows = computed(() => {
  if ('id' in props.selection) {
    return twinRowsOfEntity(
      props.config,
      props.selection.kind,
      props.selection.id,
    )
  }
  if (props.selection.kind === 'model') {
    const rows = twinRowsOfModel(props.config)
    return (rows[TWIN_MODEL_EFFECT_BINDING_KEY]?.length ?? 0) > 0 ? rows : null
  }
  return null
})

/** 当前筛选范围的实体类别名称。 */
const scope = computed(() => {
  if (isShowingAll.value || ownRows.value === null) return null
  const { kind } = props.selection
  if (kind === 'model') return '模型特效'
  return TWIN_ENTITY_LABELS[kind as keyof typeof TWIN_ENTITY_LABELS] ?? '实体'
})

const visibleRows = computed(() =>
  scope.value === null ? undefined : (ownRows.value ?? undefined),
)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2 p-2">
    <div v-if="scope !== null" class="flex shrink-0 items-center gap-2">
      <DtTag size="sm" intent="primary">仅显示选中的{{ scope }}</DtTag>
      <DtButton
        size="sm"
        variant="ghost"
        class="ml-auto"
        @click="isShowingAll = true"
      >
        显示全部
      </DtButton>
    </div>

    <DtNotice v-if="isDirty" intent="info" icon="alert-circle">
      保存场景后，新配置的点位绑定开始接收实时数据。
    </DtNotice>
    <BindingPanel
      class="min-h-0 flex-1"
      :specs="TWIN_VIEW_BINDINGS"
      :bindings="bindings"
      :row-labels="rowLabels"
      :row-counts="rowCounts"
      :visible-rows="visibleRows"
      @write="emit('write', $event)"
      @drop="emit('drop', $event)"
      @bind="emit('bind', $event)"
      @pick="emit('pick', $event)"
      @remove-row="(slotKey, rowIndex) => emit('removeRow', slotKey, rowIndex)"
    />
  </div>
</template>
