<script setup lang="ts">
/**
 * @fileoverview 步骤运行结果弹窗，展示节点结果内容并提供全量结果下载入口。
 */
import type { ModelingNodeRun, ModelingOperator } from '@dt/contracts'
import { DtModal, DtPageState } from '@dt/ui'

import ReportBlocks from './ReportBlocks.vue'
import ResultView from './ResultView.vue'

const props = defineProps<{
  /** 当前节点本次运行的详情，为空时展示加载占位。 */
  detail: ModelingNodeRun | null
  labels: Record<string, string>
  operator?: ModelingOperator | undefined
  /** 当前运行标识，用于定位全量结果下载目标。 */
  runId: string | undefined
  nodeId: string | null
  /** 当前步骤运行时的冻结参数快照。 */
  config: Readonly<Record<string, unknown>>
  /** 详情加载失败时的错误提示，空字符串表示未失败。 */
  error: string
}>()

const emit = defineEmits<{ close: []; retry: [] }>()
</script>

<template>
  <DtModal
    :model-value="props.nodeId !== null"
    title="步骤运行结果"
    width="min(72rem, 92vw)"
    @update:model-value="emit('close')"
  >
    <ResultView
      v-if="props.detail !== null"
      :key="`${props.runId ?? ''}:${props.nodeId ?? ''}`"
      :payload="props.detail.preview"
      :labels="props.labels"
      :run-id="props.runId"
      :node-id="props.nodeId ?? undefined"
      :exported-ports="props.detail.exported_ports"
      :report="props.detail.report"
      :is-preview-truncated="props.detail.is_preview_truncated"
      :code="props.detail.operator"
      :config="props.config"
      :operator="props.operator"
    />
    <DtPageState
      v-else-if="props.error"
      :error="props.error"
      :empty="false"
      @retry="emit('retry')"
    />
    <ReportBlocks v-else pending />
  </DtModal>
</template>

<style scoped lang="scss">
.dt-ml-result > :deep(.dt-ml-result__anchors) {
  top: -18px;
  margin: -18px -20px 0;
  padding: calc(18px + 0.25rem) 20px 0.375rem;

  @media (max-width: 640px), (max-height: 600px) {
    top: -12px;
    margin: -12px -12px 0;
    padding: calc(12px + 0.25rem) 12px 0.375rem;
  }
}
</style>
