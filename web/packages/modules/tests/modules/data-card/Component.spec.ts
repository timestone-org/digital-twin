/**
 * @fileoverview 验证数据卡组件的格与部件渲染、读数格式化、进度条计算、联动、栅格布局与逐槽状态映射契约。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetCardParts } from '../../../src/cardParts/registry'
import Component from '../../../src/modules/data-card/Component.vue'
import { registerBuiltinCardParts } from '../../../src/modules/data-card/parts'

// 测试用默认数据格配置
const CELLS = [
  { label: '进水温度', unit: '℃', precision: 1 },
  { label: '回水温度', unit: '℃', precision: 1 },
]

/**
 * 挂载数据卡组件并等待动态部件加载完成。
 * @param config 覆盖的卡片配置
 * @param values 传入组件的槽位数值
 * @param meta 传入组件的槽位状态元数据
 */
async function mountCard(
  config: Record<string, unknown> = {},
  values: Record<string, unknown> = {},
  meta?: Record<string, unknown>,
) {
  const wrapper = mount(Component, {
    props: {
      config: {
        cells: CELLS,
        parts: [{ kind: 'label' }, { kind: 'value' }],
        ...config,
      },
      values,
      ...(meta === undefined ? {} : { meta }),
    },
  })
  await vi.dynamicImportSettled()
  await flushPromises()
  return wrapper
}

beforeEach(registerBuiltinCardParts)
afterEach(__resetCardParts)

/** 数据格与部件装配测试。 */
describe('格与部件', () => {
  /** 验证所有数据格共享同一份部件配置。 */
  it('部件表是卡片级的：两个格画的是同一份部件', async () => {
    const wrapper = await mountCard(
      {},
      { cellValues: [{ value: 12 }, { value: 18 }] },
    )

    expect(wrapper.findAll('.dc-label')).toHaveLength(2)
    expect(wrapper.findAll('.dc-value')).toHaveLength(2)
  })

  /** 验证部件按配置顺序渲染。 */
  it('部件按配置的顺序摆——顺序就是用户在编辑器里拖出来的那个', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'value' }, { kind: 'label' }] },
      { cellValues: [{ value: 12 }] },
    )
    const classes = wrapper
      .findAll('.dc-cell > *')
      .map((node) => node.classes().join(' '))

    expect(classes[0]).toContain('dc-value')
    expect(classes[1]).toContain('dc-label')
  })

  /** 验证未识别部件类型会被忽略且不渲染占位节点。 */
  it('认不出档名的行直接丢掉，不画占位', async () => {
    const wrapper = await mountCard(
      { cells: [CELLS[0]], parts: [{ kind: 'label' }, { kind: '' }] },
      { cellValues: [{ value: 12 }] },
    )

    expect(wrapper.findAll('.dc-cell > *')).toHaveLength(1)
  })

  /** 验证内部传递属性不会泄漏为原生属性。 */
  it('三件套一个都不漏成 DOM 属性', async () => {
    const wrapper = await mountCard({}, { cellValues: [{ value: 12 }] })

    for (const name of ['part', 'cell', 'meta']) {
      expect(wrapper.html()).not.toContain(`${name}="`)
    }
  })

  /** 验证无数据格与无部件时分别展示对应空状态文案。 */
  it('一个格都没有与一个部件都没加，说的是两句话', async () => {
    expect((await mountCard({ cells: [] })).text()).toContain('暂无数据格')
    expect((await mountCard({ parts: [] })).text()).toContain('暂无显示部件')
  })
})

/** 读数部件渲染测试。 */
describe('读数', () => {
  /** 验证数值按格级精度与单位格式化展示。 */
  it('按格级口径定小数位与单位', async () => {
    const wrapper = await mountCard({}, { cellValues: [{ value: 12.44 }] })

    expect(wrapper.find('.dc-value__num').text()).toBe('12.4')
    expect(wrapper.find('.dc-value__unit').text()).toBe('℃')
  })

  /** 验证缺值时渲染占位符而非零值。 */
  it('取不到值时画占位符，绝不伪造 0', async () => {
    const wrapper = await mountCard({}, { cellValues: [{}] })

    expect(wrapper.find('.dc-value__num').text()).toBe('—')
  })

  /** 验证缺值时隐藏单位。 */
  it('缺值时不画单位——「— ℃」看着像真读到了一个温度', async () => {
    const wrapper = await mountCard({}, { cellValues: [{}] })

    expect(wrapper.find('.dc-value__unit').exists()).toBe(false)
  })

  /** 验证非数值内容原样展示。 */
  it('非数值原样透传，开关量的文案走这一路', async () => {
    const wrapper = await mountCard({}, { cellValues: [{ value: '运行' }] })

    expect(wrapper.find('.dc-value__num').text()).toBe('运行')
  })

  /** 验证空名称的数据格不渲染标签元素。 */
  it('没起名字的格整件不画名称，也不占位', async () => {
    const wrapper = await mountCard(
      { cells: [{ label: '', unit: '', precision: 0 }] },
      { cellValues: [{ value: 1 }] },
    )

    expect(wrapper.find('.dc-label').exists()).toBe(false)
  })
})

