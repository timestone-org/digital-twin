/** @fileoverview 报告编辑器中四类业务节点的定义与属性解析。 */
import {
  createBusinessNodeView,
  type BusinessNodeContext,
} from './businessNodeView'
import { Node, mergeAttributes } from '@tiptap/core'
import type { Attributes } from '@tiptap/core'
import type { PreviewStore } from './documentPreview'

/**
 * 创建四类业务节点扩展集合。
 * @param store 正文试算结果存储
 * @param context 页面与数据源元信息上下文
 */
export function createBusinessExtensions(
  store: PreviewStore | null = null,
  context: BusinessNodeContext | null = null,
) {
  const view = createBusinessNodeView(store, context)
  return ['metricRef', 'condText', 'dsChart', 'dsTable'].map((kind) =>
    businessNode(kind, view),
  )
}

export const businessExtensions = createBusinessExtensions()

/**
 * 创建指定类别的业务节点定义。
 * @param kind 业务节点类别名
 * @param view 业务节点视图渲染器
 */
function businessNode(
  kind: string,
  view: ReturnType<typeof createBusinessNodeView>,
) {
  const isInline = kind === 'metricRef' || kind === 'condText'
  return Node.create({
    name: kind,
    group: isInline ? 'inline' : 'block',
    inline: isInline,
    atom: true,
    addAttributes: defaultAttributes,
    /** 返回业务节点视图渲染函数。 */
    addNodeView() {
      return view
    },
    /** 定义业务节点从 HTML 解析的标签匹配规则。 */
    parseHTML() {
      return [
        { tag: `div[data-report-node="${kind}"]` },
        { tag: `span[data-report-node="${kind}"]` },
      ]
    },
    /** 序列化业务节点为占位 HTML 结构。 */
    renderHTML({ node, HTMLAttributes }) {
      const labels: Record<string, string> = {
        metricRef: '指标',
        condText: '条件文本',
        dsChart: '数据图表',
        dsTable: '数据表格',
      }
      const title: unknown = node.attrs['title']
      const expression: unknown = node.attrs['expr']
      const label =
        (typeof title === 'string' && title) ||
        (typeof expression === 'string' && expression) ||
        labels[kind] ||
        kind
      return [
        isInline ? 'span' : 'div',
        mergeAttributes(HTMLAttributes, {
          'data-report-node': kind,
          class: isInline
            ? 'report-data-node'
            : 'report-data-node report-data-block',
        }),
        label,
      ]
    },
  })
}

/** 构造业务节点的默认属性映射表。 */
function defaultAttributes(): Attributes {
  const defaults: Record<string, { default: unknown }> = {
    node_id: { default: '' },
    expr: { default: '' },
    precision: { default: 2 },
    unit: { default: '' },
    title: { default: '' },
    table: { default: '' },
    keys: { default: [] },
    series: { default: [] },
    window: { default: null },
    offset: { default: 0 },
    anchor: { default: 'period' },
    kind: { default: 'line' },
    x_axis: { default: 'time' },
    category_key: { default: '' },
    limit: { default: 100 },
    bucket: { default: 'none' },
    agg: { default: 'avg' },
    order: { default: 'asc' },
    decimals: { default: 2 },
    time_format: { default: 'auto' },
    summary: { default: 'none' },
    is_time_shown: { default: true },
    render: { default: 'native' },
  }
  return Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      {
        ...value,
        parseHTML: (element: HTMLElement) =>
          readAttribute(element, key, value.default),
        renderHTML: (attrs: Record<string, unknown>) => ({
          [`data-report-${key}`]: JSON.stringify(attrs[key]),
        }),
      },
    ]),
  )
}

/**
 * 从 HTML 属性读取并解析业务节点属性值。
 * @param element 源 DOM 元素
 * @param key 属性键名
 * @param fallback 缺失或解析失败时的默认值
 */
function readAttribute(
  element: HTMLElement,
  key: string,
  fallback: unknown,
): unknown {
  const raw = element.getAttribute(`data-report-${key}`)
  if (raw === null) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    return fallback
  }
}
