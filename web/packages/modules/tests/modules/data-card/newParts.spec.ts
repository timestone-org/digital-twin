/**
 * @fileoverview 验证数据卡扩展部件、进度条选源模式、分组展示、告警规则、格基色、分段格子条与千分位格式契约。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetCardParts } from '../../../src/cardParts/registry'
import Component from '../../../src/modules/data-card/Component.vue'
import { registerBuiltinCardParts } from '../../../src/modules/data-card/parts'
import ScrollList from '../../../src/shared/ScrollList.vue'

/**
 * 摆一张卡片。
 * @param parts 部件表
 * @param rows 逐格的子槽取值
 * @param cells 格表；缺省是一格
 */
async function card(
  parts: readonly Record<string, unknown>[],
  rows: readonly Record<string, unknown>[] = [{}],
  cells?: readonly Record<string, unknown>[],
) {
  const wrapper = mount(Component, {
    props: {
      config: {
        cells: cells ?? [{ label: '甲', unit: '℃', precision: 1 }],
        parts,
      },
      values: { cellValues: [...rows] },
    },
  })
  await vi.dynamicImportSettled()
  await flushPromises()
  return wrapper
}

beforeEach(registerBuiltinCardParts)
afterEach(__resetCardParts)

/** 状态徽标部件渲染测试。 */
describe('状态徽标', () => {
  /** 验证状态槽取值映射到对应徽标样式。 */
  it('按 state 槽分档', async () => {
    const wrapper = await card([{ kind: 'badge' }], [{ state: 1 }])

    expect(wrapper.find('.dt-status-badge--running').exists()).toBe(true)
  })

  /** 验证缺少状态值时展示未知状态徽标。 */
  it('没接 state 槽时画「未知」，不隐藏', async () => {
    const wrapper = await card([{ kind: 'badge' }])

    expect(wrapper.find('.dt-status-badge--unknown').exists()).toBe(true)
  })

  /** 验证自定义文案覆盖默认文字且保留状态色。 */
  it('覆盖文案固定显示，圆点仍随状态变色', async () => {
    const wrapper = await card(
      [{ kind: 'badge', 'badge-text': '运行中' }],
      [{ state: 3 }],
    )

    expect(wrapper.text()).toContain('运行中')
    expect(wrapper.find('.dt-status-badge--alarm').exists()).toBe(true)
  })

  /** 验证纯圆点模式不渲染文本内容。 */
  it('只留圆点那一档不画文案', async () => {
    const wrapper = await card(
      [{ kind: 'badge', 'badge-style': 'dot' }],
      [{ state: 1 }],
    )

    expect(wrapper.find('.dc-badge--dot').exists()).toBe(true)
    expect(wrapper.text()).toBe('')
  })
})

/** 短标签部件渲染测试。 */
describe('短标签', () => {
  /** 验证渲染配置的短标签文本。 */
  it('画配的那段字', async () => {
    const wrapper = await card([{ kind: 'tag', 'tag-text': '1#' }])

    expect(wrapper.find('.dc-tag').text()).toBe('1#')
  })

  /** 验证文本为空时不渲染短标签元素。 */
  it('文字留空时整件不画', async () => {
    const wrapper = await card([{ kind: 'tag' }])

    expect(wrapper.find('.dc-tag').exists()).toBe(false)
  })

  /** 验证样式分档应用对应修饰类名。 */
  it('三档样式换的是类名', async () => {
    const wrapper = await card([
      { kind: 'tag', 'tag-text': 'A', 'tag-look': 'outline' },
    ])

    expect(wrapper.find('.dc-tag--outline').exists()).toBe(true)
  })
})

