/**
 * @fileoverview 验证对比柱图组件的标题、空态、实时与历史数据渲染、刷新更新、点击交互与销毁释放契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BAR_HISTORY_EMPTY_TEXT,
  BAR_ITEMS_KEY,
  BAR_SERIES_FIELD,
  BAR_SLOT_KEY,
  BAR_VALUE_FIELD,
  barFieldKey,
} from '../../../src/modules/bar-chart/bars'
import Component from '../../../src/modules/bar-chart/Component.vue'
import manifest from '../../../src/modules/bar-chart/manifest'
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

const HOUR = 3_600_000 // 单小时毫秒数
const BASE = new Date(2026, 2, 4, 9, 0, 0).getTime() // 基准本地时间戳

/** 槽位元信息映射表。 */
type Slots = Record<string, ModuleSlotMeta>

// 示例三组数据配置
const THREE = [
  { name: '1# 线', unit: 't' },
  { name: '2# 线', unit: 't' },
  { name: '3# 线', unit: 't' },
]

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
 * 构造实时读数槽位数据。
 * @param numbers 各行实时读数
 */
function readings(...numbers: unknown[]): Record<string, unknown> {
  return { [BAR_SLOT_KEY]: numbers.map((value) => ({ value })) }
}

/**
 * 构造历史序列槽位数据。
 * @param rows 各行时间序列点数组
 */
function series(
  ...rows: (readonly { t: number; v: unknown }[])[]
): Record<string, unknown> {
  return {
    [BAR_SLOT_KEY]: rows.map((points) => ({
      [`${BAR_SERIES_FIELD}Points`]: points,
    })),
  }
}

/**
 * 构造逐行绑定的槽位元信息映射。
 * @param field 子槽字段名
 * @param states 各行槽位状态
 */
function bound(field: string, ...states: ModuleSlotMeta['state'][]): Slots {
  const slots: Slots = {}
  states.forEach((state, index) => {
    slots[barFieldKey(index, field)] = { state }
  })
  return slots
}

/**
 * 挂载对比柱图组件并等待异步渲染完成。
 * @param config 覆盖默认值的模块配置
 * @param values 注入的槽位数据
 * @param slots 可选的逐行槽位元信息
 */
async function render(
  config: Record<string, unknown> = {},
  values: Record<string, unknown> = {},
  slots?: Slots,
) {
  const wrapper = mount(Component, {
    props: {
      config: { ...DEFAULTS, ...config },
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

/** 读取当前图表配置中的所有系列名称。 */
function seriesNames(): unknown[] {
  return asArray(lastOption().series).map((item) => asRecord(item).name)
}

/** 读取当前图表横轴类目列表。 */
function categories(): unknown[] {
  return asArray(asRecord(asArray(lastOption().xAxis)[0]).data)
}

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.clear.mockClear()
  echarts.handle.onClick.mockClear()
  echarts.handle.dispose.mockClear()
})

/** 验证组件骨架、空态与无障碍摘要行为。 */
describe('骨架', () => {
  /** 验证标题按配置显示且留空时隐藏标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', async () => {
    const titled = await render({ title: '产量对比' }, readings(1))

    expect(titled.text()).toContain('产量对比')

    const bare = await render({}, readings(1))

    expect(bare.find('.module-title-bar').exists()).toBe(false)
    titled.unmount()
    bare.unmount()
  })

  /** 验证全部无有效数据时展示自定义空态文案。 */
  it('一格都画不出来时出空态，文案可换', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, emptyText: '未接点位' },
      readings(1, 2, 3),
      bound(BAR_VALUE_FIELD, 'pending', 'error', 'pending'),
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未接点位')
    wrapper.unmount()
  })

  /** 验证所有行被同步读取器拒绝时展示历史不可用提示。 */
  it('每一行都被同步读取器退回来时另说一句：公开大屏本来就不提供历史数据', async () => {
    const refusal = '序列要异步取数，画布上不展开'
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, valueSource: 'history', emptyText: '' },
      series([], []),
      {
        [barFieldKey(0, BAR_SERIES_FIELD)]: {
          state: 'error',
          message: refusal,
        },
        [barFieldKey(1, BAR_SERIES_FIELD)]: {
          state: 'error',
          message: refusal,
        },
      },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe(BAR_HISTORY_EMPTY_TEXT)
    wrapper.unmount()
  })

  /** 验证部分行有效时不进入空态。 */
  it('接到一部分就不算空态', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE },
      readings(1),
      bound(BAR_VALUE_FIELD, 'ok', 'pending'),
    )

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证画布读屏摘要随是否有可绘制数据切换。 */
  it('图区挂着一段读屏摘要；画不出东西时连属性一起省掉', async () => {
    const drawn = await render({ [BAR_ITEMS_KEY]: THREE }, readings(75, 25))

    expect(drawn.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      '共 2 组',
    )

    const blank = await render({ [BAR_ITEMS_KEY]: THREE }, {})

    expect(
      blank.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()
    drawn.unmount()
    blank.unmount()
  })
})

