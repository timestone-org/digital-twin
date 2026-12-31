/**
 * @fileoverview 验证数据卡分隔线、进度条与读数部件的分档渲染、缺值占位及行排布契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetCardParts } from '../../../src/cardParts/registry'
import Component from '../../../src/modules/data-card/Component.vue'
import { registerBuiltinCardParts } from '../../../src/modules/data-card/parts'

/**
 * 摆一张只有一格的卡片，部件表由用例给。
 * @param parts 部件表
 * @param slot 这一格四个子槽的取值
 */
async function mountOne(
  parts: readonly Record<string, unknown>[],
  slot: Record<string, unknown> = { value: 50 },
) {
  const wrapper = mount(Component, {
    props: {
      config: { cells: [{ label: '甲', unit: '℃', precision: 1 }], parts },
      values: { cellValues: [slot] },
    },
  })
  await vi.dynamicImportSettled()
  await flushPromises()
  return wrapper
}

beforeEach(registerBuiltinCardParts)
afterEach(__resetCardParts)

/** 分隔线部件各外观分档渲染测试。 */
describe('分隔线', () => {
  /** 验证默认渲染实线分隔线。 */
  it('缺省画一道实线', async () => {
    const wrapper = await mountOne([{ kind: 'divider' }])

    expect(wrapper.find('hr.dc-rule--line').exists()).toBe(true)
  })

  /** 验证虚线档应用对应线型样式类。 */
  it('虚线档换的是线型，不是另一个元素', async () => {
    const wrapper = await mountOne([
      { kind: 'divider', 'divider-look': 'dashed' },
    ])

    expect(wrapper.find('hr.dc-rule--dashed').exists()).toBe(true)
  })

  /** 验证留空档不画线但保留占位元素。 */
  it('只留空那一档不画线，但仍占一个元素', async () => {
    const wrapper = await mountOne([
      { kind: 'divider', 'divider-look': 'blank' },
    ])

    expect(wrapper.find('hr').exists()).toBe(false)
    expect(wrapper.find('span.dc-rule--blank').exists()).toBe(true)
  })

  /** 验证上下间隔配置写入分隔线样式。 */
  it('上下间隔按配置走', async () => {
    const wrapper = await mountOne([{ kind: 'divider', 'divider-gap': 14 }])
    const style = wrapper.find('.dc-rule').attributes('style') ?? ''

    expect(style).toContain('margin-top: 14px')
    expect(style).toContain('margin-bottom: 14px')
  })

  /** 验证未指定颜色时不覆盖默认边框色。 */
  it('没配颜色时不写 border-color，留给卡片边框色兜底', async () => {
    const bare = await mountOne([{ kind: 'divider' }])
    const painted = await mountOne([
      { kind: 'divider', 'divider-color': '#ff0000' },
    ])

    expect(bare.find('.dc-rule').attributes('style')).not.toContain(
      'border-color',
    )
    expect(painted.find('.dc-rule').attributes('style')).toContain(
      'border-color: #ff0000',
    )
  })
})

/** 进度条部件渲染与分档样式测试。 */
describe('进度条', () => {
  /** 验证存在占比槽时直接采用占比值。 */
  it('接了「占比」槽就直接用它，不再按量程算', async () => {
    const wrapper = await mountOne([{ kind: 'meter' }], {
      value: 10,
      ratio: 80,
    })

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('80%')
  })

  /** 验证关闭百分比开关后仅保留进度条。 */
  it('读数可以关掉：只留一条不带百分比的条', async () => {
    const wrapper = await mountOne([
      { kind: 'meter', 'meter-showPercent': false },
    ])

    expect(wrapper.find('.dt-meter__fill').exists()).toBe(true)
    expect(wrapper.find('.dt-meter__pct').exists()).toBe(false)
  })

  /** 验证说明文字配置正常渲染。 */
  it('说明文字配了就画在条上', async () => {
    const wrapper = await mountOne([
      { kind: 'meter', 'meter-caption': '负荷率' },
    ])

    expect(wrapper.text()).toContain('负荷率')
  })

  /** 粗轨道外观分档与目标线测试。 */
  describe('粗轨道档', () => {
    /** 验证粗轨道档应用对应修饰样式。 */
    it('画的是带刻度的那一档', async () => {
      const wrapper = await mountOne([{ kind: 'meter', 'meter-look': 'track' }])

      expect(wrapper.find('.dt-meter--track').exists()).toBe(true)
    })

    /** 验证仅开启目标线开关时渲染辅助槽目标线。 */
    it('开了目标线才把辅助槽画成目标', async () => {
      const off = await mountOne([{ kind: 'meter', 'meter-look': 'track' }], {
        value: 50,
        aux: 80,
      })
      const on = await mountOne(
        [
          {
            kind: 'meter',
            'meter-look': 'track',
            'meter-showTarget': true,
            'meter-targetLabel': '目标 ',
          },
        ],
        { value: 50, aux: 80 },
      )

      expect(off.find('.dt-meter__target').exists()).toBe(false)
      expect(on.find('.dt-meter__target').exists()).toBe(true)
      expect(on.text()).toContain('目标 ')
    })

    /** 验证细条档不渲染粗轨道刻度样式。 */
    it('细条档不画刻度', async () => {
      const wrapper = await mountOne([{ kind: 'meter', 'meter-look': 'bar' }])

      expect(wrapper.find('.dt-meter--track').exists()).toBe(false)
    })
  })
})

