<script setup lang="ts">
/**
 * @fileoverview 右栏：按选中的个数在多选面板 / 属性面板 / 页面面板之间三选一。
 * ⚠ 三者互斥且**必须有一个在**：没选中节点时落到页面面板，而不是留一块空白栏。
 * ⚠ 模板属性里只放函数名，不写多行箭头——嵌套闸的正则会把模板里的 `=>` 算进层数。
 */
import type {
  BindingPayload,
  CardChrome,
  ConfigPreset,
  DashboardNodePayload,
  InteractionRule,
} from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'
import { DtIcon } from '@dt/ui'
import { computed } from 'vue'

import type { AlignKind } from '@/features/dashboard/canvasAlign'
import type {
  EditorGridConfig,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { ConfigPath } from '@/features/dashboard/configPath'
import type { NodeGeometry } from '@/features/dashboard/editorDoc'
import type { SizeMatchMode } from '../scripts/editorArrange'
import { selectionPathOf } from '../scripts/selectionBreadcrumb'
import type { OrderKind } from '../scripts/useEditorInspector'
import type { EditorMetaDraft } from '../scripts/useEditorMeta'
import ChromePanel from './ChromePanel.vue'
import InspectorPane from './InspectorPane.vue'
import MultiSelectPanel from './MultiSelectPanel.vue'

type MetaField = 'name' | 'description' | 'designWidth' | 'designHeight'

const props = defineProps<{
  selectedIds: readonly string[]
  selected: DashboardNodePayload | null
  nodes: readonly DashboardNodePayload[]
  getManifest: GetModuleManifest
  rules: readonly InteractionRule[]
  draft: EditorMetaDraft | null
  snap: SnapConfig
  grid: EditorGridConfig
  alignReady: boolean
  distributeReady: boolean
}>()

const emit = defineEmits<{
  align: [kind: AlignKind]
  distribute: [axis: 'x' | 'y']
  'remove-all': []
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
  'set-field': [key: MetaField, value: string | number | null]
  'set-snap': [patch: Partial<SnapConfig>]
  'set-grid': [patch: Partial<EditorGridConfig>]
  'set-card': [card: CardChrome]
  'set-theme': [id: string | null]
  'set-theme-json': [theme: Record<string, unknown>]
  'select-type': [ids: readonly string[]]
  'size-batch': [mode: SizeMatchMode]
  /** 从路径导航切回画布（null）或选中上级容器节点。 */
  select: [nodeId: string | null]
}>()

const count = computed(() => props.selectedIds.length)

/** 选中集的节点（文档序）；多选面板的清单与批量表单都吃它。 */
const selectedNodes = computed(() => {
  const wanted = new Set(props.selectedIds)
  return props.nodes.filter((node) => wanted.has(node.id))
})

const selectionPath = computed(() =>
  count.value === 1
    ? selectionPathOf(props.nodes, props.selected, props.getManifest)
    : [],
)
const ancestorCrumbs = computed(() => selectionPath.value.slice(0, -1))
const currentCrumb = computed(
  () => selectionPath.value[selectionPath.value.length - 1] ?? null,
)
const canvasSizeText = computed(() =>
  props.draft === null
    ? ''
    : `${props.draft.designWidth} × ${props.draft.designHeight}`,
)

function selectTarget(nodeId: string | null): void {
  emit('select', nodeId)
}

function onDistribute(axis: 'x' | 'y'): void {
  emit('distribute', axis)
}

function onConfig(
  path: ConfigPath,
  value: unknown,
  isContinuous: boolean,
): void {
  emit('config', path, value, isContinuous)
}

function onGeometry(geometry: NodeGeometry, isContinuous: boolean): void {
  emit('geometry', geometry, isContinuous)
}

function onRemoveRow(slotKey: string, rowIndex: number): void {
  emit('removeRow', slotKey, rowIndex)
}

function onSetField(key: MetaField, value: string | number | null): void {
  emit('set-field', key, value)
}

function onSelectType(ids: readonly string[]): void {
  emit('select-type', ids)
}

// 批量显隐与单选的「初始可见」走同一个 visible 事件：页面侧本就写整个选中集
function onVisibleBatch(isVisible: boolean): void {
  emit('visible', isVisible)
}

function onSizeBatch(mode: SizeMatchMode): void {
  emit('size-batch', mode)
}

function onPreset(preset: ConfigPreset): void {
  emit('preset', preset)
}
</script>

<template>
  <section class="flex h-full min-h-0 flex-col gap-2">
    <nav
      class="dt-rail__crumb"
      aria-label="当前选中路径"
      data-test="rail-context"
    >
      <template v-if="count === 0">
        <span class="dt-rail__crumb-active" data-test="rail-current">
          <DtIcon name="layout-template" :size="13" class="shrink-0" />
          <span>画布</span>
        </span>
        <span v-if="canvasSizeText !== ''" class="dt-rail__crumb-size">
          {{ canvasSizeText }}
        </span>
      </template>
      <template v-else>
        <button
          type="button"
          class="dt-rail__crumb-btn shrink-0"
          title="选中画布并配置页面 (Esc)"
          data-test="rail-select-canvas"
          @click="selectTarget(null)"
        >
          <DtIcon name="layout-template" :size="13" class="shrink-0" />
          <span>画布</span>
        </button>
        <template v-if="count === 1">
          <template v-for="crumb in ancestorCrumbs" :key="crumb.id">
            <DtIcon name="chevron-right" :size="12" class="dt-rail__sep" />
            <button
              type="button"
              class="dt-rail__crumb-btn dt-rail__crumb-btn--node"
              :title="`选中父容器：${crumb.label}`"
              data-test="rail-select-ancestor"
              @click="selectTarget(crumb.id)"
            >
              <span class="truncate">{{ crumb.label }}</span>
            </button>
          </template>
          <DtIcon name="chevron-right" :size="12" class="dt-rail__sep" />
          <span
            class="dt-rail__crumb-current truncate"
            :title="currentCrumb?.label ?? '节点'"
            data-test="rail-current"
          >
            {{ currentCrumb?.label ?? '节点' }}
          </span>
        </template>
        <template v-else>
          <DtIcon name="chevron-right" :size="12" class="dt-rail__sep" />
          <span
            class="dt-rail__crumb-current truncate"
            data-test="rail-current"
          >
            已选 {{ count }} 个节点
          </span>
        </template>
      </template>
    </nav>

    <MultiSelectPanel
      v-if="count > 1"
      class="min-h-0 flex-1"
      :selected-nodes="selectedNodes"
      :primary="selected"
      :get-manifest="getManifest"
      :align-ready="alignReady"
      :distribute-ready="distributeReady"
      @align="emit('align', $event)"
      @distribute="onDistribute"
      @remove-all="emit('remove-all')"
      @config="onConfig"
      @preset="onPreset"
      @select-type="onSelectType"
      @visible-batch="onVisibleBatch"
      @size-batch="onSizeBatch"
    />
    <InspectorPane
      v-else-if="count === 1"
      class="min-h-0 flex-1"
      :selected="selected"
      :nodes="nodes"
      :get-manifest="getManifest"
      :rules="rules"
      @config="onConfig"
      @geometry="onGeometry"
      @visible="emit('visible', $event)"
      @rename="emit('rename', $event)"
      @order="emit('order', $event)"
      @preset="emit('preset', $event)"
      @interactions="emit('interactions', $event)"
      @write="emit('write', $event)"
      @drop="emit('drop', $event)"
      @bind="emit('bind', $event)"
      @pick="emit('pick', $event)"
      @add-row="emit('addRow', $event)"
      @remove-row="onRemoveRow"
    />
    <ChromePanel
      v-else
      class="min-h-0 flex-1"
      :draft="draft"
      :snap="snap"
      :grid="grid"
      :nodes="nodes"
      :get-manifest="getManifest"
      @set-field="onSetField"
      @set-snap="emit('set-snap', $event)"
      @set-grid="emit('set-grid', $event)"
      @set-card="emit('set-card', $event)"
      @set-theme="emit('set-theme', $event)"
      @set-theme-json="emit('set-theme-json', $event)"
      @set-interactions="emit('interactions', $event)"
    />
  </section>
</template>

<style scoped lang="scss">
.dt-rail__crumb {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
  min-height: 26px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--font-size-caption);
  overflow: hidden;
}

.dt-rail__crumb-active {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.12);
  color: var(--accent-on-surface);
  font-weight: 600;
}

.dt-rail__crumb-size {
  margin-left: auto;
  color: var(--text-disabled);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dt-rail__crumb-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
  transition:
    color 0.15s ease,
    border-color 0.15s ease,
    background-color 0.15s ease;

  &:hover {
    border-color: var(--border-hover);
    color: var(--accent-on-surface);
    background: rgba(var(--accent-primary-rgb), 0.1);
  }

  &--node {
    max-width: 7rem;
    background: transparent;
  }
}

.dt-rail__sep {
  flex: none;
  color: var(--text-disabled);
}

.dt-rail__crumb-current {
  min-width: 0;
  flex: 1;
  padding: 2px 4px;
  color: var(--text-primary);
  font-weight: 600;
}
</style>
