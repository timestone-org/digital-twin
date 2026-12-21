/** @fileoverview 按算子生成画布节点卡片的关键参数摘要。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingOperator,
} from '@dt/contracts'
import {
  defaultsOf,
  fieldsOf,
  visibleFields,
} from '@/features/modeling-config/scripts/schemaForm'
import type { FormField } from '@/features/modeling-config/scripts/schemaForm'
import { isRelative } from './moment'
import { formatDateTime } from '@/utils/datetime'
import { percentText } from './numbers'
import { recordOf } from './reportBlocks'

/** 节点卡片上展示的单条配置摘要。 */
export interface CardFact {
  label: string
  value: string
  period?: { since: string; until: string }
}

// 各算子在卡片上展示的参数分组
export const CARD_CONFIG_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ledger_source: ['table_code', 'since until'],
  bdm_source: ['identifiers', 'granularity interval_minutes'],
  hvac_startup_events: ['room_id', 'precomputed_batch_id'],
  hvac_startup_filter: ['max_minutes row_limit', 'serial running_set'],
  hvac_startup_source: ['room_id serial running_set', 'precomputed_batch_id'],
  hvac_shutdown_source: [
    'room_id serial running_set',
    'precomputed_batch_id',
    'target',
    'lookback_days until',
  ],
  ledger_join: ['how', 'tolerance_ms'],
  key_join: ['left_key right_key', 'how'],
  concat_rows: ['columns_mode'],
  group_aggregate: ['group_columns', 'columns agg'],
  cast_type: ['columns', 'to on_error'],
  fill_missing: ['columns', 'strategy value'],
  drop_missing: ['subset', 'axis how'],
  filter_rows: ['column', 'op value'],
  clip_outlier: ['columns', 'method threshold'],
  text_transform: ['columns', 'method find replacement'],
  replace_values: ['columns', 'match replacement'],
  select_columns: ['columns'],
  deduplicate: ['columns', 'keep'],
  sort_rows: ['columns', 'direction nulls'],
  sample_rows: ['method', 'size_mode count ratio'],
  resample: ['bucket', 'agg'],
  time_shift: ['offset_minutes'],
  standardize: ['columns', 'method'],
  one_hot: ['columns', 'max_categories'],
  select_feature: ['columns', 'method top_k'],
  pca: ['columns', 'n_components'],
  time_feature: ['parts'],
  cyclic_time: ['cycles', 'timezone_offset_minutes'],
  lag_feature: ['columns', 'lags'],
  rolling_feature: ['columns', 'window stats'],
  difference: ['columns', 'method periods'],
  cumulative_stats: ['columns', 'method'],
  numeric_transform: ['columns', 'method factor offset digits'],
  column_math: ['left_column method right_column constant', 'output_column'],
  binning: ['columns', 'boundaries'],
  rank_rows: ['column group_columns', 'method output_column'],
  split_dataset: ['target_column', 'method test_ratio'],
  split_samples: ['method', 'test_ratio'],
  linear_regression: ['regularization', 'use_intercept'],
  logistic_regression: ['positive_threshold', 'regularization_strength'],
  tree_regressor: ['shape', 'max_depth n_estimators'],
  regression_model: ['algorithm', 'n_estimators n_neighbors max_iter alpha'],
  classification_model: [
    'algorithm',
    'n_estimators n_neighbors max_iter c_value',
  ],
  anomaly_distance: ['quantile', 'shrinkage'],
  anomaly_model: ['algorithm', 'quantile'],
  clustering_analysis: ['algorithm', 'columns'],
  energy_rules: ['kind', 'fields'],
  clamp_prediction: ['lower upper'],
  hvac_compliance_zero: [],
  replace_prediction: ['op threshold', 'value'],
  round_prediction: ['decimals', 'mode'],
  describe_stats: ['columns', 'ddof'],
  correlation: ['columns', 'method min_pairs'],
  regression_metrics: ['residual_bins', 'max_scatter_points'],
  classification_metrics: ['average', 'positive_label'],
  residual_analysis: ['bins'],
  feature_importance: ['repeats', 'random_state'],
  cross_validate: ['method', 'folds'],
}

/**
 * 获取节点各输入端口所连接上游节点的名称。
 * @param id 目标节点标识
 * @param graph 建模图数据
 * @param operators 算子定义映射
 */
export function inputLabelsFor(
  id: string,
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const edge of graph.edges) {
    if (edge.to_node !== id) continue
    const source = graph.nodes.find((node) => node.id === edge.from_node)
    if (source)
      labels[edge.to_port] =
        source.alias || operators.get(source.operator)?.name || source.operator
  }
  return labels
}

/**
 * 解析节点训练侧上游指定的监督目标列名。
 * @param id 目标节点标识
 * @param graph 建模图数据
 */
