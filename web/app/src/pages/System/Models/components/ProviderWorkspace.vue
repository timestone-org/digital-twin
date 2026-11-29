<script setup lang="ts">
/** @fileoverview 左侧选择供应商，右侧查看模型与连接配置。 */
import { computed, useTemplateRef, watch } from 'vue'
import type { LlmProvider, LlmProviderKind, LlmPurpose } from '@dt/contracts'
import { DtButton, DtCard, DtPageState, DtResizableLayout } from '@dt/ui'

import { subscriptionAccounts } from '../scripts/subscriptions'
import ProviderDetails from './ProviderDetails.vue'
import SubscriptionAccounts from './SubscriptionAccounts.vue'

const props = defineProps<{
  providers: readonly LlmProvider[]
  kinds: readonly LlmProviderKind[]
  purposes: readonly LlmPurpose[]
  isLoading: boolean
  error: string | null
  probingId: string | null
  canManage: boolean
}>()

const emit = defineEmits<{
  probe: [provider: LlmProvider]
  edit: [provider: LlmProvider]
  remove: [provider: LlmProvider]
  retry: []
  accountChanged: []
}>()

const selectedId = defineModel<string | null>('selectedId', { required: true })
const selected = computed(
  () =>
    props.providers.find((provider) => provider.id === selectedId.value) ??
    props.providers[0],
)
const kindsByCode = computed(
  () => new Map(props.kinds.map((kind) => [kind.code, kind])),
)
const accounts = computed(() =>
  props.canManage ? subscriptionAccounts(props.providers, props.kinds) : [],
)

const PANES = [
  { id: 'providers', label: '供应商列表', size: 1, minSize: 232 },
  { id: 'details', label: '供应商详情', size: 8, minSize: 440 },
]

const details = useTemplateRef('details')
watch(
  () => selected.value?.id,
  () => {
    if (details.value) details.value.scrollTop = 0
  },
)
</script>

<template>
  <DtCard padding="none" class="min-h-0 flex-1 overflow-hidden">
    <DtPageState
      v-if="!selected || error"
      :loading="isLoading && !selected"
      :error="error"
      :empty="!selected"
      empty-title="还没有供应商"
      :empty-hint="canManage ? '新建供应商后，即可登记模型和分配用途。' : ''"
      empty-icon="server"
      @retry="emit('retry')"
    />
    <DtResizableLayout
      v-else
      :panes="PANES"
      :stack-at="700"
      storage-key="dt.system.models.layout"
    >
      <template #providers>
        <aside class="provider-picker" aria-label="供应商列表">
          <div class="provider-picker__header">
            <h2>供应商</h2>
            <span>{{ providers.length }} 家</span>
          </div>
          <div
            class="provider-picker__list"
            role="group"
            aria-label="选择供应商"
          >
            <DtButton
              v-for="provider in providers"
              :key="provider.id"
              :pressed="selected.id === provider.id"
              :title="provider.name"
              :aria-label="provider.name"
              class="provider-picker__item"
              icon="server"
              block
              @click="selectedId = provider.id"
            >
              <span class="provider-picker__name">{{ provider.name }}</span>
              <span class="provider-picker__meta">
                {{ kindsByCode.get(provider.kind)?.label ?? provider.kind }}
                {{ provider.is_enabled ? '' : ' · 已停用' }}
              </span>
            </DtButton>
          </div>
        </aside>
      </template>

      <template #details>
        <div ref="details" class="min-h-0 overflow-y-auto">
          <ProviderDetails
            :provider="selected"
            :kind="kindsByCode.get(selected.kind)"
            :purposes="purposes"
            :probing-id="probingId"
            :can-manage="canManage"
            @probe="emit('probe', selected)"
            @edit="emit('edit', selected)"
            @remove="emit('remove', selected)"
          >
            <SubscriptionAccounts
              v-if="accounts.length"
              :accounts="accounts"
              :selected-id="selected.id"
              @changed="emit('accountChanged')"
            />
          </ProviderDetails>
        </div>
      </template>
    </DtResizableLayout>
  </DtCard>
</template>

<style scoped lang="scss">
.provider-picker {
  display: flex;
  flex-direction: column;
  background: var(--surface-sunken);
}

.provider-picker__header {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 1rem 1rem 0.75rem;
  border-block-end: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);

  h2 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }
}

.provider-picker__list {
  min-height: 0;
  overflow-y: auto;
  display: grid;
  align-content: start;
  gap: 0.25rem;
  padding: 0.5rem;
}

.provider-picker__item {
  justify-content: flex-start;
  min-height: 3.5rem;
  text-align: start;
}

.provider-picker__name,
.provider-picker__meta {
  display: block;
  overflow: hidden;
  line-height: var(--line-height-body);
  text-overflow: ellipsis;
}

.provider-picker__name {
  font-size: var(--font-size-body);
}

.provider-picker__meta {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 400;
}
</style>