/** 进度条部件渲染与异常隔离测试。 */
describe('进度条', () => {
  /** 验证存在占比值时优先直接采用占比值。 */
  it('接了占比槽就直接用它', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'meter' }] },
      { cellValues: [{ value: 999, ratio: 62 }] },
    )

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('62%')
  })

  /** 验证无占比值时根据量程换算进度百分比。 */
  it('没接占比时按量程算', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'meter', 'meter-min': 0, 'meter-max': 200 }] },
      { cellValues: [{ value: 50 }] },
    )

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('25%')
  })

  /** 验证占比槽取值失败时不回退使用主读数换算。 */
  it('占比槽已绑定但取值失败时不改用主读数换算', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'meter' }] },
      { cellValues: [{ value: 50 }] },
      {
        slots: {
          'cellValues[0].value': { state: 'ok' },
          'cellValues[0].ratio': { state: 'error', message: '占比点位断连' },
        },
      },
    )

    expect(wrapper.find('.dt-meter').exists()).toBe(false)
    expect(wrapper.get('.dc-meter__status').classes()).toContain(
      'dc-meter__status--error',
    )
    expect(wrapper.get('.dc-meter__status').attributes('title')).toContain(
      '占比点位断连',
    )
  })

  /** 验证无法计算百分比时不渲染进度条。 */
  it('两条路都算不出时整件不画，不画成 0%', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'meter' }] },
      { cellValues: [{}] },
    )

    expect(wrapper.find('.dc-meter').exists()).toBe(false)
  })

  /** 验证超量程时填充宽度截断而文本保留真实比例。 */
  it('超量程时条宽夹住而占比读数照实说', async () => {
    const wrapper = await mountCard(
      { parts: [{ kind: 'meter' }] },
      { cellValues: [{ value: 120, ratio: 120 }] },
    )

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain(
      '100%',
    )
    expect(wrapper.find('.dt-meter__pct').text()).toBe('120%')
  })

  /** 验证全卡占比计算排除异常格的陈旧值。 */
  it('全卡占比排除取值失败格携带的旧值', async () => {
    const wrapper = await mountCard(
      {
        cells: [{ label: '甲' }, { label: '乙' }],
        parts: [
          { kind: 'meter', 'meter-source': 'share', 'meter-slot': 'value' },
        ],
      },
      { cellValues: [{ value: 90 }, { value: 10 }] },
      {
        slots: {
          'cellValues[0].value': { state: 'error' },
          'cellValues[1].value': { state: 'ok' },
        },
      },
    )

    expect(
      wrapper.findAll('.dt-meter__pct').map((node) => node.text()),
    ).toEqual(['100%'])
  })

  /** 验证目标槽异常时隐藏目标线并给出格级错误提示。 */
  it('目标槽取值失败时粗轨道不使用旧目标值', async () => {
    const wrapper = await mountCard(
      {
        cells: [{ label: '甲' }],
        parts: [
          {
            kind: 'meter',
            'meter-look': 'track',
            'meter-showTarget': true,
          },
        ],
      },
      { cellValues: [{ value: 50, aux: 80 }] },
      {
        slots: {
          'cellValues[0].value': { state: 'ok' },
          'cellValues[0].aux': { state: 'error', message: '目标点位断连' },
        },
      },
    )

    expect(wrapper.find('.dt-meter__target').exists()).toBe(false)
    expect(wrapper.get('.dc-cell__status').attributes('aria-label')).toContain(
      '目标点位断连',
    )
  })
})

/** 格级点击联动行为测试。 */
describe('联动', () => {
  /** 验证仅配置联动值的数据格点击后触发交互事件。 */
  it('配了联动值的格点了才上抛', async () => {
    const wrapper = await mountCard(
      { cells: [{ label: '甲', emitValue: 'a' }, { label: '乙' }] },
      { cellValues: [{ value: 1 }, { value: 2 }] },
    )
    const cells = wrapper.findAll('.dc-cell')
    await cells[0]?.trigger('click')
    await cells[1]?.trigger('click')

    expect(wrapper.emitted('interaction')).toHaveLength(1)
    expect(wrapper.emitted('interaction')?.[0]).toEqual([
      { event: 'click', value: 'a' },
    ])
  })

  /** 验证未配置联动值时点击事件继续冒泡至宿主。 */
  it('未配置格级联动值时点击继续交给模块宿主', async () => {
    const onHostClick = vi.fn()
    const wrapper = await mountCard(
      { cells: [{ label: '甲' }] },
      { cellValues: [{ value: 1 }] },
    )
    const host: unknown = wrapper.element
    if (!(host instanceof HTMLElement))
      throw new Error('模块根节点不是 HTML 元素')
    host.addEventListener('click', onHostClick)

    await wrapper.get('.dc-cell').trigger('click')

    expect(onHostClick).toHaveBeenCalledOnce()
  })
})

