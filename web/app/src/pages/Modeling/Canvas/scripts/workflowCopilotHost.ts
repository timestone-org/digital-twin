/** @fileoverview 工作流助手使用的画布和终态运行。 */
import type { ModelingRunSummary } from '@dt/contracts'
import { headlineFromPayload } from './nodeHeadline'
import type { useCanvasPage } from './useCanvasPage'
import type { useCanvasSaving } from './useCanvasSaving'
import type { WorkflowCopilotContext } from './workflowCopilotView'

/** 工作流助手交互所需的画布宿主能力与状态接口。 */
export interface WorkflowCopilotHost {
  page: Pick<
    ReturnType<typeof useCanvasPage>,
    'graph' | 'runner' | 'runs' | 'operatorMap'
  >
  pipelineId: string
  isReadonly: boolean
  hasDraft: boolean
  saving: Pick<ReturnType<typeof useCanvasSaving>, 'run' | 'isPreparingRun'>
  openNodeResult?: ((nodeId: string) => Promise<void>) | undefined
}

// 终态运行状态对应的展示标签
const TERMINAL_LABELS = new Map<ModelingRunSummary['status'], string>([
  ['succeeded', '成功'],
  ['failed', '失败'],
  ['cancelled', '已取消'],
])

/**
 * 获取当前流水线最近一次可用于助手反馈的终态运行。
 * @param host 工作流助手宿主状态
 */
export function feedbackRun(
  host: WorkflowCopilotHost,
): ModelingRunSummary | undefined {
  const selected = host.page.runner.run.value
  const items =
    selected === null
      ? host.page.runs.value
      : [selected, ...host.page.runs.value]
  return items.find(
    (run) =>
      run.pipeline_id === host.pipelineId && TERMINAL_LABELS.has(run.status),
  )
}

/**
 * 生成助手上下文栏中展示的运行反馈摘要。
 * @param host 工作流助手宿主状态
 * @param run 待展示的终态运行记录
 */
export function feedbackView(
  host: WorkflowCopilotHost,
  run: ModelingRunSummary | undefined,
): WorkflowCopilotContext['feedback'] {
  if (run === undefined) return null
  const detail = [TERMINAL_LABELS.get(run.status) ?? run.status]
  if (run.row_count !== null)
    detail.push(`${run.row_count.toLocaleString('zh-CN')} 行`)
  if (run.is_source_truncated) detail.push('数据已截断')
  const summaries = loadedSummaries(host, run.id)
  return {
    label: '本工作流最近查看的已结束运行',
    detail: [...detail, ...summaries].join(' · '),
  }
}

/**
 * 从当前已加载的节点预览中提取最多两条结果摘要。
 * @param host 工作流助手宿主状态
 * @param runId 目标运行标识
 */
function loadedSummaries(host: WorkflowCopilotHost, runId: string): string[] {
  if (host.page.runner.run.value?.id !== runId) return []
  const lines: string[] = []
  for (const node of host.page.runner.previews.value.values()) {
    const headline = headlineFromPayload(node.preview)
    if (headline) lines.push(`${node.alias || node.operator}：${headline}`)
    if (lines.length === 2) break
  }
  return lines
}
