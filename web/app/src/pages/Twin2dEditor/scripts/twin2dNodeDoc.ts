/**
 * @fileoverview 大屏节点数据与 2D 孪生编辑器文档态之间的双向转换函数。
 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import { TWIN_2D_CONFIG_KEY, normalizeTwin2dConfig } from '@dt/twin2d'

import { twin2dCellOf, twin2dSeedCanvas } from './hostFit'
import { createTwin2dDoc } from './twin2dDoc'
import type { Twin2dDoc } from './twin2dDoc'

// 节点缺失提示文案
export const TWIN_2D_MISSING_NODE_MESSAGE =
  '当前大屏中未找到指定节点，该节点可能已被删除。'

/**
 * 从大屏节点列表中读取目标节点并初始化为编辑器文档态。
 * @param nodes 大屏节点列表
 * @param nodeId 目标节点 ID
 */
export function twin2dDocOf(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): Twin2dDoc | null {
  const target = nodes.find((item) => item.id === nodeId)
  if (target === undefined) return null
  const config = normalizeTwin2dConfig(target.configJson[TWIN_2D_CONFIG_KEY])
  const seed = twin2dSeedCanvas(
    target.configJson,
    TWIN_2D_CONFIG_KEY,
    twin2dCellOf(target),
  )
  return createTwin2dDoc({
    config:
      seed === null
        ? config
        : { ...config, canvas: { ...config.canvas, ...seed } },
    bindings: target.bindings,
  })
}

/**
 * 将编辑后的文档态写回目标节点并保留其余节点不变。
 * @param current 当前大屏载荷
 * @param nodeId 目标节点 ID
 * @param doc 编辑器文档态
 */
export function nodesWithTwin2d(
  current: DashboardPayload,
  nodeId: string,
  doc: Twin2dDoc,
): DashboardNodePayload[] {
  return current.nodes.map((item) =>
    item.id === nodeId
      ? {
          ...item,
          configJson: {
            ...item.configJson,
            [TWIN_2D_CONFIG_KEY]: doc.config.value,
          },
          bindings: [...doc.bindings.value],
        }
      : item,
  )
}
