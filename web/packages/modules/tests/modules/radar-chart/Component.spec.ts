/**
 * @fileoverview 验证多维雷达组件的标题栏、空态提示、逐轴状态呈现、对比组完整性、刷新策略、交互上抛与实例释放行为。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AXIS_ITEMS_KEY,
  AXIS_NOTES,
  AXIS_SLOT_KEY,
  axisFieldKey,
  COMPARE_NOTES,
  RADAR_TOO_FEW_TEXT,
} from '../../../src/modules/radar-chart/axes'
import Component from '../../../src/modules/radar-chart/Component.vue'
import manifest from '../../../src/modules/radar-chart/manifest'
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

const DEFAULTS = configDefaults(manifest.configSchema) // 多维雷达默认配置项

/** 逐槽元信息映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

// 测试用四维指标配置
const FOUR = [
  { name: '能效', min: 0, max: 100, unit: '分' },
  { name: '达标率', min: 0, max: 100, unit: '分' },
  { name: '健康度', min: 0, max: 100, unit: '分' },
  { name: '清洁度', min: 0, max: 100, unit: '分' },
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
 * 构造逐轴读数注入数据，支持附带对比组读数。
 * @param own 本组逐轴读数
 * @param compare 对比组逐轴读数
 */
function readings(
  own: readonly unknown[],
  compare: readonly unknown[] = [],
): Record<string, unknown> {
  return {
    [AXIS_SLOT_KEY]: own.map((value, index) => ({
      value,
      compare: compare[index],
    })),
  }
}

/**
 * 生成指定数量的正常状态本组槽位元信息。
 * @param count 指标轴数量
 * @param extra 覆盖特定槽位的附加元信息
 */
function okSlots(count: number, extra: Slots = {}): Slots {
  const slots: Slots = {}
  for (let index = 0; index < count; index += 1) {
    slots[axisFieldKey(index, 'value')] = { state: 'ok' }
  }
  return { ...slots, ...extra }
}

/**
 * 挂载多维雷达组件并等待异步渲染完成。
 * @param config 覆盖默认值的组件配置
 * @param values 绑定的指标轴读数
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

/** 获取当前图表所有序列名称列表。 */
function seriesNames(): unknown[] {
  return asArray(lastOption().series).map((item) => asRecord(item).name)
}

/** 获取当前雷达坐标系中的指标轴名称列表。 */
function axisNames(): unknown[] {
  return asArray(asRecord(lastOption().radar).indicator).map(
    (item) => asRecord(item).name,
  )
}

const BASE = { [AXIS_ITEMS_KEY]: FOUR } // 测试基础指标配置

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.clear.mockClear()
  echarts.handle.onClick.mockClear()
  echarts.handle.dispose.mockClear()
})

