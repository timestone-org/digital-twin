<script setup lang="ts">
/**
 * @fileoverview 编辑器左栏容器，在模块库与图层树页签之间切换并转发节点操作事件。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'
import { DtSegmented } from '@dt/ui'
import { ref } from 'vue'

import type { EditorFrame } from '@/features/dashboard/editorLayout'
import LayerTree from './LayerTree.vue'
import ModuleLibrary from './ModuleLibrary.vue'

defineProps<{
  manifests: readonly ModuleManifest[]
  frames: readonly EditorFrame[]
  nodes: readonly DashboardNodePayload[]
  selectedIds: readonly string[]
  getManifest: GetModuleManifest
  design?: DesignSize | undefined
}>()

const emit = defineEmits<{
  add: [manifest: ModuleManifest]
  select: [nodeId: string | null, additive: boolean]
  toggleEditorVisible: [nodeId: string]
  toggleLock: [nodeId: string]
  remove: [nodeId: string]
  rename: [nodeId: string, name: string]
  move: [nodeId: string, parentId: string | null, at?: number]
  center: [nodeId: string]
}>()

// 左栏页签选项
const TABS = [
  { value: 'library', label: '模块库' },
  { value: 'layers', label: '图层' },
]
const tab = ref('library')
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <DtSegmented
      v-model="tab"
      :options="TABS"
      size="sm"
      block
      variant="tabs"
      aria-label="左栏分页"
    />
    <ModuleLibrary
      v-if="tab === 'library'"
      class="min-h-0 flex-1"
      :manifests="manifests"
      @add="emit('add', $event)"
    />
    <LayerTree
      v-else
      class="min-h-0 flex-1 overflow-y-auto"
      :frames="frames"
      :nodes="nodes"
      :selected-ids="selectedIds"
      :get-manifest="getManifest"
      :design="design"
      @select="(nodeId, additive) => emit('select', nodeId, additive)"
      @toggle-editor-visible="emit('toggleEditorVisible', $event)"
      @toggle-lock="emit('toggleLock', $event)"
      @remove="emit('remove', $event)"
      @rename="(nodeId, name) => emit('rename', nodeId, name)"
      @move="(nodeId, parentId, at) => emit('move', nodeId, parentId, at)"
      @center="emit('center', $event)"
    />
  </div>
</template>
