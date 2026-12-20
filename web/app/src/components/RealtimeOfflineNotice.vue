<script setup lang="ts">
/** @fileoverview 实时通道断开时显示状态提示，连接正常时不渲染内容。 */
import { DtIcon } from '@dt/ui'

import { useRealtimeOffline } from '@/composables/useRealtimeOffline'

const isOffline = useRealtimeOffline()
</script>

<template>
  <div
    v-if="isOffline"
    class="pointer-events-none absolute right-4 top-4 flex items-center gap-2 rounded-md border border-state-warning bg-surface-overlay/85 px-3 py-2 text-sm text-state-warning backdrop-blur-sm"
    role="status"
    data-test="realtime-offline"
  >
    <DtIcon name="alert-triangle" :size="16" />
    <span>实时通道已断开，画面上的数值停在断开前</span>
  </div>
</template>
