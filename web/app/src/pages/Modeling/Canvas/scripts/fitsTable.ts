/** @fileoverview 将拟合摘要转换为逐列表格列、行数据、摘要结论与公式。 */
import type { FormulaNode, FormulaTerm } from './formula'
import {
  columnOf,
  frac,
  nameOf,
  numOf,
  opOf,
  run,
  varOf,
  warnOf,
} from './formula'
import { niceNumber, percentText } from './numbers'
import type { FitSummary } from './reportBlocks'
import { recordOf } from './reportBlocks'

export const MAX_FIT_COLUMNS = 60 // 拟合逐列表最大列数。

export const BLANK = '—' // 缺失或不可用单元格占位符。

/** 拟合逐列表原始行。 */
export interface FitRow {
  key: string
  params: Record<string, unknown>
  skippedReason: string
}

/** 拟合表格列定义。 */
export interface FitColumn {
  key: string
  label: string
  width: string
  align: 'left' | 'right'
  slot: string
}

/** 拟合表格格式化行数据。 */
export interface FitTableRow {
  id: string
  name: string
  values: Record<string, string>
  reason: string
}

/** 拟合公式展示项。 */
export interface FitFormula {
  key: string
  nodes: FormulaNode[]
}

// 拟合参数键的中文显示名映射。
const PARAM_LABELS: Record<string, string> = {
  fill: '填充值',
  filled: '填了几格',
  null_ratio_before: '填前空值率',
  fit_rows: '拟合样本数',
  k: '倍数 k',
  mean: '均值 μ',
  sd: '标准差 σ',
  std: '标准差 σ',
  count: '样本数',
  null_ratio: '空值率',
  n_unique: '不同值',
  min: '最小值',
  p25: '25% 分位',
  p50: '中位数',
  p75: '75% 分位',
  max: '最大值',
  q1: '下四分位 Q1',
  q3: '上四分位 Q3',
  low: '下界',
  high: '上界',
  clipped_low: '夹回下界',
  clipped_high: '夹回上界',
  untouched: '没动的格',
  train_low: '训练段最小',
  train_high: '训练段最大',
  all_low: '全帧最小',
  all_high: '全帧最大',
  beyond_train: '全帧超出训练段',
  center: '中心',
  scale: '跨度',
  before_min: '缩放前最小',
  before_p50: '缩放前中位',
  before_mean: '缩放前均值',
  before_max: '缩放前最大',
  after_min: '缩放后最小',
  after_p50: '缩放后中位',
  after_mean: '缩放后均值',
  after_max: '缩放后最大',
  categories: '类目数',
  kept: '保留',
  cut: '剔除',
  hit_rows: '命中行',
  unseen_rows: '未知类别行数',
  blank_rows: '空值行',
  unseen_ratio: '未知类别占比',
  blank_ratio: '空值占比',
  explained: '解释方差',
  cumulative: '累计解释方差',
  terms_total: '项数',
  coef: '系数 β',
  sigma: '列标准差 σ',
  contribution: '可比贡献',
  odds_ratio: '几率比',
}

// 按百分数格式展示的比率参数键集合。
const RATIO_KEYS = new Set([
  'explained',
  'cumulative',
  'null_ratio',
  'null_ratio_before',
  'unseen_ratio',
  'blank_ratio',
])

/**
 * 判断参数键是否为比率类型。
 * @param key 参数键名。
 */
function isRatio(key: string): boolean {
  return RATIO_KEYS.has(key)
}

/**
 * 提取字符串值，非字符串返回空串。
 * @param value 待提取的原始值。
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 提取有限数值，否则返回 null。
 * @param value 待提取的原始值。
 */
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// 拟合项元数据键集合。
const FIT_META_KEYS = new Set(['key', 'params', 'skipped_reason'])

/**
 * 提取单列拟合参数对象。
 * @param item 单列原始记录。
 */
function paramsOf(item: Record<string, unknown>): Record<string, unknown> {
  if ('params' in item) return recordOf(item['params'])
  return Object.fromEntries(
    Object.entries(item).filter(([key]) => !FIT_META_KEYS.has(key)),
  )
}

/**
 * 将拟合摘要拆解为逐列原始行。
 * @param fit 拟合摘要对象。
 */