/** 组件基础结构、空态与读屏摘要测试。 */
describe('骨架', () => {
  /** 校验标题展示及留空时隐藏标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', async () => {
    const titled = await render(
      { ...BASE, title: '绿色工厂评价' },
      readings([80, 90, 70, 60]),
      okSlots(4),
    )

    expect(titled.text()).toContain('绿色工厂评价')

    const bare = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))

    expect(bare.find('.module-title-bar').exists()).toBe(false)
    titled.unmount()
    bare.unmount()
  })

  /** 校验无绑定指标轴时显示自定义空态文案。 */
  it('一根轴都没绑时出空态，文案可换', async () => {
    const wrapper = await render({ ...BASE, emptyText: '未接点位' }, {})

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未接点位')
    wrapper.unmount()
  })

  /** 校验有效轴不足三根时显示专属提示及各轴原因。 */
  it('绑了但画不出三根轴时另说一句，并逐根列出原因', async () => {
    const wrapper = await render(
      { ...BASE, emptyText: '未接点位' },
      readings([80, 90, 70, 60]),
      okSlots(4, {
        [axisFieldKey(1, 'value')]: { state: 'error' },
        [axisFieldKey(2, 'value')]: { state: 'error' },
      }),
    )

    expect(wrapper.get('.dt-chart__empty').text()).toBe(
      `${RADAR_TOO_FEW_TEXT}：达标率（${AXIS_NOTES.error}）；健康度（${AXIS_NOTES.error}）`,
    )
    wrapper.unmount()
  })

  /** 校验有效轴达到三根时不进入空态。 */
  it('画得出三根就不算空态', async () => {
    const wrapper = await render(
      BASE,
      readings([80, 90, 70, 60]),
      okSlots(4, { [axisFieldKey(3, 'value')]: { state: 'error' } }),
    )

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 校验有绑定轴时输出读屏摘要、无绑定时省略属性。 */
  it('图区挂着一段读屏摘要；一根轴都没配来源时连属性一起省掉', async () => {
    const drawn = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))

    expect(drawn.get('.dt-chart__canvas').attributes('aria-label')).toContain(
      '共 4 根轴',
    )

    const blank = await render(BASE, {})

    expect(
      blank.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()
    drawn.unmount()
    blank.unmount()
  })
})

/** 部分绑定、异常轴剔除、量程错误与对比组缺失测试。 */
describe('六根轴先接四根', () => {
  /** 校验仅渲染已绑定来源的指标轴。 */
  it('只画接到的那四根，没配来源的两根连图例都不列', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        ...FOUR,
        { name: '稳定性', min: 0, max: 100 },
        { name: '连续性', min: 0, max: 100 },
      ],
    }
    const wrapper = await render(
      config,
      readings([80, 90, 70, 60, 50, 40]),
      okSlots(4),
    )

    expect(axisNames()).toEqual(['能效', '达标率', '健康度', '清洁度'])
    expect(seriesNames()).toEqual(['本组'])
    wrapper.unmount()
  })

  /** 校验读取失败的指标轴移出坐标系并在图例保留说明。 */
  it('取不到的那根轴不进轮子，改在图例上说明原因', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [...FOUR, { name: '稳定性', min: 0, max: 100 }],
    }
    const wrapper = await render(
      config,
      readings([80, 90, 70, 60, 50]),
      okSlots(5, { [axisFieldKey(1, 'value')]: { state: 'error' } }),
    )

    expect(axisNames()).toEqual(['能效', '健康度', '清洁度', '稳定性'])
    expect(seriesNames()).toEqual(['本组', `达标率（${AXIS_NOTES.error}）`])
    expect(
      asArray(asRecord(lastOption().legend).data).map(
        (item) => asRecord(item).name,
      ),
    ).toEqual(['本组', `达标率（${AXIS_NOTES.error}）`])
    wrapper.unmount()
  })

  /** 校验量程配置错误的指标轴被剔除并在图例说明原因。 */
  it('量程配错的那根轴同样被剔出轮子，读数没有被夹成一个假的 0', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [...FOUR, { name: '稳定性', min: 100, max: 0 }],
    }
    const wrapper = await render(
      config,
      readings([80, 90, 70, 60, 50]),
      okSlots(5),
    )
    const first = asRecord(asArray(lastOption().series)[0])

    expect(axisNames()).not.toContain('稳定性')
    expect(asRecord(asArray(first.data)[0]).value).toEqual([80, 90, 70, 60])
    expect(seriesNames()).toContain(`稳定性（${AXIS_NOTES.badRange}）`)
    wrapper.unmount()
  })

  /** 校验对比组缺任一轴读数时整条隐藏并说明原因。 */
  it('对比组缺一根轴的读数就整条不画，图例上说明原因', async () => {
    const wrapper = await render(
      BASE,
      readings([80, 90, 70, 60], [70, 88, undefined, 61]),
      {
        ...okSlots(4),
        [axisFieldKey(0, 'compare')]: { state: 'ok' },
        [axisFieldKey(1, 'compare')]: { state: 'ok' },
        [axisFieldKey(2, 'compare')]: { state: 'ok' },
        [axisFieldKey(3, 'compare')]: { state: 'ok' },
      },
    )

    expect(seriesNames()).toEqual([
      '本组',
      `对比组（${COMPARE_NOTES.missing}）`,
    ])
    expect(asRecord(asArray(lastOption().series)[1]).data).toEqual([])
    wrapper.unmount()
  })
})

