/**
 * @fileoverview 验证数值与百分数格式化规则及卡片与详情弹窗展示一致性。
 */
import { describe, expect, it } from 'vitest'

import { headlineOf } from '@/pages/Modeling/Canvas/scripts/nodeHeadline'
import type { MetricsPreview } from '@/pages/Modeling/Canvas/scripts/preview'
import {
  grouped,
  niceNumber,
  percentText,
} from '@/pages/Modeling/Canvas/scripts/numbers'

/**
 * 构造示例评估指标摘要。
 * @param pairs 指标键值对列表
 */
function metrics(pairs: [string, number | null][]): MetricsPreview {
  return {
    kind: 'metrics',
    task: 'regression',
    metrics: pairs,
    pairs: [],
    isPairsTruncated: false,
    isPairsTrimmed: false,
    residualBins: [],
    labels: [],
    matrix: [],
  }
}

/** 极小量与数值格式化测试组。 */
describe('小系数不许印成 0', () => {
  /** 验证极小数值采用科学计数法展示。 */
  it('比四位小数还小的量走指数记法，量级看得见', () => {
    expect(niceNumber(3e-5)).toBe('3e-5')
    expect(niceNumber(-3e-5)).toBe('-3e-5')
    expect(niceNumber(1e-7)).toBe('1e-7')
    expect(niceNumber(1.23456e-7)).toBe('1.235e-7')
  })

  /** 验证小于一的小数保留四位有效数字。 */
  it('小数保留四位有效数字，不是四位小数', () => {
    expect(niceNumber(0.000123456)).toBe('0.0001235')
    expect(niceNumber(0.0001)).toBe('0.0001')
  })

  /** 验证整数不补零且小数去除尾随零。 */
  it('整数不补零，尾零不留', () => {
    expect(niceNumber(50)).toBe('50')
    expect(niceNumber(0)).toBe('0')
    expect(niceNumber(-7)).toBe('-7')
    expect(niceNumber(0.93)).toBe('0.93')
    expect(niceNumber(1.5)).toBe('1.5')
  })

  /** 验证大数保留全部整数位且小数部分限制在四位内。 */
  it('大数不被截成有效数字，小数仍收在四位', () => {
    expect(niceNumber(12345.678)).toBe('12345.678')
    expect(niceNumber(1.23456789)).toBe('1.2346')
  })

  /** 验证空值与非有限数值格式化为破折号。 */
  it('空值与非有限数写成「—」而不是 0', () => {
    expect(niceNumber(null)).toBe('—')
    expect(niceNumber(undefined)).toBe('—')
    expect(niceNumber(Number.NaN)).toBe('—')
    expect(niceNumber(Number.POSITIVE_INFINITY)).toBe('—')
  })

  /** 验证千分位分隔符仅插入整数位之间。 */
  it('千分位只插在整数位之间', () => {
    expect(grouped(12000)).toBe('12,000')
    expect(grouped(999)).toBe('999')
  })
})

/** 百分数格式化测试组。 */
describe('百分数不摆四位有效数字', () => {
  /** 验证常规百分数最多保留一位小数且整数不带小数点。 */
  it('一位小数封顶，整数不带小数点', () => {
    expect(percentText((8 / 360) * 100)).toBe('2.2%')
    expect(percentText(33.333333)).toBe('33.3%')
    expect(percentText(30)).toBe('30%')
    expect(percentText(100)).toBe('100%')
  })

  /** 验证绝对值小于百分之一的小百分数保留两位小数。 */
  it('不到 1% 的给两位，量级不被抹平', () => {
    expect(percentText(0.42)).toBe('0.42%')
    expect(percentText(0.126)).toBe('0.13%')
  })

  /** 验证极小非零百分数提示上下界而不显示为零。 */
  it('小到两位小数都写不出来的明说是不到多少', () => {
    expect(percentText(0.004)).toBe('<0.01%')
    expect(percentText(-0.004)).toBe('>-0.01%')
    expect(percentText(0)).toBe('0%')
  })

  /** 验证接近百分百的值不四舍五入显示为百分百。 */
  it('四舍五入撞上 100 时退半格，真的 100 才写 100', () => {
    expect(percentText(99.9999)).toBe('99.9%')
    expect(percentText(-99.9999)).toBe('-99.9%')
    expect(percentText(99.9)).toBe('99.9%')
    expect(percentText(100)).toBe('100%')
    expect(percentText(120)).toBe('120%')
  })

  /** 验证空值与非有限数的百分数展示为破折号。 */
  it('空值与非有限数写成「—」而不是 0%', () => {
    expect(percentText(null)).toBe('—')
    expect(percentText(undefined)).toBe('—')
    expect(percentText(Number.NaN)).toBe('—')
  })
})

/** 卡片与弹窗数值格式一致性测试组。 */
describe('卡片与弹窗对同一个数给同一串', () => {
  const SAMPLES = [0, 1, -7, 0.93, 1.23456789, 3e-5, -3e-5, 1e-7, 12345.678]

  /** 验证样本数值在卡片标题和通用格式化函数中结果一致。 */
  it.each(SAMPLES)('R² %p 在两处写法一致', (value) => {
    expect(headlineOf(metrics([['r2', value]]))).toBe(`R² ${niceNumber(value)}`)
  })

  /** 验证值为空的指标不在卡片标题上输出占位文本。 */
  it('null 的指标不落到卡片上', () => {
    expect(headlineOf(metrics([['r2', null]]))).toBe('')
    expect(niceNumber(null)).toBe('—')
  })
})

/** 卡片指标键识别测试组。 */
describe('卡片认得后端真正产出的指标键', () => {
  /** 验证残差分析指标展示均值与标准差。 */
  it('残差分析给残差均值与波动', () => {
    expect(
      headlineOf(
        metrics([
          ['residual_max_abs', 9],
          ['residual_std', 2],
          ['residual_mean', 0.5],
        ]),
      ),
    ).toBe('残差均值 0.5 · 残差标准差 2')
  })

  /** 验证交叉验证指标展示折均分与最差折得分。 */
  it('交叉验证给折均分与最差的那一折', () => {
    expect(
      headlineOf(
        metrics([
          ['folds', 5],
          ['score_worst', 0.71],
          ['score_mean', 0.88],
        ]),
      ),
    ).toBe('折均分 0.88 · 最差折 0.71')
  })

  /** 验证分类任务在 F1 缺失时回退展示精确率。 */
  it('分类在 F1 无定义时接着取精确率', () => {
    expect(
      headlineOf(
        metrics([
          ['accuracy', 0.9],
          ['f1', null],
          ['precision', 0.8],
        ]),
      ),
    ).toBe('准确率 0.9 · 精确率 0.8')
  })
})
