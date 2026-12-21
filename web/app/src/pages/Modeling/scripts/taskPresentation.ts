/** @fileoverview 模型任务类型的展示名称与对应调用动作。 */
import type { ModelingTask } from '@dt/contracts'
import type { ModelingServingAction } from '@/api/modelingServing'

// 模型任务类型的中文显示名称
const TASK_LABELS: Readonly<Record<ModelingTask, string>> = {
  regression: '回归',
  classification: '分类',
  anomaly_detection: '异常检测',
  rule_calculation: '规则计算',
}

// 建模算法与算子标识的中文显示名称映射
const ALGO_LABELS: Readonly<Record<string, string>> = {
  linear: '线性回归',
  linear_regression: '线性回归',
  linear_regressor: '线性回归',
  logistic_regression: '逻辑回归',
  logistic: '逻辑回归',
  tree_regressor: '树回归',
  regression_model: '通用回归模型',
  classification_model: '通用分类模型',
  anomaly_model: '通用异常检测模型',
  anomaly_distance: '设备工况异常检测',
  energy_rules: '能源业务规则',
  ridge: '岭回归',
  lasso: 'Lasso 回归',
  elastic_net: '弹性网络',
  bayesian_ridge: '贝叶斯岭回归',
  huber: 'Huber 回归',
  sgd: '随机梯度',
  decision_tree: '决策树',
  random_forest: '随机森林',
  extra_trees: '极端随机树',
  gradient_boosting: '梯度提升',
  hist_gradient_boosting: '直方图梯度提升',
  adaboost: 'AdaBoost',
  knn: '近邻模型',
  svr: '支持向量回归',
  svc: '支持向量分类',
  linear_svc: '线性支持向量分类',
  gaussian_nb: '高斯朴素贝叶斯',
  mlp: '多层感知机',
  xgboost: 'XGBoost',
  lightgbm: 'LightGBM',
  catboost: 'CatBoost',
  isolation_forest: '孤立森林',
  lof: '局部离群因子',
  one_class_svm: '单类支持向量机',
  elliptic_envelope: '椭圆包络',
  kmeans: 'K-Means 聚类',
  dbscan: 'DBSCAN 聚类',
  gaussian_mixture: '高斯混合聚类',
}

/**
 * 获取模型任务类型的中文展示名称。
 * @param task 模型任务类型
 */
export function taskLabel(task: ModelingTask): string {
  return TASK_LABELS[task]
}

/**
 * 获取模型算法标识的中文展示名称，未登记时回退原始标识。
 * @param algo 算法或算子标识
 */
export function algoLabel(algo: string): string {
  return ALGO_LABELS[algo] ?? algo
}

/**
 * 根据模型任务类型解析对应的试算调用动作。
 * @param task 模型签名声明的任务类型
 */
export function servingAction(task: unknown): ModelingServingAction {
  if (task === 'anomaly_detection') return 'detect'
  if (task === 'rule_calculation') return 'calculate'
  if (task === 'regression' || task === 'classification') return 'predict'
  throw new Error('模型签名未声明可识别的任务类型，无法试算')
}
