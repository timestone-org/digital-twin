/**
 * @fileoverview 验证 info-list 各配置预设的渲染结果及全部枚举档位的可挂载性。
 */
import type { ConfigField } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/info-list/Component.vue'
import manifest from '../../../src/modules/info-list/manifest'
import { INFO_LIST_PRESETS } from '../../../src/modules/info-list/presets'
import { LIST_SLOT_KEY } from '../../../src/modules/info-list/rows'
import { configDefaults } from '../../../src/shared/config'
import ScrollList from '../../../src/shared/ScrollList.vue'

const DEFAULTS = configDefaults(manifest.configSchema) // 清单缺省配置

// 预设渲染测试用列表项
const ITEMS = [
  {
    label: '一号机',
    unit: 'kWh',
    precision: 1,
    tag: '电制冷',
    group: '蓄热',
    range: { min: 0, max: 200, target: 150 },
    desc: '季度巡检',
    emitValue: 'u1',
  },
  {
    label: '二号机',
    unit: 'kWh',
    precision: 1,
    tag: '燃气',
    group: '蓄冷',
    range: { min: 0, max: 200, target: 120 },
    desc: '待复检',
    emitValue: 'u2',
  },
]

// 预设渲染测试用槽位数据
const VALUES = {
  [LIST_SLOT_KEY]: [
    {
      value: 120,
      aux: 2,
      aux2: 64,
      status: 1,
      text: '季度巡检',
      time: '08:30',
      extra1: 12,
      extra2: 55,
      extra3: 8,
    },
    {
      value: 60,
      aux: 1,
      aux2: 30,
      status: 3,
      text: '待复检',
      time: '09:10',
      extra1: 6,
      extra2: 41,
      extra3: 3,
    },
  ],
}

// 告警类预设测试用超限规则
const OVER_RULE = [
  {
    op: 'gt',
    value: 100,
    level: 'danger',
    color: '',
    label: '超上限',
    blink: false,
  },
]

/** 单套预设渲染期望定义。 */
interface Expected {
  classes: string[]
  vars: string[]
  present: string[]
  absent: string[]
  speed: number
  extra: Record<string, unknown>
}

// 各预设的渲染断言期望映射
const EXPECTED: Record<string, Expected> = {
  'reading-rank': {
    classes: ['il--layout-stack', 'il--divider-none', 'il--hover-tint'],
    vars: ['--il-value-color: var(--text-primary)'],
    present: ['.il-text--rank', '.dt-meter', '.dt-meter__fill'],
    absent: ['.il-head', '.il-badge'],
    speed: 3,
    extra: {},
  },
  'row-list': {
    classes: ['il--layout-stack', 'il--shell-divider', 'il--divider-dotted'],
    vars: [
      '--il-value-size: 16px',
      '--il-value-color: var(--accent-secondary)',
    ],
    present: ['.il-group--lead', '.il-icon-dot', '.il-text--label'],
    absent: ['.il-head', '.dt-meter', '.il-badge', '.il-tabs'],
    speed: 3,
    extra: {},
  },
  'three-col': {
    classes: ['il--layout-columns', 'il--unit-column', 'il--hover-tint'],
    vars: ['--il-cols-tpl: minmax(0, 1.6fr)'],
    present: [
      '.il-head',
      '.il-group--col-name',
      '.il-group--col-value',
      '.il-group--col-unit',
      '.il-text--unit',
    ],
    absent: ['.il-group--lead', '.dt-meter'],
    speed: 3,
    extra: {},
  },
  'target-badge-list': {
    classes: ['il--shell-divider', 'il--badge-outline'],
    vars: [
      '--il-value-size: 22px',
      '--il-value-glow: 10px',
      '--il-label-color: var(--text-primary)',
    ],
    present: ['.il-text--sub', '.il-text--value'],
    absent: ['.il-badge', '.dt-meter', '.il-head'],
    speed: 3,
    extra: {},
  },
  'source-card': {
    classes: ['il--shell-accent', 'il--hover-lift'],
    vars: ['--dt-meter-w: 128px', '--il-value-glow: 8px'],
    present: [
      '.il-group--lead',
      '.dt-status-badge',
      '.il-text--tag',
      '.dt-meter',
      '.il-group--extras',
      '.il-text--extra',
    ],
    absent: ['.il-head', '.il-tabs'],
    speed: 5,
    extra: {},
  },
  'terminal-card': {
    classes: ['il--shell-card', 'il--group-tabs', 'il--hover-tint'],
    vars: ['--dt-meter-w: 50px', '--dt-meter-h: 3px', '--il-value-size: 17px'],
    present: ['.il-tabs', '.il-tab', '.il-text--tag', '.dt-status-badge'],
    absent: ['.il-section', '.il-head'],
    speed: 4,
    extra: {},
  },
  'vessel-card': {
    classes: ['il--shell-card', 'il--group-section', 'il--meter-dot'],
    vars: ['--il-value-size: 17px', '--dt-meter-h: 4px'],
    present: ['.il-section', '.dt-meter__dot', '.il-text--sub', '.dt-meter'],
    absent: ['.il-tabs', '.il-badge'],
    speed: 4,
    extra: {},
  },
  'work-order': {
    classes: ['il--shell-edge', 'il--badge-solid'],
    vars: ['--il-label-color: var(--text-primary)'],
    present: ['.il-desc', '.il-text--time', '.il-badge--solid'],
    absent: ['.dt-meter', '.il-tabs'],
    speed: 3,
    extra: {},
  },
  'alarm-rows': {
    classes: ['il--shell-edge', 'il--badge-dot'],
    vars: ['--il-value-size: 15px'],
    present: [
      '.il-group--lead',
      '.il-badge--dot',
      '.il-group--tail',
      '.il-group--tail2',
      '.il-text--alarmText',
      '.il-text--time',
    ],
    absent: ['.dt-meter', '.il-head'],
    speed: 3,
    extra: { rules: OVER_RULE },
  },
}