/** 读数部件四档槽位状态展示测试。 */
describe('读数的四档', () => {
  /**
   * 带逐槽结论摆一张卡片。
   * @param slot 这一槽的结论；`undefined` = 没接过来源，故不进表
   */
  async function withSlot(slot?: ModuleSlotMeta) {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: [{ label: '甲', unit: '℃' }],
          parts: [{ kind: 'value' }],
        },
        values: { cellValues: [{}] },
        meta: {
          slots: slot === undefined ? {} : { 'cellValues[0].value': slot },
        },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    return wrapper.find('.dc-value__num')
  }

  /** 验证未绑定、等待与异常状态分别应用独立样式类。 */
  it('没配来源 / 等首帧 / 取不到，三档各画各的', async () => {
    const unbound = await withSlot()
    const pending = await withSlot({ state: 'pending' })
    const error = await withSlot({ state: 'error' })

    expect(unbound.classes()).toContain('dc-value__num--unbound')
    expect(pending.classes()).toContain('dc-value__num--pending')
    expect(error.classes()).toContain('dc-value__num--error')
  })

  /** 验证等待与异常原因文案挂载在悬浮提示属性上。 */
  it('原因整句挂 title——一格的宽度摆不下短标签', async () => {
    const pending = await withSlot({ state: 'pending' })
    const error = await withSlot({ state: 'error', message: '通道断了' })

    expect(pending.attributes('title')).toContain('正在等待首个读数')
    expect(error.attributes('title')).toContain('通道断了')
  })

  /** 验证异常状态展示占位符且隐藏单位。 */
  it('取不到时画占位符，也不留单位', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: [{ label: '甲', unit: '℃' }],
          parts: [{ kind: 'value' }],
        },
        values: { cellValues: [{ value: 42 }] },
        meta: { slots: { 'cellValues[0].value': { state: 'error' } } },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.find('.dc-value__num').text()).not.toContain('42')
    expect(wrapper.find('.dc-value__unit').exists()).toBe(false)
  })

  /** 验证缺少状态元数据时按已有值正常展示读数。 */
  it('运行时没下发结论时按有没有值判，演示值照画', async () => {
    const wrapper = await mountOne([{ kind: 'value' }], { value: 42 })

    expect(wrapper.find('.dc-value__num').text()).toContain('42')
    expect(wrapper.find('.dc-value__num').classes()).toContain(
      'dc-value__num--ok',
    )
  })
})

/** 部件左右配对与整行排布测试。 */
describe('排布', () => {
  /** 验证默认整行流布局不生成配对行容器。 */
  it('缺省整行流，一件一行', async () => {
    const wrapper = await mountOne([{ kind: 'label' }, { kind: 'value' }])

    expect(wrapper.find('.dc-line').exists()).toBe(false)
  })

  /** 验证左右相邻部件配对渲染在同一行内。 */
  it('左右两件配成一行，各归各簇', async () => {
    const wrapper = await mountOne([
      { kind: 'label', place: 'left' },
      { kind: 'value', place: 'right' },
    ])
    const line = wrapper.find('.dc-line')

    expect(line.exists()).toBe(true)
    expect(
      line
        .find('.dc-line__side:not(.dc-line__side--end)')
        .find('.dc-label')
        .exists(),
    ).toBe(true)
    expect(line.find('.dc-line__side--end').find('.dc-value').exists()).toBe(
      true,
    )
  })

  /** 验证右侧部件后再遇左侧部件时开启新行。 */
  it('右件之后再来左件就换行', async () => {
    const wrapper = await mountOne([
      { kind: 'label', place: 'left' },
      { kind: 'value', place: 'right' },
      { kind: 'label', place: 'left' },
      { kind: 'value', place: 'right' },
    ])

    expect(wrapper.findAll('.dc-line')).toHaveLength(2)
  })

  /** 验证整行部件分隔前后两组左右配对行。 */
  it('整行件把前后两组配对切开', async () => {
    const wrapper = await mountOne([
      { kind: 'label', place: 'left' },
      { kind: 'value', place: 'right' },
      { kind: 'divider' },
      { kind: 'label', place: 'left' },
      { kind: 'value', place: 'right' },
    ])

    expect(wrapper.findAll('.dc-line')).toHaveLength(2)
    expect(wrapper.find('.dc-rule').exists()).toBe(true)
  })

  /** 验证未识别占位值回退为整行展示而不丢弃部件。 */
  it('占位档写错时那一件仍在，按整行画', async () => {
    const wrapper = await mountOne([{ kind: 'value', place: 'middle' }])

    expect(wrapper.find('.dc-value').exists()).toBe(true)
    expect(wrapper.find('.dc-line').exists()).toBe(false)
  })
})
