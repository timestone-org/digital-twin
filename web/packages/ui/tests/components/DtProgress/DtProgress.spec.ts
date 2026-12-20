/** @fileoverview DtProgress 的无障碍语义、条形/环形呈现与语义色契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtProgress from '../../../src/components/DtProgress/DtProgress.vue'

/** DtProgress 组件属性类型。 */
type ProgressProps = InstanceType<typeof DtProgress>['$props']

/**
 * 挂载 DtProgress 测试实例。
 * @param props 覆盖默认组件属性的配置
 */
function mountProgress(props: Partial<ProgressProps> = {}) {
  return mount(DtProgress, { props })
}

/** 验证 DtProgress 的 progressbar 无障碍属性。 */
describe('DtProgress 语义', () => {
  /** 验证根节点使用 progressbar 角色。 */
  it('以 role=progressbar 承载语义', () => {
    expect(mountProgress().attributes('role')).toBe('progressbar')
  })

  /** 验证当前值与上下限同步映射到 aria-value 属性。 */
  it('当前值与上下限落到 aria-value* 上', () => {
    const wrapper = mountProgress({ value: 30, max: 60 })
    expect(wrapper.attributes('aria-valuenow')).toBe('30')
    expect(wrapper.attributes('aria-valuemin')).toBe('0')
    expect(wrapper.attributes('aria-valuemax')).toBe('60')
  })

  /** 验证超限当前值会夹取后再输出到 aria-valuenow。 */
  it('越界的当前值先夹再报，不报越界数字', () => {
    const wrapper = mountProgress({ value: 150, max: 100 })
    expect(wrapper.attributes('aria-valuenow')).toBe('100')
  })

  /** 验证非法最大值回退为 100。 */
  it('⚠ 非法上限回退 100，不报 aria-valuemax="NaN"', () => {
    const wrapper = mountProgress({ value: 10, max: Number.NaN })
    expect(wrapper.attributes('aria-valuemax')).toBe('100')
  })

  /** 验证不定进度隐藏当前值并标记 aria-busy。 */
  it('未知进度不报当前值，改标 aria-busy', () => {
    const wrapper = mountProgress({ indeterminate: true })
    expect(wrapper.attributes('aria-valuenow')).toBeUndefined()
    expect(wrapper.attributes('aria-busy')).toBe('true')
  })

  /** 验证确定进度不标记 aria-busy。 */
  it('确定进度不标 aria-busy', () => {
    expect(mountProgress({ value: 10 }).attributes('aria-busy')).toBeUndefined()
  })

  /** 验证透传的 aria-label 属性落在根节点上。 */
  it('可访问名称经 $attrs 落到根节点', () => {
    const wrapper = mount(DtProgress, { attrs: { 'aria-label': '导入进度' } })
    expect(wrapper.attributes('aria-label')).toBe('导入进度')
  })
})

/** 验证条形进度条的渲染与标签显示。 */
describe('DtProgress 条形', () => {
  /** 验证组件默认渲染为条形形态。 */
  it('缺省就是条形', () => {
    expect(mountProgress().classes()).toContain('dt-progress--linear')
  })

  /** 验证填充条宽度按当前百分比设置。 */
  it('填充宽度按百分比', () => {
    const wrapper = mountProgress({ value: 25, max: 100 })
    expect(wrapper.find('.dt-progress__fill').attributes('style')).toContain(
      '25%',
    )
  })

  /** 验证自定义最大值时填充宽度按比例计算。 */
  it('自定义上限下按比例换算', () => {
    const wrapper = mountProgress({ value: 5, max: 20 })
    expect(wrapper.find('.dt-progress__fill').attributes('style')).toContain(
      '25%',
    )
  })

  /** 验证不定进度不设置行内宽度样式。 */
  it('未知进度不写行内宽度，交给动画', () => {
    const wrapper = mountProgress({ indeterminate: true })
    expect(
      wrapper.find('.dt-progress__fill').attributes('style'),
    ).toBeUndefined()
  })

  /** 验证开启 showLabel 时显示百分比文本。 */
  it('showLabel 时显示百分比', () => {
    const wrapper = mountProgress({ value: 42, max: 100, showLabel: true })
    expect(wrapper.find('.dt-progress__label').text()).toBe('42%')
  })

  /** 验证不定进度开启标签时显示省略号。 */
  it('未知进度的标签是省略号，不是 0%', () => {
    const wrapper = mountProgress({ indeterminate: true, showLabel: true })
    expect(wrapper.find('.dt-progress__label').text()).toBe('…')
  })

  /** 验证默认情况下不显示百分比标签。 */
  it('缺省不显示标签', () => {
    expect(mountProgress().find('.dt-progress__label').exists()).toBe(false)
  })
})