/** 附加字段部件渲染测试。 */
describe('附加字段', () => {
  /** 验证多个附加字段各自读取对应子槽值。 */
  it('各自选槽，摆三个就是三个字段', async () => {
    const wrapper = await card(
      [
        { kind: 'extra', 'extra-slot': 'extra1', 'extra-label': '功率' },
        { kind: 'extra', 'extra-slot': 'extra2', 'extra-label': '温度' },
        { kind: 'extra', 'extra-slot': 'extra3', 'extra-label': '流量' },
      ],
      [{ extra1: 12, extra2: 34, extra3: 56 }],
    )
    const nums = wrapper.findAll('.dc-extra__num').map((one) => one.text())

    expect(nums).toEqual(['12', '34', '56'])
  })

  /** 验证附加字段使用自身单位而非格级单位。 */
  it('单位逐件配，不吃格级单位', async () => {
    const wrapper = await card(
      [{ kind: 'extra', 'extra-slot': 'extra1', 'extra-unit': 'kW' }],
      [{ extra1: 12 }],
    )

    expect(wrapper.find('.dc-extra__unit').text()).toBe('kW')
  })

  /** 验证附加字段按自身小数位配置格式化。 */
  it('小数位逐件配', async () => {
    const wrapper = await card(
      [{ kind: 'extra', 'extra-slot': 'extra1', 'extra-precision': 3 }],
      [{ extra1: 1.23456 }],
    )

    expect(wrapper.find('.dc-extra__num').text()).toBe('1.235')
  })

  /** 验证附加字段缺值时渲染占位符并隐藏单位。 */
  it('取不到值时画占位符，整件仍在，且不画单位', async () => {
    const wrapper = await card([
      { kind: 'extra', 'extra-slot': 'extra1', 'extra-unit': 'kW' },
    ])

    expect(wrapper.find('.dc-extra__num').text()).toBe('—')
    expect(wrapper.find('.dc-extra__unit').exists()).toBe(false)
  })

  /** 验证读数颜色仅作用于有效值而不作用于占位符。 */
  it('读数色直接写在读数上，占位符不吃读数色', async () => {
    const painted = await card(
      [
        {
          kind: 'extra',
          'extra-slot': 'extra1',
          'extra-color': 'var(--state-success)',
        },
      ],
      [{ extra1: 12 }],
    )
    const empty = await card([
      {
        kind: 'extra',
        'extra-slot': 'extra1',
        'extra-color': 'var(--state-success)',
      },
    ])

    expect(painted.find('.dc-extra__num').attributes('style')).toContain(
      'var(--state-success)',
    )
    expect(
      empty.find('.dc-extra__num').attributes('style') ?? '',
    ).not.toContain('var(--state-success)')
  })

  /** 验证无标签文本时仅渲染读数。 */
  it('标签留空时只画读数', async () => {
    const wrapper = await card(
      [{ kind: 'extra', 'extra-slot': 'extra1' }],
      [{ extra1: 7 }],
    )

    expect(wrapper.find('.dc-extra__label').exists()).toBe(false)
  })
})

/** 图标部件来源优先级测试。 */
describe('图标', () => {
  /** 验证格级图标配置优先于部件级回退图标。 */
  it('格上配的优先，逐格各画各的', async () => {
    const wrapper = await card(
      [{ kind: 'icon' }],
      [{}, {}],
      [
        { label: '甲', icon: 'https://x/a.png' },
        { label: '乙', icon: 'https://x/b.png' },
      ],
    )
    const src = wrapper
      .findAll('.dc-icon__img')
      .map((one) => one.attributes('src'))

    expect(src).toEqual(['https://x/a.png', 'https://x/b.png'])
  })

  /** 验证格级未配置时使用部件级回退图标。 */
  it('格上没配时用部件上的回落——整卡同一个图标只配一处', async () => {
    const wrapper = await card([
      { kind: 'icon', 'icon-fallback': 'https://x/f.png' },
    ])

    expect(wrapper.find('.dc-icon__img').attributes('src')).toBe(
      'https://x/f.png',
    )
  })

  /** 验证格级与部件级均无图标时不渲染元素。 */
  it('两处都没有时整件不画', async () => {
    const wrapper = await card([{ kind: 'icon' }])

    expect(wrapper.find('.dc-icon').exists()).toBe(false)
  })
})

