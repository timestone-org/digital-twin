/** @fileoverview GeometryField 几何编辑字段组件单元测试，验证五档几何切换、坐标口径、路径折线、数值格与画布取点契约。 */
import { TWIN_2D_SHAPE_KINDS, TWIN_2D_VEC_COORDS } from '@dt/twin2d'
import type { Twin2dShape } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import GeometryField from '@/pages/Twin2dEditor/components/fields/GeometryField.vue'

const PATH: Twin2dShape = { kind: 'path', d: 'M 0 0 L 8 8' } // 示例路径几何
const RECT: Twin2dShape = { kind: 'rect', x: 1, y: 2, w: 3, h: 4, rx: 0 } // 示例矩形几何
// 示例椭圆几何
const ELLIPSE: Twin2dShape = {
  kind: 'ellipse',
  cx: 0.5,
  cy: 0.5,
  rx: 0.5,
  ry: 0.25,
}
const LINE: Twin2dShape = { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 } // 示例线段几何
// 示例折线几何
const POLY: Twin2dShape = {
  kind: 'poly',
  points: [
    [0, 0],
    [1, 1],
  ],
  closed: false,
}

/**
 * 挂载 GeometryField 测试实例。
 * @param shape 初始几何对象
 * @param extra 附加 props
 */
function mountField(shape: Twin2dShape, extra: Record<string, unknown> = {}) {
  return mount(GeometryField, { props: { modelValue: shape, ...extra } })
}

/** GeometryField 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 读取最近一次回写的几何对象。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): Twin2dShape {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回几何')
  return events[events.length - 1]?.[0] as Twin2dShape
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证五档几何类型选项与切换默认值。 */
describe('五档几何', () => {
  /** 验证几何下拉包含全部五种类型。 */
  it('五档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountField(PATH),
      '几何',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_SHAPE_KINDS,
    ])
  })

  /** 验证切换到矩形时具备正数宽高默认值。 */
  it('换档取的是看得见的初值', () => {
    const wrapper = mountField(PATH)

    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'rect')
    const shape = lastWrite(wrapper)

    expect(shape.kind === 'rect' ? shape.w : 0).toBeGreaterThan(0)
    expect(shape.kind === 'rect' ? shape.h : 0).toBeGreaterThan(0)
  })

  /** 验证不同坐标口径下新几何使用对应默认尺寸。 */
  it('归一档的新几何按整只盒算，像素档按二十四像素算', () => {
    const unit = mountField(PATH, { coord: 'unit' })
    const px = mountField(PATH, { coord: 'px' })

    selectBy(unit, '几何').vm.$emit('update:modelValue', 'rect')
    selectBy(px, '几何').vm.$emit('update:modelValue', 'rect')

    expect(lastWrite(unit)).toMatchObject({ w: 1 })
    expect(lastWrite(px)).toMatchObject({ w: 24 })
  })

  /** 验证切换到折线时自带三个默认点且处于闭合状态。 */
  it('换成折线时自带三个点且闭合', () => {
    const wrapper = mountField(PATH)

    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'poly')
    const shape = lastWrite(wrapper)

    expect(shape.kind === 'poly' ? shape.points : []).toHaveLength(3)
    expect(shape).toMatchObject({ closed: true })
  })

  /** 验证切换到路径时生成默认路径指令。 */
  it('换成路径时的 d 是提笔加一段连线', () => {
    const wrapper = mountField(RECT)

    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'path')

    expect(lastWrite(wrapper)).toEqual({ kind: 'path', d: 'M 0 0 L 1 1' })
  })

  /** 验证切换到当前档位或未知档位时不触发回写。 */
  it('换成同一档与认不出的档位都不写回', () => {
    const wrapper = mountField(RECT)

    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'rect')
    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证坐标口径下拉选项与切换契约。 */
describe('坐标口径', () => {
  /** 验证未传入坐标口径时不渲染对应下拉。 */
  it('不给这一档时面板上就没有它', () => {
    expect(mountField(RECT).find('[data-test="geometry-coord"]').exists()).toBe(
      false,
    )
  })

  /** 验证坐标口径下拉包含全部口径选项。 */
  it('两档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountField(RECT, { coord: 'unit' }),
      '坐标口径',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_VEC_COORDS,
    ])
  })

  /** 验证切换坐标口径仅回写口径而不改动几何数值。 */
  it('换口径只换口径，一个数都不动', () => {
    const wrapper = mountField(RECT, { coord: 'unit' })

    selectBy(wrapper, '坐标口径').vm.$emit('update:modelValue', 'px')

    expect(wrapper.emitted('update:coord')).toEqual([['px']])
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证切换相同或未知口径时不触发回写。 */
  it('换成同一档与认不出的档位都不写回', () => {
    const wrapper = mountField(RECT, { coord: 'px' })

    selectBy(wrapper, '坐标口径').vm.$emit('update:modelValue', 'px')
    selectBy(wrapper, '坐标口径').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:coord')).toBeUndefined()
  })

  /** 验证面板展示坐标系切换提示文案。 */
  it('面板上写明这是换坐标系', () => {
    const wrapper = mountField(RECT, { coord: 'unit' })

    expect(wrapper.find('[data-test="geometry-coord-hint"]').text()).toContain(
      '换的是坐标系',
    )
  })
})

