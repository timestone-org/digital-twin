<script setup lang="ts">
/**
 * @fileoverview 点位表顶上的提示：实时通道断了。
 *
 * ⚠ 不能省：断了不说，最后一批值会一直挂着冒充现值。
 */
import type { CollectSource } from '@dt/contracts'
import PageWarning from '@/components/layout/PageWarning.vue'

defineProps<{
  source: CollectSource
  /** 实时通道此刻是否连着。 */
  isConnected: boolean
}>()
</script>

<template>
  <PageWarning
    v-if="!isConnected"
    title="点位数据可能已过期"
    message="实时通道未连接，点位表中的「实时值」可能不是现值。"
  />
</template>
