<script setup lang="ts">
/**
 * @fileoverview 权限码的来历标记：内置 / 自建，表格与卡片共用。
 * ⚠ 非内置也要渲染出来：自建码不被任何端点或路由规则消费，等于装饰品，
 * 这一页的稀有情况恰好就是那个需要被看见的情况。
 */
import { computed } from 'vue'
import { DtTag } from '@dt/ui'

/** 两种来历的文案与提示。 */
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
