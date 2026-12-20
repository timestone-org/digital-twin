<script setup lang="ts">
/**
 * @fileoverview 编辑器顶部状态通知栏，展示版本冲突、加载失败以及无法显示的孤儿节点提示。
 */
import { DtNotice } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

defineProps<{
  conflict: string | null
  error: string | null
  detachedCount: number
}>()
</script>

<template>
  <DtNotice v-if="conflict" intent="danger" icon="alert-triangle">
    {{ conflict }}
  </DtNotice>
  <DtNotice v-else-if="error" intent="danger" icon="alert-circle">
    {{ error }}
  </DtNotice>
  <PageWarning
    v-if="detachedCount > 0"
    title="部分节点无法显示"
    :message="`有 ${detachedCount} 个节点的父节点不存在，它们不会被画出来。`"
  />
</template>