/** 进度条数据源口径测试。 */
describe('进度条的口径', () => {
  /** 验证自动模式下存在占比槽时直接采用占比值。 */
  it('自动档：接了占比槽直读它', async () => {
    const wrapper = await card([{ kind: 'meter' }], [{ value: 10, ratio: 80 }])

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('80%')
  })

  /** 验证自动模式下无占比槽时按量程折算主读数。 */
  it('自动档：没接占比槽时按量程折算主读数', async () => {
    const wrapper = await card(
      [{ kind: 'meter', 'meter-min': 0, 'meter-max': 200 }],
      [{ value: 50 }],
    )

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('25%')
  })

  /** 验证全卡占比模式按全部有效格之和计算百分比。 */
  it('占全卡之比：按全部格的合计算', async () => {
    const wrapper = await card(
      [{ kind: 'meter', 'meter-source': 'share', 'meter-slot': 'value' }],
      [{ value: 25 }, { value: 75 }],
      [{ label: '甲' }, { label: '乙' }],
    )
    const fills = wrapper
      .findAll('.dt-meter__fill')
      .map((one) => one.attributes('style'))

    expect(fills[0]).toContain('25%')
    expect(fills[1]).toContain('75%')
  })

  /** 验证全卡占比模式合计为零时不渲染进度条。 */
  it('占全卡之比：合计为 0 时整件不画', async () => {
    const wrapper = await card(
      [{ kind: 'meter', 'meter-source': 'share', 'meter-slot': 'value' }],
      [{ value: 0 }, { value: 0 }],
      [{ label: '甲' }, { label: '乙' }],
    )

    expect(wrapper.find('.dt-meter__fill').exists()).toBe(false)
  })

  /** 验证全卡占比模式无有效数值时不渲染进度条。 */
  it('占全卡之比：一个数都取不到的槽算不出来，不画', async () => {
    const wrapper = await card([
      { kind: 'meter', 'meter-source': 'share', 'meter-slot': 'extra1' },
    ])

    expect(wrapper.find('.dt-meter__fill').exists()).toBe(false)
  })

  /** 验证同格多条进度条可分别绑定不同子槽。 */
  it('一格摆两条，各读各的槽', async () => {
    const wrapper = await card(
      [
        { kind: 'meter', 'meter-source': 'ratio', 'meter-slot': 'ratio' },
        { kind: 'meter', 'meter-source': 'ratio', 'meter-slot': 'aux2' },
      ],
      [{ ratio: 30, aux2: 70 }],
    )
    const fills = wrapper
      .findAll('.dt-meter__fill')
      .map((one) => one.attributes('style'))

    expect(fills[0]).toContain('30%')
    expect(fills[1]).toContain('70%')
  })

  /** 验证量程模式读取显式指定的子槽值。 */
  it('显式量程档读指定的槽', async () => {
    const wrapper = await card(
      [
        {
          kind: 'meter',
          'meter-source': 'range',
          'meter-slot': 'aux',
          'meter-min': 0,
          'meter-max': 50,
        },
      ],
      [{ value: 999, aux: 10 }],
    )

    expect(wrapper.find('.dt-meter__fill').attributes('style')).toContain('20%')
  })
})