/** 数据、槽位状态与配置变更时的刷新策略测试。 */
describe('刷新口径', () => {
  /** 校验仅数据变化时采用局部替换策略。 */
  it('值变只替换 series / legend / radar 三个键', async () => {
    const wrapper = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))

    await wrapper.setProps({ values: readings([81, 90, 70, 60]) })
    await flushPromises()

    expect(lastUpdate().replaceMerge).toEqual(['series', 'legend', 'radar'])
    expect(lastUpdate().notMerge).toBeUndefined()
    wrapper.unmount()
  })

  /** 校验某轴状态变为失败后雷达坐标系维度实时减少。 */
  it('某根轴取不到时轮子跟着少一根，不停在第一帧上', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [...FOUR, { name: '稳定性', min: 0, max: 100 }],
    }
    const wrapper = await render(
      config,
      readings([80, 90, 70, 60, 50]),
      okSlots(5),
    )

    expect(axisNames().length).toBe(5)

    await wrapper.setProps({
      meta: {
        slots: okSlots(5, {
          [axisFieldKey(4, 'value')]: { state: 'error' },
        }),
      },
    })
    await flushPromises()

    expect(axisNames().length).toBe(4)
    wrapper.unmount()
  })

  /** 校验配置变更时触发全量重建。 */
  it('配置变走全量重建：换肤与轴、图例的颜色只能整图重算', async () => {
    const wrapper = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))

    await wrapper.setProps({
      config: { ...DEFAULTS, ...BASE, shape: 'circle' },
    })
    await flushPromises()

    expect(lastUpdate().notMerge).toBe(true)
    wrapper.unmount()
  })

  /** 校验有效维度跌破三根进入空态时清理画布并在恢复后全量重绘。 */
  it('可画维度跌破三根进入空态时清空画布，恢复后全量重绘', async () => {
    const wrapper = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))
    try {
      expect(axisNames().length).toBe(4)

      await wrapper.setProps({
        meta: {
          slots: okSlots(4, {
            [axisFieldKey(1, 'value')]: { state: 'error' },
            [axisFieldKey(2, 'value')]: { state: 'error' },
          }),
        },
      })
      await flushPromises()
      expect(echarts.handle.clear).toHaveBeenCalledTimes(1)
      expect(wrapper.get('.dt-chart__empty').text()).toContain(
        RADAR_TOO_FEW_TEXT,
      )

      await wrapper.setProps({ meta: { slots: okSlots(4) } })
      await flushPromises()
      expect(lastUpdate().notMerge).toBe(true)
      expect(axisNames().length).toBe(4)
    } finally {
      wrapper.unmount()
    }
  })
})

/** 序列点击上抛与卸载释放测试。 */
describe('交互与释放', () => {
  /** 校验点击序列时上抛配置中的原始组名。 */
  it('点某一条上抛它配置里的称呼，不是带原因后缀的图例名', async () => {
    const wrapper = await render(
      { ...BASE, seriesName: '本月', compareName: '去年同期' },
      readings([80, 90, 70, 60], [70, 88, 76, 61]),
      {
        ...okSlots(4),
        [axisFieldKey(0, 'compare')]: { state: 'error' },
      },
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]
    const stopPropagation = vi.fn()

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        seriesIndex: 1,
        seriesName: `去年同期（${COMPARE_NOTES.error}）`,
        event: { event: { stopPropagation } },
      })
    }

    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: '去年同期' },
    ])
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 校验点击异常轴占位空序列时不触发交互事件。 */
  it('点被剔掉的那根轴对应的空 series 不上抛任何东西', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [...FOUR, { name: '稳定性', min: 0, max: 100 }],
    }
    const wrapper = await render(
      config,
      readings([80, 90, 70, 60, 50]),
      okSlots(5, { [axisFieldKey(4, 'value')]: { state: 'error' } }),
    )
    const handler: unknown = echarts.handle.onClick.mock.calls[0]?.[0]

    if (typeof handler === 'function') {
      ;(handler as (raw: unknown) => void)({
        seriesIndex: 1,
        event: { event: { stopPropagation: vi.fn() } },
      })
    }

    expect(wrapper.emitted('interaction')).toBeUndefined()
    wrapper.unmount()
  })

  /** 校验组件卸载时释放图表实例。 */
  it('卸载时实例真的被释放，大屏开几天才不会越用越卡', async () => {
    const wrapper = await render(BASE, readings([80, 90, 70, 60]), okSlots(4))

    wrapper.unmount()

    expect(echarts.handle.dispose).toHaveBeenCalled()
  })
})
