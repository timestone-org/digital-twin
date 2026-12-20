/**
 * @fileoverview 2D 孪生编辑器的配置诊断入口，提供配置扫描、载入丢弃项检测
 * 及装配完整性检查。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  collectTwin2dDroppedIssues,
  collectTwin2dIssues,
  normalizeTwin2dConfig,
  twin2dAssetsConfigured,
  twin2dStyleResolver,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dIssue } from '@dt/twin2d'

/** 单次配置诊断输出。 */
export interface Twin2dScan {
  /** 归一化后的配置数据。 */
  live: Twin2dConfig
  /** 检测出的诊断问题列表。 */
  issues: readonly Twin2dIssue[]
}

// 素材解析服务未就绪提示文案
export const TWIN_2D_ASSETS_UNWIRED =
  '素材解析服务尚未就绪，无法加载自定义图标和画布背景图。'

/**
 * 扫描并返回配置归一化结果与诊断问题列表。
 * @param config 待诊断的 2D 孪生配置
 */
export function twin2dScan(config: unknown): Twin2dScan {
  const live = normalizeTwin2dConfig(config)
  return {
    live,
    issues: collectTwin2dIssues(config, {
      knownStyleIds: new Set(TWIN_2D_BUILTIN_NODE_STYLE_MAP.keys()),
      styleOf: twin2dStyleResolver(live),
    }),
  }
}

/**
 * 检查原始配置在载入归一化时被丢弃的条目问题。
 * @param raw 节点上存储的原始 2D 孪生配置
 */
export function twin2dLoadDrops(raw: unknown): readonly Twin2dIssue[] {
  if (raw === undefined) return []
  return collectTwin2dDroppedIssues(raw, normalizeTwin2dConfig(raw))
}

/** 检查编辑器运行依赖是否装配完整，返回缺失提示列表。 */
export function twin2dSetupIssues(): readonly string[] {
  return twin2dAssetsConfigured() ? [] : [TWIN_2D_ASSETS_UNWIRED]
}
