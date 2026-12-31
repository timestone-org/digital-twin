/** @fileoverview 建模公式的数据契约及配置快照、端口摘要与统计块读取工具。 */
import type { FormulaNode } from './formula'
import { percentText } from './numbers'
import type { PortPreview } from './preview'
import type { FramePreview, ModelPreview } from './preview'
import type { ReportBlock } from './reportBlocks'
import { recordOf } from './reportBlocks'

/** 公式变量说明项。 */
export interface FormulaLegend {
  symbol: string
  text: string
}

/** 单条公式的符号态、代入态与展示元数据。 */
export interface FormulaSpec {
  id: string
  title: string
  help?: string
  symbolic: FormulaNode[]
  filled: FormulaNode[] | null
  /** 无法代入实参时的原因说明。 */
  fallback: string | null
  /** 是否默认展开展示。 */
  isOpen: boolean
  legend: FormulaLegend[]
  notes: string[]
}

/** 生成公式所需的报告块、端口摘要与配置快照。 */
export interface FormulaContext {
  blocks: readonly ReportBlock[]
  ports: readonly PortPreview[]
  config: Readonly<Record<string, unknown>>
  schema?: Record<string, unknown> | undefined
}

/** 公式构造函数类型。 */
export type FormulaMaker = (context: FormulaContext) => FormulaSpec

// 缺少统计块时的回退提示文案
export const NO_BLOCK = '当前步骤的摘要缺少相应统计信息，无法代入数值。'
// 缺少配置参数时的回退提示文案
export const NO_CONFIG = '本次运行未记录该参数，无法代入数值。'

/** 通用数据项记录。 */
type Item = Record<string, unknown>

/**
 * 读取配置中的有限数值字段。
 * @param config 配置快照
 * @param key 字段名
 */
export function numberAt(
  config: Readonly<Record<string, unknown>>,
  key: string,
): number | null {
  const value = config[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 读取配置中的字符串字段。
 * @param config 配置快照
 * @param key 字段名
 */
export function textAt(
  config: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = config[key]
  return typeof value === 'string' ? value : ''
}

/**
 * 读取配置中的字符串数组字段。
 * @param config 配置快照
 * @param key 字段名
 */
export function textsAt(
  config: Readonly<Record<string, unknown>>,
  key: string,
): string[] {
  const value = config[key]
  if (!Array.isArray(value)) return []
  return value.filter((one): one is string => typeof one === 'string')
}

/**
 * 读取配置中的有限数值数组字段。
 * @param config 配置快照
 * @param key 字段名
 */
export function numbersAt(
  config: Readonly<Record<string, unknown>>,
  key: string,
): number[] {
  const value = config[key]
  if (!Array.isArray(value)) return []
  return value.filter(
    (one): one is number => typeof one === 'number' && Number.isFinite(one),
  )
}

/**
 * 查找指定名称的数据表端口预览。
 * @param ports 端口预览列表
 * @param port 端口名称
 */
export function frameAt(
  ports: readonly PortPreview[],
  port: string,
): FramePreview | null {
  for (const item of ports) {
    if (item.port === port && item.preview.kind === 'frame') return item.preview
  }
  return null
}

/**
 * 查找列表中的首个模型端口预览。
 * @param ports 端口预览列表
 */
export function modelAt(ports: readonly PortPreview[]): ModelPreview | null {
  for (const item of ports) {
    if (item.preview.kind === 'model') return item.preview
  }
  return null
}

/**
 * 读取模型端口预览中的指定超参文本。
 * @param ports 端口预览列表
 * @param key 超参名称
 */
export function hyperAt(ports: readonly PortPreview[], key: string): string {
  const model = modelAt(ports)
  if (model === null) return ''
  for (const [name, value] of model.hyperParams) {
    if (name === key) return value
  }
  return ''
}

/**
 * 读取模型端口预览中的指定数值超参。
 * @param ports 端口预览列表
 * @param key 超参名称
 */
export function hyperNumber(
  ports: readonly PortPreview[],
  key: string,
): number | null {
  const text = hyperAt(ports, key)
  const value = Number(text)
  return text !== '' && Number.isFinite(value) ? value : null
}

/**
 * 按类型与可选标题查找报告块。
 * @param blocks 报告块列表
 * @param kind 块类型
 * @param title 可选块标题
 */
export function blockAt(
  blocks: readonly ReportBlock[],
  kind: string,
  title = '',
): ReportBlock | null {
  for (const one of blocks) {
    if (one.kind !== kind) continue
    if (title !== '' && one.title !== title) continue
    return one
  }
  return null
}

/**
 * 提取拟合报告块中各列的拟合参数列表。
 * @param block 报告块
 */
export function fitParamsOf(block: ReportBlock | null): Item[] {
  if (block === null) return []
  const list = block.payload['by_column']
  if (!Array.isArray(list)) return []
  return list.map((one) => recordOf(one))
}

/**
 * 读取拟合参数列表首项的列名与参数对象。
 * @param items 拟合参数列表
 */
export function firstParams(items: readonly Item[]): [string, Item] | null {
  const head = items[0]
  if (head === undefined) return null
  const key = head['key']
  return typeof key === 'string' ? [key, recordOf(head['params'])] : null
}

/**
 * 提取明细报告块中的条目列表。
 * @param block 报告块
 */
export function breakdownItems(block: ReportBlock | null): Item[] {
  if (block === null) return []
  const list = block.payload['items']
  if (!Array.isArray(list)) return []
  return list.map((one) => recordOf(one))
}

/**
 * 按键名或显示名称查找明细项。
 * @param items 明细项列表
 * @param key 目标键名或名称
 */
export function itemAt(items: readonly Item[], key: string): Item | null {
  for (const one of items) {
    if (one['key'] === key || one['name'] === key) return one
  }
  return null
}

/**
 * 读取明细项中的有限数值字段。
 * @param item 明细项记录
 * @param key 字段名
 */
export function numberIn(item: Item, key: string): number | null {
  const value = item[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 将比例值格式化为百分比文本。
 * @param ratio 比例值
 */
export function percent(ratio: number): string {
  return percentText(ratio * 100)
}
