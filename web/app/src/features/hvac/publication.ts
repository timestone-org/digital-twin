/** @fileoverview 模型下发点位绑定的草稿转换、节点筛选与心跳新鲜度判断工具。 */
import type {
  AcModelPublication,
  AcModelPublicationInput,
  DtIntent,
  DtSelectOption,
  ModelPublishStatus,
  OpcuaNode,
} from '@dt/contracts'
import {
  MODEL_DURATION_DATA_TYPES,
  MODEL_RECOMMENDATION_DATA_TYPE,
} from '@dt/contracts'

const ACCESS_LEVEL_WRITE = 0x2 // OPC UA 节点可写权限位

export const PUBLISH_STALE_TICKS = 3 // 心跳超时判定的周期倍数
export const PUBLISH_TICK_SECONDS = 60 // 下发心跳基准周期秒数

// 下发状态展示配置
export const PUBLISH_STATUS_VIEW: Record<
  ModelPublishStatus,
  { label: string; intent: DtIntent }
> = {
  ok: { label: '已下发', intent: 'success' },
  degraded: { label: '写了哨兵值', intent: 'warning' },
  failed: { label: '下发失败', intent: 'danger' },
}

/** 正在编辑的下发点位绑定草稿。 */
export interface PublicationDraft {
  instanceId: string
  shutdownLossNodeId: string
  recommendationNodeId: string
  setNodes: Record<string, string>
  isEnabled: boolean
}

/** 创建空的下发点位绑定草稿。 */
export function emptyDraft(): PublicationDraft {
  return {
    instanceId: '',
    shutdownLossNodeId: '',
    recommendationNodeId: '',
    setNodes: {},
    isEnabled: false,
  }
}

/**
 * 将已保存的下发配置转换为仅含当前服务组合的可编辑草稿。
 * @param found 已保存的下发配置
 * @param servingKeys 模型当前服务组合键列表
 */
export function draftOf(
  found: AcModelPublication,
  servingKeys: readonly string[],
): PublicationDraft {
  const serving = new Set(servingKeys)
  const setNodes: Record<string, string> = {}
  for (const binding of found.set_bindings) {
    if (serving.has(binding.set_key))
      setNodes[binding.set_key] = binding.node_id
  }
  return {
    instanceId: found.opcua_instance_id,
    shutdownLossNodeId: found.shutdown_loss_node_id ?? '',
    recommendationNodeId: found.recommendation_node_id ?? '',
    setNodes,
    isEnabled: found.is_enabled,
  }
}

/**
 * 将点位绑定草稿转换为保存请求入参。
 * @param draft 当前编辑草稿
 * @param servingKeys 模型当前服务组合键列表
 * @param saved 已保存的下发配置
 */
export function toPublicationInput(
  draft: Readonly<PublicationDraft>,
  servingKeys: readonly string[],
  saved?: AcModelPublication | null,
): AcModelPublicationInput {
  const clearLoss =
    saved?.opcua_instance_id === draft.instanceId &&
    !!saved.shutdown_loss_node_id
  return {
    opcua_instance_id: draft.instanceId,
    ...(draft.shutdownLossNodeId || clearLoss
      ? { shutdown_loss_node_id: draft.shutdownLossNodeId || null }
      : {}),
    recommendation_node_id:
      draft.recommendationNodeId === '' ? null : draft.recommendationNodeId,
    set_bindings: servingKeys
      .filter((key) => (draft.setNodes[key] ?? '') !== '')
      .map((key) => ({ set_key: key, node_id: draft.setNodes[key] ?? '' })),
    is_enabled: draft.isEnabled,
  }
}

/**
 * 判断 OPC UA 节点是否具有可写权限。
 * @param node 待判断节点
 */
function isWritable(node: OpcuaNode): boolean {
  return (node.access_level & ACCESS_LEVEL_WRITE) !== 0
}

/**
 * 筛选可用作区域推荐点位的节点选项。
 * @param nodes 实例下的全部节点
 */
export function recommendationOptions(
  nodes: readonly OpcuaNode[],
): DtSelectOption[] {
  return toOptions(
    nodes.filter(
      (node) =>
        node.data_type === MODEL_RECOMMENDATION_DATA_TYPE && isWritable(node),
    ),
  )
}

