/** @fileoverview 四类原子业务节点；DOM 文本不拼接 HTML。 */
import {
  createBusinessNodeView,
  type BusinessNodeContext,
} from './businessNodeView'
import { Node, mergeAttributes } from '@tiptap/core'
import type { Attributes } from '@tiptap/core'
import type { PreviewStore } from './documentPreview'

/**
 * 四类业务节点扩展。
 * @param store 正文试算结果；缺省时节点只显示占位
 * @param context 页面与数据源元信息，用于高保真表格/图表占位骨架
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
    addNodeView() {
      return view
    },
    parseHTML() {
      return [
        { tag: `div[data-report-node="${kind}"]` },
        { tag: `span[data-report-node="${kind}"]` },
      ]
    },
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
