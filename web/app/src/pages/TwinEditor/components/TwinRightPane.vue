<script setup lang="ts">
/** @fileoverview 孪生编辑器右栏容器，提供属性检查器与绑定面板分页切换。 */
import type { BindingPayload } from '@dt/contracts'
import type { GizmoMode, ModelAnimationEntry } from '@dt/three-core'
import type { TwinConfig, Vec3 } from '@dt/twin-config'
import { DtSegmented } from '@dt/ui'
import { ref } from 'vue'

import type { TwinSelection } from '../scripts/types'
import TwinBindingPane from './TwinBindingPane.vue'
import TwinInspector from './TwinInspector.vue'

defineProps<{
  config: TwinConfig
  selection: TwinSelection
  modelNodes: readonly string[]
  animationClips?: readonly ModelAnimationEntry[] | undefined
  picking: boolean
  roamPreviewing: boolean
  gizmoMode: GizmoMode
  /** 当前坐标基准的世界坐标原点。 */
  frameOrigin: Vec3
  bindings: readonly BindingPayload[]
  isDirty: boolean
}>()

const emit = defineEmits<{
  patch: [Partial<TwinConfig>]
  requestPick: ['node' | 'position']
  cancelPick: []
  captureCamera: [string]
  capturePartView: [string]
  editPartDetailView: [string]
  previewRoam: []
  stopRoamPreview: []
  'update:gizmoMode': [GizmoMode]
  /** 从检查器跳转到指定部件。 */
  selectPart: [partId: string]
  writeBinding: [binding: BindingPayload]
  dropBinding: [fieldKey: string]
  addBinding: [fieldKey: string]
  pickPoint: [fieldKey: string]
  removeBindingRow: [slotKey: string, rowIndex: number]
}>()

/** 右栏分页键。 */
type PaneKey = 'inspect' | 'binding'

// 右栏分页选项卡列表
const TABS = [
  { value: 'inspect', label: '属性' },
  { value: 'binding', label: '绑定' },
] as const

const pane = ref<PaneKey>('inspect')

/**
 * 切换右栏当前分页。
 * @param value 目标分页键
 */
function onTab(value: string): void {
  const found = TABS.find((item) => item.value === value)
  if (found !== undefined) pane.value = found.value
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="shrink-0 p-2">
      <DtSegmented
        :model-value="pane"
        :options="TABS"
        size="sm"
        block
        variant="tabs"
        aria-label="右栏分页"
        @update:model-value="onTab"
      />
    </div>

    <TwinInspector
      v-if="pane === 'inspect'"
      class="min-h-0 flex-1 overflow-y-auto"
      :config="config"
      :selection="selection"
      :model-nodes="modelNodes"
      :animation-clips="animationClips"
      :picking="picking"
      :roam-previewing="roamPreviewing"
      :gizmo-mode="gizmoMode"
      :frame-origin="frameOrigin"
      :bindings="bindings"
      :is-dirty="isDirty"
      @patch="emit('patch', $event)"
      @request-pick="emit('requestPick', $event)"
      @cancel-pick="emit('cancelPick')"
      @capture-camera="emit('captureCamera', $event)"
      @capture-part-view="emit('capturePartView', $event)"
      @edit-part-detail-view="emit('editPartDetailView', $event)"
      @pick-point="emit('pickPoint', $event)"
      @drop-binding="emit('dropBinding', $event)"
      @preview-roam="emit('previewRoam')"
      @stop-roam-preview="emit('stopRoamPreview')"
      @update:gizmo-mode="emit('update:gizmoMode', $event)"
      @select-part="emit('selectPart', $event)"
    />
    <TwinBindingPane
      v-else
      class="min-h-0 flex-1 overflow-y-auto"
      :config="config"
      :bindings="bindings"
      :selection="selection"
      :is-dirty="isDirty"
      @write="emit('writeBinding', $event)"
      @drop="emit('dropBinding', $event)"
      @bind="emit('addBinding', $event)"
      @pick="emit('pickPoint', $event)"
      @remove-row="
        (slotKey, rowIndex) => emit('removeBindingRow', slotKey, rowIndex)
      "
    />
  </div>
</template>
