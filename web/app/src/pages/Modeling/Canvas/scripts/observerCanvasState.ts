/** @fileoverview 画布观察卡的来源与运行提示。 */
import type {
  ModelingGraphCheck,
  ModelingGraphNode,
  ModelingObservation,
  ModelingOperator,
} from '@dt/contracts'
import type { NodeRuntime } from './nodeState'

export interface ObserverCanvasState {
  runLabel: string
  isStale: boolean
  staleNodeIds?: ReadonlySet<string> | undefined
  pollError: string | null
  errors: ReadonlyMap<string, string>
  check: ModelingGraphCheck | undefined
}
export function observerStatus(
  item: ModelingObservation,
  runtime: NodeRuntime,
  state: ObserverCanvasState | undefined,
): string {
  if (!state?.runLabel) return '等待训练开始'
  const isSourceStale =
    state.staleNodeIds !== undefined
      ? state.staleNodeIds.has(item.source_node)
      : state.isStale
  if (isSourceStale) return '计算配置已变，请重新运行'
  if (state.pollError) return '运行状态已过期：' + state.pollError
  const issue = state.check?.observation_issues?.find(
    (i) => i.observation_id === item.id,
  )
  if (issue) return issue.message
  return sourceStatus(runtime, state.errors.get(item.source_node))
}

function sourceStatus(runtime: NodeRuntime, error: string | undefined): string {
  if (runtime.state === 'failed') return '源步骤失败：' + runtime.errorText
  if (runtime.state === 'skipped') return '源步骤已跳过'
  if (error) return '无法读取结果：' + error
  if (runtime.state !== 'succeeded') return '等待源步骤完成'
  if (!runtime.detail)
    return runtime.hasResult
      ? '正在读取结果摘要…'
      : '本次运行没有可读取的结果摘要'
  return ''
}
export function observerSource(
  item: ModelingObservation,
  nodes: readonly ModelingGraphNode[],
  operators: ReadonlyMap<string, ModelingOperator>,
): string {
  const node = nodes.find((n) => n.id === item.source_node)
  return (
    node?.alias || operators.get(node?.operator ?? '')?.name || item.source_node
  )
}
