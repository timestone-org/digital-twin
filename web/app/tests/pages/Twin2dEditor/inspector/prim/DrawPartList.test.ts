/** @fileoverview 手绘笔画列表编辑组件契约测试，覆盖增删、调序、几何与样式编辑及失焦事件。 */
import type { Twin2dDrawPart } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DrawPartList from '@/pages/Twin2dEditor/components/inspector/prim/DrawPartList.vue'

/**
 * 构造用于测试的手绘笔画数据。
 * @param over 覆盖默认字段的属性对象
 */
function part(over: Partial<Twin2dDrawPart> = {}): Twin2dDrawPart {
  return {
    shape: { kind: 'line', x1: 0, y1: 24, x2: 48, y2: 24 },
    fill: { kind: 'none' },
    strokes: [],
    ...over,
  }
}

/**
 * 挂载手绘笔画列表编辑组件。
 * @param rows 初始笔画列表
 * @param span 画幅跨度尺寸
 */
function mountList(rows: readonly Twin2dDrawPart[] = [part()], span = 48) {
  return mount(DrawPartList, { props: { modelValue: rows, span } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 获取组件最近一次向外写回的笔画列表。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dDrawPart[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回手绘')
  return events[events.length - 1]?.[0] as readonly Twin2dDrawPart[]
}

/** 验证手绘笔画增删与空列表提示契约。 */
describe('增删', () => {
  /** 验证笔画列表为空时展示错误提示。 */
  it('一笔都没有时当场标红', () => {
    const wrapper = mountList([])

    expect(wrapper.find('[data-test="draw-empty"]').exists()).toBe(true)
  })

  /** 验证存在笔画时不展示空列表错误提示。 */
  it('有一笔时不标红', () => {
    expect(mountList().find('[data-test="draw-empty"]').exists()).toBe(false)
  })

  /** 验证新增笔画会按给定画幅初始化并包含可见描边。 */
  it('新一笔照着画幅铺开且带一遍描边', async () => {
    const wrapper = mountList([], 64)

    await wrapper.find('[data-test="draw-add"]').trigger('click')
    const one = lastWrite(wrapper)[0]

    expect(one?.shape).toMatchObject({ kind: 'line', x2: 64 })
    expect(one?.strokes[0]?.width).toBeGreaterThan(0)
  })

  /** 验证未提供画幅时新增笔画使用默认图标尺寸。 */
  it('不给画幅时按内置图标那一档铺开', async () => {
    const wrapper = mount(DrawPartList, { props: { modelValue: [] } })

    await wrapper.find('[data-test="draw-add"]').trigger('click')
    const events = wrapper.emitted('update:modelValue')
    const rows = events?.[0]?.[0] as readonly Twin2dDrawPart[]

    expect(rows[0]?.shape).toMatchObject({ kind: 'line', x2: 48 })
  })

  /** 验证删除操作仅移除指定索引的笔画。 */
  it('删掉的是被点名的那一笔', async () => {
    const wrapper = mountList([
      part(),
      part({ fill: { kind: 'color', color: 'red' } }),
    ])

    await wrapper.find('[data-test="draw-remove-0"]').trigger('click')

    expect(lastWrite(wrapper)).toHaveLength(1)
    expect(lastWrite(wrapper)[0]?.fill).toEqual({ kind: 'color', color: 'red' })
  })
})

/** 验证手绘笔画顺序调整与按钮禁用契约。 */
describe('调序', () => {
  /** 验证相同内容笔画调序后控件实例随原笔画移动。 */
  it('两笔内容相同时，调序仍把控件随原笔移动', async () => {
    const wrapper = mountList([part(), part()])
    const original = wrapper.get('[data-test="draw-part-1"]').element

    await wrapper.get('[data-test="draw-up-1"]').trigger('click')
    await wrapper.setProps({ modelValue: lastWrite(wrapper) })

    expect(wrapper.get('[data-test="draw-part-0"]').element).toBe(original)
  })

  /** 验证上移操作会与上一笔交换位置。 */
  it('上移与相邻那一笔对调', async () => {
    const wrapper = mountList([
      part(),
      part({ fill: { kind: 'color', color: 'red' } }),
    ])

    await wrapper.find('[data-test="draw-up-1"]').trigger('click')

    expect(lastWrite(wrapper)[0]?.fill).toEqual({ kind: 'color', color: 'red' })
  })

  /** 验证下移操作会与下一笔交换位置。 */
  it('下移与相邻那一笔对调', async () => {
    const wrapper = mountList([
      part(),
      part({ fill: { kind: 'color', color: 'red' } }),
    ])

    await wrapper.find('[data-test="draw-down-0"]').trigger('click')

    expect(lastWrite(wrapper)[0]?.fill).toEqual({ kind: 'color', color: 'red' })
  })

  /** 验证首笔上移与末笔下移按钮处于禁用状态。 */
  it('第一笔上移与最后一笔下移都禁用', () => {
    const wrapper = mountList([part(), part()])

    expect(
      wrapper.find('[data-test="draw-up-0"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[data-test="draw-down-1"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 验证单笔几何、填充与描边属性编辑契约。 */
describe('改一笔', () => {
  /** 验证几何参数修改会写回对应笔画。 */
  it('几何写回那一笔', async () => {
    const wrapper = mountList()

    await wrapper
      .find('[data-test="draw-part-0"] [data-test="geometry-x2"]')
      .setValue('30')

    expect(lastWrite(wrapper)[0]?.shape).toMatchObject({ x2: 30 })
  })

  /** 验证连续修改几何字段时保持原输入框元素不变。 */
  it('逐键修改几何时保留原输入框', async () => {
    const wrapper = mountList()
    const geometry = wrapper.get('[data-test="geometry-x2"]')
    const original = geometry.element

    await geometry.setValue('30')
    await wrapper.setProps({ modelValue: lastWrite(wrapper) })

    expect(wrapper.get('[data-test="geometry-x2"]').element).toBe(original)
  })

  /** 验证填充色修改会写回对应笔画并经过安全校验。 */
  it('填充写回那一笔', async () => {
    const wrapper = mountList([part({ fill: { kind: 'color', color: 'red' } })])

    await wrapper
      .find('[data-test="draw-part-0"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper)[0]?.fill).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })

  /** 验证描边新增会写回对应笔画的描边列表。 */
  it('描边写回那一笔', async () => {
    const wrapper = mountList()

    await wrapper
      .find('[data-test="draw-part-0"] [data-test="stroke-add"]')
      .trigger('click')

    expect(lastWrite(wrapper)[0]?.strokes).toHaveLength(1)
  })

  /** 验证界面展示坐标采用 viewBox 像素单位的说明。 */
  it('坐标是 viewBox 像素这件事写在面上', () => {
    expect(mountList().text()).toContain('viewBox 像素')
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证子输入框失焦会向外发出 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountList()

    await wrapper.find('[data-test="geometry-x2"]').trigger('focusout')

    expect((wrapper.emitted('blur') ?? []).length).toBeGreaterThan(0)
  })
})