/** 分组展示模式与页签切换测试。 */
describe('分组', () => {
  const CELLS = [
    { label: '甲', group: '洗浴' },
    { label: '乙', group: '空调' },
    { label: '丙', group: '洗浴' },
  ]

  /** 验证未启用分组时展示全部数据格且无分组头。 */
  it('不分组时所有格摆在一起，没有页签也没有段头', async () => {
    const wrapper = await card([{ kind: 'label' }], [{}, {}, {}], CELLS)

    expect(wrapper.find('.dc-tabs').exists()).toBe(false)
    expect(wrapper.find('.dc-sec__head').exists()).toBe(false)
    expect(wrapper.findAll('.dc-cell')).toHaveLength(3)
  })

  /** 验证分段模式按出现顺序渲染各组段头。 */
  it('分段档每组一个段头，组序是摆出来的顺序', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: CELLS,
          parts: [{ kind: 'label' }],
          grouping: 'section',
        },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.dc-sec__head').map((one) => one.text())).toEqual([
      '洗浴',
      '空调',
    ])
  })

  /** 验证页签模式仅渲染当前选中分组的数据格。 */
  it('页签档只摆选中那一组', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { cells: CELLS, parts: [{ kind: 'label' }], grouping: 'tabs' },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.dc-tabs__one')).toHaveLength(2)
    expect(wrapper.findAll('.dc-cell')).toHaveLength(2)
  })

  /** 验证页签模式下滚动项数随当前选中组格数变化。 */
  it('页签档滚动按选中那一组的格数计时', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { cells: CELLS, parts: [{ kind: 'label' }], grouping: 'tabs' },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    const list = wrapper.findComponent(ScrollList)

    expect(list.props('itemCount')).toBe(2)
    await wrapper.findAll('.dc-tabs__one')[1]?.trigger('click')
    expect(list.props('itemCount')).toBe(1)
  })

  /** 验证点击页签后切换显示目标分组数据格。 */
  it('点页签换组', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { cells: CELLS, parts: [{ kind: 'label' }], grouping: 'tabs' },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    await wrapper.findAll('.dc-tabs__one')[1]?.trigger('click')

    expect(wrapper.findAll('.dc-cell')).toHaveLength(1)
  })

  /** 验证各页签数量徽标保持全量格数不变。 */
  it('页签计数用全量格数，不随选中的页签变', async () => {
    const wrapper = mount(Component, {
      props: {
        config: { cells: CELLS, parts: [{ kind: 'label' }], grouping: 'tabs' },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    const before = wrapper.findAll('.dc-tabs__n').map((one) => one.text())
    await wrapper.findAll('.dc-tabs__one')[1]?.trigger('click')

    expect(before).toEqual(['2', '1'])
    expect(wrapper.findAll('.dc-tabs__n').map((one) => one.text())).toEqual(
      before,
    )
  })

  /** 验证默认选中页签配置生效。 */
  it('初始页签认得出来', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: CELLS,
          parts: [{ kind: 'label' }],
          grouping: 'tabs',
          defaultGroup: '空调',
        },
        values: { cellValues: [{}, {}, {}] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.find('.dc-tabs__one--on').text()).toContain('空调')
  })
})

/** 告警规则样式与槽位选择测试。 */
describe('告警规则', () => {
  const RULES = [
    { op: 'gt', value: 55, level: 'danger', label: '高温', blink: true },
    { op: 'gt', value: 40, level: 'warning', color: 'var(--state-warning)' },
  ]

  /**
   * 挂载带告警规则的数据卡并等待部件加载完成。
   * @param rows 逐格数据行
   * @param over 额外覆盖的卡片配置
   */
  async function withRules(
    rows: readonly Record<string, unknown>[],
    over = {},
  ) {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: rows.map((_row, at) => ({ label: `第${String(at)}` })),
          parts: [{ kind: 'value' }],
          rules: RULES,
          ...over,
        },
        values: { cellValues: [...rows] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    return wrapper
  }

  /** 验证仅命中规则的数据格应用告警状态类。 */
  it('命中的格描边并呼吸，没命中的不动', async () => {
    const wrapper = await withRules([{ value: 60 }, { value: 10 }])
    const cells = wrapper.findAll('.dc-cell')

    expect(cells[0]?.classes()).toContain('dc-cell--alarm')
    expect(cells[1]?.classes()).not.toContain('dc-cell--alarm')
  })

  /** 验证闪烁状态类跟随命中的规则配置。 */
  it('闪烁跟着命中的那条规则走', async () => {
    const wrapper = await withRules([{ value: 60 }, { value: 45 }])
    const cells = wrapper.findAll('.dc-cell')

    expect(cells[0]?.classes()).toContain('dc-cell--blink')
    expect(cells[1]?.classes()).not.toContain('dc-cell--blink')
  })

  /** 验证规则颜色通过样式变量传递给外壳。 */
  it('规则的颜色走变量，不直接写描边色', async () => {
    const wrapper = await withRules([{ value: 45 }])

    expect(wrapper.find('.dc-cell').attributes('style')).toContain('--dc-alarm')
  })

  /** 验证告警规则可指定非主读数判定槽位。 */
  it('规则判哪个槽可以改', async () => {
    const wrapper = await withRules([{ value: 10, aux: 60 }], {
      alarmOn: 'aux',
    })

    expect(wrapper.find('.dc-cell').classes()).toContain('dc-cell--alarm')
  })

  /** 验证空规则列表不触发任何告警状态。 */
  it('没有规则时一格都不告警', async () => {
    const wrapper = await withRules([{ value: 999 }], { rules: [] })

    expect(wrapper.find('.dc-cell').classes()).not.toContain('dc-cell--alarm')
  })
})

