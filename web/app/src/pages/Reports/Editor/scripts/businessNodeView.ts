/**
 * @fileoverview 业务节点的正文视图：试算后按 Word 成品的版式与列宽比例显示真实数据，
 * 未试算时按实际配置的列头、图高与比例展示高保真纸面骨架；回写时核对当前实例。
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

type NodeValue = ReportSchemas['NodeValue']

/** 节点占位骨架可读取的页面与数据源元信息。 */
export interface BusinessNodeContext {
  page?: () => ReportPage
  columnsOf?: (source: string) => SourceColumn[]
  labelOf?: (source: string) => string
}

const LABELS: Record<string, string> = {
  metricRef: '指标',
  condText: '条件文本',
  dsChart: '图表',
  dsTable: '表格',
}
const CHART_KIND_LABELS: Record<string, string> = {
  line: '折线图',
  bar: '柱状图',
  pie: '饼图',
}
const SUMMARY_LABELS: Record<string, string> = {
  avg: '均值',
  sum: '合计',
  max: '最大值',
  min: '最小值',
  count: '计数',
}
const INLINE = new Set(['metricRef', 'condText'])
/** 与 table_layout.py 同一条右对齐判定。 */
const NUMBER = /^[+-]?\d+(?:\.\d+)?$/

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

function readText(attrs: Record<string, unknown>, key: string): string {
  const value: unknown = attrs[key]
  return typeof value === 'string' ? value.trim() : ''
}

function readStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function summary(attrs: Record<string, unknown>): string {
  const text = readText(attrs, 'title') || readText(attrs, 'expr')
  return text || '点击配置'
}

function element(tag: string, className: string, text = ''): HTMLElement {
  const created = document.createElement(tag)
  if (className) created.className = className
  if (text) created.textContent = text
  return created
}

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

/** 纸面上的 Word 表格复刻，使用与服务端 table_layout.py 一致的列宽权重。 */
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

/** 表格占位骨架：完整纸面宽度 + 实际列头 + 与 Word 一致的列宽比例 + 拥挤提示。 */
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

/** 图表占位骨架：固定 7.78cm 高度与 Word 成品图幅对齐。 */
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

interface ViewState {
  props: NodeViewRendererProps
  type: string
  attrs: Record<string, unknown>
  dom: HTMLElement
  body: HTMLElement
  rendered: string
}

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

function isFilled(type: string, value: NodeValue | null): value is NodeValue {
  if (value === null || value.text) return false
  return type === 'dsChart'
    ? hasChartData(value)
    : (value.columns?.length ?? 0) > 0
}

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

function buildRenderCacheKey(
  state: ViewState,
  path: string,
  signature: string,
  previewPeriod: string | null,
  value: NodeValue | null,
  context: BusinessNodeContext | null,
): string {
  const page = context?.page?.()
  const source = readText(state.attrs, 'table')
  const colNames = source
    ? (context?.columnsOf?.(source)?.map((c) => `${c.key}:${c.name}`) ?? [])
    : []
  return JSON.stringify([
    path,
    signature,
    previewPeriod,
    value,
    page?.orientation ?? 'portrait',
    page?.size ?? 'A4',
    colNames,
  ])
}

function refresh(
  state: ViewState,
  store: PreviewStore | null,
  context: BusinessNodeContext | null,
): void {
  const pos = state.props.getPos()
  const preview = store?.current() ?? null
  const signature = nodeSignature(state.type, state.attrs)
  const path =
    pos === undefined ? '' : nodePath(state.props.editor.state.doc, pos)
  const nodeId = readText(state.attrs, 'node_id')
  const value = path
    ? previewValue(preview, path, signature, nodeId || undefined)
    : null
  const key = buildRenderCacheKey(
    state,
    path,
    signature,
    preview?.period ?? null,
    value,
    context,
  )
  if (key === state.rendered) return
  state.rendered = key
  if (INLINE.has(state.type)) renderInline(state, value)
  else renderBlock(state, value, context)
  const label = LABELS[state.type] ?? state.type
  state.dom.title = `点击配置${label}`
  state.dom.setAttribute('aria-label', `配置${label} · ${summary(state.attrs)}`)
}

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
 * 业务节点视图工厂。
 * @param store 正文试算结果；缺省时只显示占位
 * @param context 页面与数据源元信息，用于高保真骨架渲染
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
      rendered: '',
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
