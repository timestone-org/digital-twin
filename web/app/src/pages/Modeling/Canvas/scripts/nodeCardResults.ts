/** @fileoverview 具名输出与报告里的运行事实；首行预览、缺字段和整帧统计分别展示。 */
import type { ModelingNodeRun } from '@dt/contracts'
import { formatMinuteStamp } from '@/utils/datetime'
import type { CardFact } from './nodeCardConfig'
import { grouped, niceNumber, percentText } from './numbers'
import { numberAt, textAt } from './formulaArgs'
import { recordOf, reportOf } from './reportBlocks'
import type { ReportBlock } from './reportBlocks'

type Item = Record<string, unknown>
type Detail = Pick<
  ModelingNodeRun,
  'preview' | 'report' | 'is_preview_truncated' | 'operator'
>
export interface CardResults {
  facts: CardFact[]
  note: string
  trainShare: number | null
}

function rowsAt(preview: Item, port: string): number | null {
  const item = recordOf(preview[port])
  return item['kind'] === 'frame'
    ? numberAt(recordOf(item['shape']), 'rows')
    : null
}
function countFact(
  label: string,
  amount: number | null,
  unit: string,
): CardFact[] {
  return amount === null ? [] : [{ label, value: `${grouped(amount)} ${unit}` }]
}
function itemsOf(value: unknown): Item[] {
  return Array.isArray(value) ? value.map(recordOf) : []
}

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
    ['noise_ratio', '噪声占比'],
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

function fieldsOfFrame(preview: Item): CardFact[] {
  const shape = recordOf(preview['shape'])
  const rows = numberAt(shape, 'rows'),
    cols = numberAt(shape, 'cols')
  if (rows === null || cols === null) return []
  return [{ label: '输出', value: `${grouped(rows)} 行 × ${grouped(cols)} 列` }]
}

function cellFacts(code: string, block: ReportBlock | undefined): CardFact[] {
  if (!block || !CELL_LABELS[code]) return []
  const cells = itemsOf(block.payload['by_column'])
  if (!cells.length) return []
  const values = cells.map((cell) => numberAt(cell, 'changed'))
  if (values.some((value) => value === null)) return []
  const sum = values.reduce<number>((total, value) => total + (value ?? 0), 0)
  // cells.by_column 可被限列，只汇总报告中确实存在的列。
  return [
    {
      label: CELL_LABELS[code] ?? '修改',
      value: `${grouped(sum)} 格（已记录 ${cells.length} 列）`,
    },
  ]
}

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

const TABLE_MEASURES: Readonly<Record<string, string>> = {
  correlation: '列对',
  describe_stats: '统计字段',
  group_aggregate: '分组',
}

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

function windowFacts(code: string, rows: Item, columns: Item): CardFact[] {
  const sample = itemsOf(rows['by_column'])[0] ?? {}
  const column = textAt(sample, 'key')
  const count = numberAt(sample, code === 'rolling_feature' ? 'head' : 'count')
  return [
    ...columnFacts(numberAt(columns, 'added_total'), columns),
    ...countFact(column + ' 开头缺失', count, '行'),
  ]
}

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

function blockPayload(blocks: ReportBlock[], kind: string): Item {
  return blocks.find((block) => block.kind === kind)?.payload ?? {}
}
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
/** 当前运行中本节点已记录的配置外事实。 */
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
