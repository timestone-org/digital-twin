<script setup lang="ts">
/** @fileoverview 工作流画布独立的对话与草稿应用入口。 */
import type { ModelingGraph, ModelingRun } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, useToast } from '@dt/ui'
import { computed, ref, watch } from 'vue'
import { AI_ENABLED } from '@/config/app'
import { useAuthStore } from '@/stores/auth'
import { useWorkflowCopilot } from '../scripts/useWorkflowCopilot'
import { useWorkflowOptimization } from '../scripts/useWorkflowOptimization'
import {
  feedbackRun,
  feedbackView,
  type WorkflowCopilotHost,
} from '../scripts/workflowCopilotHost'
import WorkflowCopilotDialog from './WorkflowCopilotDialog.vue'

const props = defineProps<{ host: WorkflowCopilotHost }>()
const auth = useAuthStore()
const toast = useToast()
const isOpen = ref(false)
const isAllowed = computed(
  () =>
    AI_ENABLED &&
    auth.can(
      [PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage],
      'all',
    ),
)

/** 返回当前禁止应用或编辑工作流建议的原因说明。 */
function blocked(): string {
  if (!isAllowed.value) return '当前账号无法应用工作流建议。'
  if (props.host.isReadonly) return '回到工作流编辑后才能应用建议。'
  if (props.host.hasDraft) return '请先应用或关闭当前算子的参数编辑。'
  return ''
}

/**
 * 将建议的节点与连线结构应用到画布草稿。
 * @param next 待应用的工作流图
 */
function applyGraph(next: ModelingGraph): void {
  props.host.page.graph.commit((draft) => {
    draft.nodes = structuredClone(next.nodes)
    draft.edges = structuredClone(next.edges)
  })
  toast.success('已应用到画布草稿，可以运行验证或撤销。')
}

/**
 * 将基准工作流配置恢复到画布草稿。
 * @param base 基准工作流图
 */
function restoreGraph(base: ModelingGraph): void {
  const snapshot = structuredClone(base)
  props.host.page.graph.commit((draft) => {
    draft.format_version = snapshot.format_version
    draft.nodes = snapshot.nodes
    draft.edges = snapshot.edges
    if (snapshot.observations === undefined) delete draft.observations
    else draft.observations = snapshot.observations
  })
  toast.success('已恢复基准配置到画布草稿。')
}

const copilot = useWorkflowCopilot(
  () => ({
    pipelineId: props.host.pipelineId,
    graph: props.host.page.graph.graph.value,
    operators: props.host.page.operatorMap.value,
    feedback: feedbackRun(props.host),
    baselineRunId: optimization.baseline.value?.run.id,
    applyBlockReason: blocked(),
  }),
  applyGraph,
)

/**
 * 基于指定运行结果发起工作流诊断或优化分析。
 * @param run 待分析的运行记录
 * @param baselineRunId 对比基准运行标识
 * @param metric 优先比较的评估指标
 */
function analyzeRun(
  run: ModelingRun,
  baselineRunId: string | undefined,
  metric: string | undefined,
): Promise<void> {
  const intent =
    run.status === 'failed'
      ? '按执行顺序诊断这次运行，定位第一个有证据的失败算子，保留不受影响的步骤，并提出可复跑的修正。'
      : '逐步检查这次运行的算子结果，找出最值得优先验证的改进，保留当前分析目标和评估口径。'
  const criterion = metric ? ` 优先比较 ${metric}。` : ''
  return copilot.submit(intent + criterion, { run, baselineRunId })
}

const optimization = useWorkflowOptimization({
  source: () => props.host,
  isOpen: () => isOpen.value,
  canRun: () =>
    isAllowed.value && auth.can([PERMISSION_CODES.modelingRun], 'all'),
  editBlockReason: blocked,
  isAnalyzing: () => copilot.isLoading.value,
  onAnalyze: analyzeRun,
  onRestore: restoreGraph,
})

const context = computed(() => ({
  nodeCount: props.host.page.graph.graph.value.nodes.length,
  edgeCount: props.host.page.graph.graph.value.edges.length,
  feedback: feedbackView(props.host, feedbackRun(props.host)),
  includeFeedback: copilot.includeFeedback.value,
}))

watch(isAllowed, (value) => {
  if (value) return
  isOpen.value = false
  copilot.reset()
  optimization.reset()
})

/** 关闭工作流助手弹窗并取消进行中的请求。 */
function close(): void {
  isOpen.value = false
  copilot.cancel()
}

/**
 * 打开指定步骤的运行结果视图并关闭助手弹窗。
 * @param nodeId 目标步骤节点标识
 */
async function selectStep(nodeId: string): Promise<void> {
  if (
    !optimization.view.value.run?.steps.some(
      (step) => step.id === nodeId && step.canOpen,
    )
  )
    return
  close()
  await props.host.openNodeResult?.(nodeId)
}
</script>

<template>
  <template v-if="isAllowed">
    <DtButton
      variant="soft"
      intent="primary"
      size="sm"
      icon="workflow"
      @click="isOpen = true"
    >
      工作流助手
    </DtButton>
    <WorkflowCopilotDialog
      :open="isOpen"
      :messages="copilot.messages.value"
      :phase="copilot.phase.value"
      :error="copilot.error.value"
      :context="context"
      :optimization="optimization.view.value"
      :proposal="copilot.proposal.value"
      :is-apply-disabled="
        copilot.isLoading.value || Boolean(copilot.applyBlockReason.value)
      "
      :apply-block-reason="copilot.applyBlockReason.value"
      :request-block-reason="copilot.requestBlockReason.value"
      @submit="void copilot.submit($event)"
      @set-feedback="copilot.includeFeedback.value = $event"
      @apply="copilot.apply"
      @reset="copilot.reset"
      @cancel="copilot.cancel"
      @close="close"
      @run-workflow="void optimization.launch()"
      @cancel-run="void optimization.cancelRun()"
      @analyze-run="void optimization.analyze()"
      @retry-results="void optimization.retryResults()"
      @set-baseline="optimization.pinBaseline"
      @select-metric="optimization.selectMetric"
      @select-step="void selectStep($event)"
      @restore-baseline="optimization.restoreBaseline"
    />
  </template>
</template>
