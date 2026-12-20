/** @fileoverview 具名输出与报告里的运行事实；首行预览、缺字段和整帧统计分别展示。 */
import type { ModelingNodeRun } from '@dt/contracts'
import { formatMinuteStamp } from '@/utils/datetime'
import type { CardFact } from './nodeCardConfig'
import { grouped, niceNumber, percentText } from './numbers'
import { numberAt, textAt } from './formulaArgs'
import { recordOf, reportOf } from './reportBlocks'
import type { ReportBlock } from './reportBlocks'

/** 通用键值记录类型。 */
type Item = Record<string, unknown>
/** 节点卡片结果提取所需的运行明细子集。 */
type Detail = Pick<
  ModelingNodeRun,
  'preview' | 'report' | 'is_preview_truncated' | 'operator'
>
/** 节点卡片上展示的运行结果摘要。 */
export interface CardResults {
  facts: CardFact[]
  note: string
  trainShare: number | null
}

/**
 * 读取指定输出端口表格预览的行数。
 * @param preview 节点输出预览对象
 * @param port 输出端口名
 */
function rowsAt(preview: Item, port: string): number | null {
  const item = recordOf(preview[port])
  return item['kind'] === 'frame'
    ? numberAt(recordOf(item['shape']), 'rows')
    : null
}
/**
 * 将数值构建为带单位的卡片事实项数组。
 * @param label 事实标签
 * @param amount 数值；为空时不生成
 * @param unit 显示单位
 */
function countFact(
  label: string,
  amount: number | null,
  unit: string,
): CardFact[] {
  return amount === null ? [] : [{ label, value: `${grouped(amount)} ${unit}` }]
}
/**
 * 将未知数组规范化为记录对象数组。
 * @param value 待转换的原始值
 */
function itemsOf(value: unknown): Item[] {
  return Array.isArray(value) ? value.map(recordOf) : []
}

// 各算子在卡片上优先展示的指标键与标签。
const METRICS: Readonly<Record<string, readonly [string, string][]>> = {
  regression_metrics: [
    ['r2', 'R²'],
    ['rmse', 'RMSE'],
  ],
  classification_metrics: [
    ['accuracy', '准确率'],
    ['f1', 'F1'],
  ],
  residual_analysis: [
    ['residual_mean', '残差均值'],
    ['residual_std', '残差标准差'],
  ],
  cross_validate: [
    ['score_mean', '折均分'],
    ['score_worst', '最差折'],
  ],
  clustering_analysis: [
    ['cluster_count', '实际簇数'],
    ['silhouette', '轮廓系数'],
  ],
  anomaly_model: [
    ['anomaly_rate', '异常占比'],
    ['test_rows', '测试行数'],
  ],
  anomaly_distance: [
    ['anomaly_rate', '异常占比'],
    ['test_rows', '测试行数'],
  ],
}
// 单元格改动类算子在卡片上的统计标签。
const CELL_LABELS: Readonly<Record<string, string>> = {
  cast_type: '转换失败',
  fill_missing: '填补',
  clip_outlier: '裁剪',
  standardize: '标准化',
  clamp_prediction: '修改预测',
  hvac_compliance_zero: '预测归零',
  replace_prediction: '修改预测',
  round_prediction: '修改预测',
}

/**
 * 从指标对象提取指定算子的卡片事实。
 * @param code 算子代码
 * @param metrics 指标记录对象
 */
function metricsFacts(code: string, metrics: Item): CardFact[] {
  const fields = METRICS[code] ?? []
  return fields.flatMap(([key, label]) => {
    if (!(key in metrics)) return []
    const amount = numberAt(metrics, key)
    if (amount === null)
      return [{ label, value: metrics[key] === null ? '无定义' : '未记录' }]
    const ratio = ['noise_ratio', 'anomaly_rate', 'accuracy', 'f1'].includes(
      key,
    )
    return [
      { label, value: ratio ? percentText(amount * 100) : niceNumber(amount) },
    ]
  })
}

/**
 * 提取输出数据帧的行列维度事实。
 * @param preview 数据帧预览对象
 */
