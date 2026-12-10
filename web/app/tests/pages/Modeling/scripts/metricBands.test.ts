/**
 * @fileoverview 指标口径表：中文名、单位、说明，以及「按列名建的键不查这张表」
 * 那道开关（设计规格 R-34）。
 */
import { describe, expect, it } from 'vitest'

import {
  metricHintOf,
  labelOf,
  metricSpaceOf,
  unitOf,
} from '@/pages/Modeling/Canvas/scripts/metricBands'

describe('指标的中文名', () => {
  it('残差分析那五个键都有中文名，不再印裸 snake_case', () => {
    const keys = [
      'residual_mean',
      'residual_std',
      'residual_p05',
      'residual_p95',
      'residual_max_abs',
    ]

    expect(keys.map((key) => labelOf(key))).toEqual([
      '偏均值',
      '离散度',
      '5% 分位',
      '95% 分位',
      '最大绝对误差',
    ])
  })

  it('交叉验证那四个键都有中文名', () => {
    const keys = ['folds', 'score_mean', 'score_std', 'score_worst']

    expect(keys.map((key) => labelOf(key))).toEqual([
      '实得折数',
      '平均分',
      '分数波动',
      '最差一折',
    ])
  })

  it('没登记的指标原样显示，不吞成空白', () => {
    expect(labelOf('someday_metric')).toBe('someday_metric')
  })
})

describe('指标说明', () => {
  it('说明指标含义和单位，不按阈值给读数分档', () => {
    expect(metricHintOf('r2')).toContain('决定系数')
    expect(metricHintOf('mape')).toContain('平均绝对百分比误差')
    expect(metricHintOf('rmse')).toContain('单位与预测目标相同')
    expect(metricHintOf('score_std')).toContain('标准差')
    expect(metricHintOf('someday_metric')).toBe('')
  })
})

describe('键空间', () => {
  it('全是登记过的指标键就是指标语境', () => {
    expect(metricSpaceOf(['r2', 'rmse', 'mae'])).toBe('metric')
  })

  it('一个键认不出来，整份都按列名语境处理', () => {
    expect(metricSpaceOf(['mape', 'humidity'])).toBe('column')
  })

  it('空字典按指标语境，不当成列名', () => {
    expect(metricSpaceOf([])).toBe('metric')
  })
})

describe('列名与指标名同名', () => {
  // ⚠ 某一列恰好叫 mape 时，无量纲的 ΔR²=0.12 会被印成「0.12%」（规格 R-34）
  it('一列叫 mape 的重要性值不带百分号', () => {
    expect(unitOf('mape', 'column')).toBe('')
    expect(unitOf('mape')).toBe('%')
  })

  it('列名原样显示，不被换成指标的中文名', () => {
    expect(labelOf('mape', 'column')).toBe('mape')
    expect(labelOf('mape')).toBe('MAPE')
  })

  it('列名不配指标说明', () => {
    expect(metricHintOf('r2', 'column')).toBe('')
  })
})
