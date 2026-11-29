<script setup lang="ts">
/** @fileoverview 供应商详情中的订阅账号登录面板（ADR-0041）。 */
import type { SubscriptionAccount } from '../scripts/subscriptions'
import CodexAccountPanel from './CodexAccountPanel.vue'

defineProps<{ accounts: readonly SubscriptionAccount[]; selectedId: string }>()

const emit = defineEmits<{ changed: [] }>()
</script>

<template>
  <!-- 切换供应商时保留各自正在进行的设备码登录。 -->
  <section
    v-for="account in accounts"
    v-show="account.ref === selectedId"
    :key="account.ref"
    class="account"
  >
    <h3>订阅账号</h3>
    <CodexAccountPanel :provider-ref="account.ref" @changed="emit('changed')" />
  </section>
</template>

<style scoped lang="scss">
.account {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  h3 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }
}
</style>