function fieldsOfFrame(preview: Item): CardFact[] {
  const shape = recordOf(preview['shape'])
  const rows = numberAt(shape, 'rows'),
    cols = numberAt(shape, 'cols')
  if (rows === null || cols === null) return []
  return [{ label: '输出', value: `${grouped(rows)} 行 × ${grouped(cols)} 列` }]
}

/**
 * 汇总单元格改动报告中的修改格数事实。
 * @param code 算子代码
 * @param block 单元格报告块
 */
function cellFacts(code: string, block: ReportBlock | undefined): CardFact[] {
  if (!block || !CELL_LABELS[code]) return []
  const cells = itemsOf(block.payload['by_column'])
  if (!cells.length) return []
  const values = cells.map((cell) => numberAt(cell, 'changed'))
  if (values.some((value) => value === null)) return []
  const sum = values.reduce<number>((total, value) => total + (value ?? 0), 0)
  return [
    {
      label: CELL_LABELS[code] ?? '修改',
      value: `${grouped(sum)} 格（已记录 ${cells.length} 列）`,
    },
  ]
}

/**
 * 从主分解报告块提取首要特征事实。
 * @param blocks 节点报告块列表
 */
function metricLeader(blocks: ReportBlock[]): CardFact[] {
  const ranked = blocks.find(
    (block) => block.kind === 'breakdown' && block.isPrimary,
  )
  const entries = itemsOf(ranked?.payload['items']).filter(
    (entry) => numberAt(entry, 'value') !== null,
  )
  const first = entries.sort(
    (a, b) => (numberAt(b, 'value') ?? 0) - (numberAt(a, 'value') ?? 0),
  )[0]
  return first
    ? [
        {
          label: '首要特征',
          value: `${textAt(first, 'name')} · ${niceNumber(numberAt(first, 'value'))}`,
        },
      ]
    : []
}

/**
 * 从时间轴报告块提取实际数据时段事实。
 * @param block 时间轴报告块
 */
function sourceSpan(block: ReportBlock | undefined): CardFact[] {
  const since = textAt(block?.payload ?? {}, 'actual_since')
  const until = textAt(block?.payload ?? {}, 'actual_until')
  return since && until
    ? [
        {
          label: '实际时段',
          period: {
            since: formatMinuteStamp(since),
            until: formatMinuteStamp(until),
          },
          value: `${formatMinuteStamp(since)} – ${formatMinuteStamp(until)}`,
        },
      ]
    : []
}

/**
 * 提取主成分分析的成分数量与累计解释方差事实。
 * @param added 新增主成分列数
 * @param blocks 节点报告块列表
 */
function pcaFacts(added: number | null, blocks: ReportBlock[]): CardFact[] {
  const structure = blocks.find((block) => block.kind === 'structure')?.payload
  const cumulative = structure?.['cumulative']
  const total: unknown =
    Array.isArray(cumulative) && cumulative.length === added
      ? cumulative.at(-1)
      : null
  return [
    ...countFact('主成分', added, '列'),
    ...(typeof total === 'number'
      ? [{ label: '累计解释方差', value: percentText(total * 100) }]
      : []),
  ]
}

/**
 * 根据新增列信息生成卡片事实。
 * @param added 新增列总数
 * @param columns 列变化报告载荷
 */
function columnFacts(added: number | null, columns: Item): CardFact[] {
  if (added === null || added === 0) return []
  const names = columns['added']
  const first: unknown = Array.isArray(names) ? names[0] : null
  return [
    {
      label: '新增列',
      value: `${typeof first === 'string' ? first + ' · ' : ''}${added} 列`,
    },
  ]
}

// 统计表类算子对应的输出项数标签。
const TABLE_MEASURES: Readonly<Record<string, string>> = {
  correlation: '列对',
  describe_stats: '统计字段',
  group_aggregate: '分组',
}

/**
 * 提取表格行列增删与匹配类事实。
 * @param code 算子代码
 * @param rows 行变化报告载荷
 * @param columns 列变化报告载荷
 * @param blocks 节点报告块列表
 */