export function fitRowsOf(fit: FitSummary): FitRow[] {
  return fit.byColumn.map((item) => ({
    key: asText(item['key']),
    params: paramsOf(item),
    skippedReason: asText(item['skipped_reason']),
  }))
}

/**
 * 格式化单个表格单元格内容。
 * @param key 参数键名。
 * @param value 单元格原始值。
 */
function cellText(key: string, value: unknown): string {
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'string') return value === '' ? BLANK : value
  const number = asNumber(value)
  if (number === null) return BLANK
  return isRatio(key) ? percentText(number * 100) : niceNumber(number)
}

/**
 * 判断参数值是否适合展示在单元格中。
 * @param value 参数值。
 */
function isCellable(value: unknown): boolean {
  return typeof value !== 'object' || value === null
}

/**
 * 根据拟合行中的标量参数生成表格列定义。
 * @param rows 拟合逐列数据。
 */
export function fitColumnsOf(rows: readonly FitRow[]): FitColumn[] {
  const made: FitColumn[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    for (const [key, value] of Object.entries(row.params)) {
      if (seen.has(key) || !isCellable(value)) continue
      seen.add(key)
      made.push({
        key,
        label: PARAM_LABELS[key] ?? key,
        width: '8rem',
        align: 'right',
        slot: `cell-${key}`,
      })
    }
  }
  return made
}

/**
 * 生成格式化后的拟合表格行。
 * @param rows 拟合逐列数据。
 * @param columns 表格列定义。
 */
export function fitTableRowsOf(
  rows: readonly FitRow[],
  columns: readonly FitColumn[],
): FitTableRow[] {
  return rows.map((row, at) => {
    const values: Record<string, string> = {}
    for (const column of columns) {
      values[column.key] = cellText(column.key, row.params[column.key])
    }
    return {
      id: `${at}:${row.key}`,
      name: row.key,
      values,
      reason: row.skippedReason,
    }
  })
}

/**
 * 判断是否存在被跳过拟合的列。
 * @param rows 拟合逐列数据。
 */
export function hasSkipped(rows: readonly FitRow[]): boolean {
  return rows.some((row) => row.skippedReason !== '')
}

/**
 * 生成拟合样本行数说明文字。
 * @param fit 拟合摘要对象。
 */
function rowsSentence(fit: FitSummary): string {
  const { trainRows, totalRows } = fit
  if (totalRows === 0) {
    return `基于 ${niceNumber(trainRows)} 行训练样本拟合。未记录总行数，无法计算样本占比`
  }
  if (trainRows === totalRows) {
    return (
      `训练样本共 ${niceNumber(trainRows)} 行，与总行数一致。` +
      '当前步骤之前未划分训练集和测试集，统计量根据全部样本计算'
    )
  }
  const share = percentText((trainRows / totalRows) * 100)
  return (
    `使用 ${niceNumber(trainRows)} 行训练样本拟合参数，` +
    `并将参数应用于全部 ${niceNumber(totalRows)} 行数据（训练样本占 ${share}）`
  )
}

/**
 * 生成各列拟合完成情况说明文字。
 * @param rows 拟合逐列数据。
 */
function columnsSentence(rows: readonly FitRow[]): string {
  const skipped = rows.filter((row) => row.skippedReason !== '').length
  const total = niceNumber(rows.length)
  if (skipped === 0) return `全部 ${total} 列均已完成参数拟合`
  return `共 ${total} 列，其中 ${niceNumber(skipped)} 列未拟合出参数。请查看表中各列的原因`
}

/**
 * 生成拟合摘要总体结论文字。
 * @param fit 拟合摘要对象。
 * @param rows 拟合逐列数据。
 */
export function fitsSummary(fit: FitSummary, rows: readonly FitRow[]): string {
  const parts: string[] = []
  if (fit.method !== '') parts.push(`拟合方法：${fit.method}`)
  parts.push(rowsSentence(fit))
  if (rows.length > 0) parts.push(columnsSentence(rows))
  if (rows.length >= MAX_FIT_COLUMNS) {
    parts.push(`已达到展示上限，仅显示前 ${MAX_FIT_COLUMNS} 列。`)
  }
  return parts.join('；')
}