/** 栅格列数与间距布局测试。 */
describe('栅格', () => {
  /** 验证默认采用自适应列宽布局。 */
  it('缺省按格宽自适应列数', async () => {
    const wrapper = await mountCard()

    expect(wrapper.find('.dc-grid').attributes('style')).toContain('auto-fit')
  })

  /** 验证指定列数时按固定列数排布。 */
  it('钉死列数时按列数摆', async () => {
    const wrapper = await mountCard({ columns: '3' })
    const style = wrapper.find('.dc-grid').attributes('style') ?? ''

    expect(style).toContain('repeat(3,')
    expect(style).not.toContain('auto-fit')
  })

  /** 验证行列间距与内边距配置写入容器样式。 */
  it('行列间距与内边距都按配置走', async () => {
    const wrapper = await mountCard({ gapX: 20, gapY: 14, padX: 18, padY: 9 })
    const style = wrapper.find('.dc-grid').attributes('style') ?? ''

    expect(style).toContain('column-gap: 20px')
    expect(style).toContain('row-gap: 14px')
    expect(style).toContain('padding: 9px 18px')
  })
})

/** 逐槽状态结论映射至格级渲染测试。 */
describe('逐槽结论摊到格上', () => {
  /** 验证取值失败格的旧值不会触发告警规则。 */
  it('取值失败格携带的旧值不再触发告警规则', async () => {
    const wrapper = await mountCard(
      {
        cells: [{ label: '甲' }],
        parts: [{ kind: 'value' }],
        rules: [{ op: 'gt', value: 50, level: 'danger' }],
      },
      { cellValues: [{ value: 90 }] },
      {
        slots: {
          'cellValues[0].value': { state: 'error', message: '点位断连' },
        },
      },
    )

    expect(wrapper.get('.dc-cell').classes()).not.toContain('dc-cell--alarm')
  })

  /** 验证按槽键行号与子槽名精确映射状态与提示信息。 */
  it('按「槽键[行号].子槽」认领这一格自己的那几条结论', async () => {
    const wrapper = await mountCard(
      { cells: CELLS, parts: [{ kind: 'value' }] },
      { cellValues: [{}, {}] },
      {
        slots: {
          'cellValues[0].value': { state: 'error', message: '通道断了' },
          'cellValues[1].value': { state: 'pending' },
        },
      },
    )
    const nums = wrapper.findAll('.dc-value__num')

    expect(nums[0]?.classes()).toContain('dc-value__num--error')
    expect(nums[0]?.attributes('title')).toContain('通道断了')
    expect(nums[1]?.classes()).toContain('dc-value__num--pending')
  })

  /** 验证不匹配的槽键状态不会被错误认领。 */
  it('别人家的槽键不认领', async () => {
    const wrapper = await mountCard(
      { cells: [CELLS[0]], parts: [{ kind: 'value' }] },
      { cellValues: [{}] },
      { slots: { 'listValues[0].value': { state: 'error' } } },
    )

    expect(wrapper.find('.dc-value__num').classes()).toContain(
      'dc-value__num--unbound',
    )
  })

  /** 验证状态徽标区分取值异常与未知状态。 */
  it('状态徽标区分取值失败与未知设备状态', async () => {
    const wrapper = await mountCard(
      { cells: [CELLS[0]], parts: [{ kind: 'badge' }] },
      { cellValues: [{}] },
      {
        slots: {
          'cellValues[0].state': { state: 'error', message: '状态点位断连' },
        },
      },
    )

    const status = wrapper.get('.dc-badge__status')
    expect(status.classes()).toContain('dc-badge__status--error')
    expect(status.attributes('title')).toContain('状态点位断连')
    expect(wrapper.text()).not.toContain('未知')
  })

  /** 验证未直接呈现的辅助槽异常仍会显示格级状态提示。 */
  it('未被当前部件直接呈现的辅助槽异常仍有格级提示', async () => {
    const wrapper = await mountCard(
      { cells: [CELLS[0]], parts: [{ kind: 'label' }] },
      { cellValues: [{}] },
      {
        slots: {
          'cellValues[0].extra3': {
            state: 'error',
            message: '扩展点位断连',
          },
        },
      },
    )

    expect(wrapper.get('.dc-cell__status').text()).toBe('✕')
    expect(wrapper.get('.dc-cell__status').attributes('aria-label')).toContain(
      '扩展点位断连',
    )
  })
})