/** 验证环形进度条的渲染、描边偏移与标签展示。 */
describe('DtProgress 环形', () => {
  /** 验证 circular 形态渲染环形图形而非条形轨道。 */
  it('variant=circular 时画 svg 而不是轨道', () => {
    const wrapper = mountProgress({ variant: 'circular' })
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.find('.dt-progress__track').exists()).toBe(false)
  })

  /** 验证满进度时环形描边偏移为 0。 */
  it('描边偏移随进度走：满进度时偏移归零', () => {
    const wrapper = mountProgress({ variant: 'circular', value: 100 })
    const fill = wrapper.get('.dt-progress__ring-fill')
    expect(Number(fill.attributes('stroke-dashoffset'))).toBeCloseTo(0, 6)
  })

  /** 验证零进度时环形描边偏移等于总周长。 */
  it('零进度时偏移等于整条周长', () => {
    const wrapper = mountProgress({ variant: 'circular', value: 0 })
    const fill = wrapper.get('.dt-progress__ring-fill')
    expect(fill.attributes('stroke-dashoffset')).toBe(
      fill.attributes('stroke-dasharray'),
    )
  })

  /** 验证不定进度时环形保留固定缺口。 */
  it('未知进度留固定缺口，不跟着 value 走', () => {
    const wrapper = mountProgress({
      variant: 'circular',
      value: 100,
      indeterminate: true,
    })
    const fill = wrapper.get('.dt-progress__ring-fill')
    expect(Number(fill.attributes('stroke-dashoffset'))).toBeGreaterThan(0)
  })

  /** 验证开启 showLabel 时百分比居中显示在环心。 */
  it('showLabel 时百分比压在环心', () => {
    const wrapper = mountProgress({
      variant: 'circular',
      value: 42,
      showLabel: true,
    })
    const label = wrapper.get('.dt-progress__label')
    expect(label.text()).toBe('42%')
    expect(label.classes()).toContain('dt-progress__label--center')
  })

  /** 验证环形图形元素对辅助技术隐藏。 */
  it('环对读屏隐藏，数值由根节点的 aria-value* 报', () => {
    const wrapper = mountProgress({ variant: 'circular' })
    expect(wrapper.find('svg').attributes('aria-hidden')).toBe('true')
  })

  /** 验证不同尺寸档位生成正向尺寸的环形图形。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 时环的边长跟着变', (size) => {
    const wrapper = mountProgress({ variant: 'circular', size })
    expect(Number(wrapper.find('svg').attributes('width'))).toBeGreaterThan(0)
  })
})

/** 验证语义色令牌映射与尺寸档位类名。 */
describe('DtProgress 语义色', () => {
  /** 验证各语义意图映射对应的颜色令牌。 */
  it.each([
    ['primary', '--accent-primary'],
    ['success', '--state-success'],
    ['warning', '--state-warning'],
    ['danger', '--state-danger'],
    ['info', '--state-info'],
    ['neutral', '--text-secondary'],
  ] as const)('intent=%s 取 %s', (intent, token) => {
    const wrapper = mountProgress({ intent })
    expect(wrapper.attributes('style')).toContain(token)
  })

  /** 验证各尺寸档位对应正确的修饰类名。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    expect(mountProgress({ size }).classes()).toContain(`dt-progress--${size}`)
  })
})
