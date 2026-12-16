<script setup lang="ts">
/** @fileoverview 右栏选中供应商的详情头卡片与登记模型卡片。 */
import { computed } from 'vue'
import type { LlmProvider, LlmProviderKind, LlmPurpose } from '@dt/contracts'
import { DtButton, DtCard, DtEmpty, DtIconButton, DtTag } from '@dt/ui'

import { MODEL_KIND_LABELS } from '../scripts/modelLabels'

const props = defineProps<{
  provider: LlmProvider
  kind: LlmProviderKind | undefined
  purposes: readonly LlmPurpose[]
  probingId: string | null
  canManage: boolean
}>()

const emit = defineEmits<{ probe: []; edit: []; remove: [] }>()

const usagesByModel = computed(() => {
  const usages = new Map<string, LlmPurpose[]>()
  for (const purpose of props.purposes) {
    if (
      purpose.provider_id !== props.provider.id ||
      purpose.model_name === null
    )
      continue
    const entries = usages.get(purpose.model_name) ?? []
    entries.push(purpose)
    usages.set(purpose.model_name, entries)
  }
  return usages
})
</script>

<template>
  <DtCard class="shrink-0">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="m-0 truncate text-lg font-semibold" :title="provider.name">
            {{ provider.name }}
          </h2>
          <DtTag
            size="sm"
            :intent="provider.is_enabled ? 'success' : 'neutral'"
          >
            {{ provider.is_enabled ? '启用' : '停用' }}
          </DtTag>
          <DtTag size="sm">
            {{ kind?.label ?? provider.kind }}
          </DtTag>
        </div>
        <p
          v-if="provider.base_url"
          class="m-0 mt-1 truncate font-mono text-xs text-text-secondary"
          :title="provider.base_url"
        >
          {{ provider.base_url }}
        </p>
        <p
          v-if="provider.notes"
          class="m-0 mt-1 text-xs leading-relaxed text-text-secondary"
        >
          {{ provider.notes }}
        </p>
      </div>

      <div v-if="canManage" class="flex shrink-0 flex-wrap items-center gap-2">
        <DtButton
          v-if="kind?.is_endpoint_required !== false"
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="activity"
          aria-label="测试连接"
          :loading="probingId === provider.id"
          :disabled="probingId !== null"
          @click="emit('probe')"
        >
          测试连接
        </DtButton>
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="pencil"
          label="编辑"
          @click="emit('edit')"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          label="删除"
          @click="emit('remove')"
        />
      </div>
    </div>

    <div
      class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border-subtle pt-3 text-xs"
    >
      <span v-if="provider.base_url" class="text-text-secondary">
        API 密钥
        <span class="font-mono text-text-primary">{{
          provider.api_key_hint || '未配置'
        }}</span>
      </span>
      <span class="text-text-secondary">
        登记模型
        <span class="tabular-nums text-text-primary">
          {{ provider.models.length }} 个
        </span>
      </span>
      <span class="text-text-secondary">
        已分配用途
        <span class="tabular-nums text-text-primary">
          {{ provider.assigned_purposes.length }} 个
        </span>
      </span>
    </div>
  </DtCard>

  <slot />

  <DtCard
    icon="layers"
    title="登记的模型"
    class="flex min-h-48 flex-1 flex-col"
  >
    <template #actions>
      <DtTag v-if="provider.models.length !== 0" size="sm">
        {{ provider.models.length }}
      </DtTag>
    </template>

    <DtEmpty
      v-if="provider.models.length === 0"
      class="flex-1"
      icon="layers"
      title="暂无已登记模型"
      :hint="canManage ? '可在「编辑供应商」中添加。' : ''"
    />
    <ul v-else class="provider-models min-h-0 flex-1 overflow-y-auto">
      <li
        v-for="model in provider.models"
        :key="model.name"
        class="provider-models__item"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="provider-models__name">{{ model.name }}</span>
          <DtTag size="sm">{{
            MODEL_KIND_LABELS[model.kind] ?? model.kind
          }}</DtTag>
          <DtTag v-if="model.has_vision" size="sm" intent="info">
            支持图片
          </DtTag>
          <DtTag v-if="model.dimensions !== null" size="sm">
            {{ model.dimensions }} 维
          </DtTag>
        </div>
        <div v-if="usagesByModel.has(model.name)" class="flex flex-wrap gap-1">
          <DtTag
            v-for="purpose in usagesByModel.get(model.name)"
            :key="purpose.purpose"
            size="sm"
            intent="info"
          >
            {{ purpose.label }}
          </DtTag>
        </div>
      </li>
    </ul>
  </DtCard>
</template>

<style scoped lang="scss">
.provider-models {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
  align-content: start;
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.provider-models__item {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--surface-sunken) 40%, transparent);
}

.provider-models__name {
  min-width: 0;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-size-body);
  overflow-wrap: anywhere;
}
</style>
