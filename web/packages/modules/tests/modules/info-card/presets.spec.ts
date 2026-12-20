/**
 * @fileoverview 验证信息卡片各套预设挂载后的档位类、逐格样式变量、网格样式与关键 DOM 结构契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/info-card/Component.vue'
import { CARD_SLOT_KEY } from '../../../src/modules/info-card/cells'
import manifest from '../../../src/modules/info-card/manifest'
import { INFO_CARD_PRESETS } from '../../../src/modules/info-card/presets'
import { configDefaults } from '../../../src/shared/config'

const DEFAULTS = configDefaults(manifest.configSchema) // 清单默认配置

// 测试用两格数据项
const ITEMS = [
  {
    label: '温度',
    unit: '℃',
    precision: 1,
    emoji: '🌡️',
    icon: '/i/temp.png',
    emitValue: 't1',
  },
  {
    label: '湿度',
    unit: '%',
    precision: 0,
    emoji: '💧',
    icon: '/i/hum.png',
    emitValue: 'h1',
  },
]

// 测试用槽位读数与对比值
const VALUES = {
  [CARD_SLOT_KEY]: [
    { value: 23.4, aux: 20 },
    { value: 61, aux: 65 },
  ],
}

/** 一套预设该看到什么。 */
interface Expected {
  /** 必须挂在卡片根上的档位类。 */
  classes: string[]
  /** 必须出现在格的内联样式里的片段。 */
  vars: string[]
  /** 必须出现在卡片根内联样式里的片段（网格只由 gridStyle 一处下发）。 */
  grid: string[]
  /** 必须画出来的件。 */
  present: string[]
  /** 必须没有的件。 */
  absent: string[]
}

// 各预设对应的渲染期望映射
const EXPECTED: Record<string, Expected> = {
  'kpi-single': {
    classes: [
      'ic--layout-single',
      'ic--shell-plain',
      'ic--hover-none',
      'ic--align-center',
      'ic--icon-corner',
      'ic--font-digit',
    ],
    vars: [
      '--ic-cell-px: 0px',
      '--ic-cell-py: 0px',
      '--ic-value-glow: 12px',
      '--ic-unit-size: 13px',
      '--ic-icon-size: 20px',
      '--ic-icon-opacity: 0.85',
    ],
    grid: ['grid-template-columns: minmax(0, 1fr)', 'padding: 4px 12px'],
    present: ['.ic-corner', '.ic-compare', '.ic-cell--label-below'],
    absent: ['.ic-badge'],
  },
  'kpi-grid': {
    classes: [
      'ic--layout-grid',
      'ic--shell-accent',
      'ic--hover-lift',
      'ic--align-left',
      'ic--icon-none',
    ],
    vars: [
      '--ic-cell-px: 12px',
      '--ic-cell-py: 8px',
      '--ic-value-glow: 10px',
      '--ic-unit-size: 12px',
    ],
    grid: [
      'grid-template-columns: repeat(auto-fit, minmax(120px, 1fr))',
      'gap: 10px 10px',
      'padding: 6px 10px',
    ],
    present: ['.ic-cell--label-above', '.ic-value'],
    absent: ['.ic-corner', '.ic-badge', '.ic-compare'],
  },
  'icon-grid': {
    classes: [
      'ic--layout-grid',
      'ic--icon-badge',
      'ic--icon-at-left',
      'ic--align-left',
      'ic--shell-plain',
      'ic--hover-none',
    ],
    vars: [
      '--ic-icon-size: 40px',
      '--ic-icon-radius: 50%',
      '--ic-label-size: 13px',
      '--ic-label-opacity: 0.6',
      '--ic-label-color: var(--text-title)',
      '--ic-value-size: 26px',
      '--ic-unit-color: var(--text-primary)',
      '--ic-unit-opacity: 0.5',
    ],
    grid: [
      'grid-template-columns: repeat(2, minmax(0, 1fr))',
      'gap: 0px 0px',
      'padding: 0px;',
    ],
    present: ['.ic-badge', '.ic-badge__img'],
    absent: ['.ic-corner', '.ic-compare'],
  },
  'icon-column': {
    classes: ['ic--icon-badge', 'ic--icon-at-top', 'ic--align-center'],
    vars: ['--ic-icon-size: 40px', '--ic-value-size: 26px'],
    grid: ['grid-template-columns: repeat(2, minmax(0, 1fr))'],
    present: ['.ic-badge'],
    absent: ['.ic-corner', '.ic-compare'],
  },
  'plain-grid': {
    classes: [
      'ic--layout-grid',
      'ic--shell-plain',
      'ic--hover-none',
      'ic--icon-none',
      'ic--align-left',
    ],
    vars: ['--ic-cell-px: 8px', '--ic-cell-py: 6px'],
    grid: ['gap: 8px 8px', 'padding: 6px 8px'],
    present: ['.ic-label', '.ic-value'],
    absent: ['.ic-corner', '.ic-badge', '.ic-compare'],
  },
}

// 未配置期望时的空兜底对象
const NOTHING_EXPECTED: Expected = {
  classes: [],
  vars: [],
  grid: [],
  present: [],
  absent: [],
}

/**
 * 取一套预设的期望。
 * @param id 预设 id
 */
function expectedOf(id: string): Expected {
  return EXPECTED[id] ?? NOTHING_EXPECTED
}

/**
 * 挂载指定配置的信息卡片组件。
 * @param config 待覆盖的卡片配置
 */
