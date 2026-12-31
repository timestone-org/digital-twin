/** @fileoverview 复杂参数草稿不因其它字段修改而被覆盖。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ParameterField from '@/pages/Modeling/Instance/components/ParameterField.vue'

/** 校验复杂参数字段编辑过程中的草稿保护与重排行为。 */
describe('复杂参数编辑', () => {
  /** 校验同值新引用不会清空尚未完成的 JSON 草稿。 */
  it('同值新对象不能清掉尚未完成的 JSON 草稿', async () => {
    const wrapper = mount(ParameterField, {
      props: {
        field: {
          key: 'columns',
          label: '输入列',
          hint: '',
          kind: 'json',
          options: [],
          required: true,
        },
        value: ['temperature'],
        disabled: false,
      },
    })
    await wrapper.get('textarea').setValue('["temperature",')
    expect(wrapper.text()).toContain('JSON 格式不完整')
    await wrapper.setProps({ value: ['temperature'] })
    expect(wrapper.get('textarea').element.value).toBe('["temperature",')
    expect(wrapper.text()).toContain('JSON 格式不完整')
    await wrapper.get('textarea').setValue('["temperature","load"]')
    expect(wrapper.emitted('change')?.at(-1)).toEqual([['temperature', 'load']])
    expect(wrapper.text()).not.toContain('JSON 格式不完整')
  })

  /** 校验合法 JSON 回传时保留用户当前书写格式。 */
  it('敲出一份合法 JSON 后值回传回来，不把用户的写法重排', async () => {
    const wrapper = mount(ParameterField, {
      props: {
        field: {
          key: 'columns',
          label: '输入列',
          hint: '',
          kind: 'json',
          options: [],
          required: true,
        },
        value: [],
        disabled: false,
      },
    })
    await wrapper.get('textarea').setValue('[1]')
    await wrapper.setProps({ value: [1] })

    expect(wrapper.get('textarea').element.value).toBe('[1]')
  })

  /** 校验外部传入不同值时按新值格式化展示。 */
  it('外部换了一份不同的值时照常重排成新值', async () => {
    const wrapper = mount(ParameterField, {
      props: {
        field: {
          key: 'columns',
          label: '输入列',
          hint: '',
          kind: 'json',
          options: [],
          required: true,
        },
        value: [1],
        disabled: false,
      },
    })
    await wrapper.setProps({ value: [2] })

    expect(wrapper.get('textarea').element.value).toBe(
      JSON.stringify([2], null, 2),
    )
  })
})
