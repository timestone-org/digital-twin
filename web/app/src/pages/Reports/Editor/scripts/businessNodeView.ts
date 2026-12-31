/**
 * @fileoverview 报告业务节点的正文视图，按试算状态展示数据预览或占位骨架并支持点击编辑。
 */
import { h, render } from 'vue'
import type { NodeViewRenderer, NodeViewRendererProps } from '@tiptap/core'
import type { ReportPage, ReportSchemas } from '@dt/contracts'
import { documentFrom } from '../../scripts/reportDocument'
import ReportChart from '@/features/reports/components/ReportChart.vue'
import { hasChartData } from '@/features/reports/scripts/reportChartTheme'
import {
  nodePath,
  nodeSignature,
  previewValue,
  type PreviewStore,
} from './documentPreview'
import {
  computeColumnWeights,
  isNarrowTableLayout,
  tableDensityClass,
} from './tableWidths'
import type { SourceColumn } from './useReportSources'

/** 试算节点结果值类型。 */
type NodeValue = ReportSchemas['NodeValue']

/** 节点占位骨架可读取的页面与数据源元信息。 */
export interface BusinessNodeContext {
  page?: () => ReportPage
  columnsOf?: (source: string) => SourceColumn[]
  labelOf?: (source: string) => string
}

// 业务节点类型中文标签映射
const LABELS: Record<string, string> = {
  metricRef: '指标',
  condText: '条件文本',
  dsChart: '图表',
  dsTable: '表格',
}
// 图表类型中文标签映射
const CHART_KIND_LABELS: Record<string, string> = {
  line: '折线图',
  bar: '柱状图',
  pie: '饼图',
}
// 表格汇总行中文标签映射
const SUMMARY_LABELS: Record<string, string> = {
  avg: '均值',
  sum: '合计',
  max: '最大值',
  min: '最小值',
  count: '计数',
}
const INLINE = new Set(['metricRef', 'condText']) // 行内业务节点类型集合
const NUMBER = /^[+-]?\d+(?:\.\d+)?$/ // 数值单元格判定正则

/**
 * 选中业务节点并派发节点编辑事件。
 * @param props 节点视图渲染属性
 * @param dom 节点根元素
 */
function openNode(props: NodeViewRendererProps, dom: HTMLElement): void {
  const { editor, getPos } = props
  const pos = getPos()
  if (!editor.isEditable || pos === undefined) return
  const node = editor.state.doc.nodeAt(pos)
  if (!node) return
  editor.commands.setNodeSelection(pos)
  dom.dispatchEvent(
    new CustomEvent('report-node-edit', {
      bubbles: true,
      detail: {
        node: documentFrom(node.toJSON()),
        apply: (attrs: Record<string, unknown>) => {
          const currentPos = getPos()
          if (!editor.isEditable || currentPos === undefined) return false
          if (editor.state.doc.nodeAt(currentPos) !== node) return false
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(currentPos, undefined, attrs),
          )
          return true
        },
      },
    }),
  )
}

/**
 * 读取并裁剪属性对象中的字符串字段。
 * @param attrs 节点属性对象
 * @param key 属性键名
 */
