/** @fileoverview 将模型后处理步骤格式化为可读文本。 */
import type { ModelingSignaturePostprocess } from '@dt/contracts'

// 比较条件显示文案
const COMPARE_LABELS: Readonly<Record<string, string>> = {
  lt: '小于',
  lte: '小于等于',
  gt: '大于',
  gte: '大于等于',
  eq: '等于',
  ne: '不等于',
}
// 取整方式显示文案
const ROUND_LABELS: Readonly<Record<string, string>> = {
  nearest: '四舍五入',
  floor: '向下取整',
  ceil: '向上取整',
}

/**
 * 将配置值转换为展示文本。
 * @param value 待格式化的配置值
 */
function textOf(value: unknown): string {
  return typeof value === 'number' ? String(value) : '空'
}

/**
 * 将单步后处理配置转换为说明文本。
 * @param item 模型签名中的后处理步骤配置
 */
export function postprocessText(item: ModelingSignaturePostprocess): string {
  const { config, label, operator } = item
  if (operator === 'clamp_prediction') {
    return `${label}：下限 ${textOf(config['lower'])}，上限 ${textOf(config['upper'])}`
  }
  if (operator === 'replace_prediction') {
    const compare = COMPARE_LABELS[String(config['op'])] ?? '满足条件'
    return `${label}：${compare} ${textOf(config['threshold'])} 时取 ${textOf(config['value'])}`
  }
  if (operator === 'round_prediction') {
    const mode = ROUND_LABELS[String(config['mode'])] ?? '取整'
    return `${label}：保留 ${textOf(config['decimals'])} 位小数，${mode}`
  }
  return label
}
