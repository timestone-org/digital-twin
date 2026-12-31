/**
 * @fileoverview 验证实时点位推送条目的解码契约与主题命名规则。
 */
import { describe, expect, it } from 'vitest'

import {
  collectTopic,
  dashboardTopic,
  publicTopic,
  decodePointItem,
  decodePointItems,
} from '@/runtime/pointFrames'

/** 验证单条点位推送数据的解码规则。 */
describe('一条条目', () => {
  /** 验证正常条目保留值、时间戳与质量位。 */
  it('ok 档带值、时刻与质量位', () => {
    const decoded = decodePointItem({
      nodeKey: 's1:t1',
      state: 'ok',
      value: 21.5,
      timestampMs: 1_764_000_000_000,
      quality: 'good',
    })

    expect(decoded).toEqual({
      nodeKey: 's1:t1',
      sample: {
        state: 'ok',
        value: 21.5,
        timestampMs: 1_764_000_000_000,
        quality: 'good',
      },
    })
  })

  /** 验证陈旧条目保留旧值及其原始时间戳。 */
  it('stale 档的时刻仍是旧值的时刻', () => {
    const decoded = decodePointItem({
      nodeKey: 's1:t1',
      state: 'stale',
      value: 3,
      timestampMs: 1_700_000_000_000,
      quality: 'uncertain',
      errorMessage: '数据源当前未在线',
    })

    expect(decoded?.sample).toEqual({
      state: 'stale',
      value: 3,
      timestampMs: 1_700_000_000_000,
      quality: 'uncertain',
      errorMessage: '数据源当前未在线',
    })
  })

  /** 验证错误条目仅保留错误原因。 */
  it('error 档只带原因，没有 value / timestampMs / quality', () => {
    const decoded = decodePointItem({
      nodeKey: 's1:t1',
      state: 'error',
      errorMessage: '点位暂无快照值，采集侧还没上报过它',
    })

    expect(decoded?.sample).toEqual({
      state: 'error',
      errorMessage: '点位暂无快照值，采集侧还没上报过它',
    })
  })

  /** 验证错误条目缺少原因或为空白时填充默认说明。 */
  it('error 档没给原因或只给空白时补一句，不留白', () => {
    const missing = decodePointItem({ nodeKey: 's1:t1', state: 'error' })
    const blank = decodePointItem({
      nodeKey: 's1:t1',
      state: 'error',
      errorMessage: '   ',
    })

    expect(missing?.sample).toEqual({
      state: 'error',
      errorMessage: '点位取不到值',
    })
    expect(blank?.sample).toEqual({
      state: 'error',
      errorMessage: '点位取不到值',
    })
  })

  /** 验证零、假值与显式空值被视为合法读数。 */
  it('零、假、空串与显式 null 都是合法读数，不当成缺字段', () => {
    const zero = decodePointItem({
      nodeKey: 's1:t1',
      state: 'ok',
      value: 0,
      timestampMs: 1,
      quality: 'good',
    })
    const off = decodePointItem({
      nodeKey: 's1:t2',
      state: 'ok',
      value: false,
      timestampMs: 1,
      quality: 'good',
    })
    const empty = decodePointItem({
      nodeKey: 's1:t3',
      state: 'ok',
      value: null,
      timestampMs: 1,
      quality: 'good',
    })

    expect(zero?.sample).toMatchObject({ state: 'ok', value: 0 })
    expect(off?.sample).toMatchObject({ state: 'ok', value: false })
    expect(empty?.sample).toMatchObject({ state: 'ok', value: null })
  })

  /** 验证未知质量位映射为 uncertain。 */
  it('认不出的质量位按 uncertain，不替现场担保成 good', () => {
    const decoded = decodePointItem({
      nodeKey: 's1:t1',
      state: 'ok',
      value: 1,
      timestampMs: 1,
      quality: 'excellent',
    })

    expect(decoded?.sample).toMatchObject({ quality: 'uncertain' })
  })

  /** 验证缺少值字段或值为未定义的条目被丢弃。 */
  it('ok 或 stale 档缺少 value 字段或值为 undefined 时丢弃，不放行未定义读数', () => {
    expect(
      decodePointItem({
        nodeKey: 's:1',
        state: 'ok',
        timestampMs: 1,
        quality: 'good',
      }),
    ).toBeNull()
    expect(
      decodePointItem({
        nodeKey: 's:1',
        state: 'stale',
        timestampMs: 1,
        quality: 'good',
      }),
    ).toBeNull()
    expect(
      decodePointItem({
        nodeKey: 's:1',
        state: 'ok',
        value: undefined,
        timestampMs: 1,
        quality: 'good',
      }),
    ).toBeNull()
  })

  /** 验证缺少关键字段或格式非法的条目被丢弃。 */
  it('缺点位身份、缺时刻、状态认不出来的一律丢掉', () => {
    expect(
      decodePointItem({ state: 'ok', value: 1, timestampMs: 1 }),
    ).toBeNull()
    expect(
      decodePointItem({ nodeKey: '', state: 'ok', timestampMs: 1 }),
    ).toBeNull()
    expect(
      decodePointItem({ nodeKey: 's:1', state: 'ok', value: 1 }),
    ).toBeNull()
    expect(
      decodePointItem({
        nodeKey: 's:1',
        state: 'ok',
        value: 1,
        timestampMs: Number.NaN,
      }),
    ).toBeNull()
    expect(decodePointItem({ nodeKey: 's:1', state: 'weird' })).toBeNull()
    expect(decodePointItem('not an object')).toBeNull()
  })
})