/** 验证路径与折线编辑、校验及同步契约。 */
describe('路径与折线', () => {
  /** 验证路径指令保留原始空白写回。 */
  it('路径的 d 原样写回，不去空白', async () => {
    const wrapper = mountField(PATH)

    await wrapper.find('[data-test="geometry-d"]').setValue('M 0 0 ')

    expect(lastWrite(wrapper)).toEqual({ kind: 'path', d: 'M 0 0 ' })
  })

  /** 验证空白路径指令展示错误提示。 */
  it('空 d 当场标红', () => {
    const wrapper = mountField({ kind: 'path', d: '  ' })

    expect(wrapper.text()).toContain('整段丢掉')
  })

  /** 验证折线点串解析后正确写回。 */
  it('折线点逐键解析后写回', async () => {
    const wrapper = mountField(POLY)

    await wrapper.find('[data-test="geometry-points"]').setValue('0,0 2,2 4,0')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'poly',
      points: [
        [0, 0],
        [2, 2],
        [4, 0],
      ],
      closed: false,
    })
  })

  /** 验证折线点数不足两个时不回写并展示错误提示。 */
  it('点不够两个时不写回且当场标红', async () => {
    const wrapper = mountField(POLY)

    await wrapper.find('[data-test="geometry-points"]').setValue('0,0')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('至少两个点')
  })

  /** 验证输入期间保留原文并在失焦时恢复为文档值。 */
  it('框里留用户敲的原文，失焦才拨回文档里的值', async () => {
    const wrapper = mountField(POLY)
    const box = wrapper.find('[data-test="geometry-points"]')

    await box.setValue('0,0 2,2 ')
    expect((box.element as HTMLInputElement).value).toBe('0,0 2,2 ')

    await box.trigger('focusout')
    expect((box.element as HTMLInputElement).value).toBe('0,0 1,1')
  })

  /** 验证切换闭合状态保留原有点序列。 */
  it('闭合是一个开关，点串留着', async () => {
    const wrapper = mountField(POLY)

    await wrapper.find('[data-test="geometry-closed"] input').setValue(true)

    expect(lastWrite(wrapper)).toEqual({ ...POLY, closed: true })
  })

  /** 验证输入框失焦触发 blur 事件。 */
  it('失焦时回抛一次 blur 收段', async () => {
    const wrapper = mountField(POLY)

    await wrapper.find('[data-test="geometry-points"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })

  /** 验证聚焦几何下拉切换到折线时立即回显初始点串。 */
  it('焦点在几何下拉上切到折线时，折线点框立即回显初始三点且不标红', async () => {
    const wrapper = mountField(RECT)

    await wrapper.find('[data-test="geometry-kind"]').trigger('focusin')
    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'poly')
    await wrapper.setProps({ modelValue: lastWrite(wrapper) })

    const box = wrapper.find('[data-test="geometry-points"]')
    expect((box.element as HTMLInputElement).value).toBe('0,1 0.5,0 1,1')
    expect(wrapper.text()).not.toContain('至少两个点')
  })

  /** 验证聚焦取点按钮期间画布回流点序列时同步更新折线点框。 */
  it('焦点在取点按钮上且画布持续落点时，折线点框实时同步最新点序列', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.find('[data-test="geometry-pick-end"]').trigger('focusin')
    await wrapper.setProps({
      picked: [
        [0, 0.5],
        [0.5, 0],
        [1, 0.5],
      ],
    })
    await wrapper.setProps({ modelValue: lastWrite(wrapper) })

    const box = wrapper.find('[data-test="geometry-points"]')
    expect((box.element as HTMLInputElement).value).toBe('0,0.5 0.5,0 1,0.5')
  })
})

