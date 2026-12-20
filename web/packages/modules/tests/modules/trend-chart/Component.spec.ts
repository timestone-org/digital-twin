/**
 * @fileoverview 验证趋势曲线组件的渲染契约，包括标题栏与读屏摘要、空态文案、
 * 槽位状态显示、错时堆叠降级提示、刷新策略以及点击联动与实例销毁。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import Component from '../../../src/modules/trend-chart/Component.vue'
import manifest from '../../../src/modules/trend-chart/manifest'
import {
  historyFieldKey,
  SERIES_ITEMS_KEY,
  SERIES_SLOT_KEY,
  TREND_NO_HISTORY_TEXT,
  TREND_NO_POINTS_TEXT,
} from '../../../src/modules/trend-chart/series'
import { configDefaults } from '../../../src/shared/config'

const echarts = vi.hoisted(() => {
  const handle = {
    setOption: vi.fn(),
    onClick: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
  }
  return { handle, createChart: vi.fn(() => Promise.resolve(handle)) }
})

vi.mock('../../../src/shared/chart/echarts', () => ({
  createChart: echarts.createChart,
}))

const DEFAULTS = configDefaults(manifest.configSchema) // 清单默认配置

/** 槽位状态映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

// 双系列测试配置
const TWO = [
  { name: '进水', unit: '℃' },
  { name: '回水', unit: '℃' },
]

/**
 * 将未知值收窄为普通对象记录。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值收窄为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 构造单条系列的末值与时序点数据。
 * @param numbers 按分钟递增的序列数值
 */
function line(...numbers: number[]): Record<string, unknown> {
  return {
    series: numbers.at(-1),
    seriesPoints: numbers.map((v, index) => ({
      t: 1_700_000_000_000 + index * 60_000,
      v,
    })),
  }
}

/**
 * 将多条系列数据包装为绑定槽位值对象。
 * @param items 各条系列的绑定值对象
 */
function rows(...items: Record<string, unknown>[]): Record<string, unknown> {
  return { [SERIES_SLOT_KEY]: items }
}

/**
 * 挂载趋势曲线组件并等待异步渲染完成。
 * @param config 组件配置覆盖项
 * @param values 绑定槽位值映射
 * @param slots 各槽位状态元数据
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

/** 获取最近一次渲染提交的图表配置对象。 */
function lastOption(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[0])
}

/** 获取最近一次渲染提交的更新选项。 */
function lastUpdate(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[1])
}

/** 获取最近一次渲染中的全部系列名称。 */
function seriesNames(): unknown[] {
  return asArray(lastOption().series).map((item) => asRecord(item).name)
}

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.onClick.mockClear()
  echarts.handle.dispose.mockClear()
})

/** 验证趋势曲线的标题栏与可访问摘要。 */
describe('骨架', () => {
  /** 验证配置标题时渲染标题栏，留空时隐藏。 */
  it('标题交给共用面板，留空则整条标题栏不出', async () => {
    const titled = await render({ title: '换热站温度' }, rows(line(1, 2)), {
      [historyFieldKey(0)]: { state: 'ok' },
    })

    expect(titled.text()).toContain('换热站温度')

    const bare = await render({}, rows(line(1, 2)), {
      [historyFieldKey(0)]: { state: 'ok' },
    })

    expect(bare.find('.module-title-bar').exists()).toBe(false)
    titled.unmount()
    bare.unmount()
  })

  /** 验证有数据时提供读屏摘要，无数据时移除该属性。 */
  it('图区挂着一段读屏摘要；画不出东西时连属性一起省掉', async () => {
    const drawn = await render({ [SERIES_ITEMS_KEY]: TWO }, rows(line(1, 2)), {
      [historyFieldKey(0)]: { state: 'ok' },
    })

    expect(drawn.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      '共 1 条',
    )

    const blank = await render({ [SERIES_ITEMS_KEY]: TWO }, {})

    expect(
      blank.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()
    drawn.unmount()
    blank.unmount()
  })
})

/** 验证不同空态场景下展示对应提示文案。 */
describe('三种空态各出各的文案', () => {
  /** 验证等待态展示自定义未接入提示文案。 */
  it('还没接上时出可换的那一句', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO, emptyText: '未接点位' },
      rows(line(1), line(2)),
      {
        [historyFieldKey(0)]: { state: 'pending' },
        [historyFieldKey(1)]: { state: 'pending' },
      },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未接点位')
    wrapper.unmount()
  })

  /** 验证缺少历史取数能力时展示专属提示文案。 */
  it('这一页没装历史取数时另说一句，不用通用的暂无数据', async () => {
    const refusal = '序列要异步取数，画布上不展开'
    const wrapper = await render({ [SERIES_ITEMS_KEY]: TWO }, rows({}, {}), {
      [historyFieldKey(0)]: { state: 'error', message: refusal },
      [historyFieldKey(1)]: { state: 'error', message: refusal },
    })

    expect(wrapper.get('.dt-chart__empty').text()).toBe(TREND_NO_HISTORY_TEXT)
    wrapper.unmount()
  })

  /** 验证历史查询成功但无点时展示窗内无点提示。 */
  it('取到了但窗内没有点，再说一句不一样的', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows({ series: null, seriesPoints: [] }),
      { [historyFieldKey(0)]: { state: 'ok' } },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe(TREND_NO_POINTS_TEXT)
    wrapper.unmount()
  })

  /** 验证存在部分有效系列时不展示空态。 */
  it('接到一部分就不算空态', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows(line(1, 2), {}),
      {
        [historyFieldKey(0)]: { state: 'ok' },
        [historyFieldKey(1)]: { state: 'pending' },
      },
    )

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证部分系列接入时的图例与系列输出。 */
describe('六条先接两条', () => {
  /** 验证异常系列仍出现在图例与系列配置中。 */
  it('没数的那几条照常进 option，图例才认得出它们', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO, showLegend: true },
      rows(line(1, 2), {}),
      {
        [historyFieldKey(0)]: { state: 'ok' },
        [historyFieldKey(1)]: { state: 'error' },
      },
    )

    expect(seriesNames()).toEqual(['进水', '回水（读取失败）'])
    expect(
      asArray(asRecord(lastOption().legend).data).map(
        (item) => asRecord(item).name,
      ),
    ).toEqual(seriesNames())
    wrapper.unmount()
  })

  /** 验证未配置来源的系列不进入图例与系列配置。 */
  it('没配来源的那几条连图例都不列', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO, showLegend: true },
      rows(line(1, 2)),
      { [historyFieldKey(0)]: { state: 'ok' } },
    )

    expect(seriesNames()).toEqual(['进水'])
    wrapper.unmount()
  })
})

