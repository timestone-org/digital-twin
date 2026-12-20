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

/**
 * 获取模型任务类型的中文展示名称。
 * @param task 模型任务类型
 */
export function taskLabel(task: ModelingTask): string {
  return TASK_LABELS[task]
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
