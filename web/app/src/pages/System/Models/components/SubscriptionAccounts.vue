<script setup lang="ts">
/** @fileoverview 供应商详情中的订阅账号登录卡片容器。 */
import { DtCard } from '@dt/ui'

import type { SubscriptionAccount } from '../scripts/subscriptions'
import CodexAccountPanel from './CodexAccountPanel.vue'

defineProps<{ accounts: readonly SubscriptionAccount[]; selectedId: string }>()

const emit = defineEmits<{ changed: [] }>()
</script>

<template>
  <DtCard
    v-for="account in accounts"
    v-show="account.ref === selectedId"
    :key="account.ref"
    icon="key-round"
    title="订阅账号"
    class="shrink-0"
  >
    <CodexAccountPanel :provider-ref="account.ref" @changed="emit('changed')" />
  </DtCard>
</template>
