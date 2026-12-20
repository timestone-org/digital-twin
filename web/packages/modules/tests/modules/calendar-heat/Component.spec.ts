/**
 * @fileoverview 验证日历热力组件的标题、空态、时区校验、多指标渲染、刷新更新、点击交互与销毁释放契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import Component from '../../../src/modules/calendar-heat/Component.vue'
import {
  CALENDAR_BLANK_TEXT,
  DAY_SLOT_KEY,
  METRIC_ITEMS_KEY,
  metricFieldKey,
  timezoneFaultText,
} from '../../../src/modules/calendar-heat/days'
import manifest from '../../../src/modules/calendar-heat/manifest'
import { configDefaults } from '../../../src/shared/config'

const echarts = vi.hoisted(() => {
  const handle = {
    setOption: vi.fn(),
    clear: vi.fn(),
    onClick: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
  }
  return { handle, createChart: vi.fn(() => Promise.resolve(handle)) }
})

vi.mock('../../../src/shared/chart/echarts', () => ({
  createChart: echarts.createChart,
}))

const DEFAULTS = configDefaults(manifest.configSchema) // 组件默认配置

/** 槽位元信息映射表。 */
type Slots = Record<string, ModuleSlotMeta>

// 示例双指标配置
const TWO = [
  { name: '每日能耗', unit: 'kWh' },
  { name: '每日达标率', unit: '%' },
]

const JAN_5 = Date.UTC(2026, 0, 5) // 示例日期 2026-01-05 UTC
const FEB_11 = Date.UTC(2026, 1, 11) // 示例日期 2026-02-11 UTC

/**
 * 将未知值安全收窄为普通对象记录。
 * @param value 待转换的未知值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全收窄为数组。
 * @param value 待转换的未知值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 构造单指标历史序列槽位行对象。
 * @param samples 时间戳与读数二元组列表
 */
function seriesRow(...samples: readonly (readonly [number, number])[]) {
  const last = samples[samples.length - 1]
  return {
    series: last === undefined ? null : last[1],
    seriesPoints: samples.map(([at, reading]) => ({ t: at, v: reading })),
  }
}

/**
 * 构造日历热力槽位注入数据。
 * @param rows 各指标行数据列表
 */
function readings(...rows: readonly unknown[]): Record<string, unknown> {
  return { [DAY_SLOT_KEY]: [...rows] }
}

/**
 * 挂载日历热力组件并等待异步渲染完成。
 * @param config 覆盖默认值的模块配置
 * @param values 注入的槽位数据
 * @param slots 可选的逐项槽位元信息
 */
async function render(
  config: Record<string, unknown> = {},
  values: Record<string, unknown> = {},
  slots?: Slots,
) {
  const wrapper = mount(Component, {
    props: {
      config: { ...DEFAULTS, timezone: 'UTC', ...config },
      values,
      ...(slots === undefined ? {} : { meta: { slots } }),
    },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

/** 读取最近一次渲染提交的图表配置。 */
function lastOption(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[0])
}

/** 读取最近一次渲染提交的更新选项。 */
function lastUpdate(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[1])
}

/** 读取当前图表配置中的所有子图标题文本。 */
function titles(): unknown[] {
  return asArray(lastOption().title).map((item) => asRecord(item).text)
}

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.clear.mockClear()
  echarts.handle.onClick.mockClear()
  echarts.handle.dispose.mockClear()
})

/** 验证组件骨架、空态提示与无障碍摘要行为。 */
describe('骨架', () => {
  /** 验证标题按配置显示且留空时隐藏标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', async () => {
    const values = readings(seriesRow([JAN_5, 12]))
    const titled = await render({ title: '每日能耗' }, values)

    expect(titled.text()).toContain('每日能耗')

    const bare = await render({}, values)

    expect(bare.find('.module-title-bar').exists()).toBe(false)
    titled.unmount()
    bare.unmount()
  })

  /** 验证全部指标未绑定时展示自定义空态文案。 */
  it('一张都没配来源时出空态，文案可换', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO, emptyText: '未接台账' },
      {},
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未接台账')
    wrapper.unmount()
  })

  /** 验证已绑定但无数据时空态逐项说明原因。 */
  it('配了却一天都没取到时逐张说明原因，而不是一句「暂无数据」', async () => {
    const wrapper = await render({ [METRIC_ITEMS_KEY]: TWO }, readings(), {
      [metricFieldKey(0)]: { state: 'error' },
      [metricFieldKey(1)]: { state: 'pending' },
    })
    const text = wrapper.get('.dt-chart__empty').text()

    expect(text).toContain(CALENDAR_BLANK_TEXT)
    expect(text).toContain('每日能耗（读取失败）')
    expect(text).toContain('每日达标率（等待读数）')
    wrapper.unmount()
  })

  /** 验证非法时区配置显示明确错误空态。 */
  it('时区认不出时整块出一句说得出原因的空态，不悄悄按本地折日', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO, timezone: 'Mars/Olympus' },
      readings(seriesRow([JAN_5, 12])),
      { [metricFieldKey(0)]: { state: 'ok' } },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe(
      timezoneFaultText('Mars/Olympus'),
    )
    wrapper.unmount()
  })

  /** 验证部分指标就绪时不进入空态。 */
  it('接到一部分就不算空态', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
      {
        [metricFieldKey(0)]: { state: 'ok' },
        [metricFieldKey(1)]: { state: 'pending' },
      },
    )

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证画布读屏摘要随是否有可绘制数据切换。 */
  it('图区挂着一段读屏摘要；一张都没配时连属性一起省掉', async () => {
    const drawn = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
    )

    expect(drawn.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      '共 1 张',
    )

    const blank = await render({ [METRIC_ITEMS_KEY]: TWO }, {})

    expect(
      blank.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()
    drawn.unmount()
    blank.unmount()
  })
})

