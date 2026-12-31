/**
 * @fileoverview 汇总画布节点由 manifest 声明的跨字段配置错误。
 */
import type { BindingView, DashboardNodePayload } from '@dt/contracts'
import { resolveModuleConfig, type GetModuleManifest } from '@dt/runtime'

import { nodeLabelOf } from './nodeLabel'

/**
 * 判断字符串是否为有效的 IANA 时区名称。
 * @param timezone 待校验的时区名称
 */
export function isValidIanaTimezone(timezone: string): boolean {
  if (timezone === '' || timezone !== timezone.trim()) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format(0)
    return true
  } catch {
    return false
  }
}

/**
 * 校验节点绑定的通用取数配置并返回错误说明列表。
 * @param bindings 待校验的绑定列表
 */
export function bindingConfigIssues(
  bindings: readonly BindingView[],
): string[] {
  return bindings.flatMap((binding) => {
    const detail = binding.detailJson
    if (
      binding.sourceKind !== 'archive' ||
      detail === null ||
      !('timezone' in detail) ||
      typeof detail.timezone !== 'string' ||
      detail.timezone === '' ||
      isValidIanaTimezone(detail.timezone)
    ) {
      return []
    }
    return [`绑定 ${binding.fieldKey} 的分桶时区不是有效的 IANA 时区`]
  })
}

/**
 * 汇总已注册节点的跨字段配置错误并附带节点显示名。
 * @param nodes 画布节点列表
 * @param getManifest 模块清单查询函数
 */
export function moduleConfigIssues(
  nodes: readonly DashboardNodePayload[],
  getManifest: GetModuleManifest,
): string[] {
  return nodes.flatMap((node) => {
    const manifest = getManifest(node.moduleType)
    if (manifest === undefined) return []
    const config = resolveModuleConfig(manifest, node.configJson)
    const errors = [
      ...bindingConfigIssues(node.bindings),
      ...(manifest.validateConfig?.(config) ?? []),
      ...(manifest.validateBindings?.(config, node.bindings) ?? []),
    ]
    const label = nodeLabelOf(node, getManifest)
    return errors.map((message) => `${label}：${message}`)
  })
}
