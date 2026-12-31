/**
 * @fileoverview 验证结果摘要解析器的分类分发、缺省容错与数值区分行为。
 */
import { describe, expect, it } from 'vitest'

import { previewOf } from '@/pages/Modeling/Canvas/scripts/preview'

/** 构造示例模型结果摘要对象。 */
function model(): Record<string, unknown> {
  return {
    kind: 'model',
    algo: 'linear',
    task: 'regression',
    hyper_params: { alpha: 0.5, use_intercept: true },
    feature_keys: ['a', 'b'],
    target_key: 'y',
    serving_channel: 'json',
    fitted: { coef: { a: 1.5, b: -0.5 }, intercept: 3 },
  }
}

/** 结果摘要解析测试组。 */
describe('读一份结果摘要', () => {
  /** 验证数据框摘要的形状、列统计与截断标记均正确解析。 */
  it('帧的形状、列统计与前几行都读得出来', () => {
    const preview = previewOf({
      kind: 'frame',
      shape: { rows: 120, cols: 3 },
      columns: [
        {
          key: 'power',
          name: '功率',
          dtype: 'number',
          role: 'feature',
          unit: 'kW',
          null_ratio: 0.25,
          n_unique: 90,
          min: 1,
          max: 9,
          mean: 5,
          p50: 4,
        },
      ],
      index_name: '时刻',
      index_head: ['2026-01-01T00:00:00Z'],
      head: [[3.5]],
      rows_truncated: true,
      cols_truncated: false,
    })

    expect(preview.kind).toBe('frame')
    if (preview.kind !== 'frame') return
    expect(preview.rowCount).toBe(120)
    expect(preview.columns[0]?.unit).toBe('kW')
    expect(preview.isRowsTruncated).toBe(true)
    expect(preview.isColsTruncated).toBe(false)
  })

  /** 验证非数值列统计项保持空值而不转为零。 */
  it('非数值列的四个数保持 null，不当成 0', () => {
    const preview = previewOf({
      kind: 'frame',
      shape: { rows: 1, cols: 1 },
      columns: [
        {
          key: 'label',
          name: '标签',
          dtype: 'string',
          role: 'feature',
          unit: '',
          null_ratio: 0,
          n_unique: 2,
          min: null,
          max: null,
          mean: null,
          p50: null,
        },
      ],
      head: [],
    })

    if (preview.kind !== 'frame') throw new Error('派发错了')
    expect(preview.columns[0]?.mean).toBeNull()
    expect(preview.columns[0]?.uniqueCount).toBe(2)
  })

  /** 验证模型超参数转为字符串并保留特征列顺序。 */
  it('模型摘要的超参一律读成字符串，特征列保持顺序', () => {
    const preview = previewOf(model())

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.featureKeys).toEqual(['a', 'b'])
    expect(preview.hyperParams).toEqual([
      ['alpha', '0.5'],
      ['use_intercept', 'true'],
    ])
  })

  /** 验证非空拟合参数字典识别为已拟合状态。 */
  it('拟合参数是一份字典，有内容就算训出来了', () => {
    const preview = previewOf(model())

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFitted).toBe(true)
    expect(preview.isFittedTrimmed).toBe(false)
    expect(preview.coefficients).toEqual([
      ['a', 1.5],
      ['b', -0.5],
    ])
    expect(preview.intercept).toBe(3)
    expect(preview.servingChannel).toBe('json')
  })

  /** 验证空拟合参数字典在文本通道识别为未拟合状态。 */
  it('拟合参数是空字典时才算没训出来', () => {
    const preview = previewOf({ ...model(), fitted: {} })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFitted).toBe(false)
    expect(preview.isFittedTrimmed).toBe(false)
  })

  /** 验证缺失拟合参数字段时标记为已被裁剪。 */
  it('整个键都不在时算被截断，不算没训出来', () => {
    const trimmed = model()
    delete trimmed['fitted']

    const preview = previewOf(trimmed)

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFittedTrimmed).toBe(true)
    expect(preview.isFitted).toBe(false)
  })

  /** 验证二进制服务通道下空拟合参数字典仍视为已拟合。 */
  it('二进制通道不看拟合参数，空字典也算训出来了', () => {
    const preview = previewOf({
      ...model(),
      serving_channel: 'binary',
      fitted: {},
    })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFitted).toBe(true)
    expect(preview.isFittedTrimmed).toBe(false)
  })

  /** 验证 JSON 服务通道下空拟合参数字典仍视为未拟合。 */
  it('纯 JSON 通道的拟合参数为空时，仍旧算没训出来', () => {
    const preview = previewOf({
      ...model(),
      serving_channel: 'json',
      fitted: {},
    })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFitted).toBe(false)
    expect(preview.isFittedTrimmed).toBe(false)
  })

  /** 验证二进制服务通道下缺少拟合参数字段不标记为裁剪。 */
  it('二进制通道的摘要被削掉 fitted 也不算「参数没带回来」', () => {
    const trimmed: Record<string, unknown> = {
      ...model(),
      serving_channel: 'binary',
    }
    delete trimmed['fitted']

    const preview = previewOf(trimmed)

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.isFitted).toBe(true)
    expect(preview.isFittedTrimmed).toBe(false)
  })

  /** 验证分类模型的类别列表正确解析。 */
  it('两类模型的类目读得出来，算法不给时是空的', () => {
    const preview = previewOf({
      ...model(),
      task: 'classification',
      fitted: { coef: { a: 1 }, intercept: 0, classes: [0, 1] },
    })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.classes).toEqual([0, 1])
  })

  /** 验证类别列表过滤非数值项而不产生 NaN。 */
  it('拟合参数里没有类目时给空数组，不给 NaN', () => {
    const preview = previewOf({
      ...model(),
      fitted: { coef: { a: 1 }, intercept: 0, classes: ['一', 2] },
    })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.classes).toEqual([2])
  })

  /** 验证系数映射过滤非数值项而不混入 NaN。 */
  it('系数里读不出数的那几项丢掉，不混进 NaN', () => {
    const preview = previewOf({
      ...model(),
      fitted: { coef: { a: 1, bad: '不是数' }, intercept: 0 },
    })

    if (preview.kind !== 'model') throw new Error('派发错了')
    expect(preview.coefficients).toEqual([['a', 1]])
  })

  /** 验证无定义指标保留为空值且配对散点过滤无效值。 */
  it('无定义的指标读成 null 留着，不丢也不显示成 0', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'regression',
      metrics: { r2: null, rmse: 2, note: '不是数' },
      pairs: [
        [1, 1.1],
        [2, 'x'],
      ],
      pairs_truncated: true,
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.metrics).toEqual([
      ['r2', null],
      ['rmse', 2],
      ['note', null],
    ])
    expect(preview.pairs).toEqual([[1, 1.1]])
    expect(preview.isPairsTruncated).toBe(true)
  })

  /** 验证缺失配对散点字段时标记为已被裁剪。 */
  it('pairs 这个键整个不在时算被摘要削掉了', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'regression',
      metrics: { r2: 0.9 },
      pairs_truncated: true,
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.isPairsTrimmed).toBe(true)
    expect(preview.pairs).toEqual([])
  })

  /** 验证空配对散点数组不标记为已被裁剪。 */
  it('pairs 是空数组时不算被削掉——那是真的一个点都没有', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'regression',
      metrics: {},
      pairs: [],
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.isPairsTrimmed).toBe(false)
  })

  /** 验证残差直方图三元组正确解析并过滤缺项数据。 */
  it('残差直方图三元组读成一根根柱子，缺项的那根丢掉', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'regression',
      metrics: {},
      residual_bins: [
        [-1, 0, 3],
        [0, 1],
      ],
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.residualBins).toEqual([{ low: -1, high: 0, count: 3 }])
  })

  /** 验证取数溯源信息及缺省字段正确解析。 */
  it('取数溯源读得出台账与时间范围，缺的给 null', () => {
    const preview = previewOf({
      kind: 'frame',
      shape: { rows: 1, cols: 1 },
      columns: [],
      head: [],
      provenance: {
        table_codes: ['energy'],
        since: '2026-01-01T00:00:00Z',
        until: null,
        is_truncated: true,
      },
    })

    if (preview.kind !== 'frame') throw new Error('派发错了')
    expect(preview.provenance).toEqual({
      tableCodes: ['energy'],
      since: '2026-01-01T00:00:00Z',
      until: null,
      isTruncated: true,
    })
  })

  /** 验证缺少取数溯源字段时返回空默认值。 */
  it('整份摘要里没有 provenance 时给一份空的，不崩', () => {
    const preview = previewOf({ kind: 'frame', shape: {}, columns: [] })

    if (preview.kind !== 'frame') throw new Error('派发错了')
    expect(preview.provenance.tableCodes).toEqual([])
    expect(preview.provenance.isTruncated).toBe(false)
  })

  /** 验证分类评估类别标签与混淆矩阵正确解析。 */
  it('分类评估的类目与混淆矩阵读得出来', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'classification',
      metrics: { accuracy: 0.8 },
      labels: ['0', '1'],
      matrix: [
        [5, 3],
        [1, 9],
      ],
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.labels).toEqual(['0', '1'])
    expect(preview.matrix).toEqual([
      [5, 3],
      [1, 9],
    ])
  })

  /** 验证混淆矩阵中非数值项解析为空值且保留形状。 */
  it('矩阵里读不出数的那一格给 null，形状原样留着', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'classification',
      metrics: {},
      labels: ['0', '1'],
      matrix: [
        [5, '三'],
        [1, 9],
      ],
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.matrix).toEqual([
      [5, null],
      [1, 9],
    ])
  })

  /** 验证回归评估缺少类别与矩阵时返回空数组。 */
  it('预测连续值的评估没有类目与矩阵，给两个空数组而不是 undefined', () => {
    const preview = previewOf({
      kind: 'metrics',
      task: 'regression',
      metrics: { r2: 0.9 },
    })

    if (preview.kind !== 'metrics') throw new Error('派发错了')
    expect(preview.labels).toEqual([])
    expect(preview.matrix).toEqual([])
  })

  /** 验证未知摘要类型归入 unknown 并保留说明文案。 */
  it('认不出的 kind 读成 unknown，并保留后端那句说明', () => {
    const preview = previewOf({ kind: '将来某种', note: '这一步没有摘要' })

    expect(preview.kind).toBe('unknown')
    if (preview.kind !== 'unknown') return
    expect(preview.note).toBe('这一步没有摘要')
  })

  /** 验证仅按 kind 字段分发而不受附带形状字段干扰。 */
  it('结构长得像帧但 kind 不是 frame，就**不**按帧读', () => {
    const preview = previewOf({
      kind: 'metrics',
      shape: { rows: 9, cols: 9 },
      columns: [],
      metrics: {},
      pairs: [],
    })

    expect(preview.kind).toBe('metrics')
  })

  /** 验证空对象摘要安全降级为 unknown。 */
  it('整份摘要是空的也不崩', () => {
    const preview = previewOf({})

    expect(preview.kind).toBe('unknown')
  })
})