/** 验证多指标部分就绪时的占位框与标题状态。 */
describe('四张先接一张', () => {
  /** 验证失败指标保留日历框并在标题标注状态。 */
  it('取不到的那张框照建、格子给空，标题上说清原因', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
      {
        [metricFieldKey(0)]: { state: 'ok' },
        [metricFieldKey(1)]: { state: 'error' },
      },
    )

    expect(titles()).toEqual(['每日能耗 · kWh', '每日达标率 · %（读取失败）'])
    expect(asArray(lastOption().calendar)).toHaveLength(2)
    expect(asArray(asRecord(asArray(lastOption().series)[1]).data)).toEqual([])
    wrapper.unmount()
  })

  /** 验证未绑定指标不生成标题项。 */
  it('没配来源的那张连标题都不列', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
      { [metricFieldKey(0)]: { state: 'ok' } },
    )

    expect(titles()).toEqual(['每日能耗 · kWh'])
    wrapper.unmount()
  })

  /** 验证截断指标在标题中注明实际覆盖日期区间。 */
  it('触顶那张的标题上写清取回的是哪一段', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
      { [metricFieldKey(0)]: { state: 'ok', isTruncated: true } },
    )

    expect(String(titles()[0])).toContain('仅获取 2026-01-05 至 2026-02-11')
    wrapper.unmount()
  })
})

/** 验证数据、配置与空态恢复时的刷新策略。 */
describe('刷新口径', () => {
  /** 验证数据变更时按 replaceMerge 替换标题与坐标组件。 */
  it('值变把标题与那几套坐标一起替换，跨度因此不会停在第一帧', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12])),
      { [metricFieldKey(0)]: { state: 'ok' } },
    )

    await wrapper.setProps({
      values: readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
    })
    await flushPromises()

    expect(lastUpdate().replaceMerge).toEqual([
      'series',
      'title',
      'calendar',
      'visualMap',
      'grid',
      'xAxis',
      'yAxis',
    ])
    expect(asRecord(asArray(lastOption().calendar)[0]).range).toEqual([
      '2026-01-05',
      '2026-02-11',
    ])
    wrapper.unmount()
  })

  /** 验证配置变更时执行全量重建。 */
  it('配置变走全量重建：换肤与坐标、色标的颜色只能整图重算', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12])),
    )

    await wrapper.setProps({
      config: {
        ...DEFAULTS,
        timezone: 'UTC',
        [METRIC_ITEMS_KEY]: TWO,
        chartStyle: 'matrix',
      },
    })
    await flushPromises()

    expect(lastUpdate().notMerge).toBe(true)
    expect(asArray(lastOption().grid)).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证全部失效清空画布并在恢复后全量重绘。 */
  it('日读数全部失效进入空态时清空画布，恢复后全量重绘', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12])),
      { [metricFieldKey(0)]: { state: 'ok' } },
    )
    try {
      expect(asArray(lastOption().calendar)).toHaveLength(1)

      await wrapper.setProps({
        meta: { slots: { [metricFieldKey(0)]: { state: 'error' } } },
      })
      await flushPromises()
      expect(echarts.handle.clear).toHaveBeenCalledTimes(1)
      expect(wrapper.get('.dt-chart__empty').text()).toContain(
        CALENDAR_BLANK_TEXT,
      )

      await wrapper.setProps({
        values: readings(seriesRow([JAN_5, 12], [FEB_11, 30])),
        meta: { slots: { [metricFieldKey(0)]: { state: 'ok' } } },
      })
      await flushPromises()
      expect(lastUpdate().notMerge).toBe(true)
      expect(asRecord(asArray(lastOption().calendar)[0]).range).toEqual([
        '2026-01-05',
        '2026-02-11',
      ])
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证图表点击上抛与组件卸载资源释放。 */
describe('交互与释放', () => {
  /** 验证点击日历格时上抛所属指标配置名称并阻止冒泡。 */
  it('点某一格上抛那张日历配置里的名称', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12]), seriesRow([FEB_11, 30])),
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]
    const stopPropagation = vi.fn()

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        seriesIndex: 1,
        value: ['2026-02-11', 30],
        event: { event: { stopPropagation } },
      })
    }

    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: '每日达标率' },
    ])
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证组件卸载时释放图表实例。 */
  it('卸载时实例真的被释放，大屏开几天才不会越用越卡', async () => {
    const wrapper = await render(
      { [METRIC_ITEMS_KEY]: TWO },
      readings(seriesRow([JAN_5, 12])),
    )

    wrapper.unmount()

    expect(echarts.handle.dispose).toHaveBeenCalled()
  })
})