/** 验证多组仅部分绑定时的类目与图例行为。 */
describe('六组先接两组', () => {
  /** 验证实时模式下仅包含已绑定组的类目与对应读数。 */
  it('实时档：类目是接到的那两组的名字，一组只在自己那一格上有读数', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE },
      readings(30, 10, undefined),
      bound(BAR_VALUE_FIELD, 'ok', 'ok'),
    )

    expect(categories()).toEqual(['1# 线', '2# 线'])
    expect(
      asArray(lastOption().series).map((item) => asRecord(item).data),
    ).toEqual([
      [30, null],
      [null, 10],
    ])
    wrapper.unmount()
  })

  /** 验证未绑定组不入图例且已绑定失败组与系列名一致。 */
  it('没配来源的那几组连图例都不列，配了没数的仍列着且名字对得上 series', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, showLegend: true },
      readings(30),
      bound(BAR_VALUE_FIELD, 'ok', 'error'),
    )
    const legend = asArray(asRecord(lastOption().legend).data).map(
      (item) => asRecord(item).name,
    )

    expect(legend).toEqual(['1# 线', '2# 线（读取失败）'])
    expect(seriesNames()).toEqual(legend)
    wrapper.unmount()
  })
})

/** 验证实时档与历史档的类目轴结构及切换重建。 */
describe('两档铺出两套不同形状的类目轴', () => {
  /** 验证历史档类目轴取各组时间戳并集。 */
  it('历史档：类目是几组时刻的并集，不是各组的名字', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, valueSource: 'history' },
      series(
        [
          { t: BASE, v: 1 },
          { t: BASE + HOUR, v: 2 },
        ],
        [{ t: BASE + HOUR, v: 3 }],
      ),
      bound(BAR_SERIES_FIELD, 'ok', 'ok'),
    )

    expect(categories()).toEqual(['09:00', '10:00'])
    expect(
      asArray(lastOption().series).map((item) => asRecord(item).data),
    ).toEqual([
      [1, 2],
      [null, 3],
    ])
    wrapper.unmount()
  })

  /** 验证切换取数来源时执行全量重建。 */
  it('换一档取数来源要整图重建：两档的轴与系列根本不是同一个形状', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE },
      readings(30, 10),
      bound(BAR_VALUE_FIELD, 'ok', 'ok'),
    )

    await wrapper.setProps({
      config: { ...DEFAULTS, [BAR_ITEMS_KEY]: THREE, valueSource: 'history' },
    })
    await flushPromises()

    expect(lastUpdate().notMerge).toBe(true)
    wrapper.unmount()
  })
})

/** 验证数据与状态变化时的刷新更新契约。 */
describe('刷新口径', () => {
  /** 验证读数变化时按replaceMerge替换系列与坐标轴。 */
  it('值变替换 series / legend / xAxis / yAxis，避免旧坐标轴极值与类目残留', async () => {
    const wrapper = await render({ [BAR_ITEMS_KEY]: THREE }, readings(30, 10))

    await wrapper.setProps({ values: readings(20, 20) })
    await flushPromises()

    expect(lastUpdate().replaceMerge).toEqual([
      'series',
      'legend',
      'xAxis',
      'yAxis',
    ])
    expect(lastUpdate().notMerge).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证槽位状态从等待转为就绪时同步更新图例后缀。 */
  it('从等首帧变成有数时图例后缀跟着变，不停在第一帧上', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, showLegend: true },
      readings(30, 10),
      bound(BAR_VALUE_FIELD, 'ok', 'pending'),
    )

    expect(seriesNames()).toEqual(['1# 线', '2# 线（等待读数）'])

    await wrapper.setProps({
      meta: { slots: bound(BAR_VALUE_FIELD, 'ok', 'ok') },
    })
    await flushPromises()

    expect(seriesNames()).toEqual(['1# 线', '2# 线'])
    wrapper.unmount()
  })

  /** 验证全部失效清空画布并在恢复后全量重绘。 */
  it('所有行失效进入空态时清空画布，恢复后全量重绘新极值范围', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: THREE, chartStyle: 'diverging' },
      readings(-40, 120),
      bound(BAR_VALUE_FIELD, 'ok', 'ok'),
    )
    try {
      expect(asRecord(asArray(lastOption().yAxis)[0]).max).toBe(120)

      await wrapper.setProps({
        meta: { slots: bound(BAR_VALUE_FIELD, 'error', 'error') },
      })
      await flushPromises()
      expect(echarts.handle.clear).toHaveBeenCalledTimes(1)
      expect(wrapper.find('.dt-chart__empty').exists()).toBe(true)

      await wrapper.setProps({
        values: readings(5, 10),
        meta: { slots: bound(BAR_VALUE_FIELD, 'ok', 'ok') },
      })
      await flushPromises()
      expect(lastUpdate().notMerge).toBe(true)
      expect(asRecord(asArray(lastOption().yAxis)[0]).min).toBe(-10)
      expect(asRecord(asArray(lastOption().yAxis)[0]).max).toBe(10)
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证图表点击事件上抛与卸载资源释放。 */
describe('交互与释放', () => {
  /** 验证点击柱体时上抛配置原名并阻止事件冒泡。 */
  it('点某一根柱上抛它那一组配置里的名称，不是带后缀的图例名', async () => {
    const wrapper = await render(
      { [BAR_ITEMS_KEY]: [{ name: '甲' }, { name: '甲' }] },
      readings(30, 10),
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]
    const stopPropagation = vi.fn()

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        seriesIndex: 1,
        dataIndex: 1,
        name: '甲#1',
        event: { event: { stopPropagation } },
      })
    }

    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: '甲' },
    ])
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证组件卸载时释放图表实例。 */
  it('卸载时实例真的被释放，大屏开几天才不会越用越卡', async () => {
    const wrapper = await render({ [BAR_ITEMS_KEY]: THREE }, readings(30, 10))

    wrapper.unmount()

    expect(echarts.handle.dispose).toHaveBeenCalled()
  })
})
