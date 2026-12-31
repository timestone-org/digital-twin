<script setup lang="ts">
/** @fileoverview 点位表顶部的实时通道断连提示组件。 */
import type { CollectSource } from '@dt/contracts'
import PageWarning from '@/components/layout/PageWarning.vue'

defineProps<{
  source: CollectSource
  /** 实时通道当前是否连接。 */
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
