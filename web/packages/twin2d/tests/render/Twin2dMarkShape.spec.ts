/**
 * @fileoverview 校验标注形状渲染组件在框外、框内九宫格、辅助线三类标签落点与对齐，以及几何元素、默认值回退和描边配置。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { normalizeMark } from '../../src/normalizeMarks'
import Twin2dMarkShape from '../../src/render/Twin2dMarkShape.vue'
import type { Twin2dMark } from '../../src/types'

/**
 * 归一化原始标注对象，失败时抛出错误。
 * @param raw 原始标注配置
 */
function markOf(raw: Record<string, unknown>): Twin2dMark {
  const mark = normalizeMark(raw)
  if (mark === null) throw new Error('标注造不出来')
  return mark
}

/**
 * 构造测试用矩形标注对象。
 * @param patch 可选覆盖字段
 */
function boxMark(patch: Record<string, unknown> = {}): Twin2dMark {
  return markOf({
    id: 'm1',
    kind: 'rect',
    x: 100,
    y: 50,
    w: 200,
    h: 80,
    text: '一号机组',
    ...patch,
  })
}

/**
 * 构造测试用线段标注对象。
 * @param patch 可选覆盖字段
 */
function lineMark(patch: Record<string, unknown> = {}): Twin2dMark {
  return markOf({
    id: 'l1',
    kind: 'line',
    x: 10,
    y: 20,
    x2: 110,
    y2: 80,
    text: '母线',
    ...patch,
  })
}

/**
 * 挂载标注组件并返回标签的位置与对齐属性。
 * @param mark 目标标注对象
 */
function labelOf(mark: Twin2dMark): Record<string, string | undefined> {
  const wrapper = mount(Twin2dMarkShape, { props: { mark } })
  const label = wrapper.find('[data-test="mark-label"]')
  const attrs = {
    x: label.attributes('x'),
    y: label.attributes('y'),
    anchor: label.attributes('text-anchor'),
    baseline: label.attributes('dominant-baseline'),
  }
  wrapper.unmount()
  return attrs
}

/** 验证矩形标注上下外侧标签的位置与基线对齐。 */
describe('框外那两档', () => {
  /** 验证顶部标签位于框上方且使用字脚基线。 */
  it('摆在框上方时抬 8 个像素，基线落在字脚', () => {
    expect(labelOf(boxMark({ labelPos: 'top' }))).toEqual({
      x: '200',
      y: '42',
      anchor: 'middle',
      baseline: 'auto',
    })
  })

  /** 验证底部标签位于框下方且使用悬挂基线。 */
  it('摆在框下方时沉 8 个像素，基线改挂在字顶', () => {
    expect(labelOf(boxMark({ labelPos: 'bottom' }))).toEqual({
      x: '200',
      y: '138',
      anchor: 'middle',
      baseline: 'hanging',
    })
  })
})

/** 验证矩形标注内部九宫格标签位置与对齐方式。 */
describe('框内九宫格', () => {
  /** 验证左上角内侧标签的留白与对齐属性。 */
  it('左上角贴边留白 10', () => {
    const mark = boxMark({
      labelPos: 'inside',
      labelAlignH: 'left',
      labelAlignV: 'top',
    })

    expect(labelOf(mark)).toEqual({
      x: '110',
      y: '60',
      anchor: 'start',
      baseline: 'hanging',
    })
  })

  /** 验证居中内侧标签落在矩形中心。 */
  it('居中那一档落在框心', () => {
    const mark = boxMark({
      labelPos: 'inside',
      labelAlignH: 'center',
      labelAlignV: 'middle',
    })

    expect(labelOf(mark)).toEqual({
      x: '200',
      y: '90',
      anchor: 'middle',
      baseline: 'middle',
    })
  })

  /** 验证右下角内侧标签的留白与对齐属性。 */
  it('右下角同样留白 10，两条对齐各自换到末档', () => {
    const mark = boxMark({
      labelPos: 'inside',
      labelAlignH: 'right',
      labelAlignV: 'bottom',
    })

    expect(labelOf(mark)).toEqual({
      x: '290',
      y: '120',
      anchor: 'end',
      baseline: 'auto',
    })
  })
})

