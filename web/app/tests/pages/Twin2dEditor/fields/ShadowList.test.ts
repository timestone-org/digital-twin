/** @fileoverview ShadowList 多层阴影列表组件单元测试，验证增删、属性校验、排序与失焦事件契约。 */
import type { Twin2dShadow } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ShadowList from '@/pages/Twin2dEditor/components/fields/ShadowList.vue'

/**
 * 构造示例阴影项。
 * @param over 覆盖默认字段的取值
 */
function shadow(over: Partial<Twin2dShadow> = {}): Twin2dShadow {
  return {
    id: 's1',
    inset: false,
    x: 0,
    y: 0,
    blur: 0,
    spread: 0,
    color: 'currentColor',
    ...over,
  }
}

/**
 * 挂载 ShadowList 测试实例。
 * @param rows 初始阴影列表
 */
function mountList(rows: readonly Twin2dShadow[]) {
  return mount(ShadowList, { props: { modelValue: rows, hint: '还没有阴影' } })
}

/** ShadowList 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取最近一次回写的阴影列表。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dShadow[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回阴影表')
  return events[events.length - 1]?.[0] as readonly Twin2dShadow[]
}

/** 验证阴影层的空态、新增与删除行为。 */
describe('增删', () => {
  /** 验证空列表渲染说明与新增按钮。 */
  it('空表时只给说明与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.text()).toContain('还没有阴影')
    expect(wrapper.find('[data-test="shadow-add"]').exists()).toBe(true)
  })

  /** 验证新增阴影追加至末尾并带可见默认偏移与模糊。 */
  it('新增一层落在末尾且落地就看得见', async () => {
    const wrapper = mountList([shadow()])

    await wrapper.find('[data-test="shadow-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(2)
    expect(rows[1]?.y).toBeGreaterThan(0)
    expect(rows[1]?.blur).toBeGreaterThan(0)
  })

  /** 验证新增阴影生成不冲突的唯一 ID。 */
  it('新层的 id 不与已有的重名', async () => {
    const wrapper = mountList([shadow({ id: 'shadow-aaaaaa' })])

    await wrapper.find('[data-test="shadow-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows[1]?.id).not.toBe('shadow-aaaaaa')
    expect(rows[1]?.id).not.toBe('')
  })

  /** 验证删除操作仅移除目标阴影层。 */
  it('删除只删被点名的那一层', async () => {
    const wrapper = mountList([shadow(), shadow({ id: 's2' })])

    await wrapper.find('[data-test="shadow-remove-s1"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['s2'])
  })
})

/** 验证阴影属性编辑与合法性校验。 */
describe('改值', () => {
  /** 验证内外阴影开关仅影响目标阴影层。 */
  it('内外阴影是一个开关，只改被点名的那一层', async () => {
    const wrapper = mountList([shadow(), shadow({ id: 's2' })])

    await wrapper.find('[data-test="shadow-inset-s2"] input').setValue(true)
    const rows = lastWrite(wrapper)

    expect(rows[1]?.inset).toBe(true)
    expect(rows[0]?.inset).toBe(false)
  })

  /** 验证偏移与扩散参数各自独立写回。 */
  it('四格几何各写各的', async () => {
    const wrapper = mountList([shadow()])

    await wrapper.find('[data-test="shadow-x-s1"]').setValue('4')
    expect(lastWrite(wrapper)[0]?.x).toBe(4)

    await wrapper.find('[data-test="shadow-spread-s1"]').setValue('-2')
    expect(lastWrite(wrapper)[0]?.spread).toBe(-2)
  })

  /** 验证模糊半径被限制为非负数。 */
  it('模糊夹在非负', async () => {
    const wrapper = mountList([shadow({ blur: 6 })])

    await wrapper.find('[data-test="shadow-blur-s1"]').setValue('-3')

    expect(lastWrite(wrapper)[0]?.blur).toBe(0)
  })

  /** 验证非法阴影颜色被消毒并回落。 */
  it('颜色经消毒，外链回落到取自身文字色', async () => {
    const wrapper = mountList([shadow()])

    await wrapper
      .find('[data-test="shadow-row-s1"] .dt-color__text input')
      .setValue('url(a.png)')

    expect(lastWrite(wrapper)[0]?.color).toBe('currentColor')
  })
})

/** 验证阴影层上下移动排序与边界禁用态。 */
describe('调序', () => {
  /** 验证上移与相邻阴影层交换位置。 */
  it('上移与相邻那层对调', async () => {
    const wrapper = mountList([shadow(), shadow({ id: 's2' })])

    await wrapper.find('[data-test="shadow-up-s2"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['s2', 's1'])
  })

  /** 验证下移与相邻阴影层交换位置。 */
  it('下移与相邻那层对调', async () => {
    const wrapper = mountList([shadow(), shadow({ id: 's2' })])

    await wrapper.find('[data-test="shadow-down-s1"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['s2', 's1'])
  })

  /** 验证首层上移和末层下移按钮处于禁用态。 */
  it('首层上移与末层下移都禁用', () => {
    const wrapper = mountList([shadow(), shadow({ id: 's2' })])

    expect(
      wrapper.find('[data-test="shadow-up-s1"]').attributes('disabled'),
    ).toBeDefined()
    expect(
      wrapper.find('[data-test="shadow-down-s2"]').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 验证颜色输入框失焦事件向外透传。 */
describe('合并撤销的出口', () => {
  /** 验证子颜色格失焦时透传 blur 事件。 */
  it('颜色格失焦时把 blur 转出来', async () => {
    const wrapper = mountList([shadow()])

    await wrapper
      .find('[data-test="shadow-row-s1"] .dt-t2-color')
      .trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
