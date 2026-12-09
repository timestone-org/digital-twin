/** @fileoverview 从单次训练的冻结图核对房间、预测用途和训练参数。 */
import { MODEL_HALF_LIFE_DEFAULT_DAYS, type ModelingGraph } from '@dt/contracts'

export class IncompatiblePrediction extends Error {}

function stringGroups(value: unknown): value is string[][] {
  return (
    Array.isArray(value) &&
    value.every(
      (group: unknown) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.every((serial: unknown) => typeof serial === 'string'),
    )
  )
}
export function frozenPrediction(graph: ModelingGraph, roomId: string) {
  const sources = graph.nodes.filter(
    (node) =>
      node.operator === 'hvac_startup_source' ||
      node.operator === 'hvac_shutdown_source',
  )
  const [source] = sources
  if (sources.length !== 1 || !source || source.config['room_id'] !== roomId)
    throw new IncompatiblePrediction('这次训练的观测来源与当前房间不匹配。')
  const startup = source.operator === 'hvac_startup_source'
  const model = graph.nodes.find(
    (node) => node.operator === 'hvac_startup_model',
  )
  if (startup && !model)
    throw new IncompatiblePrediction(
      '该开机版本可在已有预测配置的「绑定工作流版本」中使用。创建独立配置需要开机默认模型。',
    )
  if (!startup && source.config['target'] !== 'loss_minutes')
    throw new IncompatiblePrediction('这次训练的关机目标不是首次失标时间。')
  return { startup, ...fitSettings(model?.config ?? {}) }
}
function fitSettings(config: Record<string, unknown>) {
  const sets = config['serving_sets']
  const halfLife = config['half_life_days']
  return {
    sets: stringGroups(sets) ? sets : [],
    halfLife:
      typeof halfLife === 'number' ? halfLife : MODEL_HALF_LIFE_DEFAULT_DAYS,
  }
}
