/** @fileoverview 报告模板编辑器的 AI 工作面与草稿工具。 */
import type {
  AssistantToolCall,
  ReportBody,
  ReportDocument,
  ReportMetric,
  ReportPage,
  ReportPreview,
  ReportSchemas,
} from '@dt/contracts'

import type { AiSurface, SurfaceSnapshot } from '@/features/ai/surfaces'
import { bindingReportQuery } from '@/features/ai/bindingReportQuery'
import { readReportContent, replaceReportText, reportText } from './aiContent'
import { hasOwnPeriodSource } from './nodeForm'

// 报告编辑器工作面开放给助手的工具名清单
export const REPORT_TOOLS = [
  'report.read_content',
  'report.replace_text',
  'report.read_draft',
  'report.set_template',
  'report.upsert_metric',
  'report.insert_content',
  'report.set_page',
  'report.validate_draft',
  'report.preview_draft',
] as const

const MAX_OUTLINE_NODES = 120 // 默认提纲节点上限
const MAX_NODE_TEXT = 240 // 单节点文本摘要字符上限
const MAX_SNAPSHOT_METRICS = 40 // 快照最多携带的指标条数
const MAX_METRIC_EXPR = 160 // 指标表达式摘要字符上限
const MAX_ATTR_ARRAY_ITEMS = 10 // 节点属性数组摘要项上限
const MAX_ATTR_ITEM_TEXT = 80 // 节点属性摘要字段字符上限
const MAX_SNAPSHOT_CHARS = 16_000 // 工作面快照总字符预算
// 提纲快照保留的节点属性白名单
const OUTLINE_ATTRS = [
  'level',
  'expr',
  'precision',
  'unit',
  'title',
  'table',
  'keys',
  'series',
  'window',
  'offset',
  'anchor',
  'kind',
  'limit',
] as const

/** 正文提纲分页遍历状态。 */
interface OutlineState {
  items: SurfaceSnapshot[]
  isTruncated: boolean
  total: number
  offset: number
  limit: number
}

/** 报告模板编辑器 AI 工作面依赖接口。 */
export interface ReportSurfaceDeps {
  templateId: () => string
  draft: () => ReportBody
  setDraft: (draft: ReportBody) => void
  canEdit: () => boolean
  insert: (node: ReportDocument) => void
  validate: (draft: ReportBody) => Promise<ReportSchemas['ValidationOut']>
  preview: (period: string, draft: ReportBody) => Promise<ReportPreview>
  showPreview: (preview: ReportPreview) => void
}

/**
 * 构造报告模板编辑器的助手工作面。
 * @param deps 编辑器状态与动作依赖
 */
export function createReportSurface(deps: ReportSurfaceDeps): AiSurface {
  return {
    kind: 'report-editor',
    label: '报告模板编辑器',
    tools: REPORT_TOOLS,
    snapshot: () => snapshotOf(deps),
    run: (call) => runTool(deps, call),
  }
}

/**
 * 判断取值是否为普通对象记录。
 * @param value 待判断取值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 生成截断后的指标摘要对象。
 * @param metric 报告指标定义
 */
function compactMetric(metric: ReportMetric): SurfaceSnapshot {
  return {
    name: metric.name.slice(0, MAX_ATTR_ITEM_TEXT),
    ...(metric.mode === undefined ? {} : { mode: metric.mode }),
    ...(metric.table
      ? { table: metric.table.slice(0, MAX_ATTR_ITEM_TEXT) }
      : {}),
    ...(metric.key ? { key: metric.key.slice(0, MAX_ATTR_ITEM_TEXT) } : {}),
    ...(metric.agg === undefined ? {} : { agg: metric.agg }),
    ...(metric.offset === undefined ? {} : { offset: metric.offset }),
    ...(metric.window ? { window: metric.window.slice(0, 32) } : {}),
    ...(metric.anchor === undefined ? {} : { anchor: metric.anchor }),
    ...(metric.unit ? { unit: metric.unit.slice(0, 32) } : {}),
    ...(metric.expr ? { expr: metric.expr.slice(0, MAX_METRIC_EXPR) } : {}),
  }
}