/** 格级基色变量传递与样式回退测试。 */
describe('格基色', () => {
  const PAINTED = { label: '甲', color: 'var(--state-info)' }
  const BARE = { label: '乙' }
  const CELLS = [PAINTED, BARE]

  /** 验证仅配置基色的数据格输出格级颜色变量。 */
  it('配了的格写下变量，没配的不写——不写才回落得到卡片配色', async () => {
    const wrapper = await card([{ kind: 'label' }], [{}, {}], CELLS)
    const styles = wrapper
      .findAll('.dc-cell')
      .map((one) => one.attributes('style') ?? '')

    expect(styles[0]).toContain('--dc-cell-color: var(--state-info)')
    expect(styles[1]).not.toContain('--dc-cell-color')
  })

  /** 验证左色条样式引用格基色并提供主题回落。 */
  it('左色条那一档的边跟着格基色走，且带回落', () => {
    const sheet = readFileSync(
      join(process.cwd(), 'packages/modules/src/modules/data-card/Cell.vue'),
      'utf8',
    )

    expect(sheet).toContain(
      'border-left: 3px solid var(--dc-cell-color, var(--accent-primary))',
    )
  })

  /** 验证格基色同步写入进度条基色变量。 */
  it('顺带把共用进度条的底色钉在同一个值上', async () => {
    const wrapper = await card([{ kind: 'meter' }], [{ ratio: 50 }], [PAINTED])

    expect(wrapper.find('.dc-cell').attributes('style')).toContain(
      '--dt-meter-base: var(--state-info)',
    )
  })

  /** 验证名称配色通过档位类切换并支持跟随格基色。 */
  it('名称的配色是档位类，跟随格基色也是一档', async () => {
    const follow = await card(
      [{ kind: 'label', 'label-tone': 'cell' }],
      [{}],
      [BARE],
    )
    const plain = await card([{ kind: 'label' }], [{}], [BARE])

    expect(follow.find('.dc-label').classes()).toContain('dc-label--cell')
    expect(plain.find('.dc-label').classes()).toContain('dc-label--secondary')
  })
})

