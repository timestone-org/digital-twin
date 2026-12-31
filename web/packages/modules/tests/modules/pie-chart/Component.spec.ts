/**
 * @fileoverview 验证构成环图组件的标题栏、空态反馈、逐片状态呈现、刷新更新策略、点击交互与资源释放行为。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import Component from '../../../src/modules/pie-chart/Component.vue'
import manifest from '../../../src/modules/pie-chart/manifest'
import {
  PIE_ZERO_TEXT,
  SLICE_ITEMS_KEY,
  SLICE_SLOT_KEY,
  sliceFieldKey,
} from '../../../src/modules/pie-chart/slices'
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

const DEFAULTS = configDefaults(manifest.configSchema) // 构成环图默认配置项

/** 逐槽元信息映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

// 测试用三片扇区配置
const THREE = [
  { name: '光伏', unit: 'kWh' },
  { name: '市电', unit: 'kWh' },
  { name: '储能', unit: 'kWh' },
]

/**
 * 将未知值收敛为普通对象记录。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值收敛为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 构造逐片读数注入数据。
 * @param numbers 按扇区顺序排列的读数列表
 */
function readings(...numbers: unknown[]): Record<string, unknown> {
  return { [SLICE_SLOT_KEY]: numbers.map((value) => ({ value })) }
}

/**
 * 挂载构成环图组件并等待异步渲染完成。
 * @param config 覆盖默认值的组件配置
 * @param values 绑定的扇区读数
 * @param slots 可选的逐槽状态元信息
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

/** 获取最近一次渲染提交的图表配置。 */
function lastOption(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[0])
}

/** 获取最近一次渲染提交的更新选项。 */
function lastUpdate(): Record<string, unknown> {
  const calls = echarts.handle.setOption.mock.calls
  return asRecord(calls[calls.length - 1]?.[1])
}

/** 获取当前图表扇区序列中的名称列表。 */
function sliceNames(): unknown[] {
  const series = asRecord(asArray(lastOption().series)[0])
  return asArray(series.data).map((item) => asRecord(item).name)
}

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.clear.mockClear()
  echarts.handle.onClick.mockClear()
  echarts.handle.dispose.mockClear()
})

/** 组件基础结构、空态与无障碍摘要测试。 */
describe('骨架', () => {
  /** 校验标题展示及留空时隐藏标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', async () => {
    const titled = await render({ title: '能源构成' }, readings(1))

    expect(titled.text()).toContain('能源构成')

    const bare = await render({}, readings(1))

    expect(bare.find('.module-title-bar').exists()).toBe(false)
    titled.unmount()
    bare.unmount()
  })

  /** 校验无可用扇区时展示自定义空态文案。 */
  it('一片都画不出来时出空态，文案可换', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, emptyText: '未接点位' },
      readings(1, 2, 3),
      {
        [sliceFieldKey(0)]: { state: 'pending' },
        [sliceFieldKey(1)]: { state: 'error' },
        [sliceFieldKey(2)]: { state: 'pending' },
      },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未接点位')
    wrapper.unmount()
  })

  /** 校验空态文案为空白时回退至默认提示。 */
  it('空态文案被清空时回落一句现成的话，不留一条空白', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, emptyText: '   ' },
      {},
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe('暂无数据')
    wrapper.unmount()
  })

  /** 校验部分扇区有效时不进入空态。 */
  it('接到一部分就不算空态', async () => {
    const wrapper = await render({ [SLICE_ITEMS_KEY]: THREE }, readings(1), {
      [sliceFieldKey(0)]: { state: 'ok' },
      [sliceFieldKey(1)]: { state: 'pending' },
    })

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 校验有数据时输出读屏摘要、无数据时省略该属性。 */
  it('图区挂着一段读屏摘要；画不出东西时连属性一起省掉', async () => {
    const drawn = await render({ [SLICE_ITEMS_KEY]: THREE }, readings(75, 25))

    expect(drawn.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      '共 2 片',
    )

    const blank = await render({ [SLICE_ITEMS_KEY]: THREE }, {})

    expect(
      blank.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()
    drawn.unmount()
    blank.unmount()
  })
})

/** 部分绑定、异常状态、全零与负值扇区渲染测试。 */
describe('六片先接两片', () => {
  /** 校验占比分母仅统计已接通的有效扇区。 */
  it('只画接到的那两片，分母也只算它们', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, showValueLabel: true },
      readings(30, 10, undefined),
      {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(1)]: { state: 'ok' },
      },
    )
    const series = asRecord(asArray(lastOption().series)[0])
    const formatter = asRecord(series.label).formatter

    expect(sliceNames()).toEqual(['光伏', '市电'])
    expect(
      typeof formatter === 'function'
        ? String((formatter as (raw: unknown) => unknown)({ dataIndex: 0 }))
        : '',
    ).toContain('75%')
    wrapper.unmount()
  })

  /** 校验未绑定扇区不入图例而失败扇区保留状态说明。 */
  it('没配来源的那几片连图例都不列，配了没数的仍列着', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, showLegend: true },
      readings(30),
      {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(1)]: { state: 'error' },
      },
    )
    const legend = asRecord(lastOption().legend)

    expect(asArray(legend.data).map((item) => asRecord(item).name)).toEqual([
      '光伏',
      '市电（读取失败）',
    ])
    expect(sliceNames()).toEqual(['光伏', '市电（读取失败）'])
    wrapper.unmount()
  })

  /** 校验所有有效读数为零时展示全零专属空态文案。 */
  it('读数全是 0 时另说一句：占比没有分母，一片也画不出来', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, emptyText: '未接点位' },
      readings(0, 0),
      {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(1)]: { state: 'ok' },
      },
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe(PIE_ZERO_TEXT)
    wrapper.unmount()
  })

  /** 校验负值扇区不参与绘图并在图例标注原因。 */
  it('负值那一片不进扇区，图例上说明原因', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: THREE, showLegend: true },
      readings(60, -40, 40),
    )

    expect(sliceNames()).toEqual(['光伏', '市电（负值不计）', '储能'])
    expect(
      asArray(asRecord(lastOption().legend).data).map(
        (item) => asRecord(item).name,
      ),
    ).toContain('市电（负值不计）')
    wrapper.unmount()
  })
})

