/** @fileoverview 验证行内进度条组件在细条与粗轨道两档下的渲染、刻度、目标标记与数值显示契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import MeterBar from '../../src/shared/MeterBar.vue'
import type { MeterKind, MeterScale, MeterView } from '../../src/shared/meter'

// 默认进度条量程配置
const BASE_SCALE: MeterScale = {
  min: 0,
  max: 100,
  target: null,
  targetLabel: '计划',
  wanFormat: false,
  wanDigits: 2,
  precision: 0,
  pillValue: null,
  pillUnit: '',
}

/**
 * 构造测试用进度视图数据。
 * @param over 需要覆盖的视图字段
 */
function meter(over: Partial<MeterView> = {}): MeterView {
  return {
    show: true,
    label: '占比',
    text: '42.5%',
    fill: '42.5%',
    segments: null,
    ...over,
  }
}

/**
 * 构造测试用量程配置。
 * @param over 需要覆盖的量程字段
 */
function scale(over: Partial<MeterScale> = {}): MeterScale {
  return { ...BASE_SCALE, ...over }
}

/** 测试渲染函数入参。 */
interface RenderInput {
  meter?: Partial<MeterView>
  dot?: boolean
  kind?: MeterKind
  scale?: MeterScale | null
}

/**
 * 挂载进度条测试组件。
 * @param input 组件渲染参数
 */
function render(input: RenderInput = {}) {
  return mount(MeterBar, {
    props: {
      meter: meter(input.meter),
      dot: input.dot ?? false,
      kind: input.kind ?? 'bar',
      scale: input.scale ?? null,
    },
  })
}

/**
 * 读取全部刻度文本。
 * @param wrapper 组件包装器
 */
function tickLabels(wrapper: ReturnType<typeof render>): string[] {
  return wrapper.findAll('.dt-meter__tick').map((node) => node.text())
}

/**
 * 读取全部刻度元素的内联样式。
 * @param wrapper 组件包装器
 */
function tickShifts(wrapper: ReturnType<typeof render>): string[] {
  return wrapper
    .findAll('.dt-meter__tick')
    .map((node) => node.attributes('style') ?? '')
}

/** 验证细条档的显示行为。 */
describe('细条档', () => {
  /** 验证标签、占比读数与轨道均正常渲染。 */
  it('小字与占比读数各画各的，轨道永远在', () => {
    const wrapper = render()

    expect(wrapper.get('.dt-meter__label').text()).toBe('占比')
    expect(wrapper.get('.dt-meter__pct').text()).toBe('42.5%')
    expect(wrapper.find('.dt-meter__track').exists()).toBe(true)
    expect(wrapper.get('.dt-meter').classes()).toContain('dt-meter--bar')
  })

  /** 验证填充宽度直接取自视图数据。 */
  it('填充宽度原样来自取值层，不在模板里再算一次', () => {
    const wrapper = render({ meter: { fill: '87.5%' } })

    expect(wrapper.get('.dt-meter__fill').attributes('style')).toContain(
      'width: 87.5%',
    )
  })

  /** 验证填充为空时不渲染填充条。 */
  it('占比为 0 时整条填充不渲染——条自己有最小宽度，画出来像「有一点点」', () => {
    const wrapper = render({ meter: { fill: '', text: '0%' } })

    expect(wrapper.find('.dt-meter__fill').exists()).toBe(false)
    expect(wrapper.get('.dt-meter__pct').text()).toBe('0%')
  })

  /** 验证标签与占比文本为空时不渲染对应节点。 */
  it('关掉占比读数与小字时那两处整个不占位', () => {
    const wrapper = render({ meter: { label: '', text: '' } })

    expect(wrapper.find('.dt-meter__label').exists()).toBe(false)
    expect(wrapper.find('.dt-meter__pct').exists()).toBe(false)
  })

  /** 验证发光圆点随开关控制显隐。 */
  it('发光圆点由开关决定', () => {
    expect(render({ dot: true }).find('.dt-meter__dot').exists()).toBe(true)
    expect(render({ dot: false }).find('.dt-meter__dot').exists()).toBe(false)
  })

  /** 验证细条档不渲染刻度与轨道内数值标签。 */
  it('细条档不画刻度、目标标记与轨道内 pill', () => {
    const wrapper = render({
      scale: scale({ target: 80, pillValue: 8500, pillUnit: 'kWh' }),
    })

    expect(wrapper.findAll('.dt-meter__tick')).toHaveLength(0)
    expect(wrapper.find('.dt-meter__pill').exists()).toBe(false)
  })
})

