/** @fileoverview 将节点运行输出的原始摘要解析为前端结果视图数据结构。 */
/** 单列数据统计信息，非数值列的统计指标为 null。 */
export interface ColumnStat {
  key: string
  name: string
  dtype: string
  role: string
  unit: string
  nullRatio: number
  uniqueCount: number
  coerceFailed: number
  min: number | null
  max: number | null
  mean: number | null
  p50: number | null
}

/** 数据帧的来源表与时间范围信息。 */
export interface FrameProvenance {
  tableCodes: string[]
  since: string | null
  until: string | null
  /** 取数是否触及行数上限。 */
  isTruncated: boolean
}

/** 数据帧输出摘要。 */
export interface FramePreview {
  kind: 'frame'
  rowCount: number
  colCount: number
  columns: ColumnStat[]
  indexName: string
  /** 时间索引前若干行的 ISO 时刻串。 */
  indexHead: string[]
  head: unknown[][]
  isRowsTruncated: boolean
  isColsTruncated: boolean
  provenance: FrameProvenance
}

/** 模型输出摘要。 */
export interface ModelPreview {
  kind: 'model'
  algo: string
  task: string
  featureKeys: string[]
  targetKey: string
  hyperParams: [string, string][]
  /** 模型是否已完成训练。 */
  isFitted: boolean
  /** 拟合参数是否因摘要大小限制而被裁剪。 */
  isFittedTrimmed: boolean
  /** 特征列与权重列表，不支持系数的算法为空。 */
  coefficients: [string, number][]
  /** 分类模型的类别取值列表，不支持的算法为空。 */
  classes: number[]
  intercept: number | null
  servingChannel: string
  /** 模型实际保存的拟合参数字典。 */
  fitted?: Readonly<Record<string, unknown>>
}

/** 残差直方图的单个区间统计。 */
export interface ResidualBin {
  low: number
  high: number
  count: number
}

/** 评估指标输出摘要。 */
export interface MetricsPreview {
  kind: 'metrics'
  task: string
  /** 指标键值对列表，无定义指标值为 null。 */
  metrics: [string, number | null][]
  pairs: [number, number][]
  /** 真值与预测值散点数据是否已抽样截断。 */
  isPairsTruncated: boolean
  /** 散点数据是否因摘要大小限制而被移除。 */
  isPairsTrimmed: boolean
  residualBins: ResidualBin[]
  /** 分类任务的类别标签列表，回归任务为空。 */
  labels: string[]
  /** 混淆矩阵，行表示真实类别、列表示预测类别，无效格为 null。 */
  matrix: (number | null)[][]
}

/** 无法识别类型的输出摘要。 */
export interface UnknownPreview {
  kind: 'unknown'
  note: string
}

/** 节点输出摘要的联合类型。 */
export type Preview =
  FramePreview | ModelPreview | MetricsPreview | UnknownPreview

const CHANNEL_BINARY = 'binary' // 二进制模型产物的服务通道标识

/**
 * 将未知值安全读取为普通键值对象。
 *
 * @param value 待读取的值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全读取为字符串。
 *
 * @param value 待读取的值
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值安全读取为有限数值。
 *
 * @param value 待读取的值
 */
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 将未知值安全读取为计数值，无效时返回 0。
 *
 * @param value 待读取的值
 */
function asCount(value: unknown): number {
  return asNumber(value) ?? 0
}

/**
 * 将未知值安全读取为数组。
 *
 * @param value 待读取的值
 */
function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 将未知值安全读取为字符串数组。
 *
 * @param value 待读取的值
 */
function asTexts(value: unknown): string[] {
  return asList(value).map((item) => asText(item))
}

/**
 * 将毫秒时间戳列表转换为 ISO 时刻字符串列表。
 *
 * @param value 原始时间戳列表
 */
function momentsOf(value: unknown): string[] {
  return asList(value).map((item) => {
    const at = asNumber(item)
    return at === null ? '' : new Date(at).toISOString()
  })
}

/**
 * 解析单列统计信息对象。
 *
 * @param raw 原始列统计数据
 */
function columnStatOf(raw: unknown): ColumnStat {
  const item = asRecord(raw)
  return {
    key: asText(item['key']),
    name: asText(item['name']),
    dtype: asText(item['dtype']),
    role: asText(item['role']),
    unit: asText(item['unit']),
    nullRatio: asCount(item['null_ratio']),
    uniqueCount: asCount(item['n_unique']),
    coerceFailed: asCount(item['coerce_failed']),
    min: asNumber(item['min']),
    max: asNumber(item['max']),
    mean: asNumber(item['mean']),
    p50: asNumber(item['p50']),
  }
}

/**
 * 解析数据帧的来源元数据。
 *
 * @param raw 原始来源元数据
 */
function provenanceOf(raw: unknown): FrameProvenance {
  const item = asRecord(raw)
  const since = asText(item['since'])
  const until = asText(item['until'])
  return {
    tableCodes: asTexts(item['table_codes']),
    since: since === '' ? null : since,
    until: until === '' ? null : until,
    isTruncated: item['is_truncated'] === true,
  }
}

/**
 * 解析数据帧类型的摘要对象。
 *
 * @param raw 原始摘要对象
 */
