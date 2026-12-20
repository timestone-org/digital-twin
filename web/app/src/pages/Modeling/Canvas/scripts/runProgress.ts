/** @fileoverview 运行进度格式化模块，生成当前执行节点序号与已耗时文案。 */
import type { ModelingRun } from '@dt/contracts'

import { formatElapsed } from '@/utils/datetime'

/**
 * 格式化运行中任务的当前节点进度与已用时间；非运行态返回空串。
 * @param run 当前建模运行记录
 * @param now 当前参考时间
 */
export function progressOf(run: ModelingRun | null, now: Date): string {
  if (run === null || run.status !== 'running') return ''
  const settled = run.nodes.filter(
    (node) => node.status !== 'pending' && node.status !== 'running',
  ).length
  const total = Math.max(run.graph.nodes.length, run.nodes.length)
  const since = run.started_at
  const spent = since === null ? '' : ` · 已用 ${formatElapsed(since, now)}`
  if (total === 0) return `运行中${spent}`
  const current = Math.min(settled + 1, total)
  return `第 ${current}/${total} 个节点${spent}`
}
