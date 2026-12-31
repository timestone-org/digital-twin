/**
 * @fileoverview 验证数据表格组件的渲染结构、四档状态、值规则、空态提示与行交互契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/data-table/Component.vue'
import {
  CELL_MARKS,
  CELL_SLOT_KEY,
  cellFieldKey,
  TABLE_COLUMNS_KEY,
  TABLE_NO_COLUMN_TEXT,
  TABLE_ROWS_KEY,
  TABLE_RULES_KEY,
} from '../../../src/modules/data-table/cells'
import manifest from '../../../src/modules/data-table/manifest'
import { configDefaults } from '../../../src/shared/config'

const DEFAULTS = configDefaults(manifest.configSchema) // 表格默认配置

/** 槽位元信息映射表。 */
type Slots = Record<string, ModuleSlotMeta>

// 示例列配置
const TWO_COLUMNS = [
  { key: 'c1', name: '功率', unit: 'kW', precision: 1 },
  { key: 'c3', name: '效率', unit: '%', precision: 0 },
]

const TWO_ROWS = [{ name: '1# 机' }, { name: '2# 机' }] // 示例行配置

/**
 * 挂载数据表格组件。
 * @param config 覆盖的模块配置
 * @param values 注入的读数袋
 * @param slots 槽位状态元信息
 */
function render(
  config: Record<string, unknown> = {},
  values: Record<string, unknown> = {},
  slots?: Slots,
) {
  return mount(Component, {
    props: {
      config: {
        ...DEFAULTS,
        [TABLE_COLUMNS_KEY]: TWO_COLUMNS,
        [TABLE_ROWS_KEY]: TWO_ROWS,
        ...config,
      },
      values,
      ...(slots === undefined ? {} : { meta: { slots } }),
    },
  })
}

/**
 * 构造按行排列的读数注入对象。
 * @param rows 逐行读数记录
 */
function readings(...rows: Record<string, unknown>[]): Record<string, unknown> {
  return { [CELL_SLOT_KEY]: rows }
}

/** 校验表格标题栏、表头、行名列与列宽模板骨架。 */
describe('骨架', () => {
  /** 校验标题留空时不渲染标题栏。 */
  it('标题交给共用面板，留空则整条标题栏不出', () => {
    const titled = render({ title: '逆变器矩阵' })
    const bare = render()

    expect(titled.text()).toContain('逆变器矩阵')
    expect(bare.find('.module-title-bar').exists()).toBe(false)
  })

  /** 校验表头渲染行名列及各列列名。 */
  it('表头摆出行名列与逐列的列名', () => {
    const heads = render()
      .findAll('.dtb-headcell')
      .map((cell) => cell.text())

    expect(heads).toEqual(['名称', '功率', '效率'])
  })

  /** 校验列名留空时表头回退显示列键。 */
  it('列名留空时表头显示列键，好让人对得上绑点面板', () => {
    const heads = render({ [TABLE_COLUMNS_KEY]: [{ key: 'c4' }] })
      .findAll('.dtb-headcell')
      .map((cell) => cell.text())

    expect(heads).toEqual(['名称', 'c4'])
  })

  /** 校验关闭表头开关后不渲染表头行。 */
  it('关掉表头之后整行不出', () => {
    expect(render({ showHeader: false }).find('.dtb-head').exists()).toBe(false)
  })

  /** 校验斑马纹样式按数据行自身序号分配。 */
  it('斑马纹按数据行自己的序号排，开关表头不错位', () => {
    const three = { [TABLE_ROWS_KEY]: [{}, {}, {}] }
    /**
     * 获取指定表头开关下各数据行的斑马纹标记。
     * @param header 是否显示表头
     */
    const alt = (header: boolean) =>
      render({ ...three, showHeader: header })
        .findAll('.dtb-row')
        .map((row) => row.classes().includes('dtb-row--alt'))

    expect(alt(true)).toEqual([false, true, false])
    expect(alt(false)).toEqual([false, true, false])
  })

  /** 校验未命名行按默认序号显示。 */
  it('行名列画的是配置里的行名，没起名的按「第 N 行」', () => {
    const names = render({ [TABLE_ROWS_KEY]: [{ name: '甲' }, {}] })
      .findAll('.dtb-name')
      .map((cell) => cell.text())

    expect(names).toEqual(['甲', '第 2 行'])
  })

  /** 校验根节点统一下发共享列宽模板变量。 */
  it('列宽模板只在根节点上落一次，表头与数据行都读它', () => {
    const wrapper = render()

    expect(wrapper.find('.dtb').attributes('style')).toContain('--dtb-cols-tpl')
    expect(wrapper.find('.dtb-head').exists()).toBe(true)
    expect(wrapper.findAll('.dtb-row')).toHaveLength(2)
  })
})