/**
 * 生成截断后的页面版式摘要对象。
 * @param page 报告页面配置
 */
function compactPage(page: ReportPage | undefined): SurfaceSnapshot {
  if (!page) return {}
  return {
    ...page,
    ...(typeof page.header === 'string'
      ? { header: page.header.slice(0, MAX_NODE_TEXT) }
      : {}),
    ...(typeof page.footer === 'string'
      ? { footer: page.footer.slice(0, MAX_NODE_TEXT) }
      : {}),
    ...(page.watermark
      ? {
          watermark: {
            ...page.watermark,
            ...(typeof page.watermark.text === 'string'
              ? { text: page.watermark.text.slice(0, 128) }
              : {}),
          },
        }
      : {}),
  }
}

/** 正文提纲摘要与条目集合。 */
interface OutlineBundle {
  summary: SurfaceSnapshot
  items: SurfaceSnapshot[]
}

/**
 * 按总字符预算依次裁剪提纲条目与指标列表。
 * @param payload 待发送的工作面快照
 * @param metrics 快照中的指标摘要列表
 * @param outline 快照中的提纲摘要与条目
 */
function fitSnapshotBudget(
  payload: SurfaceSnapshot,
  metrics: SurfaceSnapshot[],
  outline: OutlineBundle,
): void {
  if (JSON.stringify(payload).length <= MAX_SNAPSHOT_CHARS) return
  while (
    outline.items.length > 0 &&
    JSON.stringify(payload).length > MAX_SNAPSHOT_CHARS
  ) {
    outline.items.pop()
    outline.summary['is_truncated'] = true
  }
  while (
    metrics.length > 0 &&
    JSON.stringify(payload).length > MAX_SNAPSHOT_CHARS
  ) {
    metrics.pop()
    payload['metrics_truncated'] = true
  }
}

/**
 * 构造当前报告草稿的工作面快照。
 * @param deps 编辑器状态与动作依赖
 * @param args 可选提纲分页参数
 */
function snapshotOf(
  deps: ReportSurfaceDeps,
  args?: Readonly<Record<string, unknown>>,
): SurfaceSnapshot {
  const draft = deps.draft()
  const allMetrics = draft.metrics ?? []
  const metrics = allMetrics
    .slice(0, MAX_SNAPSHOT_METRICS)
    .map((item) => compactMetric(item))
  const outline = outlineOf(draft.doc_json, args)
  const payload: SurfaceSnapshot = {
    template_id: deps.templateId(),
    name: draft.name.slice(0, MAX_NODE_TEXT),
    granularity: draft.granularity ?? 'month',
    metric_count: allMetrics.length,
    metrics,
    ...(allMetrics.length > MAX_SNAPSHOT_METRICS
      ? { metrics_truncated: true }
      : {}),
    page: compactPage(draft.page_json),
    document: outline.summary,
  }
  if (args === undefined) fitSnapshotBudget(payload, metrics, outline)
  return payload
}

/**
 * 提取正文文档的分页提纲摘要。
 * @param document 报告正文文档
 * @param args 可选分页参数
 */
function outlineOf(
  document: ReportDocument | undefined,
  args?: Readonly<Record<string, unknown>>,
): OutlineBundle {
  const query = bindingReportQuery(args ?? {})
  const state: OutlineState = {
    items: [],
    isTruncated: false,
    total: 0,
    offset: query.offset,
    limit: args === undefined ? MAX_OUTLINE_NODES : query.limit,
  }
  if (document !== undefined) visitDocument(document, [], state)
  const summary: SurfaceSnapshot = {
    items: state.items,
    is_truncated: state.isTruncated,
    ...(args === undefined
      ? {}
      : {
          total: state.total,
          offset: state.offset,
          returned: state.items.length,
          has_more: state.isTruncated,
          next_offset: state.isTruncated
            ? state.offset + state.items.length
            : null,
        }),
  }
  return { summary, items: state.items }
}

/**
 * 递归遍历正文节点并按分页窗口收集提纲条目。
 * @param node 当前正文节点
 * @param path 当前节点索引路径
 * @param state 提纲分页收集状态
 */