/** 验证辅助线标注标签在中点附近的定位与对齐。 */
describe('辅助线的标签', () => {
  /** 验证辅助线上方标签位于中点上方偏移位置。 */
  it('锚在两端中点，上方那一档抬 10', () => {
    expect(labelOf(lineMark({ labelPos: 'top' }))).toEqual({
      x: '60',
      y: '40',
      anchor: 'middle',
      baseline: 'auto',
    })
  })

  /** 验证辅助线下方标签位于中点下方偏移位置。 */
  it('下方那一档沉 14，不与上方对称', () => {
    expect(labelOf(lineMark({ labelPos: 'bottom' }))).toEqual({
      x: '60',
      y: '64',
      anchor: 'middle',
      baseline: 'hanging',
    })
  })

  /** 验证辅助线内部标签居中落在中点位置。 */
  it('压在线上那一档落在中点', () => {
    expect(labelOf(lineMark({ labelPos: 'inside' }))).toEqual({
      x: '60',
      y: '50',
      anchor: 'middle',
      baseline: 'middle',
    })
  })
})

/** 验证矩形、线段与纯文本三类标注的 SVG 元素渲染。 */
describe('三档几何', () => {
  /** 验证矩形标注输出对应坐标与宽高的 rect 元素。 */
  it('框那一档画成矩形，四个坐标照文档来', () => {
    const wrapper = mount(Twin2dMarkShape, { props: { mark: boxMark() } })
    const shape = wrapper.find('[data-test="mark-shape"]')

    expect(shape.element.tagName.toLowerCase()).toBe('rect')
    expect([
      shape.attributes('x'),
      shape.attributes('y'),
      shape.attributes('width'),
      shape.attributes('height'),
    ]).toEqual(['100', '50', '200', '80'])
    wrapper.unmount()
  })

  /** 验证线段标注输出起止坐标的 line 元素。 */
  it('线那一档画成线段，吃的是终点而不是宽高', () => {
    const wrapper = mount(Twin2dMarkShape, { props: { mark: lineMark() } })
    const shape = wrapper.find('[data-test="mark-shape"]')

    expect(shape.element.tagName.toLowerCase()).toBe('line')
    expect([
      shape.attributes('x1'),
      shape.attributes('y1'),
      shape.attributes('x2'),
      shape.attributes('y2'),
    ]).toEqual(['10', '20', '110', '80'])
    wrapper.unmount()
  })

  /** 验证纯文本标注不渲染几何形状元素。 */
  it('文字那一档一个形状都不画，排版仍走有框的那一套', () => {
    const mark = markOf({
      id: 't1',
      kind: 'text',
      x: 100,
      y: 50,
      w: 200,
      h: 80,
      text: '网络标号',
      labelPos: 'inside',
      labelAlignH: 'center',
      labelAlignV: 'middle',
    })
    const wrapper = mount(Twin2dMarkShape, { props: { mark } })

    expect(wrapper.find('[data-test="mark-shape"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mark-label"]').attributes('x')).toBe('200')
    wrapper.unmount()
  })

  /** 验证空文本标注不渲染标签元素。 */
  it('没有文字就不出标签元素', () => {
    const wrapper = mount(Twin2dMarkShape, {
      props: { mark: boxMark({ text: '' }) },
    })

    expect(wrapper.find('[data-test="mark-label"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证标注描边、填充与字体字段留空时的回退与样式输出。 */
describe('留空的那几项', () => {
  /** 验证未配置描边和填充时使用默认强调色与无填充。 */
  it('描边留空落回强调色，填充留空不画填充', () => {
    const wrapper = mount(Twin2dMarkShape, { props: { mark: boxMark() } })

    expect(wrapper.find('[data-test="mark"]').attributes('stroke')).toBe(
      'var(--accent-primary)',
    )
    expect(wrapper.find('[data-test="mark-shape"]').attributes('fill')).toBe(
      'none',
    )
    wrapper.unmount()
  })

  /** 验证未配置字体色时标签颜色跟随描边色。 */
  it('标签色留空时跟随描边色', () => {
    const mark = boxMark({ stroke: 'var(--status-alarm)' })
    const wrapper = mount(Twin2dMarkShape, { props: { mark } })

    expect(wrapper.find('[data-test="mark-label"]').attributes('fill')).toBe(
      'var(--status-alarm)',
    )
    wrapper.unmount()
  })

  /** 验证显式字体色覆盖描边色并输出其他字体样式声明。 */
  it('字体色压过描边色，另外几键落进内联样式', () => {
    const mark = boxMark({
      stroke: 'var(--status-alarm)',
      font: {
        color: 'var(--text-primary)',
        family: 'var(--font-digit)',
        size: 22,
        weight: 500,
        letterSpacing: 1.5,
      },
    })
    const wrapper = mount(Twin2dMarkShape, { props: { mark } })
    const label = wrapper.find('[data-test="mark-label"]')

    expect(label.attributes('fill')).toBe('var(--text-primary)')
    expect(label.attributes('style')).toContain('font-size: 22px')
    expect(label.attributes('style')).toContain('font-weight: 500')
    expect(label.attributes('style')).toContain(
      'font-family: var(--font-digit)',
    )
    expect(label.attributes('style')).toContain('letter-spacing: 1.5px')
    wrapper.unmount()
  })

  /** 验证未配置字体字段时不输出内联样式属性。 */
  it('字体一键都没给时一条声明都不产', () => {
    const wrapper = mount(Twin2dMarkShape, { props: { mark: boxMark() } })
    const label = wrapper.find('[data-test="mark-label"]')

    expect(label.attributes('style')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证包含括号的异常字体族字符串会被过滤。 */
  it('注进来的字体族带括号时按脏值挡掉', () => {
    const mark = boxMark({ font: { family: 'url(evil.css)' } })
    const wrapper = mount(Twin2dMarkShape, { props: { mark } })

    expect(wrapper.find('[data-test="mark-label"]').attributes('style')).toBe(
      undefined,
    )
    wrapper.unmount()
  })
})

/** 验证标注虚线、非缩放描边、线宽与透明度属性输出。 */
describe('描边那几项', () => {
  /** 验证仅在启用虚线时输出 stroke-dasharray 属性。 */
  it('虚线开着才出 dasharray', () => {
    const solid = mount(Twin2dMarkShape, { props: { mark: boxMark() } })
    const dashed = mount(Twin2dMarkShape, {
      props: { mark: boxMark({ strokeDash: true }) },
    })

    expect(
      solid.find('[data-test="mark"]').attributes('stroke-dasharray'),
    ).toBeUndefined()
    expect(
      dashed.find('[data-test="mark"]').attributes('stroke-dasharray'),
    ).toBe('10 7')
    solid.unmount()
    dashed.unmount()
  })

  /** 验证仅在开启非缩放描边时输出 vector-effect 属性。 */
  it('描边不随舞台缩放是显式开关，关着时属性根本不出现', () => {
    const scaling = mount(Twin2dMarkShape, { props: { mark: boxMark() } })
    const fixed = mount(Twin2dMarkShape, {
      props: { mark: boxMark({ nonScalingStroke: true }) },
    })

    expect(
      scaling.find('[data-test="mark-shape"]').attributes('vector-effect'),
    ).toBeUndefined()
    expect(
      fixed.find('[data-test="mark-shape"]').attributes('vector-effect'),
    ).toBe('non-scaling-stroke')
    scaling.unmount()
    fixed.unmount()
  })

  /** 验证线宽与透明度属性挂在标注根节点上。 */
  it('线宽与透明度挂在整条标注上，形状与标签一起吃', () => {
    const mark = boxMark({ strokeWidth: 3, opacity: 0.4 })
    const wrapper = mount(Twin2dMarkShape, { props: { mark } })
    const root = wrapper.find('[data-test="mark"]')

    expect(root.attributes('stroke-width')).toBe('3')
    expect(root.attributes('opacity')).toBe('0.4')
    wrapper.unmount()
  })
})
