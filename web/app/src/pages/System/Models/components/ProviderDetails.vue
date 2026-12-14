<script setup lang="ts">
/** @fileoverview 供应商的连接配置、操作和登记模型。 */
import { computed } from 'vue'
import type { LlmProvider, LlmProviderKind, LlmPurpose } from '@dt/contracts'
import { DtButton, DtIcon, DtIconButton, DtTag } from '@dt/ui'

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
  <div class="provider-details">
    <header class="provider-details__header">
      <div class="flex min-w-0 items-start gap-3">
        <span class="provider-details__icon">
          <DtIcon name="server" :size="20" />
        </span>
        <div class="min-w-0">
          <h2 class="provider-details__title">{{ provider.name }}</h2>
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-2xs text-text-secondary">
              {{ kind?.label ?? provider.kind }}
            </span>
            <DtTag
              size="sm"
              :intent="provider.is_enabled ? 'success' : 'neutral'"
            >
              {{ provider.is_enabled ? '启用' : '停用' }}
            </DtTag>
          </div>
        </div>
      </div>

      <div v-if="canManage" class="flex flex-wrap items-center gap-2">
        <DtButton
          v-if="kind?.is_endpoint_required !== false"
          size="sm"
          variant="outline"
          intent="neutral"
          icon="link"
          aria-label="测试连接"
          :loading="probingId === provider.id"
          :disabled="probingId !== null"
          @click="emit('probe')"
        >
          测试连接
        </DtButton>
        <DtButton
          size="sm"
          variant="soft"
          icon="pencil"
          aria-label="编辑"
          @click="emit('edit')"
        >
          编辑
        </DtButton>
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          label="删除"
          @click="emit('remove')"
        />
      </div>
    </header>

    <section
      v-if="provider.base_url || provider.notes"
      class="provider-details__section"
    >
      <h3>连接配置</h3>
      <dl class="provider-details__facts">
        <div v-if="provider.base_url">
          <dt>端点地址</dt>
          <dd class="font-mono">{{ provider.base_url }}</dd>
        </div>
        <div v-if="provider.base_url">
          <dt>API 密钥</dt>
          <dd class="font-mono">{{ provider.api_key_hint || '未配置' }}</dd>
        </div>
        <div v-if="provider.notes">
          <dt>备注</dt>
          <dd>{{ provider.notes }}</dd>
        </div>
      </dl>
    </section>

    <slot />

    <section class="provider-details__section">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3>登记的模型</h3>
        <span class="text-2xs text-text-secondary">
          {{ provider.models.length }} 个模型 ·
          {{ provider.assigned_purposes.length }} 个用途已分配
        </span>
      </div>
      <p
        v-if="provider.models.length === 0"
        class="m-0 text-sm text-text-secondary"
      >
        {{
          canManage
            ? '暂无已登记模型，可在「编辑供应商」中添加。'
            : '暂无已登记模型。'
        }}
      </p>
      <ul v-else class="provider-details__models">
        <li
          v-for="model in provider.models"
          :key="model.name"
          class="provider-details__model"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="provider-details__model-name">{{ model.name }}</span>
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
          <div
            v-if="usagesByModel.has(model.name)"
            class="flex flex-wrap gap-1"
          >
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
    </section>
  </div>
</template>

<style scoped lang="scss">
.provider-details {
  display: grid;
  max-inline-size: 106rem;
  gap: 1.25rem;
  padding: clamp(1rem, 2vw, 1.75rem);
  container-type: inline-size;
}

.provider-details__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  padding-block-end: 1rem;
  border-block-end: 1px solid var(--border-subtle);
}

.provider-details__icon {
  display: grid;
  flex: none;
  width: 2.5rem;
  height: 2.5rem;
  place-items: center;
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--accent-on-surface);
}

.provider-details__title {
  margin: 0 0 0.375rem;
  color: var(--text-title);
  font-size: var(--font-size-page);
  line-height: var(--line-height-heading);
  overflow-wrap: anywhere;
}

.provider-details__section {
  display: grid;
  gap: 0.625rem;

  h3 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }
}

.provider-details__facts,
.provider-details__models {
  display: grid;
  gap: 0.5rem 0.75rem;
  margin: 0;
  padding: 0;
}

.provider-details__facts {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
  max-inline-size: 72rem;

  dt {
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }

  dd {
    margin: 0.25rem 0 0;
    color: var(--text-primary);
    font-size: var(--font-size-body);
    overflow-wrap: anywhere;
  }
}

.provider-details__models {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
  list-style: none;
}

.provider-details__model {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.provider-details__model-name {
  min-width: 0;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-size-body);
  overflow-wrap: anywhere;
}

@container (min-width: 40rem) {
  .provider-details__facts {
    grid-template-columns: minmax(0, 2fr) minmax(6rem, 0.5fr) minmax(0, 1fr);
  }
}
</style>