/** 验证矩形、椭圆与线段的数值输入框行为。 */
describe('数字格子', () => {
  /** 验证矩形属性修改后正确写回。 */
  it('矩形五格各写各的', async () => {
    const wrapper = mountField(RECT)

    await wrapper.find('[data-test="geometry-w"]').setValue('9')

    expect(lastWrite(wrapper)).toEqual({ ...RECT, w: 9 })
  })

  /** 验证椭圆属性修改后正确写回。 */
  it('椭圆四格各写各的', async () => {
    const wrapper = mountField(ELLIPSE)

    await wrapper.find('[data-test="geometry-ry"]').setValue('0.75')

    expect(lastWrite(wrapper)).toEqual({ ...ELLIPSE, ry: 0.75 })
  })

  /** 验证线段属性修改后正确写回。 */
  it('线段四格各写各的', async () => {
    const wrapper = mountField(LINE)

    await wrapper.find('[data-test="geometry-x2"]').setValue('3')

    expect(lastWrite(wrapper)).toEqual({ ...LINE, x2: 3 })
  })

  /** 验证清空数值输入框时不触发回写。 */
  it('框清空时不写回', async () => {
    const wrapper = mountField(RECT)

    await wrapper.find('[data-test="geometry-w"]').setValue('')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证路径与折线不渲染数值输入框。 */
  it('路径与折线两档没有数字格子', () => {
    expect(mountField(PATH).find('[data-test="geometry-x"]').exists()).toBe(
      false,
    )
    expect(mountField(POLY).find('[data-test="geometry-w"]').exists()).toBe(
      false,
    )
  })
})

/** 验证画布交互取点按钮与点序列回填契约。 */
describe('在画布上取点', () => {
  /** 验证未开启取点能力时隐藏取点按钮。 */
  it('装配层没说接得住时这个键根本不出现', () => {
    expect(mountField(POLY).find('[data-test="geometry-pick"]').exists()).toBe(
      false,
    )
  })

  /** 验证不支持取点的几何类型隐藏取点按钮。 */
  it('三种画不了折点的几何上也没有这个键', () => {
    const wrapper = mountField(RECT, { canPick: true })

    expect(wrapper.find('[data-test="geometry-pick"]').exists()).toBe(false)
  })

  /** 验证折线点击取点按钮发出对应类型请求。 */
  it('按下去只出请求，带着这一段几何是哪一种', async () => {
    const wrapper = mountField(POLY, { canPick: true })

    await wrapper.find('[data-test="geometry-pick"]').trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['poly']])
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证路径点击取点按钮发出路径类型请求。 */
  it('路径那一档请求的目标是路径', async () => {
    const wrapper = mountField(PATH, { canPick: true })

    await wrapper.find('[data-test="geometry-pick"]').trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['path']])
  })

  /** 验证取点进行中显示结束按钮与已取点数。 */
  it('取点中改成结束键，并数着已经取了几个点', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.setProps({ picked: [[1, 1]] })

    expect(wrapper.find('[data-test="geometry-pick"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="geometry-pick-end"]').text()).toContain(
      '已取 1 点',
    )
  })

  /** 验证点击结束按钮仅触发 pickEnd 事件。 */
  it('结束键只出请求，不碰几何', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.find('[data-test="geometry-pick-end"]').trigger('click')

    expect(wrapper.emitted('pickEnd')).toHaveLength(1)
  })

  /** 验证取点达到两个后写入折线几何。 */
  it('取回来的点够两个就写进折线', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.setProps({
      picked: [
        [0, 0],
        [3, 4],
      ],
    })

    expect(lastWrite(wrapper)).toEqual({
      kind: 'poly',
      points: [
        [0, 0],
        [3, 4],
      ],
      closed: false,
    })
  })

  /** 验证取点达到两个后拼接写入路径指令。 */
  it('取回来的点在路径那一档拼成提笔加连线', async () => {
    const wrapper = mountField(PATH, { canPick: true, picked: [] })

    await wrapper.setProps({
      picked: [
        [0, 0],
        [3, 4],
      ],
    })

    expect(lastWrite(wrapper)).toEqual({ kind: 'path', d: 'M 0 0 L 3 4' })
  })

  /** 验证仅取到一个点时不回写几何。 */
  it('只取到一个点时一个字都不写回', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.setProps({ picked: [[0, 0]] })

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证退出取点模式时触发 blur 事件收段。 */
  it('画布退出取点模式时收一次段', async () => {
    const wrapper = mountField(POLY, { canPick: true, picked: [] })

    await wrapper.setProps({ picked: null })

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