function visitDocument(
  node: ReportDocument,
  path: number[],
  state: OutlineState,
): void {
  if (node.type !== 'text') {
    const index = state.total++
    if (index >= state.offset + state.limit) state.isTruncated = true
    if (index >= state.offset && index < state.offset + state.limit) {
      const text = reportText(node).slice(0, MAX_NODE_TEXT)
      const attrs = compactAttrs(node.attrs)
      state.items.push({
        path: path.join('.'),
        type: node.type,
        ...(text ? { text } : {}),
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
      })
    }
  }
  node.content?.forEach((child, index) => {
    visitDocument(child, [...path, index], state)
  })
}

/**
 * 压缩节点属性数组中的单个元素。
 * @param item 属性数组元素
 */
function compactAttrItem(item: unknown): unknown {
  if (typeof item === 'string') return item.slice(0, MAX_ATTR_ITEM_TEXT)
  if (typeof item === 'number' || typeof item === 'boolean') return item
  if (!isRecord(item)) return null
  const summary: Record<string, unknown> = {}
  for (const field of ['table', 'key', 'name', 'offset'] as const) {
    const value = item[field]
    if (typeof value === 'string')
      summary[field] = value.slice(0, MAX_ATTR_ITEM_TEXT)
    else if (typeof value === 'number') summary[field] = value
  }
  return summary
}

/**
 * 按白名单提取并压缩节点属性摘要。
 * @param attrs 节点原始属性对象
 */
function compactAttrs(
  attrs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (attrs === undefined) return {}
  const compact: Record<string, unknown> = {}
  for (const name of OUTLINE_ATTRS) {
    const value = attrs[name]
    if (typeof value === 'string') compact[name] = value.slice(0, MAX_NODE_TEXT)
    else if (typeof value === 'number' || typeof value === 'boolean')
      compact[name] = value
    else if (Array.isArray(value))
      compact[name] = value.slice(0, MAX_ATTR_ARRAY_ITEMS).map(compactAttrItem)
  }
  return compact
}

/**
 * 当调用显式指定分页参数时返回该窗口参数。
 * @param args 工具调用参数
 */
function negotiatedOutlineWindow(
  args: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return args.offset === undefined && args.limit === undefined
    ? undefined
    : args
}

/**
 * 分发并执行报告模板编辑器的助手工具调用。
 * @param deps 编辑器状态与动作依赖
 * @param call 助手工具调用
 */
async function runTool(
  deps: ReportSurfaceDeps,
  call: AssistantToolCall,
): Promise<unknown> {
  if (call.name === 'report.read_draft')
    return snapshotOf(deps, negotiatedOutlineWindow(call.arguments))
  if (call.name === 'report.read_content')
    return readReportContent(documentOf(deps.draft().doc_json), call)
  ensureEditable(deps)
  if (call.name === 'report.replace_text') {
    const current = deps.draft()
    deps.setDraft({
      ...current,
      doc_json: replaceReportText(documentOf(current.doc_json), call),
    })
    return { ok: true, staged: true, path: call.arguments.path }
  }
  if (call.name === 'report.set_template') return setTemplate(deps, call)
  if (call.name === 'report.upsert_metric') return upsertMetric(deps, call)
  if (call.name === 'report.insert_content') return insertContent(deps, call)
  if (call.name === 'report.set_page') return setPage(deps, call)
  if (call.name === 'report.validate_draft') {
    return await deps.validate(deps.draft())
  }
  if (call.name === 'report.preview_draft') {
    const result = await deps.preview(
      requiredText(call, 'period'),
      deps.draft(),
    )
    deps.showPreview(result)
    return result
  }
  throw new Error(`当前页面没有实现 ${call.name}`)
}

/**
 * 将空值文档规范化为空白报告文档。
 * @param document 原始正文文档
 */
function documentOf(
  document: ReportDocument | null | undefined,
): ReportDocument {
  return document ?? { type: 'doc' }
}

/**
 * 校验当前账号是否具备编辑报告模板的权限。
 * @param deps 编辑器状态与动作依赖
 */
function ensureEditable(deps: ReportSurfaceDeps): void {
  if (!deps.canEdit()) throw new Error('当前账号不能修改报告模板')
}

