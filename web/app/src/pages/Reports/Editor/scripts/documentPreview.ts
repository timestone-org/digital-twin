/**
 * @fileoverview 维护正文内各业务节点的试算结果匹配、属性指纹校验与变更订阅存储。
 */
import type { ReportDocument, ReportSchemas } from '@dt/contracts'

/** 试算节点结果值类型。 */
type NodeValue = ReportSchemas['NodeValue']

/** 编辑器文档里本模块用到的那一小块定位能力。 */
export interface ResolvableDoc {
  resolve: (position: number) => {
    depth: number
    index: (depth: number) => number
  }
}

// 支持试算预览的业务节点类型集合
export const BUSINESS_NODE_TYPES = new Set([
  'metricRef',
  'condText',
  'dsChart',
  'dsTable',
])

/** 按稳定节点标识索引的单条试算结果与指纹。 */
export interface PreviewByIdEntry {
  value: NodeValue
  signature: string
}

/** 一次报告试算在正文中的预览状态集合。 */
export interface DocumentPreview {
  period: string
  nodes: Record<string, NodeValue>
  /** 试算时的节点属性指纹映射（按路径索引）。 */
  signatures: Record<string, string>
  /** 按稳定节点标识索引的试算结果映射。 */
  byId?: Record<string, PreviewByIdEntry>
}

/** 正文试算结果存储与订阅接口。 */
export interface PreviewStore {
  current: () => DocumentPreview | null
  set: (value: DocumentPreview | null) => void
  /** 触发各节点重新匹配试算结果。 */
  refresh: () => void
  subscribe: (listener: () => void) => () => void
}

/**
 * 递归规范化取值以便生成稳定指纹。
 * @param value 待规范化的值
 */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'node_id')
        .sort(([left], [right]) => left.localeCompare(right, 'en'))
        .map(([key, child]) => [key, stable(child)]),
    )
  }
  return value
}

/**
 * 节点类型与属性的稳定指纹（忽略 `node_id` 身份字段）。
 * @param type 节点类型
 * @param attrs 节点属性
 */
export function nodeSignature(type: string, attrs: unknown): string {
  return JSON.stringify([type, stable(attrs ?? {})])
}

/**
 * 收集文档里每个业务节点的路径指纹。
 * @param document 试算所用的草稿正文
 */
export function previewSignatures(
  document: ReportDocument,
): Record<string, string> {
  const found: Record<string, string> = {}
  /**
   * 递归收集业务节点路径与属性指纹。
   * @param node 当前文档节点
   * @param path 当前节点路径
   */
  const visit = (node: ReportDocument, path: string): void => {
    if (BUSINESS_NODE_TYPES.has(node.type))
      found[path] = nodeSignature(node.type, node.attrs)
    node.content?.forEach((child, index) => {
      visit(child, path ? `${path}.content.${index}` : `content.${index}`)
    })
  }
  visit(document, '')
  return found
}

/**
 * 为带 `node_id` 的业务节点建立稳定索引。
 * @param document 试算时的文档快照
 * @param nodes 后端按路径返回的试算结果
 * @param signatures 试算时的路径指纹表
 */
export function previewByIdMap(
  document: ReportDocument,
  nodes: Record<string, NodeValue>,
  signatures: Record<string, string>,
): Record<string, PreviewByIdEntry> {
  const byId: Record<string, PreviewByIdEntry> = {}
  /**
   * 递归构建稳定节点标识到试算结果的索引。
   * @param node 当前文档节点
   * @param path 当前节点路径
   */
  const visit = (node: ReportDocument, path: string): void => {
    if (BUSINESS_NODE_TYPES.has(node.type)) {
      const rawId: unknown = node.attrs?.['node_id']
      const value = nodes[path]
      const signature = signatures[path]
      if (typeof rawId === 'string' && rawId && value && signature) {
        byId[rawId] = { value, signature }
      }
    }
    node.content?.forEach((child, index) => {
      visit(child, path ? `${path}.content.${index}` : `content.${index}`)
    })
  }
  visit(document, '')
  return byId
}

/**
 * 编辑器位置对应的节点路径。
 * @param doc 编辑器当前文档
 * @param position 节点起始位置
 */
export function nodePath(doc: ResolvableDoc, position: number): string {
  const resolved = doc.resolve(position)
  const parts: string[] = []
  for (let depth = 0; depth <= resolved.depth; depth += 1)
    parts.push(`content.${resolved.index(depth)}`)
  return parts.join('.')
}

/**
 * 读取指定业务节点对应的有效试算结果。
 * @param preview 最近一次试算
 * @param path 节点路径
 * @param signature 节点当前指纹
 * @param nodeId 节点稳定标识
 */
export function previewValue(
  preview: DocumentPreview | null,
  path: string,
  signature: string,
  nodeId?: string,
): NodeValue | null {
  if (!preview) return null
  if (nodeId && preview.byId?.[nodeId]) {
    const entry = preview.byId[nodeId]
    if (entry.signature === signature) return entry.value
    return null
  }
  if (preview.signatures[path] !== signature) return null
  return preview.nodes[path] ?? null
}

/** 创建正文试算结果的订阅式存储实例。 */
export function createPreviewStore(): PreviewStore {
  let value: DocumentPreview | null = null
  const listeners = new Set<() => void>()
  /** 通知全部订阅者刷新视图。 */
  const notify = (): void => {
    listeners.forEach((listener) => listener())
  }
  return {
    current: () => value,
    set: (next) => {
      value = next
      notify()
    },
    refresh: notify,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
