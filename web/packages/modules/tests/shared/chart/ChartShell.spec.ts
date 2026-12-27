/** @fileoverview 验证图表公共壳组件的标题、空态、加载错误恢复、主题传递、刷新控制、点击事件与读屏摘要契约。 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import ChartShell from '../../../src/shared/chart/ChartShell.vue'
import type { ChartBuild } from '../../../src/shared/chart/chartKit'

const echarts = vi.hoisted(() => {
  const handle = {
    setOption: vi.fn((option: unknown, update: unknown) => [option, update]),
    clear: vi.fn(),
    onClick: vi.fn((handler: (params: unknown) => void) => handler),
    resize: vi.fn(),
    dispose: vi.fn(),
  }
  return { handle, createChart: vi.fn(() => Promise.resolve(handle)) }
})

vi.mock('../../../src/shared/chart/echarts', () => ({
  createChart: echarts.createChart,
}))

/** 返回空系列配置的默认图表构建函数。 */
const build: ChartBuild = () => ({ series: [] })

/**
 * 挂载图表壳组件并等待异步初始化完成。
 * @param props 需要覆盖的组件属性
 */
async function mountShell(props: Record<string, unknown> = {}) {
  const wrapper = mount(ChartShell, {
    props: { config: {}, values: {}, build, ...props },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  echarts.createChart.mockClear()
  echarts.handle.setOption.mockClear()
  echarts.handle.clear.mockClear()
  echarts.handle.onClick.mockClear()
})

/** 验证标题栏显示与隐藏契约。 */
describe('标题', () => {
  /** 验证配置标题时渲染标题栏。 */
  it('配了标题就画标题栏', async () => {
    const wrapper = await mountShell({ config: { title: '功率趋势' } })

    expect(wrapper.text()).toContain('功率趋势')

    wrapper.unmount()
  })

  /** 验证标题留空时隐藏标题栏。 */
  it('标题留空不画标题栏，图区吃满', async () => {
    const wrapper = await mountShell()

    expect(wrapper.find('.module-title-bar').exists()).toBe(false)

    wrapper.unmount()
  })
})

/** 验证图表空态显示与画布状态切换契约。 */
describe('空态', () => {
  /** 验证非空时不渲染空态遮罩。 */
  it('不空时不画空态', async () => {
    const wrapper = await mountShell()

    expect(wrapper.find('.dt-chart__empty').exists()).toBe(false)

    wrapper.unmount()
  })

  /** 验证空态支持自定义提示文案。 */
  it('空态盖在图区上，文案可换', async () => {
    const wrapper = await mountShell({ isEmpty: true, emptyText: '未绑点位' })

    expect(wrapper.get('.dt-chart__empty').text()).toBe('未绑点位')

    wrapper.unmount()
  })

  /** 验证空态默认展示暂无数据文案。 */
  it('空态缺省文案是「暂无数据」', async () => {
    const wrapper = await mountShell({ isEmpty: true })

    expect(wrapper.get('.dt-chart__empty').text()).toBe('暂无数据')

    wrapper.unmount()
  })

  /** 验证空态下仍正常初始化图表实例。 */
  it('空着也照样建图——图区容器一直在，不会静默不初始化', async () => {
    const wrapper = await mountShell({ isEmpty: true })

    expect(echarts.createChart).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  /** 验证切换空态时清空画布并在恢复非空后全量重绘。 */
  it('有数据切到空态时清空底层画布，恢复非空时全量重绘', async () => {
    const wrapper = await mountShell({ isEmpty: false, values: { a: 1 } })
    try {
      expect(echarts.handle.setOption).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ isEmpty: true })
      expect(echarts.handle.clear).toHaveBeenCalledTimes(1)
      expect(wrapper.get('.dt-chart__empty').text()).toBe('暂无数据')

      await wrapper.setProps({ isEmpty: false })
      expect(echarts.handle.setOption).toHaveBeenLastCalledWith(
        { series: [] },
        { notMerge: true },
      )
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证图表加载失败提示与后续配置变更后的恢复渲染行为。 */
it('加载失败时显示原因，恢复后重新显示原有数据状态', async () => {
  echarts.createChart.mockRejectedValueOnce(new Error('本地图表资源暂不可用'))
  const wrapper = await mountShell({
    isEmpty: true,
    emptyText: '所选时间内没有数据',
  })
  try {
    expect(wrapper.get('[role="status"]').text()).toBe(
      '图表加载失败，请刷新页面重试',
    )
    expect(wrapper.text()).not.toContain('所选时间内没有数据')

    await wrapper.setProps({ config: { title: '合成趋势图' } })
    await flushPromises()
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.get('.dt-chart__empty').text()).toBe('所选时间内没有数据')
    expect(echarts.createChart).toHaveBeenCalledTimes(2)
  } finally {
    wrapper.unmount()
  }
})

/** 验证传递给图表构建函数的主题、取色器、字体与动画设置。 */
describe('喂给各族的东西', () => {
  /**
   * 在图表根节点设置样式变量并触发重绘，返回最近一次构建参数与组件包装器。
   * @param name CSS 自定义属性名
   * @param value CSS 自定义属性值
   */
  async function buildWith(name: string, value: string) {
    const spy = vi.fn(build)
    const wrapper = await mountShell({ build: spy })
    document
      .querySelector<HTMLElement>('.dt-chart')
      ?.style.setProperty(name, value)
    await wrapper.setProps({ config: { title: '换一版' } })
    return { call: spy.mock.calls.at(-1), wrapper }
  }

  /** 验证主题色自组件根节点样式派生。 */
  it('主题自渲染根派生', async () => {
    const { call, wrapper } = await buildWith('--text-primary', 'rgb(9, 9, 9)')

    expect(call?.[0].text).toBe('rgb(9, 9, 9)')

    wrapper.unmount()
  })

  /** 验证取色器读取组件根节点的样式值。 */
  it('取色器读的是渲染根的级联', async () => {
    const { call, wrapper } = await buildWith('--state-danger', 'rgb(8, 8, 8)')

    expect(call?.[1]('--state-danger')).toBe('rgb(8, 8, 8)')

    wrapper.unmount()
  })

  /** 验证图表配置显式携带全局无衬线字体。 */
  it('canvas 图表显式接入全局鸿蒙字体，不能指望 DOM 继承', async () => {
    const { wrapper } = await buildWith(
      '--font-sans',
      'HarmonyOS Sans SC, sans-serif',
    )

    expect(echarts.handle.setOption.mock.calls.at(-1)?.[0]).toEqual({
      textStyle: { fontFamily: 'HarmonyOS Sans SC, sans-serif' },
      series: [],
    })

    wrapper.unmount()
  })

  /** 验证系统减少动态偏好仅抑制驾驶舱图表动画并清理监听。 */
  it('系统减少动态时只抑制驾驶舱图表动画，恢复后使用原配置并清理监听', async () => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const preference = vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    const remove = vi.spyOn(query, 'removeEventListener')
    const media = vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    const wrapper = await mountShell({ build: () => ({ animation: true }) })
    try {
      expect(echarts.handle.setOption.mock.calls.at(-1)?.[0]).toMatchObject({
        animation: true,
      })
      wrapper
        .get<HTMLDivElement>('.dt-chart')
        .element.style.setProperty('--dashboard-chart-style', 'cockpit')
      await wrapper.setProps({ config: { title: '温度趋势' } })
      expect(echarts.handle.setOption.mock.calls.at(-1)?.[0]).toMatchObject({
        animation: false,
      })
      preference.mockReturnValue(false)
      query.dispatchEvent(new Event('change'))
      await flushPromises()
      expect(echarts.handle.setOption.mock.calls.at(-1)?.[0]).toMatchObject({
        animation: true,
      })
    } finally {
      wrapper.unmount()
      expect(remove).toHaveBeenCalledWith('change', expect.any(Function))
      media.mockRestore()
      preference.mockRestore()
      remove.mockRestore()
    }
  })

  /** 验证首次渲染采用全量配置重建。 */
  it('首帧是全量重建', async () => {
    const spy = vi.fn(build)
    const wrapper = await mountShell({ build: spy })

    expect(spy.mock.calls[0]?.[2]).toBe(true)
    expect(echarts.handle.setOption).toHaveBeenLastCalledWith(
      { series: [] },
      { notMerge: true },
    )

    wrapper.unmount()
  })
})

/** 验证配置与数据变更时的刷新策略。 */
describe('刷新源', () => {
  /** 验证数据变更默认执行部分系列合并更新。 */
  it('缺省按 config 全量、按 values 部分刷新', async () => {
    const wrapper = await mountShell({ values: { a: 1 } })

    await wrapper.setProps({ values: { a: 2 } })

    expect(echarts.handle.setOption).toHaveBeenLastCalledWith(
      { series: [] },
      { replaceMerge: ['series'] },
    )

    wrapper.unmount()
  })

  /** 验证高频 values 增量刷新复用缓存主题而不重复调用 getComputedStyle。 */
  it('高频数值更新复用已缓存主题，仅在全量配置更新时重读样式', async () => {
    const spy = vi.spyOn(window, 'getComputedStyle')
    const wrapper = await mountShell({ values: { a: 1 } })
    try {
      const callsAfterMount = spy.mock.calls.length
      expect(callsAfterMount).toBeGreaterThanOrEqual(1)
      spy.mockClear()

      await wrapper.setProps({ values: { a: 2 } })
      await wrapper.setProps({ values: { a: 3 } })
      expect(spy).not.toHaveBeenCalled()

      await wrapper.setProps({ config: { title: '新标题' } })
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
      wrapper.unmount()
    }
  })

  /** 验证自定义刷新签名未变化时不触发重绘。 */
  it('族可以自带刷新源——签名没变就不该重画', async () => {
    const wrapper = await mountShell({
      values: { a: 1 },
      watchValues: () => 'sig',
      valuesDeep: false,
    })
    echarts.handle.setOption.mockClear()

    await wrapper.setProps({ values: { a: 2 } })

    expect(echarts.handle.setOption).not.toHaveBeenCalled()

    wrapper.unmount()
  })
})

/** 验证图元点击监听注册与事件值提取契约。 */
describe('图元点击', () => {
  /** 验证未传点击回调时不注册底层点击监听。 */
  it('不传回调就不注册点击——只开「整块可点」的族误传会让整块失效', async () => {
    const wrapper = await mountShell()

    expect(echarts.handle.onClick).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  /** 验证仅提供回调时按默认规则提取点击项名称。 */
  it('只给上抛回调时走缺省取值——⚠ 取值器不许叫 Object 原型上已有的名字', async () => {
    const emit = vi.fn()
    const wrapper = await mountShell({ itemClick: { emit } })

    echarts.handle.onClick.mock.calls[0]?.[0]({ name: '甲' })

    expect(emit).toHaveBeenCalledWith({ event: 'click', value: '甲' })

    wrapper.unmount()
  })

  /** 验证传入自定义取值器时使用其返回值作为点击事件值。 */
  it('取值口径跟着上抛回调一起给', async () => {
    const emit = vi.fn()
    const wrapper = await mountShell({
      itemClick: { emit, readValue: () => '自定义' },
    })

    echarts.handle.onClick.mock.calls[0]?.[0]({ name: '甲' })

    expect(emit).toHaveBeenCalledWith({ event: 'click', value: '自定义' })

    wrapper.unmount()
  })
})

/** 验证图表无障碍读屏摘要属性的渲染规则。 */
describe('读屏摘要', () => {
  /** 验证有效摘要渲染为图形角色的无障碍标签。 */
  it('摘要挂在图区宿主上——canvas 里的一切对读屏是纯空白', async () => {
    const wrapper = await mountShell({ ariaSummary: '功率趋势：两条系列' })
    const canvas = wrapper.get('.dt-chart__canvas')

    expect(canvas.attributes('aria-label')).toBe('功率趋势：两条系列')
    expect(canvas.attributes('role')).toBe('img')

    wrapper.unmount()
  })

  /** 验证未提供摘要时省略无障碍标签与角色属性。 */
  it('没摘要就连属性一起省掉——没名字的图形比不写更糟', async () => {
    const wrapper = await mountShell()
    const canvas = wrapper.get('.dt-chart__canvas')

    expect(canvas.attributes('aria-label')).toBeUndefined()
    expect(canvas.attributes('role')).toBeUndefined()

    wrapper.unmount()
  })

  /** 验证纯空白摘要视为未提供摘要。 */
  it('一串空格不算摘要', async () => {
    const wrapper = await mountShell({ ariaSummary: '   ' })

    expect(
      wrapper.get('.dt-chart__canvas').attributes('aria-label'),
    ).toBeUndefined()

    wrapper.unmount()
  })
})
