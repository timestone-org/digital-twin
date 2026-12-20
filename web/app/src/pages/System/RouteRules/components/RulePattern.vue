<script setup lang="ts">
/** @fileoverview 路由规则路径模式展示组件，供表格与卡片视图复用。 */
import { computed } from 'vue'
import type { RouteRule } from '@dt/contracts'

const props = defineProps<{
  rule: RouteRule
  /** 是否换行显示路径模式。 */
  wrap?: boolean
}>()

const tone = computed(() =>
  props.rule.is_enabled ? 'text-text-title' : 'text-text-disabled',
)
</script>

<template>
  <code
    class="min-w-0 font-mono"
    :class="[tone, wrap ? 'break-all' : 'truncate']"
    :title="rule.path_pattern"
    >{{ rule.path_pattern }}</code
  >
</template>
