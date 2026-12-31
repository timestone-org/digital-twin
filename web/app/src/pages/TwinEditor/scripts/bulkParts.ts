/** @fileoverview 根据模型节点列表生成候选状态并批量创建孪生部件。 */
import type { TwinConfig } from '@dt/twin-config'

import { addEntity, updateEntity, type TwinIdFactory } from './entityOps'

/** 模型节点在批量创建面板中的候选状态。 */
export interface BulkPartCandidate {
  /** 模型节点名称。 */
  name: string
  /** 已绑定该节点的部件名称，未绑定时为 null。 */
  takenBy: string | null
}

/**
 * 将模型节点列表转换为带占用标记的候选项。
 * @param config 当前孪生配置
 * @param modelNodes 模型中的全部节点名称
 */
export function bulkPartCandidates(
  config: TwinConfig,
  modelNodes: readonly string[],
): BulkPartCandidate[] {
  const owner = new Map<string, string>()
  for (const part of config.parts) {
    for (const node of part.nodes) {
      if (!owner.has(node)) owner.set(node, part.name)
    }
  }
  return modelNodes.map((name) => ({
    name,
    takenBy: owner.get(name) ?? null,
  }))
}

/**
 * 根据选中的模型节点批量创建部件，跳过空白、重复及已被占用的节点。
 * @param config 当前孪生配置
 * @param nodeNames 待创建部件的节点名称列表
 * @param makeId 可选的实体标识生成函数
 */
export function addPartsFromNodes(
  config: TwinConfig,
  nodeNames: readonly string[],
  makeId?: TwinIdFactory,
): { config: TwinConfig; ids: string[] } {
  const taken = new Set(config.parts.flatMap((part) => part.nodes))
  const seen = new Set<string>()
  let next = config
  const ids: string[] = []
  for (const name of nodeNames) {
    const trimmed = name.trim()
    if (trimmed === '' || taken.has(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    const added =
      makeId === undefined
        ? addEntity(next, 'parts')
        : addEntity(next, 'parts', makeId)
    next = updateEntity(added.config, 'parts', added.id, {
      name: trimmed,
      nodes: [trimmed],
    })
    ids.push(added.id)
  }
  return { config: next, ids }
}
