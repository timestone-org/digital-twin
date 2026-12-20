/** @fileoverview 验证评估指标的中文名称、说明文案、单位与键空间判定。 */
import { describe, expect, it } from 'vitest'

import {
  metricHintOf,
  labelOf,
  metricSpaceOf,
  unitOf,
} from '@/pages/Modeling/Canvas/scripts/metricBands'

/** 验证指标键名到中文显示名的映射规则。 */
describe('指标的中文名', () => {
  /** 验证残差分析指标键具备中文显示名。 */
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

  /** 验证交叉验证指标键具备中文显示名。 */
  it('交叉验证那四个键都有中文名', () => {
    const keys = ['folds', 'score_mean', 'score_std', 'score_worst']

    expect(keys.map((key) => labelOf(key))).toEqual([
      '实得折数',
      '平均分',
      '分数波动',
      '最差一折',
    ])
  })

  /** 验证未登记的指标键原样返回。 */
  it('没登记的指标原样显示，不吞成空白', () => {
    expect(labelOf('someday_metric')).toBe('someday_metric')
  })
})

/** 验证指标说明文案的内容口径。 */
describe('指标说明', () => {
  /** 验证说明文案描述指标含义与单位而不做阈值分档。 */
  it('说明指标含义和单位，不按阈值给读数分档', () => {
    expect(metricHintOf('r2')).toContain('决定系数')
    expect(metricHintOf('mape')).toContain('平均绝对百分比误差')
    expect(metricHintOf('rmse')).toContain('单位与预测目标相同')
    expect(metricHintOf('score_std')).toContain('标准差')
    expect(metricHintOf('someday_metric')).toBe('')
  })
})

/** 验证键空间在指标语境与列名语境间的判定规则。 */
describe('键空间', () => {
  /** 验证全部为已登记指标键时判定为指标语境。 */
  it('全是登记过的指标键就是指标语境', () => {
    expect(metricSpaceOf(['r2', 'rmse', 'mae'])).toBe('metric')
  })

  /** 验证存在未知键名时整批判定为列名语境。 */
  it('一个键认不出来，整份都按列名语境处理', () => {
    expect(metricSpaceOf(['mape', 'humidity'])).toBe('column')
  })

  /** 验证空键列表按指标语境处理。 */
  it('空字典按指标语境，不当成列名', () => {
    expect(metricSpaceOf([])).toBe('metric')
  })
})

/** 验证列名语境下与指标重名键的展示隔离行为。 */
describe('列名与指标名同名', () => {
  /** 验证列名语境下重名键不附加指标单位。 */
  it('一列叫 mape 的重要性值不带百分号', () => {
    expect(unitOf('mape', 'column')).toBe('')
    expect(unitOf('mape')).toBe('%')
  })

  /** 验证列名语境下保留原始列名而不映射为指标名。 */
  it('列名原样显示，不被换成指标的中文名', () => {
    expect(labelOf('mape', 'column')).toBe('mape')
    expect(labelOf('mape')).toBe('MAPE')
  })

  /** 验证列名语境下不返回指标说明文案。 */
  it('列名不配指标说明', () => {
    expect(metricHintOf('r2', 'column')).toBe('')
  })
})
