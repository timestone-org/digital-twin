/** @fileoverview 自动漫游轨迹归一化的缺省值、时长夹取、引用保留与幂等性测试。 */
import { describe, expect, it } from 'vitest'

import { normalizeTwinConfig } from '../src/normalize'
import {
  DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
  DEFAULT_ROAM_TOUR_PAUSE_MS,
  DEFAULT_ROAM_TOUR_SEGMENT_MS,
  MAX_ROAM_TOUR_IDLE_DELAY_MS,
  MAX_ROAM_TOUR_PAUSE_MS,
  MAX_ROAM_TOUR_SEGMENT_MS,
  normalizeRoamTour,
} from '../src/normalizeScene'

/** 验证漫游轨迹缺省配置与布尔开关解析。 */
describe('normalizeRoamTour 的缺省', () => {
  /** 验证空输入返回默认漫游配置。 */
  it('什么都没配时是「关着、循环、带控件」的一份空轨迹', () => {
    expect(normalizeRoamTour(undefined)).toEqual({
      enabled: false,
      autoplay: false,
      idleAutoplay: false,
      idleAutoplayDelayMs: DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
      loop: true,
      showControls: true,
      items: [],
      segmentMs: DEFAULT_ROAM_TOUR_SEGMENT_MS,
      pauseMs: DEFAULT_ROAM_TOUR_PAUSE_MS,
      segmentSettings: {},
    })
  })

  /** 验证漫游布尔开关仅识别布尔真值。 */
  it('三个开关只认布尔真，字符串不算开', () => {
    const tour = normalizeRoamTour({
      enabled: 'yes',
      autoplay: 1,
      idleAutoplay: 'true',
    })
    expect(tour.enabled).toBe(false)
    expect(tour.autoplay).toBe(false)
    expect(tour.idleAutoplay).toBe(false)
  })

  /** 验证循环与控制栏开关缺省开启且支持显式关闭。 */
  it('循环与控件缺省开，显式给 false 才关', () => {
    expect(
      normalizeRoamTour({ loop: false, showControls: false }),
    ).toMatchObject({ loop: false, showControls: false })
  })
})

/** 验证漫游各类时长的上限夹取与非法值回落。 */
describe('normalizeRoamTour 的时长', () => {
  /** 验证三类时长均夹取到各自上限。 */
  it('三个时长各自夹进上限', () => {
    const tour = normalizeRoamTour({
      segmentMs: 1e9,
      pauseMs: 1e9,
      idleAutoplayDelayMs: 1e12,
    })
    expect(tour.segmentMs).toBe(MAX_ROAM_TOUR_SEGMENT_MS)
    expect(tour.pauseMs).toBe(MAX_ROAM_TOUR_PAUSE_MS)
    expect(tour.idleAutoplayDelayMs).toBe(MAX_ROAM_TOUR_IDLE_DELAY_MS)
  })

  /** 验证负数与非有限时长回落到零或默认值。 */
  it('负数与非有限数落回 0 或缺省', () => {
    const tour = normalizeRoamTour({
      segmentMs: -1,
      pauseMs: Number.NaN,
      idleAutoplayDelayMs: Number.POSITIVE_INFINITY,
    })
    expect(tour.segmentMs).toBe(0)
    expect(tour.pauseMs).toBe(DEFAULT_ROAM_TOUR_PAUSE_MS)
    expect(tour.idleAutoplayDelayMs).toBe(DEFAULT_ROAM_TOUR_IDLE_DELAY_MS)
  })
})

/** 验证漫游站点列表清洗与悬空引用保留。 */
describe('normalizeRoamTour 的站点清单', () => {
  /** 验证不存在视点的引用原样保留在清单中。 */
  it('指向不存在视点的 id 留在清单里，不静默清掉', () => {
    const config = normalizeTwinConfig({
      cameras: [{ id: 'c1' }],
      roamTour: { items: ['c1', '没了', 'c2'] },
    })
    expect(config.roamTour.items).toEqual(['c1', '没了', 'c2'])
  })

  /** 验证站点清单去除空白、丢弃空串并保留首个重复项。 */
  it('去空白、丢空串，同一个视点只留第一次', () => {
    expect(
      normalizeRoamTour({ items: [' c1 ', '', 'c1', 'c2'] }).items,
    ).toEqual(['c1', 'c2'])
  })

  /** 验证非数组站点清单回落为空数组。 */
  it('清单不是数组时给空数组而不是抛错', () => {
    expect(normalizeRoamTour({ items: 'c1' }).items).toEqual([])
  })
})

/** 验证逐段漫游时长覆盖表的过滤、夹取与保留行为。 */
describe('normalizeRoamTour 的逐段覆盖', () => {
  /** 验证两项均为空的覆盖条目会被过滤。 */
  it('两项都没配的那条覆盖整个消失', () => {
    const tour = normalizeRoamTour({
      segmentSettings: { c1: {}, c2: { segmentMs: 500 } },
    })
    expect(tour.segmentSettings).toEqual({
      c2: { segmentMs: 500, pauseMs: null },
    })
  })

  /** 验证单侧覆盖配置将另一项保留为空值。 */
  it('只配一项时另一项是 null，表示这一项还用全局值', () => {
    const tour = normalizeRoamTour({
      segmentSettings: { c1: { pauseMs: 800 } },
    })
    expect(tour.segmentSettings.c1).toEqual({ segmentMs: null, pauseMs: 800 })
  })

  /** 验证逐段覆盖值同样执行取整与上限夹取。 */
  it('覆盖值同样夹进上限并取整', () => {
    const tour = normalizeRoamTour({
      segmentSettings: { c1: { segmentMs: 1e9, pauseMs: 12.6 } },
    })
    expect(tour.segmentSettings.c1).toEqual({
      segmentMs: MAX_ROAM_TOUR_SEGMENT_MS,
      pauseMs: 13,
    })
  })

  /** 验证不在站点清单中的覆盖条目仍被保留。 */
  it('键不在清单里的覆盖照样留着', () => {
    const tour = normalizeRoamTour({
      items: ['c1'],
      segmentSettings: { c9: { segmentMs: 700 } },
    })
    expect(tour.segmentSettings.c9).toEqual({ segmentMs: 700, pauseMs: null })
  })

  /** 验证非对象覆盖表回落为空对象。 */
  it('覆盖表不是对象时给空表', () => {
    expect(
      normalizeRoamTour({ segmentSettings: [1, 2] }).segmentSettings,
    ).toEqual({})
  })
})

/** 验证漫游配置重复归一化与序列化往返的幂等性。 */
describe('normalizeRoamTour 的幂等', () => {
  const MESSY = {
    enabled: true,
    idleAutoplayDelayMs: 1e12,
    loop: false,
    items: [' c1 ', 'c1', 'ghost'],
    segmentMs: 12.6,
    pauseMs: -5,
    segmentSettings: { c1: { segmentMs: 999.4 }, c2: {} },
  }

  /** 验证连续归一化两次结果一致。 */
  it('跑两遍与跑一遍结果相同', () => {
    const once = normalizeRoamTour(MESSY)
    expect(normalizeRoamTour(once)).toEqual(once)
  })

  /** 验证结果可无损进行 JSON 往返序列化。 */
  it('JSON 往返之后形状不变，输出里没有 undefined', () => {
    const once = normalizeRoamTour(MESSY)
    const roundTripped: unknown = JSON.parse(JSON.stringify(once))
    expect(roundTripped).toEqual(once)
  })
})