function render(config: Record<string, unknown>) {
  return mount(Component, {
    props: {
      config: { ...DEFAULTS, items: ITEMS, ...config },
      values: VALUES,
    },
  })
}

/**
 * 挂载指定预设配置对应的信息卡片组件。
 * @param id 预设 id
 */
function withPreset(id: string): ReturnType<typeof render> {
  const preset = INFO_CARD_PRESETS.find((item) => item.id === id)
  return render({ ...preset?.config })
}

/** 验证五套预设均可正常挂载并渲染预期结构与样式。 */
describe('五套预设逐个挂起来', () => {
  /** 验证期望表完整覆盖全部已登记预设。 */
  it('期望表覆盖了每一套，一套都不落下', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(
      INFO_CARD_PRESETS.map((preset) => preset.id).sort(),
    )
  })

  /** 验证各预设挂出预期的类、变量、网格与子节点。 */
  it.each(INFO_CARD_PRESETS.map((preset) => [preset.id, preset] as const))(
    '%s 画出它声称的那几件',
    (id, preset) => {
      const want = expectedOf(id)
      const wrapper = render({ ...preset.config })
      const card = wrapper.get('.ic-card')
      const grid = card.attributes('style') ?? ''
      const vars = wrapper.get('.ic-cell').attributes('style') ?? ''

      expect(card.classes()).toEqual(expect.arrayContaining(want.classes))
      expect(want.vars.filter((at) => !vars.includes(at))).toEqual([])
      expect(want.grid.filter((at) => !grid.includes(at))).toEqual([])
      expect(want.present.filter((at) => !wrapper.find(at).exists())).toEqual(
        [],
      )
      expect(want.absent.filter((at) => wrapper.find(at).exists())).toEqual([])
    },
  )

  /** 验证所有预设均正确渲染全部数据格。 */
  it('五套都摆得出两格，没有一套把格吃掉', () => {
    const counts = INFO_CARD_PRESETS.map(
      (preset) => withPreset(preset.id).findAll('.ic-cell').length,
    )

    expect(counts).toEqual([2, 2, 2, 2, 2])
  })
})

/** 验证各预设的关键样式参数契约。 */
describe('逐值对回参考仓的那几处', () => {
  /** 验证单值大字预设将留白置于外层容器且格内留白为零。 */
  it('单值大字的留白是参考仓 kpi-card 那一处 padding，格自己不再留白', () => {
    const wrapper = withPreset('kpi-single')
    const grid = wrapper.get('.ic-card').attributes('style') ?? ''
    const cell = wrapper.get('.ic-cell').attributes('style') ?? ''

    expect(grid).toContain('padding: 4px 12px')
    expect(cell).toContain('--ic-cell-px: 0px')
    expect(cell).toContain('--ic-cell-py: 0px')
  })

  /** 验证单值大字预设的单位字号、角标尺寸与透明度。 */
  it('单值大字的单位十三号、角标二十像素压到八五成', () => {
    const cell = withPreset('kpi-single').get('.ic-cell').attributes('style')

    expect(cell).toContain('--ic-unit-size: 13px')
    expect(cell).toContain('--ic-icon-size: 20px')
    expect(cell).toContain('--ic-icon-opacity: 0.85')
  })

  /** 验证指标小卡预设的辉光半径与悬停上浮类。 */
  it('指标小卡的辉光十像素，悬停是带位移的上浮档', () => {
    const wrapper = withPreset('kpi-grid')

    expect(wrapper.get('.ic-cell').attributes('style')).toContain(
      '--ic-value-glow: 10px',
    )
    expect(wrapper.get('.ic-card').classes()).toContain('ic--hover-lift')
  })

  /** 验证图标网格预设的列数、零间距与图标尺寸。 */
  it('图标网格的两列、零间距与四十像素圆形容器逐个对上', () => {
    const wrapper = withPreset('icon-grid')

    expect(wrapper.get('.ic-card').attributes('style')).toContain(
      'grid-template-columns: repeat(2, minmax(0, 1fr))',
    )
    expect(wrapper.get('.ic-card').attributes('style')).toContain(
      'gap: 0px 0px',
    )
    expect(wrapper.get('.ic-cell').attributes('style')).toContain(
      '--ic-icon-size: 40px',
    )
  })

  /** 验证图标网格预设的标签色透明度与固定读数字号。 */
  it('图标两套的标签是标题色压到六成、读数钉死二十六号且不带辉光', () => {
    const cell = withPreset('icon-grid').get('.ic-cell').attributes('style')

    expect(cell).toContain('--ic-label-color: var(--text-title)')
    expect(cell).toContain('--ic-label-opacity: 0.6')
    expect(cell).toContain('--ic-value-size: 26px')
    expect(cell).not.toContain('--ic-value-glow')
  })

  /** 验证闪烁样式仅作用于读数节点而不影响单位节点。 */
  it('闪烁落在读数那一件上，单位不跟着一起闪', () => {
    const wrapper = render({
      ...INFO_CARD_PRESETS[1]?.config,
      rules: [
        {
          op: 'gt',
          value: 10,
          level: 'danger',
          color: '',
          label: '',
          blink: true,
        },
      ],
    })

    expect(wrapper.get('.ic-value').classes()).toContain('ic-value--blink')
    expect(wrapper.get('.ic-unit').classes()).not.toContain('ic-value--blink')
  })
})