function readText(attrs: Record<string, unknown>, key: string): string {
  const value: unknown = attrs[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 将未知取值过滤为字符串数组。
 * @param value 原始属性值
 */
function readStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

/**
 * 生成业务节点无障碍标签摘要。
 * @param attrs 节点属性对象
 */
function summary(attrs: Record<string, unknown>): string {
  const text = readText(attrs, 'title') || readText(attrs, 'expr')
  return text || '点击配置'
}

/**
 * 创建带类名与纯文本内容的 DOM 元素。
 * @param tag 标签名称
 * @param className CSS 类名
 * @param text 文本内容
 */
function element(tag: string, className: string, text = ''): HTMLElement {
  const created = document.createElement(tag)
  if (className) created.className = className
  if (text) created.textContent = text
  return created
}

/**
 * 按列宽比例为表格写入 colgroup。
 * @param table 目标表格元素
 * @param ratios 各列宽占比列表
 */
function applyColgroup(
  table: HTMLTableElement,
  ratios: readonly number[],
): void {
  if (!ratios.length) return
  const colgroup = document.createElement('colgroup')
  for (const ratio of ratios) {
    const col = document.createElement('col')
    col.style.width = `${(ratio * 100).toFixed(2)}%`
    colgroup.appendChild(col)
  }
  table.appendChild(colgroup)
}

/**
 * 渲染试算完成后的纸面数据表格。
 * @param value 表格节点试算结果
 */
function paperTable(value: NodeValue): HTMLElement {
  const columns = value.columns ?? []
  const rows = value.rows ?? []
  const density = tableDensityClass(columns.length)
  const table = document.createElement('table')
  table.className = density
    ? `report-paper-table ${density}`
    : 'report-paper-table'
  applyColgroup(table, computeColumnWeights(columns, rows))
  const head = table.createTHead().insertRow()
  for (const label of columns) head.appendChild(element('th', '', label))
  const body = table.createTBody()
  for (const row of rows) {
    const line = body.insertRow()
    for (const text of row) {
      const cell = line.insertCell()
      cell.textContent = text
      if (NUMBER.test(text.trim())) cell.classList.add('is-number')
    }
  }
  return table
}

/**
 * 按字段数据类型生成骨架示例单元格文本。
 * @param column 字段元信息
 * @param rowIndex 示例行索引
 */
function sampleCellFor(
  column: SourceColumn | undefined,
  rowIndex: number,
): string {
  if (!column) return rowIndex === 0 ? '123.45' : '98.60'
  if (column.dataType === 'text')
    return rowIndex === 0 ? '示例文本 A' : '示例文本 B'
  if (column.dataType === 'boolean') return rowIndex === 0 ? '是' : '否'
  return rowIndex === 0 ? '123.45' : '98.60'
}

/**
 * 解析表格占位骨架所需的表头、示例行与数值列标记。
 * @param attrs 表格节点属性
 * @param context 页面与数据源元信息上下文
 */
function resolveTableSkeletonColumns(
  attrs: Record<string, unknown>,
  context: BusinessNodeContext | null,
): { headers: string[]; sampleRows: string[][]; numericFlags: boolean[] } {
  const source = readText(attrs, 'table')
  const keys = readStringList(attrs['keys'])
  const showTime = attrs['is_time_shown'] !== false
  const catalog = source ? (context?.columnsOf?.(source) ?? []) : []
  const byKey = new Map(catalog.map((col) => [col.key, col]))
  const headers: string[] = []
  const numericFlags: boolean[] = []
  const row0: string[] = []
  const row1: string[] = []
  if (showTime) {
    headers.push('时间')
    numericFlags.push(false)
    row0.push('2026-11-01 08:00')
    row1.push('2026-11-01 09:00')
  }
  const activeKeys = keys.length > 0 ? keys : ['字段 1', '字段 2']
  for (const key of activeKeys) {
    const meta = byKey.get(key)
    headers.push(meta?.name || key)
    const isNum = !meta || meta.dataType === 'number'
    numericFlags.push(isNum)
    row0.push(sampleCellFor(meta, 0))
    row1.push(sampleCellFor(meta, 1))
  }
  return { headers, sampleRows: [row0, row1], numericFlags }
}

/**
 * 向表格骨架追加汇总示例行。
 * @param tbody 表体元素
 * @param summaryKind 汇总方式标识
 * @param headers 表头文案列表
 * @param numericFlags 各列数值标记
 */
function appendSkeletonSummaryRow(
  tbody: HTMLTableSectionElement,
  summaryKind: string,
  headers: readonly string[],
  numericFlags: readonly boolean[],
): void {
  const label = SUMMARY_LABELS[summaryKind]
  if (!summaryKind || summaryKind === 'none' || !label) return
  const tr = tbody.insertRow()
  tr.className = 'report-skeleton-summary-row'
  headers.forEach((_, colIdx) => {
    const td = tr.insertCell()
    td.textContent = colIdx === 0 ? label : '—'
    if (colIdx > 0 && numericFlags[colIdx]) td.classList.add('is-number')
  })
}

/**
 * 渲染未试算状态的表格占位骨架。
 * @param state 节点视图状态
 * @param value 节点试算结果
 * @param context 页面与数据源元信息上下文
 */
function renderTableSkeleton(
  state: ViewState,
  value: NodeValue | null,
  context: BusinessNodeContext | null,
): void {
  const { attrs, body } = state
  const source = readText(attrs, 'table')
  const sourceLabel = source
    ? (context?.labelOf?.(source) ?? source)
    : '未选来源'
  const { headers, sampleRows, numericFlags } = resolveTableSkeletonColumns(
    attrs,
    context,
  )
  const headerBar = element('div', 'report-skeleton-meta')
  headerBar.appendChild(
    element(
      'span',
      'report-skeleton-badge',
      `数据表格 · ${sourceLabel} · ${headers.length}列`,
    ),
  )
  headerBar.appendChild(
    element(
      'span',
      'report-skeleton-hint',
      value?.text || '点击配置 · 试算后填入真实数据',
    ),
  )
  body.appendChild(headerBar)

  const table = document.createElement('table')
  const density = tableDensityClass(headers.length)
  table.className = [
    'report-paper-table',
    'report-paper-table--skeleton',
    density,
  ]
    .filter(Boolean)
    .join(' ')
  applyColgroup(table, computeColumnWeights(headers, sampleRows))
  const head = table.createTHead().insertRow()
  for (const label of headers) head.appendChild(element('th', '', label))
  const tbody = table.createTBody()
  for (const sample of sampleRows) {
    const tr = tbody.insertRow()
    sample.forEach((cellText, colIdx) => {
      const td = tr.insertCell()
      td.textContent = cellText
      if (numericFlags[colIdx]) td.classList.add('is-number')
    })
  }
  appendSkeletonSummaryRow(
    tbody,
    readText(attrs, 'summary'),
    headers,
    numericFlags,
  )
  body.appendChild(table)

  const page = context?.page?.() ?? {}
  if (isNarrowTableLayout(headers.length, page.orientation, page.size)) {
    body.appendChild(
      element(
        'div',
        'report-node-warning',
        `当前表格共 ${headers.length} 列，在当前纸张方向下可能偏窄，建议切为横向纸张、关闭“时间”列或精简列数`,
      ),
    )
  }
}

/**
 * 提取单条图表序列的展示标签。
 * @param item 序列配置项
 * @param context 页面与数据源元信息上下文
 */
function seriesItemLabel(
  item: unknown,
  context: BusinessNodeContext | null,
): string {
  if (item === null || typeof item !== 'object' || Array.isArray(item))
    return ''
  const rec = item as Record<string, unknown>
  const customName = readText(rec, 'name')
  if (customName) return customName
  const source = readText(rec, 'table')
  const key = readText(rec, 'key')
  const meta = source
    ? context?.columnsOf?.(source)?.find((col) => col.key === key)
    : undefined
  return meta?.name || key
}

/**
 * 读取图表节点全部序列的展示名称列表。
 * @param attrs 图表节点属性
 * @param context 页面与数据源元信息上下文
 */
function readSeriesNames(
  attrs: Record<string, unknown>,
  context: BusinessNodeContext | null,
): string[] {
  const raw: unknown = attrs['series']
  if (!Array.isArray(raw)) return []
  const names: string[] = []
  for (const item of raw) {
    const label = seriesItemLabel(item, context)
    if (label) names.push(label)
  }
  return names
}

/**
 * 渲染未试算状态的图表占位骨架。
 * @param state 节点视图状态
 * @param value 节点试算结果
 * @param context 页面与数据源元信息上下文
 */
function renderChartSkeleton(
  state: ViewState,
  value: NodeValue | null,
  context: BusinessNodeContext | null,
): void {
  const { attrs, body } = state
  const kind = readText(attrs, 'kind') || 'line'
  const kindLabel = CHART_KIND_LABELS[kind] ?? '图表'
  const seriesNames = readSeriesNames(attrs, context)
  const frame = element('div', `report-chart-skeleton is-${kind}`)
  const head = element('div', 'report-skeleton-meta')
  head.appendChild(
    element(
      'span',
      'report-skeleton-badge',
      `${kindLabel} · ${seriesNames.length || 0} 条序列`,
    ),
  )
  head.appendChild(
    element(
      'span',
      'report-skeleton-hint',
      value?.text || '点击配置 · 试算后按 Word 同款图幅渲染',
    ),
  )
  frame.appendChild(head)

  const visual = element('div', 'report-chart-skeleton-visual')
  for (let i = 0; i < 6; i += 1) {
    visual.appendChild(element('span', `report-chart-bar bar-${i + 1}`))
  }
  frame.appendChild(visual)

  if (seriesNames.length > 0) {
    const chips = element('div', 'report-skeleton-chips')
    for (const label of seriesNames.slice(0, 6)) {
      chips.appendChild(element('span', 'report-skeleton-chip', label))
    }
    if (seriesNames.length > 6) {
      chips.appendChild(
        element('span', 'report-skeleton-chip', `+${seriesNames.length - 6}`),
      )
    }
    frame.appendChild(chips)
  }
  body.appendChild(frame)
}

/**
 * 构造行内业务节点的占位展示文本。
 * @param type 节点类型
 * @param attrs 节点属性对象
 */
function inlinePlaceholder(
  type: string,
  attrs: Record<string, unknown>,
): string {
  const label = LABELS[type] ?? type
  const expr = readText(attrs, 'expr')
  const unit = type === 'metricRef' ? readText(attrs, 'unit') : ''
  if (!expr) return `${label} · 点击配置`
  return unit ? `${expr}${unit}` : expr
}

/** 已渲染的节点视图快照，用于按字段与引用比对跳过无效重绘。 */
interface RenderedSnapshot {
  path: string
  signature: string
  period: string | null
  value: NodeValue | null
  orientation: string
  size: string
  colKey: string
}

/** 单个业务节点视图实例的内部状态。 */
interface ViewState {
  props: NodeViewRendererProps
  type: string
  attrs: Record<string, unknown>
  dom: HTMLElement
  body: HTMLElement
  lastAttrs: Record<string, unknown> | null
  lastSignature: string
  rendered: RenderedSnapshot | null
}

/**
 * 渲染行内业务节点的预览值或占位文本。
 * @param state 节点视图状态
 * @param value 节点试算结果
 */
function renderInline(state: ViewState, value: NodeValue | null): void {
  const { dom, type, attrs } = state
  const hasEvaluated = value !== null && typeof value.text === 'string'
  const isEmptyValue = hasEvaluated && value.text === ''
  dom.classList.toggle('report-data-node--value', hasEvaluated && !isEmptyValue)
  dom.classList.toggle('report-data-node--empty', isEmptyValue)
  if (!hasEvaluated) {
    dom.textContent = inlinePlaceholder(type, attrs)
    return
  }
  dom.textContent = isEmptyValue ? '（空条件文本）' : (value.text ?? '')
}

/**
 * 判断块级业务节点是否已有可展示的试算数据。
 * @param type 节点类型
 * @param value 节点试算结果
 */
function isFilled(type: string, value: NodeValue | null): value is NodeValue {
  if (value === null || value.text) return false
  return type === 'dsChart'
    ? hasChartData(value)
    : (value.columns?.length ?? 0) > 0
}

/**
 * 渲染块级业务节点的预览内容或占位骨架。
 * @param state 节点视图状态
 * @param value 节点试算结果
 * @param context 页面与数据源元信息上下文
 */
function renderBlock(
  state: ViewState,
  value: NodeValue | null,
  context: BusinessNodeContext | null,
): void {
  const { dom, body, type, attrs } = state
  render(null, body)
  body.replaceChildren()
  const caption = dom.querySelector('.report-node-caption')
  const titleText = value?.title || readText(attrs, 'title')
  if (caption) caption.textContent = titleText
  const filled = isFilled(type, value)
  dom.classList.toggle('report-data-node--value', filled)
  if (!filled) {
    if (type === 'dsTable') renderTableSkeleton(state, value, context)
    else renderChartSkeleton(state, value, context)
    return
  }
  if (type === 'dsChart')
    render(h(ReportChart, { node: value, paper: true }), body)
  else body.appendChild(paperTable(value))
}

/**
 * 按属性对象引用复用节点指纹，避免属性未变时重复序列化。
 * @param state 节点视图状态
 */
function cachedSignature(state: ViewState): string {
  if (state.lastAttrs !== state.attrs) {
    state.lastAttrs = state.attrs
    state.lastSignature = nodeSignature(state.type, state.attrs)
  }
  return state.lastSignature
}

/**
 * 构造数据表格关联列定义的轻量指纹字符串。
 * @param state 节点视图状态
 * @param context 页面与数据源元信息上下文
 */
function columnSnapshotKey(
  state: ViewState,
  context: BusinessNodeContext | null,
): string {
  const source = readText(state.attrs, 'table')
  const columns = source ? context?.columnsOf?.(source) : undefined
  if (!columns || columns.length === 0) return ''
  return columns.map((column) => `${column.key}:${column.name}`).join('\u001f')
}

/**
 * 比较两次节点渲染快照是否完全一致。
 * @param left 上一次渲染快照
 * @param right 本次候选渲染快照
 */
function sameSnapshot(
  left: RenderedSnapshot | null,
  right: RenderedSnapshot,
): boolean {
  return (
    left !== null &&
    left.path === right.path &&
    left.signature === right.signature &&
    left.period === right.period &&
    left.value === right.value &&
    left.orientation === right.orientation &&
    left.size === right.size &&
    left.colKey === right.colKey
  )
}

/**
 * 组装用于判断视图是否需要重绘的渲染快照。
 * @param state 节点视图状态
 * @param path 节点文档路径
 * @param signature 节点属性指纹
 * @param period 试算报告期
 * @param value 节点试算结果
 * @param context 页面与数据源元信息上下文
 */
function buildRenderSnapshot(
  state: ViewState,
  path: string,
  signature: string,
  period: string | null,
  value: NodeValue | null,
  context: BusinessNodeContext | null,
): RenderedSnapshot {
  const page = context?.page?.()
  return {
    path,
    signature,
    period,
    value,
    orientation: page?.orientation ?? 'portrait',
    size: page?.size ?? 'A4',
    colKey: columnSnapshotKey(state, context),
  }
}

/**
 * 根据最新试算结果与上下文刷新节点视图。
 * @param state 节点视图状态
 * @param store 试算结果存储
 * @param context 页面与数据源元信息上下文
 */
function refresh(
  state: ViewState,
  store: PreviewStore | null,
  context: BusinessNodeContext | null,
): void {
  const pos = state.props.getPos()
  const preview = store?.current() ?? null
  const signature = cachedSignature(state)
  const path =
    pos === undefined ? '' : nodePath(state.props.editor.state.doc, pos)
  const nodeId = readText(state.attrs, 'node_id')
  const value = path
    ? previewValue(preview, path, signature, nodeId || undefined)
    : null
  const snapshot = buildRenderSnapshot(
    state,
    path,
    signature,
    preview?.period ?? null,
    value,
    context,
  )
  if (sameSnapshot(state.rendered, snapshot)) return
  state.rendered = snapshot
  if (INLINE.has(state.type)) renderInline(state, value)
  else renderBlock(state, value, context)
  const label = LABELS[state.type] ?? state.type
  state.dom.title = `点击配置${label}`
  state.dom.setAttribute('aria-label', `配置${label} · ${summary(state.attrs)}`)
}

/**
 * 创建业务节点视图的外层容器与内容容器。
 * @param type 节点类型
 */
function shell(type: string): { dom: HTMLElement; body: HTMLElement } {
  if (INLINE.has(type)) {
    const dom = element('span', 'report-data-node')
    return { dom, body: dom }
  }
  const dom = element('div', 'report-data-node report-data-block')
  dom.appendChild(element('div', 'report-node-caption'))
  const body = element('div', 'report-node-body')
  dom.appendChild(body)
  return { dom, body }
}

/**
 * 创建业务节点视图渲染工厂。
 * @param store 正文试算结果存储
 * @param context 页面与数据源元信息上下文
 */
export function createBusinessNodeView(
  store: PreviewStore | null = null,
  context: BusinessNodeContext | null = null,
): NodeViewRenderer {
  return (props) => {
    const type = props.node.type.name
    const { dom, body } = shell(type)
    dom.dataset['reportNode'] = type
    dom.contentEditable = 'false'
    dom.tabIndex = 0
    dom.setAttribute('role', 'button')
    const state: ViewState = {
      props,
      type,
      attrs: props.node.attrs,
      dom,
      body,
      lastAttrs: null,
      lastSignature: '',
      rendered: null,
    }
    dom.addEventListener('click', () => openNode(props, dom))
    dom.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      openNode(props, dom)
    })
    refresh(state, store, context)
    const unsubscribe = store?.subscribe(() => refresh(state, store, context))
    return {
      dom,
      update: (node) => {
        if (node.type.name !== type) return false
        state.attrs = node.attrs
        refresh(state, store, context)
        return true
      },
      destroy: () => {
        unsubscribe?.()
        if (!INLINE.has(type)) render(null, body)
      },
      ignoreMutation: () => true,
      stopEvent: (event) =>
        event.type === 'click' ||
        (event instanceof KeyboardEvent &&
          (event.key === 'Enter' || event.key === ' ')),
    }
  }
}

export const businessNodeView: NodeViewRenderer = createBusinessNodeView()
