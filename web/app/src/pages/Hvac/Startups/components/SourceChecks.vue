<script setup lang="ts">
/** @fileoverview 展示逐台分钟源的可用范围和对应的处置入口。 */
import type { StartupSourceCheck } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtNotice } from '@dt/ui'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import PermGuard from '@/components/PermGuard.vue'
import { formatDateTime } from '@/utils/datetime'

const props = defineProps<{
  checks: readonly StartupSourceCheck[] | null
  loading: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const states: Record<StartupSourceCheck['status'], string> = {
  available: '有分钟历史',
  missing_binding: '缺少分钟数据源绑定',
  no_history: '已绑定，没有分钟历史',
  unavailable: 'EMS 暂不可用或读取超时',
  not_checked: '此次未读取',
}
const hasIssue = computed(
  () => props.checks?.some((item) => item.status !== 'available') ?? false,
)
const needsRetry = computed(() => props.checks === null || hasIssue.value)
</script>

<template>
  <details
    v-if="checks?.length"
    class="ml-auto min-w-0 text-xs text-text-secondary open:basis-full"
    :open="hasIssue"
  >
    <summary class="cursor-pointer">
      房间分钟数据源（{{ checks.length }} 台）
    </summary>
    <ul
      class="m-0 mt-2 grid list-none gap-2 rounded-md bg-surface-sunken p-3 lg:grid-cols-2"
    >
      <li
        v-for="item in checks"
        :key="item.ac_unit_id"
        class="flex flex-wrap items-center gap-x-2"
      >
        <strong>{{ item.serial }}</strong>
        <span>{{ states[item.status] }}</span>
        <span v-if="item.available_range"
          >{{ formatDateTime(item.available_range.start) }} 至
          {{ formatDateTime(item.available_range.end) }}</span
        >
        <PermGuard
          v-if="item.status === 'missing_binding'"
          :codes="[PERMISSION_CODES.acManage]"
        >
          <RouterLink
            class="text-accent-on-surface underline"
            :aria-label="`${item.serial} 配置数据与达标`"
            :to="`/hvac/units?configure=${encodeURIComponent(item.ac_unit_id)}`"
            >配置数据与达标</RouterLink
          >
        </PermGuard>
        <RouterLink
          v-if="item.status === 'no_history'"
          class="text-accent-on-surface underline"
          :aria-label="`${item.serial} 核对原始数据时段`"
          :to="`/hvac/ac-units/${encodeURIComponent(item.ac_unit_id)}/data`"
          >核对原始数据时段</RouterLink
        >
      </li>
    </ul>
  </details>
  <DtNotice v-else intent="info">{{
    checks === null ? '尚未取得可用历史范围。' : '房间尚未登记空调。'
  }}</DtNotice>
  <DtButton
    v-if="needsRetry"
    class="self-start"
    size="sm"
    variant="outline"
    :loading="loading"
    @click="emit('retry')"
    >重试读取范围</DtButton
  >
</template>
