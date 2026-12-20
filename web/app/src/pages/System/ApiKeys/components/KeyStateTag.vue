<script setup lang="ts">
/** @fileoverview 展示单枚 API 密钥当前状态标签（生效中、已过期或已吊销）。 */
import { computed } from 'vue'
import type { ApiKey } from '@dt/contracts'
import { DtTag } from '@dt/ui'

const props = defineProps<{ apiKey: ApiKey }>()

const state = computed(() => {
  if (props.apiKey.revoked_at !== null) {
    return { intent: 'danger' as const, label: '已吊销' }
  }
  if (!props.apiKey.is_active) {
    return { intent: 'neutral' as const, label: '已过期' }
  }
  return { intent: 'success' as const, label: '生效中' }
})
</script>

<template>
  <DtTag :intent="state.intent">{{ state.label }}</DtTag>
</template>
