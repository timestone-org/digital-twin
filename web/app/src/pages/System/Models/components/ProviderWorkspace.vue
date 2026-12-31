<script setup lang="ts">
/** @fileoverview 左侧供应商列表卡片，右侧供应商详情、订阅账号与登记模型卡片。 */
import { computed, useTemplateRef, watch } from 'vue'
import type { LlmProvider, LlmProviderKind, LlmPurpose } from '@dt/contracts'
import { DtCard, DtEmpty, DtResizableLayout } from '@dt/ui'

import { subscriptionAccounts } from '../scripts/subscriptions'
import ProviderDetails from './ProviderDetails.vue'
import ProviderListPanel from './ProviderListPanel.vue'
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

// 主从工作区左右分栏配置
const PANES = [
  { id: 'providers', label: '供应商列表', size: 1, minSize: 220 },
  { id: 'details', label: '供应商详情', size: 3, minSize: 320 },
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
  <DtResizableLayout
    class="min-h-0 flex-1"
    :panes="PANES"
    :stack-at="1000"
    storage-key="dt.system.models.layout"
  >
    <template #providers>
      <aside
        class="flex h-full min-h-0 min-w-0 flex-col"
        aria-label="供应商列表"
      >
        <ProviderListPanel
          :providers="providers"
          :kinds-by-code="kindsByCode"
          :selected-id="selected?.id ?? null"
          :loading="isLoading"
          :error="error"
          :can-manage="canManage"
          @select="selectedId = $event"
          @retry="emit('retry')"
        />
      </aside>
    </template>

    <template #details>
      <section
        ref="details"
        class="flex h-full min-h-0 min-w-0 flex-col gap-4 overflow-y-auto"
      >
        <ProviderDetails
          v-if="selected && error === null"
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
        <DtCard v-else class="flex min-h-0 flex-1 flex-col justify-center">
          <DtEmpty
            icon="server"
            title="选择一个供应商"
            :hint="
              canManage
                ? '请从左侧选择供应商，或新建供应商后登记模型和分配用途。'
                : '请从左侧选择供应商查看已登记模型。'
            "
          />
        </DtCard>
      </section>
    </template>
  </DtResizableLayout>
</template>
