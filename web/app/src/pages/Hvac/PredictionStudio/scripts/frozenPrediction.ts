/** @fileoverview 从单次训练的冻结图核对房间、预测用途和训练参数。 */
import type { ModelingGraph } from '@dt/contracts'

/** 训练结果与目标房间或预测用途不兼容时抛出的异常。 */
export class IncompatiblePrediction extends Error {}

/**
 * 从冻结训练图中校验房间归属、预测用途并提取适用机组组合。
 * @param graph 训练对应的冻结图定义
 * @param roomId 当前房间标识
 */
export function frozenPrediction(graph: ModelingGraph, roomId: string) {
  const sources = graph.nodes.filter(
    (node) =>
      node.operator === 'hvac_startup_events' ||
      node.operator === 'hvac_startup_source' ||
      node.operator === 'hvac_shutdown_source',
  )
  const [source] = sources
  if (sources.length !== 1 || !source || source.config['room_id'] !== roomId)
    throw new IncompatiblePrediction('这次训练的观测来源与当前房间不匹配。')
  const startup = source.operator !== 'hvac_shutdown_source'
  if (graph.nodes.some((node) => node.operator === 'hvac_startup_model'))
    throw new IncompatiblePrediction(
      '该版本来自已停用的内置训练器，请改用工作流回归算子重新训练。',
    )
  if (!startup && source.config['target'] !== 'loss_minutes')
    throw new IncompatiblePrediction('这次训练的关机目标不是首次失标时间。')
  const filter = graph.nodes.find(
    (node) => node.operator === 'hvac_startup_filter',
  )
  return { startup, sets: scopeGroups(filter?.config ?? source.config) }
}
/**
 * 从节点配置中提取适用的开机机组组合列表。
 * @param config 节点配置对象
 */
function scopeGroups(config: Record<string, unknown>): string[][] {
  const group = config['running_set']
  if (
    Array.isArray(group) &&
    group.length &&
    group.every((v): v is string => typeof v === 'string')
  )
    return [group.filter((v): v is string => typeof v === 'string')]
  const serial = config['serial']
  return typeof serial === 'string' && serial ? [[serial]] : []
}
