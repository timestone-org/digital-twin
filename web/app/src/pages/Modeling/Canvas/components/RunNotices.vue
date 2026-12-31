<script setup lang="ts">
/**
 * @fileoverview 当前运行状态提示组件，负责展示状态过期警告与自动发布结果提示。
 */
import type { ModelingRun } from '@dt/contracts'
import { DtNotice, useToast } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'
import { watch } from 'vue'

const props = defineProps<{
  run: ModelingRun | null
  /** 无法获取最新运行状态时的原因，为空表示状态是最新的。 */
  staleReason: string | null
}>()

const toast = useToast()

watch(
  () => [props.run?.id, props.run?.publication_status] as const,
  ([id, status], [previousId, previous]) => {
    if (id === previousId && previous === 'pending' && status === 'published')
      toast.success('本次模型已自动发布')
  },
)
</script>

<template>
  <PageWarning
    v-if="props.staleReason"
    title="运行状态可能已过期"
    :message="`无法获取最新运行状态。${props.staleReason}。当前显示上次读取的结果。`"
  />
  <DtNotice v-if="props.run?.publication_status === 'failed'" intent="danger">
    模型训练已完成，自动发布失败：{{
      props.run.publication_error || '原因未知'
    }}。可点右上角「发布本次模型」重新发布。
  </DtNotice>
</template>
