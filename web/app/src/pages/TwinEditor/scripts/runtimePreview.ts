/** @fileoverview 组装运行态预览所需的模块输入配置。 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import type { TwinConfig } from '@dt/twin-config'

/** 一次运行态预览的输入参数。 */
export interface TwinRuntimePreviewInput {
  /** 大屏节点标识。 */
  nodeId: string
  moduleType: string
  /** 合并草稿后的模块配置。 */
  config: Record<string, unknown>
}

/**
 * 根据节点、草稿与模块清单组装预览输入；缺少必要信息时返回 null。
 * @param node 被编辑的大屏节点
 * @param draft 当前编辑器草稿配置
 * @param lookup 按模块类型查询清单的函数
 */
export function twinRuntimePreviewOf(
  node: DashboardNodePayload | null,
  draft: TwinConfig | null,
  lookup: (type: string) => ModuleManifest | undefined,
): TwinRuntimePreviewInput | null {
  if (node === null || draft === null) return null
  const key = lookup(node.moduleType)?.subEditor?.configKey ?? ''
  if (key === '') return null
  return {
    nodeId: node.id,
    moduleType: node.moduleType,
    config: { ...node.configJson, [key]: draft },
  }
}
