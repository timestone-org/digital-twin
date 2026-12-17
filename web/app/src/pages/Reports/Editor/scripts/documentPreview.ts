/**
 * @fileoverview 正文内显示的试算结果：优先按稳定 `node_id` 匹配（增删上方段落不丢结果），
 * 缺省回退节点路径，并用属性指纹拦住改过的节点。
 * 路径口径与后端 `document.walk_nodes` 相同（`content.i.content.j`）。
 */
import type { ReportDocument, ReportSchemas } from '@dt/contracts'

type NodeValue = ReportSchemas['NodeValue']

/** 编辑器文档里本模块用到的那一小块定位能力。 */
export interface ResolvableDoc {
  resolve: (position: number) => {
    depth: number
    index: (depth: number) => number
  }
}

export const BUSINESS_NODE_TYPES = new Set([
  'metricRef',
  'condText',
  'dsChart',
  'dsTable',
])

export interface PreviewByIdEntry {
  value: NodeValue
  signature: string
}

export interface DocumentPreview {
  period: string
  nodes: Record<string, NodeValue>
  /** 试算那一刻各业务节点的属性指纹（按路径索引）。 */
  signatures: Record<string, string>
  /** 按稳定 `node_id` 索引的试算值，避免增删段落导致下方已试算节点坍塌回占位符。 */
  byId?: Record<string, PreviewByIdEntry>
}

export interface PreviewStore {
  current: () => DocumentPreview | null
  set: (value: DocumentPreview | null) => void
  /** 正文结构变化后让各节点重新定位自己的路径。 */
  refresh: () => void
  subscribe: (listener: () => void) => () => void
}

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
 * 读取业务节点试算值：优先命中稳定 `node_id`，未命中时回退路径匹配；
 * 若节点配置在试算后改过则视为失效。
 * @param preview 最近一次试算
 * @param path 节点路径
 * @param signature 节点当前指纹
 * @param nodeId 节点稳定 ID（可选）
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

/** 每个编辑器实例一份，经闭包交给节点视图，不走 tiptap 的选项深拷贝。 */
export function createPreviewStore(): PreviewStore {
  let value: DocumentPreview | null = null
  const listeners = new Set<() => void>()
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
