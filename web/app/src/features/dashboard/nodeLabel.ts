/** @fileoverview 节点显示名的解析与用户别名配置更新。 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

export const NODE_LABEL_KEY = '__label' // 节点别名在 configJson 中的私有键

const SUMMARY_KEYS = ['title', 'label', 'text'] as const // 内容摘要提取键优先级
const MAX_SUMMARY_LENGTH = 16 // 内容摘要最大字符数

/** 可解析显示名的节点字段子集。 */
type Labeled = Pick<DashboardNodePayload, 'moduleType' | 'configJson'>

/**
 * 读取节点已设置的非空白别名。
 * @param node 目标节点
 */
function rawLabel(node: Labeled): string | undefined {
  const raw = node.configJson[NODE_LABEL_KEY]
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 从节点配置文案中提取简短内容摘要。
 * @param configJson 节点配置对象
 */
function contentSummary(
  configJson: Record<string, unknown>,
): string | undefined {
  for (const key of SUMMARY_KEYS) {
    const raw = configJson[key]
    if (typeof raw !== 'string') continue
    const normalized = raw.replace(/\s+/g, ' ').trim()
    if (normalized === '') continue
    return normalized.length > MAX_SUMMARY_LENGTH
      ? `${normalized.slice(0, MAX_SUMMARY_LENGTH)}…`
      : normalized
  }
  return undefined
}

/**
 * 解析节点显示名，依次取用户别名、模块名称与内容摘要或原始模块类型。
 * @param node 目标节点
 * @param getManifest 模块清单查询函数
 */
export function nodeLabelOf(
  node: Labeled,
  getManifest: GetModuleManifest,
): string {
  const alias = rawLabel(node)
  if (alias !== undefined) return alias
  const base = getManifest(node.moduleType)?.displayName ?? node.moduleType
  const summary = contentSummary(node.configJson)
  if (summary === undefined || summary === base) return base
  return `${base} · ${summary}`
}

/**
 * 返回更新节点别名后的新配置；空白表示清除别名，无变化时返回 null。
 * @param node 目标节点
 * @param raw 输入的别名文本
 */
export function configWithLabel(
  node: Labeled,
  raw: string,
): Record<string, unknown> | null {
  const next = raw.trim() === '' ? undefined : raw.trim()
  if (next === rawLabel(node)) return null
  if (next === undefined) {
    const rest = { ...node.configJson }
    delete rest[NODE_LABEL_KEY]
    return rest
  }
  return { ...node.configJson, [NODE_LABEL_KEY]: next }
}