/**
 * 修改草稿中的模板基础信息。
 * @param deps 编辑器状态与动作依赖
 * @param call 助手工具调用
 */
function setTemplate(
  deps: ReportSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const current = deps.draft()
  const name = optionalText(call, 'name')
  if (name !== undefined && name.trim() === '')
    throw new Error('模板名称不能为空')
  const granularity = optionalGranularity(call.arguments['granularity'])
  const enabled = optionalBoolean(call, 'is_enabled')
  const description = optionalText(call, 'description')
  deps.setDraft({
    ...current,
    ...(name === undefined ? {} : { name }),
    ...(granularity === undefined ? {} : { granularity }),
    ...(enabled === undefined ? {} : { is_enabled: enabled }),
    ...(description === undefined ? {} : { description }),
  })
  return { ok: true, staged: true }
}

/**
 * 在草稿中新增或按名称覆盖报告指标。
 * @param deps 编辑器状态与动作依赖
 * @param call 助手工具调用
 */
function upsertMetric(
  deps: ReportSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const metric = metricOf(call)
  const current = deps.draft()
  const metrics = current.metrics ?? []
  const index = metrics.findIndex((item) => item.name === metric.name)
  const next = [...metrics]
  if (index < 0) next.push(metric)
  else next[index] = metric
  deps.setDraft({ ...current, metrics: next })
  return { ok: true, staged: true, replaced: index >= 0, name: metric.name }
}

/**
 * 从工具调用参数解析并校验报告指标定义。
 * @param call 助手工具调用
 */
function metricOf(call: AssistantToolCall): ReportMetric {
  const name = requiredText(call, 'name')
  const mode = metricMode(call.arguments['mode'])
  const metric: ReportMetric = {
    name,
    mode,
    offset: optionalInteger(call, 'offset') ?? 0,
    anchor: optionalAnchor(call.arguments['anchor']) ?? 'period',
  }
  assignOptionalText(metric, call, 'unit')
  assignOptionalText(metric, call, 'window')
  if (mode === 'expr') {
    metric.expr = requiredText(call, 'expr')
    return metric
  }
  metric.table = requiredText(call, 'table')
  metric.key = requiredText(call, 'key')
  const ownPeriod = hasOwnPeriodSource(metric.table)
  if (ownPeriod) {
    metric.offset = 0
    metric.anchor = 'period'
    metric.window = null
  }
  const agg = optionalAgg(call.arguments['agg'])
  if (mode === 'window_agg' && agg === undefined)
    throw new Error('window_agg 指标少了参数 agg')
  if (mode === 'at_bucket' && !ownPeriod && !metric.window)
    throw new Error('at_bucket 指标少了参数 window')
  if (agg !== undefined) metric.agg = agg
  return metric
}

/**
 * 从参数读取可选文本字段并写入指标对象。
 * @param metric 目标指标对象
 * @param call 助手工具调用
 * @param name 字段名称
 */
function assignOptionalText(
  metric: ReportMetric,
  call: AssistantToolCall,
  name: 'unit' | 'window',
): void {
  const value = optionalText(call, name)
  if (value !== undefined) metric[name] = value || null
}

/**
 * 根据工具调用构造正文或业务节点并插入编辑器。
 * @param deps 编辑器状态与动作依赖
 * @param call 助手工具调用
 */
function insertContent(
  deps: ReportSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const kind = requiredText(call, 'kind')
  const node = contentNode(call, kind)
  deps.insert(node)
  return { ok: true, staged: true, type: node.type }
}

/**
 * 根据节点类别构造待插入的报告正文节点。
 * @param call 助手工具调用
 * @param kind 节点类别标识
 */
function contentNode(call: AssistantToolCall, kind: string): ReportDocument {
  if (kind === 'paragraph' || kind === 'heading') {
    const text = requiredText(call, 'text')
    const level = optionalInteger(call, 'level', 1, 6) ?? 2
    return {
      type: kind,
      ...(kind === 'heading' ? { attrs: { level } } : {}),
      content: [{ type: 'text', text }],
    }
  }
  if (kind === 'metric_ref' || kind === 'conditional_text') {
    return {
      type: kind === 'metric_ref' ? 'metricRef' : 'condText',
      attrs: {
        expr: requiredText(call, 'expression'),
        precision: optionalInteger(call, 'precision', 0, 12) ?? 2,
      },
    }
  }
  return dataNode(call, kind)
}

