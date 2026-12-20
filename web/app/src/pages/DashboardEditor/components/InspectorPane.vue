<script setup lang="ts">
/**
 * @fileoverview 单选节点时的右侧属性检查面板，按模块能力动态展示通用、专属、绑定与联动页签。
 */
import type {
  BindingPayload,
  BindingRowLabel,
  ConfigPreset,
  DashboardNodePayload,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import { resolveModuleConfig, type GetModuleManifest } from '@dt/runtime'
import { DtEmpty, DtSegmented } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { ConfigPath } from '@/features/dashboard/configPath'
import type { OrderKind } from '../scripts/useEditorInspector'
import {
  layerPositionOf,
  type NodeGeometry,
} from '@/features/dashboard/editorDoc'
import BindingPanel from '@/components/binding/BindingPanel.vue'
import InteractionEditor from './InteractionEditor.vue'
import NodeCommonPanel from './NodeCommonPanel.vue'
import PropertyPanel from './PropertyPanel.vue'

const props = defineProps<{
  selected: DashboardNodePayload | null
  nodes: readonly DashboardNodePayload[]
  getManifest: GetModuleManifest
  rules: readonly InteractionRule[]
}>()

const manifest = computed<ModuleManifest | undefined>(() =>
  props.selected === null
    ? undefined
    : props.getManifest(props.selected.moduleType),
)

const layer = computed(() =>
  props.selected === null
    ? null
    : layerPositionOf(props.nodes, props.selected.id),
)

const emit = defineEmits<{
  config: [path: ConfigPath, value: unknown, isContinuous: boolean]
  geometry: [geometry: NodeGeometry, isContinuous: boolean]
  visible: [isVisible: boolean]
  rename: [name: string]
  order: [kind: OrderKind]
  preset: [preset: ConfigPreset]
  write: [binding: BindingPayload]
  drop: [fieldKey: string]
  bind: [fieldKey: string]
  pick: [fieldKey: string]
  addRow: [slotKey: string]
  removeRow: [slotKey: string, rowIndex: number]
  interactions: [rules: InteractionRule[]]
}>()

/** 属性检查面板的页签键名。 */
type TabKey = 'common' | 'config' | 'binding' | 'interaction'

const hasOwnConfig = computed(() => {
  const found = manifest.value
  if (found === undefined) return false
  return found.configSchema.length > 0 || (found.configPresets ?? []).length > 0
})

const hasBindings = computed(() => (manifest.value?.bindings ?? []).length > 0)

const resolvedConfig = computed(() =>
  props.selected === null
    ? {}
    : resolveModuleConfig(manifest.value, props.selected.configJson),
)

const rowLabels = computed<
  Readonly<Record<string, BindingRowLabel>> | undefined
>(() => {
  const resolve = manifest.value?.bindingRowLabels
  if (resolve === undefined || props.selected === null) return undefined
  return resolve(resolvedConfig.value)
})

const rowCounts = computed<Readonly<Record<string, number>> | undefined>(() => {
  const resolve = manifest.value?.bindingRowCounts
  if (resolve === undefined || props.selected === null) return undefined
  return resolve(resolvedConfig.value)
})

const tabs = computed(() => {
  const items: { value: TabKey; label: string }[] = [
    { value: 'common', label: '通用' },
  ]
  if (hasOwnConfig.value) items.push({ value: 'config', label: '专属' })
  if (hasBindings.value) items.push({ value: 'binding', label: '绑定' })
  items.push({ value: 'interaction', label: '联动' })
  return items
})

const tab = ref<TabKey>('common')

watch(tabs, (next) => {
  if (!next.some((item) => item.value === tab.value)) tab.value = 'common'
})

/**
 * 切换当前激活的属性面板页签。
 * @param value 目标页签键名
 */
function onTab(value: string): void {
  if (
    value === 'common' ||
    value === 'config' ||
    value === 'binding' ||
    value === 'interaction'
  ) {
    tab.value = value
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3">
    <DtEmpty
      v-if="selected === null"
      icon="layout-grid"
      title="未选中节点"
      hint="请在画布或图层树中选择节点。"
    />
    <template v-else>
      <DtSegmented
        :model-value="tab"
        :options="tabs"
        size="sm"
        block
        variant="tabs"
        aria-label="属性面板分页"
        @update:model-value="onTab"
      />

      <NodeCommonPanel
        v-if="tab === 'common'"
        :key="`common-${selected.id}`"
        :node="selected"
        :manifest="manifest"
        :layer="layer"
        @config="(path, value, live) => emit('config', path, value, live)"
        @geometry="(geometry, live) => emit('geometry', geometry, live)"
        @visible="emit('visible', $event)"
        @rename="emit('rename', $event)"
        @order="emit('order', $event)"
      />
      <PropertyPanel
        v-else-if="tab === 'config'"
        :key="`config-${selected.id}`"
        :node="selected"
        :manifest="manifest"
        @config="(path, value, live) => emit('config', path, value, live)"
        @preset="emit('preset', $event)"
      />
      <BindingPanel
        v-else-if="tab === 'binding'"
        :key="`binding-${selected.id}`"
        :specs="manifest?.bindings ?? []"
        :bindings="selected.bindings"
        :row-labels="rowLabels"
        :row-counts="rowCounts"
        @write="emit('write', $event)"
        @drop="emit('drop', $event)"
        @bind="emit('bind', $event)"
        @pick="emit('pick', $event)"
        @add-row="emit('addRow', $event)"
        @remove-row="
          (slotKey, rowIndex) => emit('removeRow', slotKey, rowIndex)
        "
      />
      <InteractionEditor
        v-else
        class="min-h-0 flex-1 overflow-y-auto pr-1"
        :rules="rules"
        :nodes="nodes"
        :get-manifest="getManifest"
        :focus-node-id="selected.id"
        @update:rules="emit('interactions', $event)"
      />
    </template>
  </div>
</template>