function frameChanges(
  code: string,
  rows: Item,
  columns: Item,
  blocks: ReportBlock[],
): CardFact[] {
  if (code === 'drop_missing' && 'removed_total' in columns)
    return countFact('剔除', numberAt(columns, 'removed_total'), '列')
  if (code === 'resample')
    return countFact('输入', numberAt(rows, 'before'), '行')
  if (
    ['deduplicate', 'filter_rows', 'drop_missing', 'sample_rows'].includes(code)
  )
    return countFact('减少', numberAt(rows, 'dropped'), '行')
  if (['select_feature', 'select_columns'].includes(code))
    return countFact('移除', numberAt(columns, 'removed_total'), '列')
  if (code === 'ledger_join') {
    const matched = itemsOf(rows['funnel']).find(
      (stage) => stage['name'] === '两边都有',
    )
    return countFact('已匹配', numberAt(matched ?? {}, 'value'), '行')
  }
  const added = columnFacts(numberAt(columns, 'added_total'), columns)
  return added.length
    ? added
    : sourceSpan(blocks.find((block) => block.kind === 'axis'))
}

/**
 * 提取窗口与滞后特征算子的新增列与首部缺失事实。
 * @param code 算子代码
 * @param rows 行变化报告载荷
 * @param columns 列变化报告载荷
 */
function windowFacts(code: string, rows: Item, columns: Item): CardFact[] {
  const sample = itemsOf(rows['by_column'])[0] ?? {}
  const column = textAt(sample, 'key')
  const count = numberAt(sample, code === 'rolling_feature' ? 'head' : 'count')
  return [
    ...columnFacts(numberAt(columns, 'added_total'), columns),
    ...countFact(column + ' 开头缺失', count, '行'),
  ]
}

/**
 * 提取指定数值列在预览中的值域范围事实。
 * @param frame 数据帧预览对象
 * @param key 目标列名
 */
function valueRange(frame: Item, key: string): CardFact[] {
  const col = itemsOf(frame['columns']).find((item) => item['key'] === key)
  if (!col || col['dtype'] !== 'number') return []
  const low = numberAt(col, 'min'),
    high = numberAt(col, 'max')
  if (low === null || high === null)
    return col['null_ratio'] === 1 ? [{ label: key, value: '全为空值' }] : []
  const unit = textAt(col, 'unit')
  return [
    {
      label: key + (unit ? ' · ' + unit : ''),
      value:
        low === high
          ? '常量 ' + niceNumber(low)
          : niceNumber(low) + ' – ' + niceNumber(high),
    },
  ]
}

/**
 * 提取数值变换类算子输出列的值域事实。
 * @param code 算子代码
 * @param frame 数据帧预览对象
 * @param columns 列变化报告载荷
 * @param config 节点配置
 */
function transformationRange(
  code: string,
  frame: Item,
  columns: Item,
  config: Readonly<Item>,
): CardFact[] {
  if (
    ![
      'column_math',
      'numeric_transform',
      'difference',
      'rank_rows',
      'cumulative_stats',
    ].includes(code)
  )
    return []
  const keys = columns['added']
  const inputs = config['columns']
  const key: unknown =
    textAt(config, 'output_column') ||
    (Array.isArray(keys) && keys[0]) ||
    (Array.isArray(inputs) && inputs[0])
  return typeof key === 'string' ? valueRange(frame, key) : []
}

/**
 * 查找指定类型报告块的载荷对象。
 * @param blocks 节点报告块列表
 * @param kind 目标报告块类型
 */
function blockPayload(blocks: ReportBlock[], kind: string): Item {
  return blocks.find((block) => block.kind === kind)?.payload ?? {}
}
/**
 * 提取数据帧处理类算子的卡片事实。
 * @param detail 节点运行明细
 * @param blocks 节点报告块列表
 * @param config 节点配置
 */
