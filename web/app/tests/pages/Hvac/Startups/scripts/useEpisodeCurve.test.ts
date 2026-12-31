/**
 * @fileoverview 开机事件下钻曲线加载与竞态保护逻辑测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AcMetric,
  CursorPage,
  RawSample,
  StartupEpisode,
} from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { useEpisodeCurve } from '@/pages/Hvac/Startups/scripts/useEpisodeCurve'

const STAMP = '2026-08-12T02:00:00.000Z' // 测试用固定时间戳

// 采样点其余指标的空值模板
const BLANK = {
  workshop_humidity_avg: null,
  ac_temp_setpoint: null,
  ac_humidity_setpoint: null,
  fresh_air_temp: null,
  fresh_air_humidity: null,
  supply_air_temp: null,
  supply_air_humidity: null,
  return_air_temp: null,
  return_air_humidity: null,
  mixed_air_temp: null,
  mixed_air_humidity: null,
  chilled_water_supply_temp: null,
  chilled_water_supply_pressure: null,
  heat_steam_temp: null,
  heat_steam_pressure: null,
  humidify_steam_temp: null,
  humidify_steam_pressure: null,
  fan_frequency: null,
}

/**
 * 构造原始采样点测试数据。
 * @param ts 采样时间戳
 * @param temp 车间平均温度
 */
function sample(ts: string, temp: number | null): RawSample {
  return { ts, ...BLANK, workshop_temp_avg: temp }
}

/**
 * 构造游标分页测试结果。
 * @param items 当前页采样点列表
 */
function page(items: RawSample[]): CursorPage<RawSample> {
  return { items, next: null, has_more: false }
}

/**
 * 构造空调指标目录项测试数据。
 * @param key 指标字段键
 * @param name 指标显示名称
 * @param group 指标分组标识
 */
function metric(key: string, name: string, group: string): AcMetric {
  return {
    key,
    name,
    unit: group === 'humidity' ? '%' : '℃',
    group: group === 'humidity' ? 'humidity' : 'temperature',
    is_limitable: true,
    is_charted_by_default: true,
  }
}

// 测试用默认温湿度指标目录
const CATALOG = [
  metric('workshop_temp_avg', '车间温度', 'temperature'),
  metric('workshop_humidity_avg', '车间湿度', 'humidity'),
]

/**
 * 构造开机事件测试数据。
 * @param over 需要覆盖的事件字段
 */
function episode(over: Partial<StartupEpisode> = {}): StartupEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01'],
    complied_at: '2026-08-12T02:25:00.000Z',
    duration_minutes: 25,
    outcome: 'usable',
    readings: {},
    idle_minutes: 390,
    is_excluded: false,
    exclusion_reason: null,
    ...over,
  }
}

/** 创建可手动控制完成时机的延迟 Promise。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, resolve: (value) => settle?.(value) }
}

beforeEach(() => {
  vi.spyOn(hvac, 'listRawSamples').mockResolvedValue(page([]))
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 下钻曲线加载逻辑测试。 */
describe('useEpisodeCurve', () => {
  /** 验证按机组标识和事件前后时间窗拉取采样数据。 */
  it('只取起始前后那一段，且按台取——事件是房间级的，曲线是某一台的', async () => {
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    const [acUnitId, query] = vi.mocked(hvac.listRawSamples).mock.calls[0] ?? []
    expect(acUnitId).toBe('a1')
    expect(query?.from).toBe('2026-08-12T01:50:00.000Z')
    expect(query?.to).toBe('2026-08-12T02:35:00.000Z')
  })

  /** 验证仅生成达标判定相关指标曲线并从目录获取名称和单位。 */
  it('只画达标看的那两个量，名字与量纲取自目录', async () => {
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    expect(curve.series.value.map((item) => item.key)).toEqual([
      'workshop_temp_avg',
      'workshop_humidity_avg',
    ])
    expect(curve.series.value[0]?.name).toBe('车间温度')
    expect(curve.series.value[1]?.unit).toBe('%')
  })

  /** 验证温度与湿度曲线分配到各自独立的坐标轴。 */
  it('温湿度分到不同的 Y 轴', async () => {
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    expect(curve.series.value[0]?.axis).toBe('temperature')
    expect(curve.series.value[1]?.axis).toBe('humidity')
  })

  /** 验证缺失采样值保持为空以呈现数据缺口。 */
  it('null 保持成 null——断档才画成缺口，连起来就成了我们自己编的曲线', async () => {
    vi.mocked(hvac.listRawSamples).mockResolvedValue(
      page([sample(STAMP, 21.5), sample('2026-08-12T02:01:00.000Z', null)]),
    )
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    expect(curve.series.value[0]?.points.map(([, value]) => value)).toEqual([
      21.5,
      null,
    ])
  })

  /** 验证指标目录缺失时回退使用指标键作为系列名称。 */
  it('目录里查不到就退回用 key 当名字，不渲染成空白', async () => {
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), [])
    expect(curve.series.value[0]?.name).toBe('workshop_temp_avg')
  })

  /** 验证请求失败时记录错误信息并清空已有曲线。 */
  it('取不回来时说出原因并清空曲线，不留着上一条的线', async () => {
    vi.mocked(hvac.listRawSamples).mockRejectedValue(new Error('boom'))
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    expect(curve.error.value).toContain('请求失败')
    expect(curve.series.value).toEqual([])
  })

  /** 验证重置操作清空曲线数据和错误状态。 */
  it('reset 清掉曲线与错误，换一条事件时不会闪出上一条', async () => {
    vi.mocked(hvac.listRawSamples).mockRejectedValue(new Error('boom'))
    const curve = useEpisodeCurve()
    await curve.load('a1', episode(), CATALOG)
    curve.reset()
    expect(curve.error.value).toBeNull()
    expect(curve.series.value).toEqual([])
  })

  /** 验证连续请求时较慢返回的历史结果不会覆盖最新曲线。 */
  it('连点两条时慢的那次不许盖掉新曲线', async () => {
    const slow = deferred<CursorPage<RawSample>>()
    const fast = deferred<CursorPage<RawSample>>()
    vi.mocked(hvac.listRawSamples)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const curve = useEpisodeCurve()
    void curve.load('a1', episode(), CATALOG)
    const second = curve.load('a2', episode(), CATALOG)

    fast.resolve(page([sample(STAMP, 88)]))
    await second
    slow.resolve(page([sample(STAMP, 11)]))
    await Promise.resolve()

    expect(curve.series.value[0]?.points[0]?.[1]).toBe(88)
  })
})
