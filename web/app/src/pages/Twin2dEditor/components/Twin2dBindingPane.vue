<script setup lang="ts">
/**
 * @fileoverview 编辑器右栏数据绑定面板，默认仅展示当前选中实体的绑定行，
 * 支持切换查看全部绑定，并在无读数或存在未保存改动时给出提示。
 */
import type { BindingPayload } from '@dt/contracts'
import {
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_VIEW_BINDINGS,
  twin2dRowCounts,
  twin2dRowLabels,
  twin2dRowsOfEntity,
  type Twin2dConfig,
} from '@dt/twin2d'
import { DtButton, DtNotice, DtTag } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import BindingPanel from '@/components/binding/BindingPanel.vue'
import { TWIN_2D_ENTITY_LABELS } from '../scripts/types'
import type { Twin2dEntityKind, Twin2dSelection } from '../scripts/types'

const props = defineProps<{
  config: Twin2dConfig
  bindings: readonly BindingPayload[]
  selection: Twin2dSelection
  isDirty: boolean
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  drop: [fieldKey: string]
  bind: [fieldKey: string]
  pick: [fieldKey: string]
  removeRow: [slotKey: string, rowIndex: number]
}>()

/** 可按选中范围过滤绑定行的实体类别。 */
type Twin2dBindableKind = Extract<Twin2dEntityKind, 'nodes' | 'edges'>

const BINDABLE_KINDS: readonly Twin2dBindableKind[] = ['nodes', 'edges'] // 支持绑定范围收窄的实体类别

/** 绑定行过滤范围描述。 */
interface Twin2dBindingScope {
  label: string
  rows: Readonly<Record<string, readonly number[]>>
}

/**
 * 计算指定实体在各绑定槽中对应的行号范围。
 * @param config 2D 孪生配置
 * @param kind 实体类别
 * @param id 实体标识
 */
function scopeOf(
  config: Twin2dConfig,
  kind: Twin2dBindableKind,
  id: string,
): Twin2dBindingScope {
  const rows: Record<string, number[]> = {}
  for (const row of twin2dRowsOfEntity(config, id)) {
    const kept = rows[row.slotKey] ?? []
    kept.push(row.index)
    rows[row.slotKey] = kept
  }
  return { label: TWIN_2D_ENTITY_LABELS[kind], rows }
}

const isShowingAll = ref(false)
watch(
  () => props.selection,
  () => {
    isShowingAll.value = false
  },
)

const scope = computed<Twin2dBindingScope | null>(() => {
  const target = props.selection
  if (isShowingAll.value || !('id' in target)) return null
  const kind = BINDABLE_KINDS.find((item) => item === target.kind)
  return kind === undefined ? null : scopeOf(props.config, kind, target.id)
})

const hasNoReadings = computed(() => {
  const target = props.selection
  if (scope.value === null || target.kind !== 'nodes') return false
  const readings = scope.value.rows[TWIN_2D_NODE_BINDING_KEY] ?? []
  return readings.length === 0
})

const rowLabels = computed(() => twin2dRowLabels(props.config))
const rowCounts = computed(() => twin2dRowCounts(props.config))
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col gap-2 p-2"
    data-test="twin2d-binding-pane"
  >
    <div v-if="scope !== null" class="flex shrink-0 items-center gap-2">
      <DtTag size="sm" intent="primary">只看选中的{{ scope.label }}</DtTag>
      <DtButton
        size="sm"
        variant="ghost"
        class="ml-auto"
        data-test="binding-show-all"
        @click="isShowingAll = true"
      >
        显示全部
      </DtButton>
    </div>

    <DtNotice
      v-if="hasNoReadings"
      intent="info"
      icon="alert-circle"
      data-test="binding-no-readings"
    >
      当前节点暂无读数。在「属性」中启用传感器，或在样式中引用读数槽位后，即可配置读数。
    </DtNotice>

    <DtNotice v-if="isDirty" intent="info" icon="alert-circle">
      新增的点位绑定将在保存后生效，系统仅推送已保存绑定的实时数据。
    </DtNotice>

    <BindingPanel
      class="min-h-0 flex-1"
      :specs="TWIN_2D_VIEW_BINDINGS"
      :bindings="bindings"
      :row-labels="rowLabels"
      :row-counts="rowCounts"
      :visible-rows="scope?.rows"
      @write="emit('write', $event)"
      @drop="emit('drop', $event)"
      @bind="emit('bind', $event)"
      @pick="emit('pick', $event)"
      @remove-row="(slotKey, rowIndex) => emit('removeRow', slotKey, rowIndex)"
    />
  </div>
</template>