/** 数据更新与配置变更时的图表刷新策略测试。 */
describe('刷新口径', () => {
  /** 校验仅数据变化时采用局部替换更新策略。 */
  it('值变只替换 series / legend / title 三个键', async () => {
    const wrapper = await render({ [SLICE_ITEMS_KEY]: THREE }, readings(30, 10))

    await wrapper.setProps({ values: readings(20, 20) })
    await flushPromises()

    expect(lastUpdate().replaceMerge).toEqual(['series', 'legend', 'title'])
    expect(lastUpdate().notMerge).toBeUndefined()
    wrapper.unmount()
  })

  /** 校验环心汇总值随绑定数据动态刷新。 */
  it('环心读数跟着值走，不停在第一帧上', async () => {
    const config = {
      [SLICE_ITEMS_KEY]: THREE,
      chartStyle: 'donut',
      centerText: 'sum',
      precision: 0,
    }
    const wrapper = await render(config, readings(30, 10))

    expect(asRecord(lastOption().title).text).toBe('40')

    await wrapper.setProps({ values: readings(50, 20) })
    await flushPromises()

    expect(asRecord(lastOption().title).text).toBe('70')
    wrapper.unmount()
  })

  /** 校验配置变化时触发全量重绘。 */
  it('配置变走全量重建：换肤与轴、图例的颜色只能整图重算', async () => {
    const wrapper = await render({ [SLICE_ITEMS_KEY]: THREE }, readings(30, 10))

    await wrapper.setProps({
      config: { ...DEFAULTS, [SLICE_ITEMS_KEY]: THREE, chartStyle: 'rose' },
    })
    await flushPromises()

    expect(lastUpdate().notMerge).toBe(true)
    wrapper.unmount()
  })

  /** 校验从有环心读数切换为空态时清理画布并在恢复后全量重绘。 */
  it('有环心读数切到全部失败或全零空态时清空画布，恢复后全量重绘', async () => {
    const config = {
      [SLICE_ITEMS_KEY]: THREE,
      chartStyle: 'donut',
      centerText: 'sum',
      precision: 0,
    }
    const wrapper = await render(config, readings(30, 10), {
      [sliceFieldKey(0)]: { state: 'ok' },
      [sliceFieldKey(1)]: { state: 'ok' },
    })
    try {
      expect(asRecord(lastOption().title).text).toBe('40')

      await wrapper.setProps({
        meta: {
          slots: {
            [sliceFieldKey(0)]: { state: 'error' },
            [sliceFieldKey(1)]: { state: 'error' },
          },
        },
      })
      await flushPromises()
      expect(echarts.handle.clear).toHaveBeenCalledTimes(1)
      expect(wrapper.find('.dt-chart__empty').exists()).toBe(true)

      await wrapper.setProps({
        values: readings(15, 25),
        meta: {
          slots: {
            [sliceFieldKey(0)]: { state: 'ok' },
            [sliceFieldKey(1)]: { state: 'ok' },
          },
        },
      })
      await flushPromises()
      expect(lastUpdate().notMerge).toBe(true)
      expect(asRecord(lastOption().title).text).toBe('40')

      await wrapper.setProps({ values: readings(0, 0) })
      await flushPromises()
      expect(echarts.handle.clear).toHaveBeenCalledTimes(2)
      expect(wrapper.get('.dt-chart__empty').text()).toBe(PIE_ZERO_TEXT)
    } finally {
      wrapper.unmount()
    }
  })
})

/** 扇区点击事件与卸载资源释放测试。 */
describe('交互与释放', () => {
  /** 校验点击扇区时上抛配置中的原始名称。 */
  it('点某一片上抛它配置里的名称，不是带后缀的图例名', async () => {
    const wrapper = await render(
      { [SLICE_ITEMS_KEY]: [{ name: '光伏' }, { name: '光伏' }] },
      readings(30, 10),
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]
    const stopPropagation = vi.fn()

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        dataIndex: 1,
        name: '光伏#1',
        event: { event: { stopPropagation } },
      })
    }

    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: '光伏' },
    ])
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 校验组件卸载时释放图表实例。 */
  it('卸载时实例真的被释放，大屏开几天才不会越用越卡', async () => {
    const wrapper = await render({ [SLICE_ITEMS_KEY]: THREE }, readings(30, 10))

    wrapper.unmount()

    expect(echarts.handle.dispose).toHaveBeenCalled()
  })
})
