/** @fileoverview 指标名称、单位和说明，按列名索引的结果保留原始列名。 */
export type MetricSpace = 'metric' | 'column'

interface MetricSpec {
  label: string
  hint: string
}

const SCALED = '单位与预测目标相同'
const FOLD_SCORE = '回归使用 R²，分类使用准确率'

const SPECS: Record<string, MetricSpec> = {
  r2: { label: 'R²', hint: '决定系数，衡量预测对实际值变化的解释程度' },
  mape: {
    label: 'MAPE',
    hint: '平均绝对百分比误差，计算时排除实际值为零的样本',
  },
  accuracy: { label: '准确率', hint: '预测正确的样本占全部评估样本的比例' },
  precision: { label: '精确率', hint: '被预测为正类的样本中实际为正类的比例' },
  recall: { label: '召回率', hint: '实际正类中被正确识别的比例' },
  f1: { label: 'F1', hint: '精确率与召回率的调和平均数' },
  warning_count: {
    label: '算法提示数',
    hint: '本次聚类的收敛或退化提示条数，详情见结果说明',
  },
  rows: { label: '样本数', hint: '参与本次分析的输入行数' },
  feature_count: { label: '特征数', hint: '参与聚类的有效数值特征数' },
  cluster_count: {
    label: '簇数量',
    hint: '不含噪声标签的有效簇数，不代表真实类别数',
  },
  noise_rows: { label: '噪声行数', hint: '被密度聚类标记为噪声的观测数' },
  noise_ratio: { label: '噪声比例', hint: '噪声行占输入的比例，按 0–1 表示' },
  silhouette: {
    label: '轮廓系数',
    hint: '有效样本的簇内紧密与簇间分离程度；退化时无定义，不代表分类准确率',
  },
  silhouette_rows: {
    label: '轮廓计算样本数',
    hint: '计算轮廓系数实际使用的有界样本数',
  },
  inertia: {
    label: '簇内平方距离和',
    hint: '受样本量、特征尺度和簇数影响',
  },
  aic: { label: 'AIC', hint: '仅在相同数据和模型候选之间比较的信息准则' },
  bic: { label: 'BIC', hint: '仅在相同数据和模型候选之间比较的信息准则' },
  precision_macro: {
    label: '宏平均精确率',
    hint: '各类精确率等权平均，不表示某个正类',
  },
  recall_macro: { label: '宏平均召回率', hint: '各类召回率等权平均' },
  f1_macro: { label: '宏平均 F1', hint: '各类 F1 等权平均' },
  precision_weighted: { label: '加权精确率', hint: '按各类真实样本量加权平均' },
  recall_weighted: { label: '加权召回率', hint: '按各类真实样本量加权平均' },
  f1_weighted: { label: '加权 F1', hint: '按各类真实样本量加权平均' },
  test_rows: {
    label: '验证样本数',
    hint: '独立验证段参与检测的样本数',
  },
  fit_rows: {
    label: '拟合样本数',
    hint: '用于拟合正常基线分布的训练样本数',
  },
  calibration_rows: {
    label: '校准样本数',
    hint: '用于确定异常分数阈值的独立校准样本数',
  },
  threshold: {
    label: '异常分数阈值',
    hint: '分数严格大于此值才判异常；分数不是概率',
  },
  raw_threshold: {
    label: '原始分阈值',
    hint: '异常检测器在未归一化尺度上的分位数阈值',
  },
  score_scale: {
    label: '分数尺度',
    hint: '校准段异常分数的分散尺度，用于归一化对比',
  },
  calibration_quantile: {
    label: '校准分位数',
    hint: '在校准段上选取异常阈值的分位点位置',
  },
  anomaly_rate: {
    label: '异常比例',
    hint: '独立验证样本的异常占比，按 0–1 表示；它不是检测准确率',
  },
  mae: { label: 'MAE', hint: '平均绝对误差，单位与预测目标相同' },
  mse: { label: 'MSE', hint: '均方误差，单位为预测目标单位的平方' },
  rmse: { label: 'RMSE', hint: '均方根误差，单位与预测目标相同' },
  max_error: { label: '最大误差', hint: SCALED },
  residual_mean: { label: '偏均值', hint: SCALED },
  residual_std: { label: '离散度', hint: SCALED },
  residual_p05: { label: '5% 分位', hint: SCALED },
  residual_p95: { label: '95% 分位', hint: SCALED },
  residual_max_abs: { label: '最大绝对误差', hint: SCALED },
  folds: {
    label: '实得折数',
    hint: '前向链的第一折没有可训的行，实得会比配置的折数少一折',
  },
  score_mean: { label: '平均分', hint: FOLD_SCORE },
  score_std: { label: '分数波动', hint: '各折分数的标准差' },
  score_worst: { label: '最差一折', hint: FOLD_SCORE },
}

/** 这个键是不是后端定死的那些指标键之一。 */
function isKnown(key: string): boolean {
  return Object.hasOwn(SPECS, key)
}

/**
 * 一份指标字典的键空间。有一个键认不出来就整份当 `column`。
 *
 * ⚠ 只兜到「按列名建的键里至少有一个不是指标名」为止：唯一一列恰好叫 `mape`
 * 的重要性表仍会被当成指标。根治是后端把列名搬进 `breakdown` 块（规格 §4.3）。
 * Args: keys 这份字典的全部键。
 */
export function metricSpaceOf(keys: readonly string[]): MetricSpace {
  return keys.every(isKnown) ? 'metric' : 'column'
}

/** 指标的中文名。不认识的原样显示，不吞掉。Args: key, space。 */
export function labelOf(key: string, space: MetricSpace = 'metric'): string {
  if (space === 'column') return key
  return SPECS[key]?.label ?? key
}

/** 带单位的那几个指标。MAPE 是百分数。 */
const UNITS: Record<string, string> = { mape: '%' }

/** 这个指标的单位；没有单位给空串。Args: key, space。 */
export function unitOf(key: string, space: MetricSpace = 'metric'): string {
  if (space === 'column') return ''
  return UNITS[key] ?? ''
}

export function metricHintOf(
  key: string,
  space: MetricSpace = 'metric',
): string {
  return space === 'column' ? '' : (SPECS[key]?.hint ?? '')
}
