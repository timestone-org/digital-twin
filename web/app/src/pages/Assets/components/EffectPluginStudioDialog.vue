<script setup lang="ts">
/**
 * @fileoverview 特效插件试演配置台入口：保持目录边界契约并异步委托至统一特效工作台。
 */
import { DtSpinner } from '@dt/ui'
import { defineAsyncComponent } from 'vue'

const EffectWorkspaceDialog = defineAsyncComponent({
  loader: () => import('./EffectWorkspaceDialog.vue'),
  loadingComponent: DtSpinner,
})

withDefaults(
  defineProps<{
    modelValue: boolean
    pluginId: string | null
    canManagePlugins: boolean
    canManageAssets: boolean
    securityWarnings?: readonly string[] | undefined
  }>(),
  { securityWarnings: () => [] },
)

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  changed: []
  coverUpdated: [pluginId: string, thumbnailUrl: string]
  openModel: [modelId: string]
}>()
</script>

<template>
  <EffectWorkspaceDialog
    v-if="modelValue"
    mode="single"
    :model-value="modelValue"
    :plugin-id="pluginId"
    :can-manage-plugins="canManagePlugins"
    :can-manage-assets="canManageAssets"
    :security-warnings="securityWarnings"
    @update:model-value="emit('update:modelValue', $event)"
    @changed="emit('changed')"
    @cover-updated="(id, url) => emit('coverUpdated', id, url)"
    @open-model="emit('openModel', $event)"
  />
</template>