/**
 * 生成带符号的权重数值公式项。
 * @param weight 权重数值。
 * @param isFirst 是否为首项。
 */
function signedTerms(weight: number, isFirst: boolean): FormulaTerm[] {
  const sign = weight < 0 ? opOf('−') : opOf('+')
  const lead = isFirst && weight >= 0 ? [] : [sign]
  return [...lead, numOf(Math.abs(weight))]
}

/**
 * 生成主成分轴的线性组合公式。
 * @param key 列名。
 * @param params 列拟合参数。
 */
function axisFormula(
  key: string,
  params: Record<string, unknown>,
): FormulaNode[] | null {
  const raw = params['terms']
  if (!Array.isArray(raw)) return null
  const terms: FormulaTerm[] = [columnOf(key), opOf('=')]
  let placed = 0
  for (const item of raw) {
    const one = recordOf(item)
    const weight = asNumber(one['weight'])
    const center = asNumber(one['center'])
    if (weight === null) continue
    terms.push(...signedTerms(weight, placed === 0))
    terms.push(opOf('·'), opOf('('), columnOf(asText(one['key'])))
    if (center !== null) terms.push(opOf('−'), numOf(center))
    terms.push(opOf(')'))
    placed += 1
  }
  if (placed === 0) return null
  const rest = (asNumber(params['terms_total']) ?? 0) - raw.length
  if (rest > 0) {
    terms.push(opOf('+'), warnOf(`另有 ${niceNumber(rest)} 项未显示`))
  }
  return [run(...terms)]
}

/**
 * 根据拟合参数生成单列对应公式。
 * @param row 拟合逐列数据。
 */
export function fitFormulaOf(row: FitRow): FormulaNode[] | null {
  const params = row.params
  const axis = axisFormula(row.key, params)
  if (axis !== null) return axis
  const center = asNumber(params['center'])
  const scale = asNumber(params['scale'])
  if (center !== null && scale !== null && scale !== 0) {
    return [
      run(columnOf(row.key, '', '′'), opOf('=')),
      frac(
        [
          run(
            opOf('('),
            columnOf(row.key),
            opOf('−'),
            numOf(center),
            opOf(')'),
          ),
        ],
        [run(numOf(scale))],
      ),
    ]
  }
  const low = asNumber(params['low'])
  const high = asNumber(params['high'])
  if (low !== null && high !== null) {
    return [
      run(
        columnOf(row.key),
        opOf('='),
        opOf('min'),
        opOf('('),
        opOf('max'),
        opOf('('),
        columnOf(row.key),
        opOf(','),
        numOf(low),
        opOf(')'),
        opOf(','),
        numOf(high),
        opOf(')'),
      ),
    ]
  }
  return plainFormulaOf(row, params)
}

/**
 * 生成填充值或回归系数公式。
 * @param row 拟合逐列数据。
 * @param params 列拟合参数。
 */
function plainFormulaOf(
  row: FitRow,
  params: Record<string, unknown>,
): FormulaNode[] | null {
  const fill = asNumber(params['fill'])
  if (fill !== null) {
    return [
      run(
        columnOf(row.key),
        opOf('='),
        numOf(fill),
        nameOf('（原值为空的行）'),
      ),
    ]
  }
  const coef = asNumber(params['coef'])
  if (coef === null) return null
  const terms: FormulaTerm[] = [
    varOf('β'),
    opOf('('),
    columnOf(row.key),
    opOf(')'),
    opOf('='),
    numOf(coef),
  ]
  const contribution = asNumber(params['contribution'])
  if (contribution !== null) {
    terms.push(opOf(','), varOf('|β·σ|'), opOf('='), numOf(contribution))
  }
  const odds = asNumber(params['odds_ratio'])
  if (odds !== null) {
    terms.push(opOf(','), varOf('e^β'), opOf('='), numOf(odds))
  }
  return [run(...terms)]
}

/**
 * 生成可展示的逐列公式列表。
 * @param rows 拟合逐列数据。
 */
export function fitFormulasOf(rows: readonly FitRow[]): FitFormula[] {
  const made: FitFormula[] = []
  for (const row of rows) {
    const nodes = fitFormulaOf(row)
    if (nodes !== null) made.push({ key: row.key, nodes })
  }
  return made
}