function frameOf(raw: Record<string, unknown>): FramePreview {
  const shape = asRecord(raw['shape'])
  return {
    kind: 'frame',
    rowCount: asCount(shape['rows']),
    colCount: asCount(shape['cols']),
    columns: asList(raw['columns']).map(columnStatOf),
    indexName: asText(raw['index_name']),
    indexHead: momentsOf(raw['index_head']),
    head: asList(raw['head']).map((row) => asList(row)),
    isRowsTruncated: raw['rows_truncated'] === true,
    isColsTruncated: raw['cols_truncated'] === true,
    provenance: provenanceOf(raw['provenance']),
  }
}

/**
 * 从拟合参数字典中提取特征系数键值对列表。
 *
 * @param fitted 拟合参数字典
 */
function coefficientsOf(fitted: Record<string, unknown>): [string, number][] {
  const pairs: [string, number][] = []
  for (const [key, value] of Object.entries(asRecord(fitted['coef']))) {
    const number = asNumber(value)
    if (number !== null) pairs.push([key, number])
  }
  return pairs
}

/**
 * 从拟合参数字典中提取有效的分类类别数值列表。
 *
 * @param fitted 拟合参数字典
 */
function classesOf(fitted: Record<string, unknown>): number[] {
  const values: number[] = []
  for (const item of asList(fitted['classes'])) {
    const value = asNumber(item)
    if (value !== null) values.push(value)
  }
  return values
}

/**
 * 将超参数值格式化为可读文本。
 *
 * @param value 原始超参数值
 */
function formatHyperParam(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value)
  }
  return ''
}

/**
 * 解析模型类型的摘要对象。
 *
 * @param raw 原始摘要对象
 */
function modelOf(raw: Record<string, unknown>): ModelPreview {
  const hasFitted = 'fitted' in raw
  const fitted = asRecord(raw['fitted'])
  const channel = asText(raw['serving_channel'])
  const isBinary = channel === CHANNEL_BINARY
  return {
    kind: 'model',
    algo: asText(raw['algo']),
    task: asText(raw['task']),
    featureKeys: asTexts(raw['feature_keys']),
    targetKey: asText(raw['target_key']),
    hyperParams: Object.entries(asRecord(raw['hyper_params'])).map(
      ([key, value]) => [key, formatHyperParam(value)],
    ),
    isFitted: isBinary || (hasFitted && Object.keys(fitted).length > 0),
    isFittedTrimmed: !hasFitted && !isBinary,
    coefficients: coefficientsOf(fitted),
    classes: classesOf(fitted),
    intercept: asNumber(fitted['intercept']),
    servingChannel: channel,
    fitted,
  }
}

/**
 * 解析残差直方图区间列表。
 *
 * @param raw 原始区间数组
 */
function residualBinsOf(raw: unknown): ResidualBin[] {
  const bins: ResidualBin[] = []
  for (const item of asList(raw)) {
    const bin = asList(item)
    const low = asNumber(bin[0])
    const high = asNumber(bin[1])
    const count = asNumber(bin[2])
    if (low !== null && high !== null && count !== null) {
      bins.push({ low, high, count })
    }
  }
  return bins
}

/**
 * 解析混淆矩阵二维数组，无效单元格保留为 null。
 *
 * @param raw 原始矩阵数据
 */
function matrixOf(raw: unknown): (number | null)[][] {
  return asList(raw).map((row) => asList(row).map((cell) => asNumber(cell)))
}

/**
 * 解析评估指标类型的摘要对象。
 *
 * @param raw 原始摘要对象
 */
function metricsOf(raw: Record<string, unknown>): MetricsPreview {
  const pairs: [number, number][] = []
  for (const item of asList(raw['pairs'])) {
    const pair = asList(item)
    const left = asNumber(pair[0])
    const right = asNumber(pair[1])
    if (left !== null && right !== null) pairs.push([left, right])
  }
  const metrics: [string, number | null][] = Object.entries(
    asRecord(raw['metrics']),
  ).map(([key, value]) => [key, asNumber(value)])
  return {
    kind: 'metrics',
    task: asText(raw['task']),
    metrics,
    pairs,
    isPairsTruncated: raw['pairs_truncated'] === true,
    isPairsTrimmed: !('pairs' in raw),
    residualBins: residualBinsOf(raw['residual_bins']),
    labels: asTexts(raw['labels']),
    matrix: matrixOf(raw['matrix']),
  }
}

/** 节点单个输出端口的名称及其解析摘要。 */
export interface PortPreview {
  port: string
  preview: Preview
}

/**
 * 将按端口组织的结果摘要映射解析为逐端口摘要列表。
 *
 * @param raw 按端口键组织的原始摘要映射
 */
export function portPreviewsOf(raw: Record<string, unknown>): PortPreview[] {
  return Object.entries(raw).map(([port, value]) => ({
    port,
    preview: previewOf(asRecord(value)),
  }))
}

/**
 * 按摘要类型解析单份输出摘要，未知类型返回兜底对象。
 *
 * @param raw 原始输出摘要对象
 */
export function previewOf(raw: Record<string, unknown>): Preview {
  const kind = asText(raw['kind'])
  if (kind === 'frame') return frameOf(raw)
  if (kind === 'model') return modelOf(raw)
  if (kind === 'metrics') return metricsOf(raw)
  return {
    kind: 'unknown',
    note: asText(raw['note']) || '这一步没有可展示的结果',
  }
}
