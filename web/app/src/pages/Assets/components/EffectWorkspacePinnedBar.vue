<script setup lang="ts">
/**
 * @fileoverview 统一特效工作台右侧置顶操作栏：预览模型切换、方案命名与保存/应用动作。
 */
import { DtButton, DtInput, DtSelect } from '@dt/ui'

withDefaults(
  defineProps<{
    mode: 'single' | 'model'
    modelOptions: readonly { value: string; label: string }[]
    selectedModelId: string
    schemeName: string
    canManageAssets: boolean
    canSave: boolean
    isDraftPublishable?: boolean | undefined
    saving: boolean
    returnToModelId?: string | null | undefined
  }>(),
  { isDraftPublishable: false, returnToModelId: null },
)

const emit = defineEmits<{
  'update:selectedModelId': [id: string]
  'update:schemeName': [name: string]
  save: []
  publishAndSave: []
  returnToModel: []
}>()
</script>

<template>
  <section class="dt-workspace-pinned" aria-label="模型与保存操作栏">
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <DtSelect
        :model-value="selectedModelId"
        label="预览模型"
        :options="modelOptions"
        :disabled="mode === 'model'"
        size="sm"
        @update:model-value="emit('update:selectedModelId', $event)"
      />
      <DtInput
        v-if="canManageAssets || mode === 'model'"
        :model-value="schemeName"
        label="特效方案名称"
        placeholder="输入特效方案名称"
        size="sm"
        @update:model-value="emit('update:schemeName', $event)"
      />
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2">
      <DtButton
        v-if="returnToModelId"
        size="sm"
        variant="outline"
        intent="neutral"
        icon="arrow-left"
        @click="emit('returnToModel')"
      >
        返回模型详情
      </DtButton>
      <span
        v-else-if="
          mode === 'single' && selectedModelId === '' && canManageAssets
        "
        class="text-xs text-text-secondary"
      >
        在「预览模型」选择目标模型后，可一键应用当前特效参数。
      </span>
      <span v-else />

      <div
        v-if="canManageAssets || mode === 'model'"
        class="flex items-center gap-2"
      >
        <DtButton
          v-if="mode === 'single' && isDraftPublishable"
          size="sm"
          icon="check"
          :loading="saving"
          @click="emit('publishAndSave')"
        >
          发布并应用到模型
        </DtButton>
        <DtButton
          v-else-if="mode === 'single'"
          size="sm"
          icon="save"
          :disabled="!canSave"
          :loading="saving"
          @click="emit('save')"
        >
          应用到模型
        </DtButton>
        <DtButton
          v-else
          size="sm"
          icon="save"
          :loading="saving"
          @click="emit('save')"
        >
          保存特效方案
        </DtButton>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.dt-workspace-pinned {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}
</style>
