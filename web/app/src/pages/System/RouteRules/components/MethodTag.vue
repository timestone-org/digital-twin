<script setup lang="ts">
/**
 * @fileoverview 路由规则 HTTP 方法标签组件。
 */
import { computed } from 'vue'
import type { HttpMethod } from '@dt/contracts'
import { DtTag } from '@dt/ui'

const props = defineProps<{ method: HttpMethod }>()

const label = computed(() =>
  props.method === '*' ? '任意方法' : `${props.method} 请求`,
)
</script>

<template>
  <DtTag mono :title="label">{{ method }}</DtTag>
</template>