// 未登记预设的兜底期望对象
const NOTHING_EXPECTED: Expected = {
  classes: [],
  vars: [],
  present: [],
  absent: [],
  speed: 0,
  extra: {},
}

/**
 * 获取指定预设对应的渲染期望对象。
 * @param id 预设标识
 */
function expectedOf(id: string): Expected {
  return EXPECTED[id] ?? NOTHING_EXPECTED
}

/**
 * 按合并配置挂载信息列表组件。
 * @param config 需要覆盖的配置对象
 */
function render(config: Record<string, unknown>) {
  return mount(Component, {
    props: {
      config: { ...DEFAULTS, items: ITEMS, ...config },
      values: VALUES,
    },
  })
}

/** 验证全部预设均具备期望定义并按声明渲染。 */
describe('八套预设逐个挂起来', () => {
  /** 验证期望表与预设列表标识集合完全一致。 */
  it('期望表覆盖了每一套，一套都不落下', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(
      INFO_LIST_PRESETS.map((preset) => preset.id).sort(),
    )
  })

  /** 验证指定预设渲染出期望的类名、变量、元素及滚动速度。 */
  it.each(INFO_LIST_PRESETS.map((preset) => [preset.id, preset] as const))(
    '%s 画出它声称的那几件',
    async (id, preset) => {
      const want = expectedOf(id)
      const wrapper = render({ ...preset.config, ...want.extra })
      await nextTick()
      const list = wrapper.get('.il-list')
      const style = list.attributes('style') ?? ''

      expect(list.classes()).toEqual(expect.arrayContaining(want.classes))
      for (const fragment of want.vars) expect(style).toContain(fragment)
      expect(want.present.filter((at) => !wrapper.find(at).exists())).toEqual(
        [],
      )
      expect(want.absent.filter((at) => wrapper.find(at).exists())).toEqual([])
      expect(wrapper.getComponent(ScrollList).props('secondsPerItem')).toBe(
        want.speed,
      )
    },
  )
})

/** 验证无默认阈值预设在有无规则时的展示行为。 */
describe('两套出厂不带阈值的预设', () => {
  /** 验证活动告警预设未配规则时显示无活动告警空态。 */
  it('活动告警那一套没配规则时一行都不留，写的是无告警而不是无数据', async () => {
    const preset = INFO_LIST_PRESETS.find((item) => item.id === 'alarm-rows')
    const wrapper = render({ ...preset?.config })
    await nextTick()

    expect(wrapper.findAll('.il-row')).toHaveLength(0)
    expect(wrapper.get('.il-empty').text()).toBe('无活动告警')
  })

  /** 验证指标维护表预设在配置规则后渲染徽章且副读数取目标值。 */
  it('指标维护表那一套的徽章要配了规则才出，副读数取的是行内目标值', async () => {
    const preset = INFO_LIST_PRESETS.find(
      (item) => item.id === 'target-badge-list',
    )
    const bare = render({ ...preset?.config })
    const ruled = render({ ...preset?.config, rules: OVER_RULE })
    await nextTick()

    expect(bare.find('.il-badge').exists()).toBe(false)
    expect(bare.get('.il-text--sub').text()).toContain('目标')
    expect(bare.get('.il-text--sub').text()).toContain('150')
    expect(ruled.get('.il-badge').text()).toBe('超上限')
  })
})

