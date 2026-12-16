<script setup lang="ts">
/**
 * @fileoverview 模型特效方案配置台入口：异步委托至统一特效工作台完成多槽位编排。
 */
import type { ModelEffect } from '@dt/contracts'
import { DtSpinner } from '@dt/ui'
import { defineAsyncComponent } from 'vue'

import type { Asset } from '@/api/assets'

const EffectWorkspaceDialog = defineAsyncComponent({
  loader: () => import('./EffectWorkspaceDialog.vue'),
  loadingComponent: DtSpinner,
})

withDefaults(
  defineProps<{
    modelValue: boolean
    asset: Asset
    effect: ModelEffect | null
    returnToModelId?: string | null | undefined
  }>(),
  { returnToModelId: null },
)

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  saved: [effect: ModelEffect]
  returnToModel: []
}>()
</script>

<template>
  <EffectWorkspaceDialog
    v-if="modelValue"
    mode="model"
    :model-value="modelValue"
    :asset="asset"
    :effect="effect"
    :return-to-model-id="returnToModelId"
    can-manage-assets
    @update:model-value="emit('update:modelValue', $event)"
    @saved="emit('saved', $event)"
    @return-to-model="emit('returnToModel')"
  />
</template>
