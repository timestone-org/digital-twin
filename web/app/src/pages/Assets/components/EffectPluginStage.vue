<script setup lang="ts">
/**
 * @fileoverview 单插件 3D 试演舞台兼容包装组件：委托统一舞台组件渲染单插件预览。
 */
import type { EffectPluginPreviewSpec } from '@dt/contracts'
import type {
  EffectPluginDiagnostic,
  EffectPluginInstanceSpec,
  ModelStructureSnapshot,
  StageCoordTransform,
} from '@dt/three-core'

import EffectWorkspaceStage from './EffectWorkspaceStage.vue'

defineProps<{
  spec: EffectPluginInstanceSpec | null
  previewSpec?: EffectPluginPreviewSpec | undefined
  modelUrl?: string | undefined
  config: Readonly<Record<string, unknown>>
  variables: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  structure: [snapshot: ModelStructureSnapshot]
  diagnostic: [diag: EffectPluginDiagnostic]
  coordTransform: [transform: StageCoordTransform | null]
}>()
</script>

<template>
  <EffectWorkspaceStage
    mode="single"
    :spec="spec"
    :preview-spec="previewSpec"
    :model-url="modelUrl"
    :config="config"
    :variables="variables"
    hide-spatial-controls
    @structure="emit('structure', $event)"
    @diagnostic="emit('diagnostic', $event)"
    @coord-transform="emit('coordTransform', $event)"
  />
</template>