/** 验证容器卡双进度条与工单条目状态时刻取值。 */
describe('容器卡与工单条目的两处取值', () => {
  /** 验证容器卡两条进度条分别取占比与液位值。 */
  it('容器卡的两条进度条各自取值，占比与液位不是同一个数', async () => {
    const preset = INFO_LIST_PRESETS.find((item) => item.id === 'vessel-card')
    const wrapper = render({ ...preset?.config })
    await nextTick()
    const first = wrapper.findAll('.il-row')[0]

    expect(first?.findAll('.dt-meter')).toHaveLength(2)
    expect(first?.findAll('.dt-meter__pct').map((node) => node.text())).toEqual(
      ['60%', '64%'],
    )
  })

  /** 验证工单条目通过等值规则展示状态文案并读取绑定时刻。 */
  it('工单三档状态由三条等值规则给出文案，时刻取的是绑定文本', async () => {
    const preset = INFO_LIST_PRESETS.find((item) => item.id === 'work-order')
    const wrapper = render({ ...preset?.config })
    await nextTick()

    expect(
      wrapper.findAll('.il-badge--solid').map((node) => node.text()),
    ).toEqual(['已完成', '执行中'])
    expect(
      wrapper.findAll('.il-text--time').map((node) => node.text()),
    ).toEqual(['08:30', '09:10'])
  })
})

/** 单个枚举档位渲染用例定义。 */
interface EnumCase {
  at: string
  config: Record<string, unknown>
}

/**
 * 将未知值安全收窄为键值记录对象。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 收集一组子字段的默认值构成基础记录对象。
 * @param fields 子字段定义列表
 */
function rowDefaults(fields: readonly ConfigField[]): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.default !== undefined) row[field.key] = field.default
  }
  return row
}

/**
 * 生成父字段下单个枚举子字段的全档位用例。
 * @param parent 父配置字段定义
 * @param child 子枚举字段定义
 * @param wrap 将子记录包装为父字段值的回调
 */
function casesOfChild(
  parent: ConfigField,
  child: ConfigField,
  wrap: (row: Record<string, unknown>) => unknown,
): EnumCase[] {
  const base = rowDefaults(parent.fields ?? parent.itemSchema ?? [])
  return (child.options ?? []).map((option) => ({
    at: `${parent.key}.${child.key}=${String(option.value)}`,
    config: { [parent.key]: wrap({ ...base, [child.key]: option.value }) },
  }))
}

/**
 * 生成顶层枚举字段的全部档位测试用例。
 * @param field 顶层配置字段定义
 */
function casesOfTop(field: ConfigField): EnumCase[] {
  if (field.type !== 'enum') return []
  return (field.options ?? []).map((option) => ({
    at: `${field.key}=${String(option.value)}`,
    config: { [field.key]: option.value },
  }))
}

/**
 * 生成对象或数组字段下所有嵌套枚举字段的档位用例。
 * @param field 顶层配置字段定义
 */
function casesOfNested(field: ConfigField): EnumCase[] {
  const inCluster = (field.fields ?? [])
    .filter((child) => child.type === 'enum')
    .flatMap((child) => casesOfChild(field, child, (row) => row))
  const inRows = (field.itemSchema ?? [])
    .filter((child) => child.type === 'enum')
    .flatMap((child) => casesOfChild(field, child, (row) => [row]))
  return [...inCluster, ...inRows]
}

/** 收集清单中所有顶层与嵌套枚举字段的档位用例。 */
function enumCases(): EnumCase[] {
  return manifest.configSchema.flatMap((field) => [
    ...casesOfTop(field),
    ...casesOfNested(field),
  ])
}

/** 验证全部枚举档位配置均可正常渲染非空内容。 */
describe('枚举档位穷举', () => {
  /** 验证枚举档位扫描覆盖顶层、对象簇与数组行内枚举。 */
  it('扫出来的档位不是空的，穷举本身没有空转', () => {
    const found = enumCases()

    expect(found.length).toBeGreaterThan(60)
    expect(found.map((item) => item.at)).toContain('rowShape.lead=badge')
    expect(found.map((item) => item.at)).toContain('rowLines.left=meter2')
  })

  /** 验证每个枚举档位均可挂载且渲染非空根节点。 */
  it('每一档都挂得起来且根节点有内容——某一档模板忘了写就是一片留白', () => {
    const blank = enumCases().filter((item) => {
      const wrapper = render({
        ...asRecord(INFO_LIST_PRESETS[3]?.config),
        ...item.config,
      })
      const empty = wrapper.get('.il-list').element.children.length === 0
      wrapper.unmount()
      return empty
    })

    expect(blank.map((item) => item.at)).toEqual([])
  })
})