/**
 * 构造图表或数据表格业务节点。
 * @param call 助手工具调用
 * @param kind 数据节点类别标识
 */
function dataNode(call: AssistantToolCall, kind: string): ReportDocument {
  if (!['line_chart', 'bar_chart', 'pie_chart', 'data_table'].includes(kind))
    throw new Error(`report.insert_content 不认识 kind=${kind}`)
  const table = requiredText(call, 'table')
  const key = requiredText(call, 'key')
  const title = optionalText(call, 'title') ?? ''
  const chartKind =
    kind === 'bar_chart' ? 'bar' : kind === 'pie_chart' ? 'pie' : 'line'
  return {
    type: kind === 'data_table' ? 'dsTable' : 'dsChart',
    attrs: {
      title,
      kind: chartKind,
      ...(chartKind === 'pie' ? { x_axis: 'field' } : {}),
      table,
      keys: [key],
      series: [{ table, key, name: optionalText(call, 'series_name') || key }],
      window: optionalText(call, 'window') || null,
      limit: optionalInteger(call, 'limit', 1, 1000) ?? 100,
    },
  }
}

/**
 * 更新草稿中的页面版式设置。
 * @param deps 编辑器状态与动作依赖
 * @param call 助手工具调用
 */
function setPage(
  deps: ReportSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const current = deps.draft()
  const page = pageOf(current.page_json ?? {}, call)
  deps.setDraft({ ...current, page_json: page })
  return { ok: true, staged: true, page }
}

/**
 * 将工具参数合并为更新后的页面配置。
 * @param current 当前页面配置
 * @param call 助手工具调用
 */
function pageOf(current: ReportPage, call: AssistantToolCall): ReportPage {
  const page: ReportPage = { ...current }
  const size = optionalPageSize(call.arguments['size'])
  const orientation = optionalOrientation(call.arguments['orientation'])
  const family = optionalText(call, 'font_family')
  const fontSize = optionalNumber(call, 'font_size_pt', 6, 72)
  const header = optionalText(call, 'page_header')
  const footer = optionalText(call, 'page_footer')
  const toc = optionalBoolean(call, 'is_toc_enabled')
  if (size !== undefined) page.size = size
  if (orientation !== undefined) page.orientation = orientation
  if (family !== undefined) page.font_family = family
  if (fontSize !== undefined) page.font_size_pt = fontSize
  if (header !== undefined) page.header = header
  if (footer !== undefined) page.footer = footer
  if (toc !== undefined) page.is_toc_enabled = toc
  applyWatermark(page, call)
  applyMargins(page, call)
  return page
}

/**
 * 按参数更新或清除页面水印配置。
 * @param page 目标页面配置
 * @param call 助手工具调用
 */
function applyWatermark(page: ReportPage, call: AssistantToolCall): void {
  const text = optionalText(call, 'watermark_text')
  if (text === undefined) return
  page.watermark = text ? { ...(page.watermark ?? {}), text } : null
}

/**
 * 按参数合并更新页面四边页边距。
 * @param page 目标页面配置
 * @param call 助手工具调用
 */
function applyMargins(page: ReportPage, call: AssistantToolCall): void {
  const top = optionalNumber(call, 'margin_top_cm', 0, 10)
  const bottom = optionalNumber(call, 'margin_bottom_cm', 0, 10)
  const left = optionalNumber(call, 'margin_left_cm', 0, 10)
  const right = optionalNumber(call, 'margin_right_cm', 0, 10)
  if ([top, bottom, left, right].every((value) => value === undefined)) return
  page.margins_cm = {
    ...(page.margins_cm ?? {}),
    ...(top === undefined ? {} : { top }),
    ...(bottom === undefined ? {} : { bottom }),
    ...(left === undefined ? {} : { left }),
    ...(right === undefined ? {} : { right }),
  }
}

/**
 * 读取必填的非空文本参数。
 * @param call 助手工具调用
 * @param name 参数名称
 */