/** 校验列内百分比细轨的显隐与边界行为。 */
describe('列内百分比细轨', () => {
  const selector = '.dtb-percent-rail'

  /** 校验仅显式开启的百分比列绘制截断后的细轨。 */
  it('仅显式开启的百分比列出现，轨长截断而读数保留原值', () => {
    const wrapper = render(
      {
        columns: [
          { key: 'c1', unit: '%', precision: 1, showPercentRail: true },
          { key: 'c2', unit: '％', precision: 0, showPercentRail: true },
          { key: 'c3', unit: '%', showPercentRail: false },
          { key: 'c4', unit: '%' },
          { key: 'c5', unit: '°C', showPercentRail: true },
        ],
      },
      readings(
        { c1: 64.2, c2: 125, c3: 50, c4: 13, c5: 37 },
        { c1: -1, c2: 0 },
      ),
    )
    const rails = wrapper.findAll(selector)
    expect(
      rails.map((rail) => rail.element.parentElement?.textContent?.trim()),
    ).toEqual(['64.2 %', '125 ％', '-1.0 %', '0 ％'])
    expect(rails.map((rail) => rail.attributes('style'))).toEqual([
      'background-size: 64.2% 100%;',
      'background-size: 100% 100%;',
      'background-size: 0% 100%;',
      'background-size: 0% 100%;',
    ])
    expect(
      rails.every((rail) => rail.attributes('aria-hidden') === 'true'),
    ).toBe(true)
  })

  /** 校验非有限数值与非数值状态下不渲染细轨。 */
  it('四档中仅有效的有限数值出现，字符串、布尔与非有限值仍按原规则显示', () => {
    const samples = ['72', true, Infinity, 92, 70, 40]
    const slots: Slots = {
      [cellFieldKey(0, 'c1')]: { state: 'ok' },
      [cellFieldKey(1, 'c1')]: { state: 'ok' },
      [cellFieldKey(2, 'c1')]: { state: 'ok' },
      [cellFieldKey(3, 'c1')]: { state: 'pending' },
      [cellFieldKey(4, 'c1')]: { state: 'error' },
    }
    const wrapper = render(
      {
        rows: samples.map(() => ({})),
        columns: [{ key: 'c1', unit: '%', showPercentRail: true }],
      },
      readings(...samples.map((c1) => ({ c1 }))),
      slots,
    )
    expect(wrapper.find(selector).exists()).toBe(false)
    expect(wrapper.findAll('.dtb-cell').map((cell) => cell.text())).toEqual([
      '72 %',
      'true %',
      '—',
      CELL_MARKS.pending,
      CELL_MARKS.error,
      CELL_MARKS.unbound,
    ])
  })
})