export function modelTargetFor(id: string, graph: ModelingGraph): string {
  const supported = [
    'linear_regression',
    'logistic_regression',
    'tree_regressor',
    'regression_model',
    'classification_model',
  ]
  const target = graph.nodes.find((node) => node.id === id)
  if (!target || !supported.includes(target.operator)) return ''
  let edge = graph.edges.find(
    (item) => item.to_node === id && item.to_port === 'train',
  )
  const seen = new Set<string>()
  while (edge && !seen.has(edge.from_node)) {
    seen.add(edge.from_node)
    const parent = graph.nodes.find((node) => node.id === edge?.from_node)
    if (!parent) break
    if (parent.operator === 'split_dataset')
      return edge.from_port === 'train' &&
        typeof parent.config['target_column'] === 'string'
        ? parent.config['target_column']
        : ''
    const incoming = graph.edges.filter((item) => item.to_node === parent.id)
    edge = incoming.length === 1 ? incoming[0] : undefined
  }
  return ''
}
/**
 * 将数组配置值格式化为简短文本。
 * @param value 数组配置值
 */
function listValue(value: unknown[]): string {
  const labels = value
    .map((item: unknown) => {
      if (typeof item === 'string' || typeof item === 'number')
        return String(item)
      const entry = recordOf(item)
      return (
        [entry['name'], entry['identifier'], entry['id'], entry['code']].find(
          (part): part is string => typeof part === 'string',
        ) ?? ''
      )
    })
    .filter(Boolean)
  if (labels.length === 0) return value.length ? `${value.length} 项` : '未选择'
  return labels.length > 2
    ? `${labels.slice(0, 2).join('、')} 等 ${value.length} 项`
    : labels.join('、')
}

/**
 * 返回字段值为空时的占位文本。
 * @param field 表单字段定义
 */
function blankText(field: FormField): string {
  if (field.widget === 'moment') return field.key === 'until' ? '此刻' : '最早'
  return field.isRequired ? '待配置' : '未指定'
}
/**
 * 格式化字符串类型的配置值。
 * @param field 表单字段定义
 * @param value 字符串配置值
 */
function stringValue(field: FormField, value: string): string {
  if (!value) return blankText(field)
  if (field.widget === 'moment')
    return isRelative(value) ? value : formatDateTime(value)
  return field.options.find((option) => option.value === value)?.label ?? value
}
/**
 * 格式化数组或对象类型的配置值。
 * @param field 表单字段定义
 * @param value 集合配置值
 */
function collectionValue(field: FormField, value: unknown): string {
  if (Array.isArray(value)) {
    if (!value.length && field.key === 'columns')
      return field.isRequired ? '待选择' : '按算子默认选列'
    return listValue(value)
  }
  return (
    Object.values(recordOf(value))
      .filter((item): item is string => typeof item === 'string')
      .join('、') || blankText(field)
  )
}
/**
 * 按字段定义将配置值格式化为可读文本。
 * @param field 表单字段定义
 * @param value 原始配置值
 */
function fieldText(field: FormField, value: unknown): string {
  if (typeof value === 'string') return stringValue(field, value)
  if (typeof value === 'number')
    return ['ratio', 'test_ratio', 'quantile'].includes(field.key)
      ? percentText(value * 100)
      : String(value)
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return collectionValue(field, value)
}

// 组合参数分组的显示标签映射
const JOINED_LABELS: Readonly<Record<string, string>> = {
  'since until': '取数时段',
  'room_id serial running_set': '房间 / 机组',
  'left_key right_key': '左右关联键',
  'method test_ratio': '切分 / 测试占比',
  'op value': '过滤条件',
  'lower upper': '预测值范围',
  'match replacement': '替换规则',
  'op threshold': '替换条件',
  'left_column method right_column constant': '运算',
}

/**
 * 将单组配置键转换为卡片摘要项。
 * @param group 空格分隔的参数键分组
 * @param fields 可见表单字段映射
 * @param config 合并默认值后的节点配置
 */
function lineOf(
  group: string,
  fields: ReadonlyMap<string, FormField>,
  config: Record<string, unknown>,
): CardFact | null {
  const shown = group.split(' ').flatMap((key) => {
    const field = fields.get(key)
    if (
      !field ||
      (key === 'value' &&
        config['strategy'] &&
        config['strategy'] !== 'constant')
    )
      return []
    if (
      ['serial', 'running_set', 'interval_minutes'].includes(key) &&
      config[key] == null
    )
      return []
    return [{ label: field.label, value: fieldText(field, config[key]) }]
  })
  if (!shown.length) return null
  const [first, second] = shown
  if (group === 'since until' && first && second)
    return {
      label: '取数时段',
      value: first.value + ' – ' + second.value,
      period: { since: first.value, until: second.value },
    }
  if (group.startsWith('n_estimators ')) return shown[0] ?? null
  return {
    label:
      JOINED_LABELS[group] ?? shown.map((entry) => entry.label).join(' / '),
    value: shown.map((entry) => entry.value).join(' · '),
  }
}

/**
 * 生成节点卡片展示的关键配置摘要列表。
 * @param node 画布节点
 * @param spec 算子定义
 */
export function cardConfigOf(
  node: ModelingGraphNode,
  spec: ModelingOperator | undefined,
): CardFact[] {
  if (!spec) return []
  if (node.operator === 'hvac_compliance_zero')
    return [{ label: '开机前已达标', value: '输出 0 分钟' }]
  const all = fieldsOf(spec.config_schema)
  const config = { ...defaultsOf(all), ...node.config }
  const fields = new Map(
    visibleFields(all, config).map((field) => [field.key, field]),
  )
  const groups =
    CARD_CONFIG_FIELDS[node.operator] ?? [...fields.keys()].slice(0, 2)
  return groups.flatMap((group) => lineOf(group, fields, config) ?? [])
}
