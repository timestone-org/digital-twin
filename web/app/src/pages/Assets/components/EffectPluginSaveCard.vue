<script setup lang="ts">
/**
 * @fileoverview 试演台「保存到当前模型特效方案」子面板。
 */
import type { EffectPluginStatus } from '@dt/contracts'
import { DtButton, DtInput } from '@dt/ui'

import { STATUS_META } from '../scripts/effectPluginHelpers'

defineProps<{
  modelName: string | null
  versionStatus: EffectPluginStatus | null
  schemeName: string
  canSave: boolean
  saving: boolean
}>()

const emit = defineEmits<{
  'update:schemeName': [name: string]
  save: []
}>()
</script>

<template>
  <section class="dt-plugin-savebox">
    <h3 class="m-0 text-xs font-semibold text-text-primary">保存到三维模型</h3>
    <p v-if="modelName === null" class="m-0 text-xs text-text-secondary">
      在左侧「预览承载对象」切换到任意真实三维模型后，可将当前参数一键保存为该模型的特效方案。
    </p>
    <p
      v-else-if="
        versionStatus !== 'published' && versionStatus !== 'deprecated'
      "
      class="m-0 text-xs text-text-secondary"
    >
      当前版本处于「{{
        versionStatus ? STATUS_META[versionStatus].label : ''
      }}」状态，请先在「版本与发布」中发布后再保存到模型。
    </p>
    <div v-else class="flex flex-col gap-2">
      <DtInput
        :model-value="schemeName"
        label="特效方案名称"
        size="sm"
        placeholder="输入方案名称"
        @update:model-value="emit('update:schemeName', $event)"
      />
      <DtButton
        size="sm"
        icon="save"
        :disabled="!canSave"
        :loading="saving"
        @click="emit('save')"
      >
        保存到「{{ modelName }}」
      </DtButton>
    </div>
  </section>
</template>

<style scoped lang="scss">
.dt-plugin-savebox {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}
</style>
