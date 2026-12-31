/** @fileoverview 验证散点面板数据解析、模式识别、无效点过滤与键名去重。 */
import { describe, expect, it } from 'vitest'

import { cloudPanels } from '@/pages/Modeling/Canvas/scripts/fitClouds'

/**
 * 构造测试用散点面板载荷对象。
 * @param over 需要覆盖的散点面板字段
 */
function payloadOf(over: Record<string, unknown> = {}) {
  return {
    clouds: [
      {
        key: 'residual',
        name: '残差',
        mode: 'residual',
        x_label: '预测值（千瓦时）',
        y_label: '残差（千瓦时）',
        points: [
          [1, 0.5],
          [2, -0.25],
        ],
        ...over,
      },
    ],
  }
}

/** 验证散点面板数据转换与容错行为。 */
describe('散点块的算料', () => {
  /** 验证单张散点图正确转换为序列并保留坐标轴标题。 */
  it('一张图折成一路序列，两根轴的名字照原样带过来', () => {
    const [panel] = cloudPanels(payloadOf())

    expect(panel?.mode).toBe('residual')
    expect(panel?.xLabel).toBe('预测值（千瓦时）')
    expect(panel?.yLabel).toBe('残差（千瓦时）')
    expect(panel?.series[0]?.points).toEqual([
      [1, 0.5],
      [2, -0.25],
    ])
  })

  /** 验证未知散点模式被整体跳过而不回退默认模式。 */
  it('认不出的画法整张不画，不退回默认那一档', () => {
    expect(cloudPanels(payloadOf({ mode: 'series' }))).toEqual([])
    expect(cloudPanels(payloadOf({ mode: '' }))).toEqual([])
  })

  /** 验证成对同尺模式可被正确识别。 */
  it('两轴同尺那一档认得出来', () => {
    expect(cloudPanels(payloadOf({ mode: 'pairs' }))[0]?.mode).toBe('pairs')
  })

  /** 验证含非有限数值或缺失坐标的散点被过滤。 */
  it('坐标不是有限数的点整点丢掉，别的点照画', () => {
    const [panel] = cloudPanels(
      payloadOf({
        points: [[1, 2], [3], [Number.NaN, 4], ['5', 6], [7, 8]],
      }),
    )

    expect(panel?.series[0]?.points).toEqual([
      [1, 2],
      [7, 8],
    ])
  })

  /** 验证无有效点时省略对应散点面板。 */
  it('一个点都不剩时这一张整个不出现', () => {
    expect(cloudPanels(payloadOf({ points: [] }))).toEqual([])
  })

  /** 验证异常载荷结构返回空数组且不抛出异常。 */
  it('整包读不出来时给空数组，不抛错', () => {
    expect(cloudPanels({})).toEqual([])
    expect(cloudPanels({ clouds: '不是数组' })).toEqual([])
    expect(cloudPanels({ clouds: [null] })).toEqual([])
  })

  /** 验证重复散点面板生成唯一键名。 */
  it('同一块上的两张图各有各的键，不撞在一起', () => {
    const payload = payloadOf()
    const clouds = payload.clouds
    const keys = cloudPanels({ clouds: [...clouds, ...clouds] }).map(
      (one) => one.key,
    )

    expect(new Set(keys).size).toBe(2)
  })
})
