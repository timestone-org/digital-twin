<script setup lang="ts">
/**
 * @fileoverview 配置台「应用到三维模型」子面板：支持正式版直接保存，以及草稿态一键发布并保存。
 */
import type { EffectPluginStatus } from '@dt/contracts'
import { DtButton, DtInput } from '@dt/ui'
import { computed } from 'vue'

import { STATUS_META } from '../scripts/effectPluginHelpers'

const props = withDefaults(
  defineProps<{
    modelName: string | null
    versionStatus: EffectPluginStatus | null
    schemeName: string
    canSave: boolean
    canPublish?: boolean
    saving: boolean
  }>(),
  { canPublish: false },
)

const emit = defineEmits<{
  'update:schemeName': [name: string]
  save: []
  publishAndSave: []
}>()

const isDraftPublishable = computed(
  () =>
    props.modelName !== null &&
    props.versionStatus === 'draft' &&
    props.canPublish,
)

const isReadyStatus = computed(
  () =>
    props.versionStatus === 'published' || props.versionStatus === 'deprecated',
)
</script>

<template>
  <section class="dt-plugin-savebox">
    <h3 class="m-0 text-xs font-semibold text-text-primary">应用到三维模型</h3>
    <p v-if="modelName === null" class="m-0 text-xs text-text-secondary">
      在左侧「预览模型」切换到任意真实三维模型后，可将当前参数一键保存为该模型的特效方案。
    </p>
    <div
      v-else-if="isReadyStatus || isDraftPublishable"
      class="flex flex-col gap-2"
    >
      <DtInput
        :model-value="schemeName"
        label="特效方案名称"
        size="sm"
        placeholder="输入方案名称"
        @update:model-value="emit('update:schemeName', $event)"
      />
      <DtButton
        v-if="isDraftPublishable"
        size="sm"
        icon="check"
        :loading="saving"
        @click="emit('publishAndSave')"
      >
        发布并应用到「{{ modelName }}」
      </DtButton>
      <DtButton
        v-else
        size="sm"
        icon="save"
        :disabled="!canSave"
        :loading="saving"
        @click="emit('save')"
      >
        保存到「{{ modelName }}」
      </DtButton>
    </div>
    <p v-else class="m-0 text-xs text-text-secondary">
      当前版本处于「{{
        versionStatus ? STATUS_META[versionStatus].label : ''
      }}」状态，需发布后才能应用到模型。
    </p>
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