/**
 * 筛选可用作组合时间点位的节点选项。
 * @param nodes 实例下的全部节点
 */
export function durationOptions(nodes: readonly OpcuaNode[]): DtSelectOption[] {
  const allowed: readonly string[] = MODEL_DURATION_DATA_TYPES
  return toOptions(
    nodes.filter(
      (node) =>
        node.data_type !== null &&
        allowed.includes(node.data_type) &&
        isWritable(node),
    ),
  )
}

/**
 * 格式化节点展示标签。
 * @param node OPC UA 节点
 */
export function nodeLabel(node: OpcuaNode): string {
  return `${node.browse_name}（${node.node_id}）`
}

/**
 * 将节点列表映射为下拉选项列表。
 * @param nodes OPC UA 节点列表
 */
function toOptions(nodes: readonly OpcuaNode[]): DtSelectOption[] {
  return nodes.map((node) => ({
    value: node.id,
    label: nodeLabel(node),
  }))
}

/**
 * 判断草稿与已保存配置是否存在差异。
 * @param draft 当前编辑草稿
 * @param found 已保存的下发配置
 * @param servingKeys 模型当前服务组合键列表
 */
export function isDraftDirty(
  draft: Readonly<PublicationDraft>,
  found: AcModelPublication | null,
  servingKeys: readonly string[],
): boolean {
  if (found === null) return draft.instanceId !== ''
  const saved = draftOf(found, servingKeys)
  if (draft.instanceId !== saved.instanceId) return true
  if (draft.recommendationNodeId !== saved.recommendationNodeId) return true
  if (draft.shutdownLossNodeId !== saved.shutdownLossNodeId) return true
  if (draft.isEnabled !== saved.isEnabled) return true
  return servingKeys.some(
    (key) => (draft.setNodes[key] ?? '') !== (saved.setNodes[key] ?? ''),
  )
}

/**
 * 统计草稿中已绑定点位的服务组合数量。
 * @param draft 当前编辑草稿
 * @param servingKeys 模型当前服务组合键列表
 */
export function boundCount(
  draft: Readonly<PublicationDraft>,
  servingKeys: readonly string[],
): number {
  return servingKeys.filter((key) => (draft.setNodes[key] ?? '') !== '').length
}

/**
 * 判断草稿是否已完成发布所需的全部点位绑定。
 * @param draft 当前编辑草稿
 * @param servingKeys 模型当前服务组合键列表
 */
export function isDraftFullyBound(
  draft: Readonly<PublicationDraft>,
  servingKeys: readonly string[],
): boolean {
  if (!draft.instanceId) return false
  const bound = boundCount(draft, servingKeys)
  if (!draft.recommendationNodeId && bound === 0)
    return !!draft.shutdownLossNodeId
  return (
    !!draft.recommendationNodeId && bound > 0 && bound === servingKeys.length
  )
}

/**
 * 计算距离上次下发经过的秒数，未曾下发或时间无效时返回空值。
 * @param lastPublishedAt 上一次下发时间
 * @param now 当前毫秒时间戳
 */
export function heartbeatAgeSeconds(
  lastPublishedAt: string | null,
  now: number,
): number | null {
  if (lastPublishedAt === null) return null
  const at = Date.parse(lastPublishedAt)
  if (Number.isNaN(at)) return null
  return Math.max(0, (now - at) / 1000)
}

/**
 * 判断已启用且绑齐的下发配置心跳是否超时。
 * @param found 已保存的下发配置
 * @param now 当前毫秒时间戳
 */
export function isHeartbeatStale(
  found: AcModelPublication | null,
  now: number,
): boolean {
  if (found === null || !found.is_enabled || !found.is_fully_bound) return false
  const age = heartbeatAgeSeconds(found.last_published_at, now)
  if (age === null) return true
  return age > PUBLISH_STALE_TICKS * PUBLISH_TICK_SECONDS
}

/**
 * 提取不再属于当前服务组合的遗留点位绑定。
 * @param found 已保存的下发配置
 */
export function orphanedBindings(
  found: AcModelPublication | null,
): AcModelPublication['set_bindings'] {
  return (found?.set_bindings ?? []).filter((binding) => !binding.is_serving)
}
