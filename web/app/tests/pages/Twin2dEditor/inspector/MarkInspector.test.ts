/**
 * @fileoverview 标注检查器契约测试，覆盖标注类型切换、几何参数、标签排版、字体、描边填充与层级顺序。
 */
import {
  TWIN_2D_MARK_KINDS,
  TWIN_2D_MARK_Z_ORDERS,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dMark } from '@dt/twin2d'
import { DtSegmented, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ColorField from '@/pages/Twin2dEditor/components/fields/ColorField.vue'
import MarkInspector from '@/pages/Twin2dEditor/components/inspector/MarkInspector.vue'

/**
 * 构造包含单个标注的归一化配置夹具。
 * @param seed 标注初始字段
 */
function makeConfig(seed: Record<string, unknown>): Twin2dConfig {
  return normalizeTwin2dConfig({ marks: [{ id: 'm1', ...seed }] })
}

/**
 * 读取配置中的首个标注。
 * @param config 目标配置
 */
function firstMark(config: Twin2dConfig): Twin2dMark {
  const mark = config.marks[0]
  if (mark === undefined) throw new Error('夹具里没有标注')
  return mark
}

/**
 * 挂载标注检查器组件。
 * @param seed 标注初始字段
 */
function mountInspector(seed: Record<string, unknown>) {
  const config = makeConfig(seed)
  return mount(MarkInspector, { props: { mark: firstMark(config), config } })
}

/** 检查器挂载包装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 获取最后一次 change 事件提交的标注。
 * @param wrapper 挂好的检查器
 */
function lastChange(wrapper: Wrapper): Twin2dMark {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有抛出改动')
  return firstMark(events[events.length - 1]?.[0] as Twin2dConfig)
}

/**
 * 获取最后一次 merge 事件提交的标注与合并键。
 * @param wrapper 挂好的检查器
 */
function lastMerge(wrapper: Wrapper): { mark: Twin2dMark; key: string } {
  const events = wrapper.emitted('merge')
  if (!events?.length) throw new Error('没有抛出合并改动')
  const frame = events[events.length - 1] ?? []
  return {
    mark: firstMark(frame[0] as Twin2dConfig),
    key: frame[1] as string,
  }
}

/**
 * 在分段控件中按显示文本点击选项。
 * @param wrapper 挂好的检查器
 * @param test 分段控件的 data-test
 * @param label 目标选项文本
 */
async function clickSegment(
  wrapper: Wrapper,
  test: string,
  label: string,
): Promise<void> {
  const found = wrapper
    .find(`[data-test="${test}"]`)
    .findAll('button')
    .find((button) => button.text() === label)
  if (found === undefined) throw new Error(`${test} 里没有「${label}」这一档`)
  await found.trigger('click')
}

/**
 * 向数字框填入文本并提交变更。
 * @param wrapper 挂好的检查器
 * @param test 目标输入框的 data-test
 * @param text 输入文本
 */
async function typeNumber(
  wrapper: Wrapper,
  test: string,
  text: string,
): Promise<void> {
  const input = wrapper.find(`[data-test="${test}"]`)
  await input.setValue(text)
  await input.trigger('change')
}

/**
 * 按可访问名称查找分段控件实例。
 * @param wrapper 挂好的检查器
 * @param ariaLabel 控件可访问名称
 */
function segment(wrapper: Wrapper, ariaLabel: string) {
  const found = wrapper
    .findAllComponents(DtSegmented)
    .find((item) => item.props('ariaLabel') === ariaLabel)
  if (found === undefined) throw new Error(`没有「${ariaLabel}」这一组`)
  return found
}

/**
 * 按标签名查找颜色输入控件实例。
 * @param wrapper 挂好的检查器
 * @param label 字段标签名
 */
function colorField(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(ColorField)
    .find((field) => field.props('label') === label)
  if (found === undefined) throw new Error(`没有「${label}」这一格`)
  return found
}

const RECT = { kind: 'rect', x: 10, y: 20, w: 100, h: 60 } // 辅助框夹具
const LINE = { kind: 'line', x: 10, y: 20, x2: 90, y2: 40 } // 辅助线夹具
const TEXT = { kind: 'text', x: 10, y: 20, text: '一号机组' } // 文字标注夹具

/** 验证三种标注类型的展示与切换。 */
describe('三档 kind', () => {
  /** 验证全部标注类型选项均有渲染。 */
  it('三档都摆得出来', () => {
    const wrapper = mountInspector(RECT)

    const labels = wrapper
      .find('[data-test="mark-kind"]')
      .findAll('button')
      .map((button) => button.text())

    expect(labels).toHaveLength(TWIN_2D_MARK_KINDS.length)
  })

  /** 验证切换标注类型仅更新 kind 字段。 */
  it('换一档只改 kind', async () => {
    const wrapper = mountInspector(TEXT)

    await clickSegment(wrapper, 'mark-kind', '辅助框')

    expect(lastChange(wrapper).kind).toBe('rect')
  })

  /** 验证重复选择当前类型不提交变更。 */
  it('换成同一档不写回', async () => {
    const wrapper = mountInspector(RECT)

    await clickSegment(wrapper, 'mark-kind', '辅助框')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证忽略无效标注类型值。 */
  it('认不出的档位不写回', () => {
    const wrapper = mountInspector(RECT)

    segment(wrapper, '标注类型').vm.$emit('update:modelValue', '不存在的档')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证切换为辅助线时推开重合终点。 */
  it('换成辅助线时把重合的终点按框宽推开', async () => {
    const wrapper = mountInspector(RECT)

    await clickSegment(wrapper, 'mark-kind', '辅助线')

    expect(lastChange(wrapper)).toMatchObject({ kind: 'line', x2: 110, y2: 20 })
  })

  /** 验证非重合终点在切换类型时保持不变。 */
  it('终点本来就不重合的不动它', async () => {
    const wrapper = mountInspector(LINE)

    await clickSegment(wrapper, 'mark-kind', '文字')

    expect(lastChange(wrapper)).toMatchObject({ kind: 'text', x2: 90, y2: 40 })
  })
})

/** 验证几何坐标与尺寸字段读写及约束。 */
describe('几何', () => {
  /** 验证框型标注展示宽高字段。 */
  it('有框的两档量左上角与尺寸', () => {
    const wrapper = mountInspector(RECT)

    expect(wrapper.find('[data-test="mark-geom-w"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="mark-geom-x2"]').exists()).toBe(false)
  })

  /** 验证辅助线标注展示终点坐标字段。 */
  it('辅助线量两个端点', () => {
    const wrapper = mountInspector(LINE)

    expect(wrapper.find('[data-test="mark-geom-x2"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="mark-geom-w"]').exists()).toBe(false)
  })

  /** 验证修改单个几何字段通过合并事件提交。 */
  it('改一格只动那一格，走合并撤销', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-geom-x', '42')

    const merged = lastMerge(wrapper)
    expect(merged.mark).toMatchObject({ x: 42, y: 20, w: 100, h: 60 })
    expect(merged.key).toBe('mark:m1:x')
  })

  /** 验证修改辅助线终点坐标支持负数。 */
  it('终点也改得动', async () => {
    const wrapper = mountInspector(LINE)

    await typeNumber(wrapper, 'mark-geom-y2', '-15')

    expect(lastMerge(wrapper).mark.y2).toBe(-15)
  })

  /** 验证框宽夹取最小值不低于 1。 */
  it('宽高压不到 0', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-geom-w', '0')

    expect(lastMerge(wrapper).mark.w).toBe(1)
  })

  /** 验证清空坐标输入时按 0 写回。 */
  it('清空的框按 0 写回', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-geom-x', '')

    expect(lastMerge(wrapper).mark.x).toBe(0)
  })

  /** 验证几何值未变化时不触发合并事件。 */
  it('值没变不记一帧', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-geom-x', '10')

    expect(wrapper.emitted('merge')).toBeUndefined()
  })
})

/** 验证标签文本、位置与对齐配置。 */
describe('标签', () => {
  /** 验证输入标签文字走合并撤销通道。 */
  it('文字逐键走合并撤销', async () => {
    const wrapper = mountInspector(RECT)

    await wrapper.find('[data-test="mark-text"]').setValue('回水管')

    const merged = lastMerge(wrapper)
    expect(merged.mark.text).toBe('回水管')
    expect(merged.key).toBe('mark:m1:text')
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证标签输入框失焦触发合并段结束。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountInspector(RECT)

    await wrapper.find('[data-test="mark-text"]').trigger('focusout')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })

  /** 验证切换标签位置更新配置。 */
  it('三档位置改得动', async () => {
    const wrapper = mountInspector(RECT)

    await clickSegment(wrapper, 'mark-label-pos', '框内')

    expect(lastChange(wrapper).labelPos).toBe('inside')
  })

  /** 验证忽略无效标签位置值。 */
  it('认不出的位置不写回', () => {
    const wrapper = mountInspector(RECT)

    segment(wrapper, '标签位置').vm.$emit('update:modelValue', '斜上方')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证非框内位置隐藏对齐控件并给出提示。 */
  it('标签不在框内时不摆两条对齐', () => {
    const wrapper = mountInspector(RECT)

    expect(wrapper.find('[data-test="mark-align-h"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mark-align-hint"]').exists()).toBe(true)
  })

  /** 验证框内位置支持设置横向与纵向对齐。 */
  it('标签落在框内时两条对齐都摆得出来', async () => {
    const wrapper = mountInspector({ ...RECT, labelPos: 'inside' })

    await clickSegment(wrapper, 'mark-align-h', '右')
    expect(lastChange(wrapper).labelAlignH).toBe('right')

    await clickSegment(wrapper, 'mark-align-v', '下')
    expect(lastChange(wrapper).labelAlignV).toBe('bottom')
  })

  /** 验证忽略无效对齐取值。 */
  it('认不出的对齐不写回', () => {
    const wrapper = mountInspector({ ...RECT, labelPos: 'inside' })

    segment(wrapper, '标签横向对齐').vm.$emit('update:modelValue', '偏左')
    segment(wrapper, '标签纵向对齐').vm.$emit('update:modelValue', '偏上')

    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

/** 验证字体族、字号、字距、字重与颜色配置。 */
describe('字体', () => {
  /** 验证输入字体名通过合并事件写回。 */
  it('字体名写得进去', async () => {
    const wrapper = mountInspector(TEXT)

    await wrapper.find('[data-test="mark-font-family"]').setValue('思源黑体')

    const merged = lastMerge(wrapper)
    expect(merged.mark.font.family).toBe('思源黑体')
    expect(merged.key).toBe('mark:m1:font.family')
  })

  /** 验证清空字体名时删除对应属性键。 */
  it('清空字体名是删键而不是留一个空值', async () => {
    const wrapper = mountInspector({ ...TEXT, font: { family: '思源黑体' } })

    await wrapper.find('[data-test="mark-font-family"]').setValue('')

    expect('family' in lastMerge(wrapper).mark.font).toBe(false)
  })

  /** 验证修改字号与字距更新对应属性。 */
  it('字号与字距写得进去', async () => {
    const wrapper = mountInspector(TEXT)

    await typeNumber(wrapper, 'mark-font-size', '24')
    expect(lastMerge(wrapper).mark.font.size).toBe(24)

    await typeNumber(wrapper, 'mark-font-spacing', '1.5')
    expect(lastMerge(wrapper).mark.font.letterSpacing).toBe(1.5)
  })

  /** 验证字重以数值形式写回。 */
  it('字重落进文档是数字', () => {
    const wrapper = mountInspector(TEXT)

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '600')

    expect(lastMerge(wrapper).mark.font.weight).toBe(600)
  })

  /** 验证字重选择跟随主题时删除对应键。 */
  it('字重选「跟随」是删键', () => {
    const wrapper = mountInspector({ ...TEXT, font: { weight: 700 } })

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '')

    expect('weight' in lastMerge(wrapper).mark.font).toBe(false)
  })

  /** 验证字重未变化时不触发合并事件。 */
  it('字重没变不记一帧', () => {
    const wrapper = mountInspector({ ...TEXT, font: { weight: 600 } })

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '600')

    expect(wrapper.emitted('merge')).toBeUndefined()
  })

  /** 验证修改文字颜色写回且失焦断段。 */
  it('文字颜色写得进去，失焦断段', async () => {
    const wrapper = mountInspector(TEXT)
    const field = colorField(wrapper, '文字颜色')

    field.vm.$emit('update:modelValue', 'tomato')
    expect(lastMerge(wrapper).mark.font.color).toBe('tomato')

    field.vm.$emit('blur')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('endMerge')).toBeTruthy()
  })
})

/** 验证描边、填充与不透明度配置。 */
describe('描边与填充', () => {
  /** 验证修改描边色通过合并事件写回。 */
  it('描边色写得进去', () => {
    const wrapper = mountInspector(RECT)

    colorField(wrapper, '描边色').vm.$emit('update:modelValue', 'tomato')

    const merged = lastMerge(wrapper)
    expect(merged.mark.stroke).toBe('tomato')
    expect(merged.key).toBe('mark:m1:stroke')
  })

  /** 验证仅辅助框类型展示填充色字段。 */
  it('只有辅助框有填充', () => {
    expect(colorFieldExists(mountInspector(RECT), '填充色')).toBe(true)
    expect(colorFieldExists(mountInspector(LINE), '填充色')).toBe(false)
    expect(colorFieldExists(mountInspector(TEXT), '填充色')).toBe(false)
  })

  /** 验证修改填充色写回配置。 */
  it('填充色写得进去', () => {
    const wrapper = mountInspector(RECT)

    colorField(wrapper, '填充色').vm.$emit('update:modelValue', 'teal')

    expect(lastMerge(wrapper).mark.fill).toBe('teal')
  })

  /** 验证文字标注隐藏线宽、虚线与不随缩放开关。 */
  it('文字标注不摆那三格描边开关', () => {
    const wrapper = mountInspector(TEXT)

    expect(wrapper.find('[data-test="mark-stroke-width"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mark-stroke-dash"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mark-non-scaling"]').exists()).toBe(false)
  })

  /** 验证线宽、虚线与不随缩放控件均可更新。 */
  it('线宽、虚线与不随缩放都改得动', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-stroke-width', '4')
    expect(lastMerge(wrapper).mark.strokeWidth).toBe(4)

    await wrapper.find('[data-test="mark-stroke-dash"]').trigger('click')
    expect(lastChange(wrapper).strokeDash).toBe(true)

    await wrapper.find('[data-test="mark-non-scaling"]').trigger('click')
    expect(lastChange(wrapper).nonScalingStroke).toBe(true)
  })

  /** 验证清空线宽按 0 写回。 */
  it('线宽清空按 0 写回', async () => {
    const wrapper = mountInspector({ ...RECT, strokeWidth: 3 })

    await typeNumber(wrapper, 'mark-stroke-width', '')

    expect(lastMerge(wrapper).mark.strokeWidth).toBe(0)
  })

  /** 验证不透明度超上限时夹取为 1。 */
  it('不透明度夹在 0 到 1 之间', async () => {
    const wrapper = mountInspector({ ...RECT, opacity: 0.4 })

    await typeNumber(wrapper, 'mark-opacity', '3')

    expect(lastMerge(wrapper).mark.opacity).toBe(1)
  })

  /** 验证清空不透明度按 1 写回。 */
  it('不透明度清空按不透明写回', async () => {
    const wrapper = mountInspector({ ...RECT, opacity: 0.4 })

    await typeNumber(wrapper, 'mark-opacity', '')

    expect(lastMerge(wrapper).mark.opacity).toBe(1)
  })

  /** 验证修改不透明度更新为输入数值。 */
  it('不透明度改得动', async () => {
    const wrapper = mountInspector(RECT)

    await typeNumber(wrapper, 'mark-opacity', '0.35')

    expect(lastMerge(wrapper).mark.opacity).toBe(0.35)
  })
})

/** 验证标注相对节点层的上下顺序配置。 */
describe('相对节点层', () => {
  /** 验证全部层级选项均有渲染。 */
  it('两档都摆得出来', () => {
    const wrapper = mountInspector(RECT)

    const labels = wrapper
      .find('[data-test="mark-z-order"]')
      .findAll('button')
      .map((button) => button.text())

    expect(labels).toHaveLength(TWIN_2D_MARK_Z_ORDERS.length)
  })

  /** 验证节点之上与节点之下两档均可切换写回。 */
  it('沉到节点之下与浮到节点之上都写得回', async () => {
    const above = mountInspector(RECT)
    await clickSegment(above, 'mark-z-order', '节点之上')
    expect(lastChange(above).zOrder).toBe('above')

    const below = mountInspector({ ...RECT, zOrder: 'above' })
    await clickSegment(below, 'mark-z-order', '节点之下')
    expect(lastChange(below).zOrder).toBe('below')
  })

  /** 验证忽略无效层级取值。 */
  it('认不出的层不写回', () => {
    const wrapper = mountInspector(RECT)

    segment(wrapper, '相对节点层').vm.$emit('update:modelValue', '最上面')

    expect(wrapper.emitted('change')).toBeUndefined()
  })
})

/** 验证检查器不原地修改传入配置对象。 */
describe('只读整份配置', () => {
  /** 验证切换层级后原配置保持不变。 */
  it('改动不落在入参那份配置上', async () => {
    const config = makeConfig(RECT)
    const wrapper = mount(MarkInspector, {
      props: { mark: firstMark(config), config },
    })

    await clickSegment(wrapper, 'mark-z-order', '节点之上')

    expect(firstMark(config).zOrder).toBe('below')
  })
})

/**
 * 判断指定标签的颜色控件是否存在。
 * @param wrapper 挂好的检查器
 * @param label 字段标签名
 */
function colorFieldExists(wrapper: Wrapper, label: string): boolean {
  return wrapper
    .findAllComponents(ColorField)
    .some((field) => field.props('label') === label)
}
