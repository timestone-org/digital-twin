/** @fileoverview 画布节点运行状态分类、显示文案与默认状态定义。 */
import type {
  DtIntent,
  ModelingNodeRun,
  ModelingNodeStatus,
} from '@dt/contracts'

/** 画布节点的运行状态分类。 */
export type NodeRunState =
  'idle' | 'running' | 'succeeded' | 'failed' | 'skipped'

/**
 * 将后端节点状态映射为画布运行状态。
 * @param status 节点运行状态
 */
export function stateOf(status: ModelingNodeStatus | undefined): NodeRunState {
  if (status === 'running' || status === 'cancelling') return 'running'
  if (status === 'succeeded') return 'succeeded'
  if (status === 'failed') return 'failed'
  if (status === 'skipped' || status === 'cancelled') return 'skipped'
  return 'idle'
}

// 节点运行状态中文标签
export const STATE_LABELS: Record<NodeRunState, string> = {
  idle: '待运行',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  skipped: '已跳过',
}

// 节点运行状态标签色档
export const STATE_INTENTS: Record<NodeRunState, DtIntent> = {
  idle: 'neutral',
  running: 'info',
  succeeded: 'success',
  failed: 'danger',
  skipped: 'neutral',
}

/** 节点在画布上的运行态展示数据。 */
export interface NodeRuntime {
  state: NodeRunState
  errorText: string
  hasResult: boolean
  /** 卡片展示的一句话结果摘要。 */
  headline: string
  detail?: ModelingNodeRun | undefined
}

// 未运行时的默认节点状态
export const EMPTY_RUNTIME: NodeRuntime = {
  state: 'idle',
  errorText: '',
  hasResult: false,
  headline: '',
}