/** 验证错时堆叠面积图的降级提示。 */
describe('错时堆叠降级', () => {
  /** 验证关闭图例时仍输出降级状态说明与读屏摘要。 */
  it('图例关闭时仍显示降级说明，并写入图区的可访问摘要', async () => {
    const later = line(3, 4)
    const points = Array.isArray(later.seriesPoints) ? later.seriesPoints : []
    const shifted = {
      ...later,
      seriesPoints: points.map((point) => ({
        ...asRecord(point),
        t: Number(asRecord(point).t) + 30_000,
      })),
    }
    const wrapper = await render(
      {
        [SERIES_ITEMS_KEY]: TWO,
        chartStyle: 'stackedArea',
        showLegend: false,
      },
      rows(line(1, 2), shifted),
      {
        [historyFieldKey(0)]: { state: 'ok' },
        [historyFieldKey(1)]: { state: 'ok' },
      },
    )

    const warning = '时间轴未对齐，当前按独立面积曲线显示'
    expect(
      wrapper.get('.dt-chart__notice button').attributes('aria-label'),
    ).toBe('图表状态说明')
    expect(wrapper.get('.dt-chart__notice-sr').text()).toBe(warning)
    expect(wrapper.get('.dt-chart__notice-sr').attributes('role')).toBe(
      'status',
    )
    expect(wrapper.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      warning,
    )
    wrapper.unmount()
  })
})

/** 验证值更新与配置更新时的图表刷新口径。 */
describe('刷新口径', () => {
  /** 验证仅数值变化时局部替换系列、图例与纵轴。 */
  it('值变替换 series / legend / yAxis 三个键，避免残留双轴或过期参考线范围', async () => {
    const slots = { [historyFieldKey(0)]: { state: 'ok' as const } }
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows(line(1, 2)),
      slots,
    )

    await wrapper.setProps({ values: rows(line(1, 2, 3)) })
    await flushPromises()

    expect(lastUpdate().replaceMerge).toEqual(['series', 'legend', 'yAxis'])
    expect(lastUpdate().notMerge).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证末点数值变化后触发图表重绘。 */
  it('末点一变签名就变，曲线跟着重画', async () => {
    const slots = { [historyFieldKey(0)]: { state: 'ok' as const } }
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows(line(1, 2)),
      slots,
    )
    const before = echarts.handle.setOption.mock.calls.length

    await wrapper.setProps({ values: rows(line(1, 9)) })
    await flushPromises()

    expect(echarts.handle.setOption.mock.calls.length).toBeGreaterThan(before)
    expect(
      asArray(asRecord(asArray(lastOption().series)[0]).data).at(-1),
    ).toEqual([1_700_000_060_000, 9])
    wrapper.unmount()
  })

  /** 验证配置变化时执行整图重绘。 */
  it('配置变走全量重建：换肤与轴、图例的颜色只能整图重算', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows(line(1, 2)),
      { [historyFieldKey(0)]: { state: 'ok' } },
    )

    await wrapper.setProps({
      config: { ...DEFAULTS, [SERIES_ITEMS_KEY]: TWO, chartStyle: 'area' },
    })
    await flushPromises()

    expect(lastUpdate().notMerge).toBe(true)
    wrapper.unmount()
  })
})

/** 验证图元点击联动与卸载资源释放。 */
describe('交互与释放', () => {
  /** 验证点击系列时上抛配置中的原始名称并阻止事件冒泡。 */
  it('点某一条线上抛它配置里的名称，不是带去重后缀的图例名', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: [{ name: '进水' }, { name: '进水' }] },
      rows(line(1, 2), line(3, 4)),
      {
        [historyFieldKey(0)]: { state: 'ok' },
        [historyFieldKey(1)]: { state: 'ok' },
      },
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]
    const stopPropagation = vi.fn()

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        seriesIndex: 1,
        seriesName: '进水#1',
        event: { event: { stopPropagation } },
      })
    }

    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: '进水' },
    ])
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证组件卸载时释放图表实例。 */
  it('卸载时实例真的被释放，大屏开几天才不会越用越卡', async () => {
    const wrapper = await render(
      { [SERIES_ITEMS_KEY]: TWO },
      rows(line(1, 2)),
      { [historyFieldKey(0)]: { state: 'ok' } },
    )

    wrapper.unmount()

    expect(echarts.handle.dispose).toHaveBeenCalled()
  })
})