/** 校验单元格四档状态显示与对齐样式。 */
describe('逐格四档', () => {
  const SLOTS: Slots = {
    [cellFieldKey(0, 'c1')]: { state: 'ok' },
    [cellFieldKey(0, 'c3')]: { state: 'pending' },
    [cellFieldKey(1, 'c1')]: { state: 'error', message: '表被删了' },
  }

  /** 校验四档状态各自渲染对应占位或读数文本。 */
  it('四档各画各的记号，一档都不留白', () => {
    const cells = render({}, readings({ c1: 12.34 }, {}), SLOTS)
      .findAll('.dtb-cell')
      .map((cell) => cell.text())

    expect(cells).toEqual([
      '12.3 kW',
      CELL_MARKS.pending,
      CELL_MARKS.error,
      CELL_MARKS.unbound,
    ])
  })

  /** 校验四档状态分别应用对应修饰类。 */
  it('四档各挂各的修饰类，颜色因此分得开', () => {
    const classes = render({}, readings({ c1: 12.34 }, {}), SLOTS).findAll(
      '.dtb-cell',
    )

    expect(classes[0]?.classes()).toContain('dtb-cell--ok')
    expect(classes[1]?.classes()).toContain('dtb-cell--pending')
    expect(classes[2]?.classes()).toContain('dtb-cell--error')
    expect(classes[3]?.classes()).toContain('dtb-cell--unbound')
  })

  /** 校验错误单元格在提示文本中包含失败原因。 */
  it('取不到那一格把原因挂进悬停提示，正常的那一格没有提示', () => {
    const cells = render({}, readings({ c1: 12.34 }, {}), SLOTS).findAll(
      '.dtb-cell',
    )

    expect(cells[2]?.attributes('title')).toContain('表被删了')
    expect(cells[0]?.attributes('title')).toBeUndefined()
  })

  /** 校验单元格按列配置挂载对齐样式类。 */
  it('对齐逐列挂类，数值列右对齐才逐行对得齐', () => {
    const cells = render({
      [TABLE_COLUMNS_KEY]: [
        { key: 'c1', align: 'left' },
        { key: 'c2', align: 'right' },
      ],
    }).findAll('.dtb-cell')

    expect(cells[0]?.classes()).toContain('dtb--align-left')
    expect(cells[1]?.classes()).toContain('dtb--align-right')
  })
})

/** 校验值规则命中时的着色与闪烁行为。 */
describe('值规则', () => {
  const RULES = [
    { column: 'c3', op: 'lt', value: 90, level: 'danger', label: '效率偏低' },
  ]

  /** 校验仅命中规则的单元格应用颜色和提示。 */
  it('命中的那一格拿规则的颜色，没命中的不写行内色', () => {
    const cells = render(
      { [TABLE_RULES_KEY]: RULES },
      readings({ c1: 80, c3: 80 }),
      {
        [cellFieldKey(0, 'c1')]: { state: 'ok' },
        [cellFieldKey(0, 'c3')]: { state: 'ok' },
      },
    ).findAll('.dtb-cell')

    expect(cells[0]?.attributes('style')).toBeUndefined()
    expect(cells[1]?.attributes('style')).toContain('color')
    expect(cells[1]?.attributes('title')).toBe('效率偏低')
  })

  /** 校验开启闪烁的命中规则挂载闪烁样式类。 */
  it('规则要闪的那一格挂闪烁类', () => {
    const cells = render(
      { [TABLE_RULES_KEY]: [{ ...RULES[0], blink: true }] },
      readings({ c3: 80 }),
      { [cellFieldKey(0, 'c3')]: { state: 'ok' } },
    ).findAll('.dtb-cell')

    expect(cells[1]?.classes()).toContain('dtb-cell--blink')
  })
})

/** 校验空态文案及截断、重复列提示。 */
describe('空态与说明', () => {
  /** 校验无列与无行分别显示对应空态文案。 */
  it('一列都没启用与一行都没配各出各的一句', () => {
    const noColumn = render({ [TABLE_COLUMNS_KEY]: [] })
    const noRow = render({ [TABLE_ROWS_KEY]: [], emptyText: '未接设备' })

    expect(noColumn.find('.dtb-empty').text()).toBe(TABLE_NO_COLUMN_TEXT)
    expect(noRow.find('.dtb-empty').text()).toBe('未接设备')
    expect(noRow.find('.dtb-scroll').exists()).toBe(false)
  })

  /** 校验单元格未绑定时仍渲染完整表格。 */
  it('格子都还没绑不算空：整张表照画', () => {
    const wrapper = render()

    expect(wrapper.find('.dtb-empty').exists()).toBe(false)
    expect(wrapper.findAll('.dtb-row')).toHaveLength(2)
  })

  /** 校验行数截断时显示总数提示。 */
  it('截断时表下面写明一共几行，不静默少画', () => {
    const wrapper = render({
      maxRows: 1,
      [TABLE_ROWS_KEY]: [{ name: '甲' }, { name: '乙' }, { name: '丙' }],
    })

    expect(wrapper.findAll('.dtb-row')).toHaveLength(1)
    expect(wrapper.find('.dtb-note').text()).toContain('共 3 行')
  })

  /** 校验列键重复时显示说明信息。 */
  it('列键重复也写一句说明', () => {
    const wrapper = render({
      [TABLE_COLUMNS_KEY]: [{ key: 'c1' }, { key: 'c1' }],
    })

    expect(wrapper.find('.dtb-note').text()).toContain('列键重复')
  })

  /** 校验正常情况下不显示说明栏。 */
  it('没截断也没重列时一句说明都不出', () => {
    expect(render().find('.dtb-note').exists()).toBe(false)
  })
})