function requiredText(call: AssistantToolCall, name: string): string {
  const value = optionalText(call, name)
  if (value === undefined || value.trim() === '')
    throw new Error(`${call.name} 少了参数 ${name}`)
  return value
}

/**
 * 读取可选的文本参数。
 * @param call 助手工具调用
 * @param name 参数名称
 */
function optionalText(
  call: AssistantToolCall,
  name: string,
): string | undefined {
  const value = call.arguments[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string')
    throw new Error(`${call.name} 的 ${name} 必须是文本`)
  return value
}

/**
 * 读取可选的布尔参数。
 * @param call 助手工具调用
 * @param name 参数名称
 */
function optionalBoolean(
  call: AssistantToolCall,
  name: string,
): boolean | undefined {
  const value = call.arguments[name]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean')
    throw new Error(`${call.name} 的 ${name} 必须是真假值`)
  return value
}

/**
 * 读取指定闭区间内的可选数值参数。
 * @param call 助手工具调用
 * @param name 参数名称
 * @param min 允许最小值
 * @param max 允许最大值
 */
function optionalNumber(
  call: AssistantToolCall,
  name: string,
  min: number,
  max: number,
): number | undefined {
  const value = call.arguments[name]
  if (value === undefined) return undefined
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new Error(`${call.name} 的 ${name} 必须在 ${min}–${max} 之间`)
  return value
}

/**
 * 读取指定闭区间内的可选整数参数。
 * @param call 助手工具调用
 * @param name 参数名称
 * @param min 允许最小值
 * @param max 允许最大值
 */
function optionalInteger(
  call: AssistantToolCall,
  name: string,
  min = -120,
  max = 120,
): number | undefined {
  const value = optionalNumber(call, name, min, max)
  if (value !== undefined && !Number.isInteger(value))
    throw new Error(`${call.name} 的 ${name} 必须是整数`)
  return value
}

/**
 * 校验并窄化指标计算模式取值。
 * @param value 原始模式参数值
 */
function metricMode(value: unknown): NonNullable<ReportMetric['mode']> {
  if (
    value === 'latest' ||
    value === 'at_bucket' ||
    value === 'window_agg' ||
    value === 'expr'
  )
    return value
  throw new Error('report.upsert_metric 的 mode 无效')
}

/**
 * 校验并窄化可选聚合方式取值。
 * @param value 原始聚合方式参数值
 */
function optionalAgg(value: unknown): ReportMetric['agg'] {
  if (value === undefined) return undefined
  if (
    value === 'avg' ||
    value === 'min' ||
    value === 'max' ||
    value === 'last' ||
    value === 'first' ||
    value === 'sum' ||
    value === 'count' ||
    value === 'delta'
  )
    return value
  throw new Error('report.upsert_metric 的 agg 无效')
}

/**
 * 校验并窄化可选锚定方式取值。
 * @param value 原始锚定参数值
 */
function optionalAnchor(value: unknown): ReportMetric['anchor'] {
  if (value === undefined || value === 'period' || value === 'latest')
    return value
  throw new Error('report.upsert_metric 的 anchor 无效')
}

/**
 * 校验并窄化可选报告周期取值。
 * @param value 原始周期参数值
 */
function optionalGranularity(value: unknown): ReportBody['granularity'] {
  if (
    value === undefined ||
    value === 'day' ||
    value === 'month' ||
    value === 'quarter' ||
    value === 'year'
  )
    return value
  throw new Error('report.set_template 的 granularity 无效')
}

/**
 * 校验并窄化可选纸张尺寸取值。
 * @param value 原始纸张尺寸参数值
 */
function optionalPageSize(value: unknown): ReportPage['size'] {
  if (
    value === undefined ||
    value === 'A4' ||
    value === 'A3' ||
    value === 'Letter' ||
    value === 'Legal'
  )
    return value
  throw new Error('report.set_page 的 size 无效')
}

/**
 * 校验并窄化可选纸张方向取值。
 * @param value 原始纸张方向参数值
 */
function optionalOrientation(value: unknown): ReportPage['orientation'] {
  if (value === undefined || value === 'portrait' || value === 'landscape')
    return value
  throw new Error('report.set_page 的 orientation 无效')
}
