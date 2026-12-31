<script setup lang="ts">
/** @fileoverview 权限码来历标记，区分内置与自建权限。 */
import { computed } from 'vue'
import { DtTag } from '@dt/ui'

// 权限码来历文案与提示映射
const ORIGIN = {
  builtin: {
    label: '内置',
    intent: 'primary',
    hint: '该权限码由系统维护，同步时恢复为内置定义。',
  },
  custom: {
    label: '自建',
    intent: 'neutral',
    hint: '自建权限码不会自动关联服务端接口或路由规则。',
  },
} as const

const props = defineProps<{ isBuiltin: boolean }>()

const meta = computed(() => (props.isBuiltin ? ORIGIN.builtin : ORIGIN.custom))
</script>

<template>
  <DtTag :intent="meta.intent" :title="meta.hint">{{ meta.label }}</DtTag>
</template>