/** 验证粗轨道档的刻度计算与格式化行为。 */
describe('粗轨道档的刻度', () => {
  /** 验证生成四根覆盖量程两端的等距刻度。 */
  it('四根等距，首末落在量程两端', () => {
    const wrapper = render({ kind: 'track', scale: scale({ max: 100 }) })

    expect(tickLabels(wrapper)).toEqual(['0', '33', '67', '100'])
  })

  /** 验证首末刻度采用防裁切对齐方式。 */
  it('首末两根换对齐基准，居中的一半会溢出卡片被裁掉', () => {
    const shifts = tickShifts(render({ kind: 'track', scale: scale() }))

    expect(shifts[0]).toContain('translateX(0)')
    expect(shifts[1]).toContain('translateX(-50%)')
    expect(shifts[2]).toContain('translateX(-50%)')
    expect(shifts[3]).toContain('translateX(-100%)')
  })

  /** 验证量程上限达到一万时刻度按万单位格式化。 */
  it('量程上界够一万时刻度走「万」', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ max: 20000, wanFormat: true, wanDigits: 2 }),
    })

    expect(tickLabels(wrapper)).toEqual([
      '0.00万',
      '0.67万',
      '1.33万',
      '2.00万',
    ])
  })

  /** 验证量程上限不足一万时不使用万单位。 */
  it('量程上界不到一万时整件回落——小量程走万会让刻度全塌成一个数', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ max: 9999, wanFormat: true, wanDigits: 2 }),
    })

    expect(tickLabels(wrapper)).toEqual(['0', '3,333', '6,666', '9,999'])
  })

  /** 验证刻度与轨道内数值标签共享万单位小数位数。 */
  it('刻度与 pill 共用同一份「万」小数位', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({
        max: 20000,
        wanFormat: true,
        wanDigits: 1,
        pillValue: 8500,
      }),
      meter: { text: '' },
    })

    expect(tickLabels(wrapper)[0]).toBe('0.0万')
    expect(wrapper.get('.dt-meter__pill').text()).toBe('0.9万')
  })
})

/** 验证粗轨道档的目标标记定位与显示规则。 */
describe('粗轨道档的目标标记', () => {
  /** 验证目标标记按比例定位并展示目标文案。 */
  it('按量程比例落位，标签写在上方', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ target: 80, targetLabel: '计划' }),
    })

    expect(wrapper.get('.dt-meter__target').attributes('style')).toContain(
      'left: 80%',
    )
    expect(wrapper.get('.dt-meter__target-label').text()).toBe('计划80')
  })

  /** 验证目标值贴近量程边界时标签调整对齐方向。 */
  it('贴到两端时标签换对齐基准', () => {
    const left = render({ kind: 'track', scale: scale({ target: 1 }) })
    const right = render({ kind: 'track', scale: scale({ target: 99 }) })

    expect(left.get('.dt-meter__target-label').attributes('style')).toContain(
      'translateX(0)',
    )
    expect(right.get('.dt-meter__target-label').attributes('style')).toContain(
      'translateX(-100%)',
    )
  })

  /** 验证未配置目标或量程无效时不渲染目标标记。 */
  it('没配目标或量程倒挂都不画标记', () => {
    const none = render({ kind: 'track', scale: scale({ target: null }) })
    const flat = render({
      kind: 'track',
      scale: scale({ min: 50, max: 50, target: 50 }),
    })

    expect(none.find('.dt-meter__target').exists()).toBe(false)
    expect(flat.find('.dt-meter__target').exists()).toBe(false)
  })
})

/** 验证轨道内数值标签的文案拼接与显示条件。 */
describe('轨道内的 pill', () => {
  /** 验证读数、单位与占比文本按预期拼接。 */
  it('读数 + 单位 + 占比拼一句', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ pillValue: 8500, pillUnit: 'kWh' }),
      meter: { text: '85.0%' },
    })

    expect(wrapper.get('.dt-meter__pill').text()).toBe('8,500kWh (85.0%)')
  })

  /** 验证占比文本为占位符时不附加括号。 */
  it('占比算不出来时不拼一对空括号', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ pillValue: 8500, pillUnit: 'kWh' }),
      meter: { text: '—' },
    })

    expect(wrapper.get('.dt-meter__pill').text()).toBe('8,500kWh')
  })

  /** 验证缺失原始读数时不渲染数值标签。 */
  it('没给读数原值就不画 pill', () => {
    const wrapper = render({ kind: 'track', scale: scale({ pillValue: null }) })

    expect(wrapper.find('.dt-meter__pill').exists()).toBe(false)
  })

  /** 验证数值标签按量程小数位格式化读数。 */
  it('pill 读数按量程的小数位补齐', () => {
    const wrapper = render({
      kind: 'track',
      scale: scale({ pillValue: 12.345, precision: 2 }),
      meter: { text: '' },
    })

    expect(wrapper.get('.dt-meter__pill').text()).toBe('12.35')
  })
})