/** 验证整帧点位载荷的批量解码规则。 */
describe('一整帧的载荷', () => {
  /** 验证仅返回帧中全部合法的点位条目。 */
  it('解出全部合法条目，丢掉不合法的那些', () => {
    const decoded = decodePointItems({
      items: [
        {
          nodeKey: 's:1',
          state: 'ok',
          value: 1,
          timestampMs: 1,
          quality: 'good',
        },
        { state: 'ok', value: 2, timestampMs: 2, quality: 'good' },
        { nodeKey: 's:2', state: 'error', errorMessage: '读不到' },
      ],
    })

    expect(decoded.map((item) => item.nodeKey)).toEqual(['s:1', 's:2'])
  })

  /** 验证非对象或缺少条目列表的载荷返回空数组。 */
  it('载荷不是对象、或没有 items 时给空表', () => {
    expect(decodePointItems(null)).toEqual([])
    expect(decodePointItems({})).toEqual([])
    expect(decodePointItems({ items: 'nope' })).toEqual([])
  })
})

/** 验证各类实时订阅主题的命名格式与唯一性。 */
describe('主题', () => {
  const ID = '0198c0f6-1c2f-7a10-9f3d-2c9b6b3a5e41'

  /** 验证大屏主题采用 dashboard 前缀。 */
  it('一张大屏一个主题，形状是 `dashboard:{id}`', () => {
    expect(dashboardTopic(ID)).toBe(`dashboard:${ID}`)
  })

  /** 验证采集数据源主题采用 collect 前缀。 */
  it('一个采集数据源一个主题，形状是 `collect:{id}`', () => {
    expect(collectTopic(ID)).toBe(`collect:${ID}`)
  })

  /** 验证公开分享主题采用 public 前缀。 */
  it('一条公开链接一个别名，形状是 `public:{令牌}`', () => {
    expect(publicTopic('tok-1')).toBe('public:tok-1')
  })

  /** 验证公开主题与大屏主题互不相同。 */
  it('⚠ 公开面订的是别名不是大屏主题——公开面拿不到大屏 id', () => {
    expect(publicTopic(ID)).not.toBe(dashboardTopic(ID))
  })

  /** 验证三类主题前缀互不冲突。 */
  it('⚠ 三个前缀不许撞——写串了 hub 会以「主题未登记」拒订，而页面只表现为「永远没有值」', () => {
    expect(collectTopic(ID)).not.toBe(dashboardTopic(ID))
    expect(publicTopic(ID)).not.toBe(collectTopic(ID))
  })
})