function frameFacts(
  detail: Detail,
  blocks: ReportBlock[],
  config: Readonly<Item>,
): CardFact[] {
  const { operator, preview } = detail
  const frame = recordOf(preview['frame'] ?? preview['scored'])
  const output = fieldsOfFrame(frame)
  const rows = blockPayload(blocks, 'rows')
  const columns = blockPayload(blocks, 'columns')
  const changed = cellFacts(
    operator,
    blocks.find((block) => block.kind === 'cells'),
  )
  if (changed.length) return [...changed, ...output]
  const measure = TABLE_MEASURES[operator]
  if (measure)
    return [
      ...countFact(measure, rowsAt(preview, 'frame'), '项'),
      ...countFact('输入', numberAt(rows, 'before'), '行'),
    ]
  if (['rolling_feature', 'lag_feature'].includes(operator))
    return windowFacts(operator, rows, columns)
  const range = transformationRange(operator, frame, columns, config)
  if (range.length) return [...output, ...range]
  if (operator === 'pca')
    return pcaFacts(numberAt(columns, 'added_total'), blocks)
  return [...output, ...frameChanges(operator, rows, columns, blocks)]
}

/**
 * 提取训练、评估或规则类算子的卡片事实。
 * @param detail 节点运行明细
 * @param blocks 节点报告块列表
 * @param config 节点配置
 */
function trainingFacts(
  detail: Detail,
  blocks: ReportBlock[],
  config: Readonly<Item>,
): CardFact[] {
  const { operator, preview } = detail
  const metricPort = recordOf(preview['metrics'])
  const metrics =
    metricPort['kind'] === 'metrics' ? recordOf(metricPort['metrics']) : {}
  if (operator === 'feature_importance') return metricLeader(blocks)
  const reported = metricsFacts(operator, metrics)
  if (reported.length) return reported
  if (operator === 'energy_rules')
    return [
      ...countFact('计算摘要', rowsAt(preview, 'scored'), '行'),
      ...countFact('核算明细', rowsAt(preview, 'details'), '行'),
    ]
  const model = recordOf(preview['model'])
  if (model['kind'] === 'model') {
    const keys = model['feature_keys']
    return [
      ...countFact('输入特征', Array.isArray(keys) ? keys.length : null, '列'),
      ...countFact('测试打分', rowsAt(preview, 'scored'), '行'),
    ]
  }
  return frameFacts(detail, blocks, config)
}

/**
 * 提取数据集切分节点的训练/测试行数与占比结果。
 * @param preview 节点输出预览对象
 * @param blocks 节点报告块列表
 * @param config 节点配置
 * @param note 已有提示信息
 */
function splitResults(
  preview: Item,
  blocks: ReportBlock[],
  config: Readonly<Item>,
  note: string,
): CardResults {
  const train = rowsAt(preview, 'train'),
    test = rowsAt(preview, 'test')
  const share =
    train !== null && test !== null && train + test > 0
      ? train / (train + test)
      : null
  const segments = blocks.find((block) => block.kind === 'axis')?.payload[
    'segments'
  ]
  const since = textAt(
    itemsOf(segments).find((item) => item['label'] === '测试集') ?? {},
    'since_text',
  )
  return {
    facts: [
      ...countFact('训练集', train, '行'),
      ...countFact('测试集', test, '行'),
    ],
    trainShare: share,
    note:
      config['method'] !== 'random' && since
        ? `测试段始于 ${formatMinuteStamp(since)}`
        : note,
  }
}
/**
 * 提取当前节点运行记录中用于卡片展示的事实、提示与训练占比。
 * @param detail 节点运行明细
 * @param config 节点配置
 */
export function cardResultsOf(
  detail: Detail | undefined,
  config: Readonly<Item>,
): CardResults {
  if (!detail) return { facts: [], note: '', trainShare: null }
  const blocks = reportOf(detail.report).blocks
  const truncated = Object.values(detail.preview).some(
    (port) => recordOf(recordOf(port)['provenance'])['is_truncated'] === true,
  )
  const notes = blocks
    .flatMap((block) => itemsOf(block.payload['notes']))
    .find(
      (item) => item['level'] === 'alert' && typeof item['text'] === 'string',
    )
  const note = truncated ? '取数已触及行数上限' : textAt(notes ?? {}, 'text')
  if (['split_dataset', 'split_samples'].includes(detail.operator))
    return splitResults(detail.preview, blocks, config, note)

  return {
    facts: trainingFacts(detail, blocks, config).slice(0, 2),
    trainShare: null,
    note,
  }
}
