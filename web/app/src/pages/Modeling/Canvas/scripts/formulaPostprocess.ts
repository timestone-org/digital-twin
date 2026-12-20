/** @fileoverview 预测后处理算子的公式骨架。 */
import { cases, nameOf, numOf, opOf, run, varOf } from './formula'
import type { FormulaContext, FormulaSpec } from './formulaArgs'
import { NO_CONFIG, numberAt, textAt } from './formulaArgs'

// 比较操作符对应的展示符号。
const COMPARE_SYMBOLS: Readonly<Record<string, string>> = {
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  eq: '=',
  ne: '≠',
}
// 取整模式对应的中文名称。
const ROUND_LABELS: Readonly<Record<string, string>> = {
  nearest: '四舍五入',
  floor: '向下取整',
  ceil: '向上取整',
}
const SHARED_NOTE = '发布后线上预测走同一步：模型算出的数改完才交给调用方。' // 线上一致性说明文案
// 评估连接说明文案。
const EVALUATE_NOTE =
  '将评估算子连接至后处理步骤可评估调整后的预测值。直接连接模型时评估原始预测值。'

/**
 * 构建预测值限幅算子的公式说明。
 *
 * @param context 公式上下文
 */
function clampRule(context: FormulaContext): FormulaSpec {
  const lower = numberAt(context.config, 'lower')
  const upper = numberAt(context.config, 'upper')
  const hasBound = lower !== null || upper !== null
  return {
    id: 'clamp',
    title: '预测值限幅规则',
    symbolic: [
      cases([
        { when: 'ŷ < lo', then: [run(varOf('lo'))] },
        { when: 'ŷ > hi', then: [run(varOf('hi'))] },
        { when: '其余', then: [run(varOf('ŷ'))] },
      ]),
    ],
    filled: hasBound
      ? [
          run(
            varOf('[lo, hi]'),
            opOf('='),
            lower === null ? nameOf('不设下限') : numOf(lower),
            opOf(','),
            upper === null ? nameOf('不设上限') : numOf(upper),
          ),
        ]
      : null,
    fallback: hasBound ? null : NO_CONFIG,
    isOpen: false,
    legend: [{ symbol: 'ŷ', text: '模型算出的预测值' }],
    notes: [SHARED_NOTE, EVALUATE_NOTE],
  }
}

/**
 * 构建预测值替换算子的公式说明。
 *
 * @param context 公式上下文
 */
function replaceRule(context: FormulaContext): FormulaSpec {
  const threshold = numberAt(context.config, 'threshold')
  const value = numberAt(context.config, 'value')
  const symbol = COMPARE_SYMBOLS[textAt(context.config, 'op')]
  const isKnown = threshold !== null && value !== null && symbol !== undefined
  return {
    id: 'replace',
    title: '预测值替换条件',
    symbolic: [
      cases([
        { when: 'ŷ ⋄ t', then: [run(varOf('v'))] },
        { when: '其余', then: [run(varOf('ŷ'))] },
      ]),
    ],
    filled: isKnown
      ? [
          run(
            nameOf('当'),
            varOf('ŷ'),
            opOf(symbol),
            numOf(threshold),
            nameOf('时取'),
            numOf(value),
          ),
        ]
      : null,
    fallback: isKnown ? null : NO_CONFIG,
    isOpen: false,
    legend: [
      { symbol: 'ŷ', text: '模型算出的预测值' },
      { symbol: '⋄', text: '所选比较运算符' },
      { symbol: 't / v', text: '比较值与替换成的数' },
    ],
    notes: [SHARED_NOTE, EVALUATE_NOTE],
  }
}

/**
 * 构建预测值取整算子的公式说明。
 *
 * @param context 公式上下文
 */
function roundRule(context: FormulaContext): FormulaSpec {
  const decimals = numberAt(context.config, 'decimals')
  const label = ROUND_LABELS[textAt(context.config, 'mode')]
  const isKnown = decimals !== null && label !== undefined
  return {
    id: 'round',
    title: '小数位数与取整方式',
    symbolic: [run(varOf('y'), opOf('='), varOf('round(ŷ, d)'))],
    filled: isKnown
      ? [run(nameOf('保留'), numOf(decimals), nameOf(`位小数，${label}`))]
      : null,
    fallback: isKnown ? null : NO_CONFIG,
    isOpen: false,
    legend: [
      { symbol: 'ŷ', text: '模型算出的预测值' },
      { symbol: 'd', text: '配置的小数位数' },
    ],
    notes: [
      SHARED_NOTE,
      '按十进制取整：2.5 四舍五入得 3，不是银行家舍入的 2。',
    ],
  }
}

/** 构建达标等待时间归零算子的公式说明。 */
function complianceRule(): FormulaSpec {
  return {
    id: 'compliance',
    title: '达标等待时间归零条件',
    symbolic: [
      cases([
        { when: '开机前已达标且有预测值', then: [run(numOf(0))] },
        { when: '其余', then: [run(varOf('ŷ'))] },
      ]),
    ],
    filled: null,
    fallback: '按每次开机前的实测状态判断，无需填写参数。',
    isOpen: false,
    legend: [{ symbol: 'ŷ', text: '原预测等待时间（分钟）' }],
    notes: [
      '房间内所有机组的实测温湿度均达标时才归零。缺失的预测值保持为空。',
      EVALUATE_NOTE,
    ],
  }
}

// 预测后处理算子的公式说明注册表。
export const POSTPROCESS_FORMULAS = {
  clamp_prediction: [clampRule],
  hvac_compliance_zero: [complianceRule],
  replace_prediction: [replaceRule],
  round_prediction: [roundRule],
} as const