/** 校验点击数据行时的联动事件契约。 */
describe('联动', () => {
  /** 校验点击已命名行会派发行名称联动事件。 */
  it('点一行上抛它配置里的名称', async () => {
    const wrapper = render()

    await wrapper.findAll('.dtb-row')[1]?.trigger('click')

    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'click', value: '2# 机' }],
    ])
  })

  /** 校验未命名行不可点击且不派发联动事件。 */
  it('没起名的行点了不上抛，也不挂可点的样子', async () => {
    const wrapper = render({ [TABLE_ROWS_KEY]: [{}] })
    const row = wrapper.findAll('.dtb-row')[0]

    await row?.trigger('click')

    expect(wrapper.emitted('interaction')).toBeUndefined()
    expect(row?.classes()).not.toContain('dtb-row--pick')
  })
})

/** 校验数据行身份稳定性。 */
describe('行的 key', () => {
  /** 校验删除中间行后剩余行内容正确保留。 */
  it('删掉中间一行之后，留下的两行还是原来那两行', async () => {
    const wrapper = render({
      [TABLE_ROWS_KEY]: [{ name: '甲' }, { name: '乙' }, { name: '丙' }],
    })

    await wrapper.setProps({
      config: {
        ...DEFAULTS,
        [TABLE_COLUMNS_KEY]: TWO_COLUMNS,
        [TABLE_ROWS_KEY]: [{ name: '甲' }, { name: '丙' }],
      },
    })

    expect(wrapper.findAll('.dtb-name').map((cell) => cell.text())).toEqual([
      '甲',
      '丙',
    ])
  })
})

/** 校验查看依据操作按原始行列定位且不触发行联动。 */
it('运行页提供查看依据时按原始行和列键定位，不触发行联动', async () => {
  const calls: Array<{
    nodeId: string
    name: string
    clear: () => void
    cells: Array<{ fieldKey: string }>
  }> = []
  const wrapper = mount(Component, {
    props: {
      config: { ...DEFAULTS, columns: TWO_COLUMNS, rows: TWO_ROWS },
      values: {},
      meta: { nodeId: 'node-1' },
    },
    global: {
      provide: {
        'dt.tableEvidence': (payload: {
          nodeId: string
          name: string
          clear: () => void
          cells: Array<{ fieldKey: string }>
        }) => calls.push(payload),
      },
    },
  })
  const buttons = wrapper.findAll('[data-test="table-evidence"]')
  expect(buttons).toHaveLength(2)
  expect(buttons[0]?.text()).toBe('')
  expect(buttons[0]?.attributes('title')).toBe('查看依据')
  expect(buttons[0]?.attributes('aria-label')).toBe('1# 机 查看依据')
  expect(buttons[0]?.find('svg').exists()).toBe(true)
  expect(wrapper.findAll('.dtb-name-text').map((el) => el.text())).toEqual([
    '1# 机',
    '2# 机',
  ])
  expect(wrapper.findAll('.dtb-name').map((el) => el.text())).toEqual([
    '1# 机',
    '2# 机',
  ])

  await buttons[1]?.trigger('click')
  expect(calls[0]).toMatchObject({
    nodeId: 'node-1',
    name: '2# 机',
    cells: [{ fieldKey: 'cellValues[1].c1' }, { fieldKey: 'cellValues[1].c3' }],
  })
  expect(wrapper.findAll('.dtb-row')[1]?.classes()).toContain('dtb-row--active')
  calls[0]?.clear()
  await wrapper.vm.$nextTick()
  expect(wrapper.findAll('.dtb-row')[1]?.classes()).not.toContain(
    'dtb-row--active',
  )
  expect(wrapper.emitted('interaction')).toBeUndefined()
  wrapper.unmount()
})
