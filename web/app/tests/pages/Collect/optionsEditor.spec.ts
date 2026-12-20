/** @fileoverview 连接参数键值编辑器的空态展示、行增删、提交过滤与重复键提示契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import OptionsEditor from '@/pages/Collect/components/OptionsEditor.vue'

/**
 * 挂载参数编辑器组件。
 * @param modelValue 初始键值参数映射
 */
function render(modelValue: Record<string, string> = {}) {
  return mount(OptionsEditor, { props: { modelValue } })
}

/** 空态展示与显隐切换行为。 */
describe('空态', () => {
  /** 验证无参数时展示单行且不含图标的行内空态。 */
  it('没有参数时给行内空态：单行、不带图标', () => {
    const empty = render().get('.dt-empty--inline')

    expect(empty.text()).toContain('暂无连接参数')
    expect(empty.find('svg').exists()).toBe(false)
  })

  /** 验证存在参数时不展示空态。 */
  it('有参数时不摆空态', () => {
    expect(render({ cert_path: '/a' }).find('.dt-empty--inline').exists()).toBe(
      false,
    )
  })

  /** 验证增删唯一行时空态随之收起与恢复。 */
  it('添加一行后空态收起，删掉唯一一行空态回来', async () => {
    const wrapper = render()
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('添加参数'))
    if (!add) throw new Error('没有「添加参数」键')

    await add.trigger('click')
    expect(wrapper.find('.dt-empty--inline').exists()).toBe(false)

    await wrapper.get('button[aria-label="删除这一行"]').trigger('click')
    expect(wrapper.find('.dt-empty--inline').exists()).toBe(true)
  })
})

/** 提交数据过滤规则。 */
describe('提交口径', () => {
  /** 验证空键参数行在提交时被丢弃。 */
  it('键为空的行整行丢掉，不提交一个空键', async () => {
    const wrapper = render()
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('添加参数'))
    await add?.trigger('click')

    const inputs = wrapper.findAll('input')
    await inputs[1]?.setValue('孤零零的值')
    await inputs[1]?.trigger('blur')

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{}])
  })
})

/** 删除中间行时的输入绑定保持行为。 */
describe('删中间一行', () => {
  /** 验证删除中间行后其余行的输入值与节点归属保持对应。 */
  it('⚠ 删掉中间那行后，其余行的输入框仍各归各位（键不按下标）', async () => {
    const wrapper = render({ a: '1', b: '2', c: '3' })
    const before = wrapper.findAll('input')[5]?.element
    await wrapper
      .findAll('button[aria-label="删除这一行"]')[1]
      ?.trigger('click')
    const inputs = wrapper.findAll('input')
    expect(
      inputs.map((one) => (one.element as HTMLInputElement).value),
    ).toEqual(['a', '1', 'c', '3'])
    expect(inputs[3]?.element).toBe(before)
  })
})

/** 同名参数校验提示。 */
describe('同名参数', () => {
  /** 验证输入重复参数名时给出就地提示。 */
  it('两行写了同一个参数名时就地提示，不静默只留最后一行', async () => {
    const wrapper = render({ a: '1' })
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('添加参数'))
    await add?.trigger('click')
    const key = wrapper.findAll('input')[2]
    await key?.setValue('a')
    await key?.trigger('blur')
    expect(wrapper.text()).toContain('参数名「a」重复')
  })
})