/** 分段格子进度条渲染测试。 */
describe('分段格子条', () => {
  /** 验证渲染指定格数并按占比点亮对应格数。 */
  it('摆出配的那么多格，按占比点亮前几格', async () => {
    const wrapper = await card(
      [{ kind: 'meter', 'meter-look': 'segments', 'meter-segments': 16 }],
      [{ ratio: 37.5 }],
    )

    expect(wrapper.findAll('.dt-meter__block')).toHaveLength(16)
    expect(wrapper.findAll('.dt-meter__block--on')).toHaveLength(6)
  })

  /** 验证分段模式与细条模式互斥渲染。 */
  it('分段档不画连续轨道，细条档不画格子', async () => {
    const seg = await card(
      [{ kind: 'meter', 'meter-look': 'segments' }],
      [{ ratio: 50 }],
    )
    const bar = await card([{ kind: 'meter' }], [{ ratio: 50 }])

    expect(seg.find('.dt-meter__track').exists()).toBe(false)
    expect(bar.find('.dt-meter__block').exists()).toBe(false)
  })

  /** 验证配置格子间距时输出对应样式变量。 */
  it('格间隙走变量，配了才写', async () => {
    const wrapper = await card(
      [{ kind: 'meter', 'meter-look': 'segments', 'meter-gap': 5 }],
      [{ ratio: 50 }],
    )

    expect(wrapper.find('.dc-meter').attributes('style')).toContain(
      '--dt-meter-gap: 5px',
    )
  })

  /** 验证无法算出占比时不渲染分段格子条。 */
  it('算不出占比时整件不画', async () => {
    const wrapper = await card([
      {
        kind: 'meter',
        'meter-look': 'segments',
        'meter-source': 'ratio',
        'meter-slot': 'ratio',
      },
    ])

    expect(wrapper.find('.dc-meter').exists()).toBe(false)
  })
})

/** 名称前导圆点渲染测试。 */
describe('名称的前导圆点', () => {
  /** 验证带圆点时名称文本独立成元素以支持截断。 */
  it('带圆点时名称包成独立的一段，长名才有省略号', async () => {
    const on = await card(
      [{ kind: 'label', 'label-dot': true }],
      [{}],
      [{ label: '1#机组冷却水回水温度' }],
    )

    expect(on.find('.dc-label__text').text()).toBe('1#机组冷却水回水温度')
  })

  /** 验证圆点按开关渲染并继承格级基色。 */
  it('开了才画，圆点跟格基色', async () => {
    const on = await card(
      [{ kind: 'label', 'label-dot': true }],
      [{}],
      [{ label: '甲', color: 'var(--state-info)' }],
    )
    const off = await card([{ kind: 'label' }], [{}], [{ label: '甲' }])

    expect(on.find('.dc-label__dot').exists()).toBe(true)
    expect(off.find('.dc-label__dot').exists()).toBe(false)
    expect(on.find('.dc-cell').attributes('style')).toContain(
      '--dc-cell-color: var(--state-info)',
    )
  })

  /** 验证空名称不渲染名称及圆点。 */
  it('没起名字的格连圆点也不画——整件本就不渲染', async () => {
    const wrapper = await card(
      [{ kind: 'label', 'label-dot': true }],
      [{}],
      [{ label: '' }],
    )

    expect(wrapper.find('.dc-label').exists()).toBe(false)
  })
})

/** 数值千分位格式化测试。 */
describe('千分位', () => {
  /**
   * 摆一格，格级口径由调用方给。
   * @param format 格级的两个格式开关
   */
  async function withFormat(format: Record<string, unknown>) {
    const wrapper = mount(Component, {
      props: {
        config: {
          cells: [{ label: '甲' }],
          parts: [
            { kind: 'value' },
            { kind: 'extra', 'extra-slot': 'extra1', 'extra-precision': 0 },
          ],
          ...format,
        },
        values: { cellValues: [{ value: 2578, extra1: 1273 }] },
      },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    return wrapper
  }

  /** 验证仅开启千分位开关即可生效。 */
  it('单开千分位就生效，不必同时开补零对齐', async () => {
    const wrapper = await withFormat({ thousands: true })

    expect(wrapper.find('.dc-value__num').text()).toBe('2,578')
    expect(wrapper.find('.dc-extra__num').text()).toBe('1,273')
  })

  /** 验证关闭千分位时不插入分隔符。 */
  it('关着时不分组', async () => {
    const wrapper = await withFormat({ thousands: false })

    expect(wrapper.find('.dc-value__num').text()).toBe('2578')
    expect(wrapper.find('.dc-extra__num').text()).toBe('1273')
  })

  /** 验证补零对齐模式下千分位分组同样生效。 */
  it('补零档也照样分组', async () => {
    const wrapper = await withFormat({ thousands: true, fixedDecimals: true })

    expect(wrapper.find('.dc-value__num').text()).toContain('2,578')
  })
})
