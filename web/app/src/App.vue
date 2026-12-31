<script setup lang="ts">
/** @fileoverview 应用根组件，负责工作区与嵌入错误视图切换、全局主题及会话宿主挂载。 */
import { DtConfirmHost, DtTipHost, DtToastHost } from '@dt/ui'

import { useGlobalTheme } from '@/composables/useGlobalTheme'
import { useRealtimeSessionBinding } from '@/composables/useRealtimeSessionBinding'
import EmbedError from '@/features/embed/EmbedError.vue'
import AiMcpWriteConfirmHost from '@/components/ai/AiMcpWriteConfirmHost.vue'
import { useEmbedContext } from '@/features/embed/context'
import WorkspaceView from '@/features/workspace/WorkspaceView.vue'

useGlobalTheme()
useRealtimeSessionBinding()
const embed = useEmbedContext()
</script>

<template>
  <EmbedError
    v-if="embed.isEmbedded.value && embed.error.value !== null"
    :message="embed.error.value"
  />
  <WorkspaceView v-else />
  <DtToastHost />
  <DtConfirmHost />
  <AiMcpWriteConfirmHost />
  <DtTipHost />
</template>
