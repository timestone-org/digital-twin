<script setup lang="ts">
/** @fileoverview 孪生编辑器浮层容器，汇总批量建部件、挑点弹窗与助手面板。 */
import type { BulkParts } from '../scripts/useBulkParts'
import type { TwinBindings } from '../scripts/useTwinBindings'
import AiDock from '@/components/ai/AiDock.vue'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'
import type { AiPanel } from '@/composables/useAiPanel'
import BulkPartsDialog from './BulkPartsDialog.vue'

defineProps<{
  bulk: BulkParts
  binding: TwinBindings
  ai: AiPanel
}>()

const emit = defineEmits<{
  'add-parts': [names: readonly string[]]
  'update:bulk-open': [open: boolean]
}>()
</script>

<template>
  <BulkPartsDialog
    :open="bulk.open.value"
    :candidates="bulk.candidates.value"
    @update:open="emit('update:bulk-open', $event)"
    @confirm="emit('add-parts', $event)"
  />

  <PointPickerDialog
    :model-value="binding.pickingFieldKey.value !== null"
    :field-key="binding.pickingLabel.value"
    @update:model-value="binding.closePicker"
    @pick="binding.pickPoint"
  />

  <AiDock
    :ai="ai"
    surface-label="孪生编辑器"
    hint="助手可修改部件与场景配置，也能绑点；所有改动先进入可撤销草稿。"
    :starters="[
      '把选中部件改成半透明，并配置近距点击详情',
      '检查所有部件的显隐、点击和状态染色配置',
      '把选中的这个实体绑到对应的点位',
      '照着 1 号机组，把 2 号机组的点位接一遍',
      '截一张当前场景，讲讲你看到了什么',
    ]"
  />
</template>
