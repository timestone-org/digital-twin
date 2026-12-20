/** @fileoverview 字符串列表输入组件契约测试，覆盖回显拼接、逗号切分规则与焦点保护行为。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import StringListField from '@/pages/Twin2dEditor/components/inspector/prim/StringListField.vue'

/**
 * 挂载字符串列表输入组件。
 * @param modelValue 初始字符串列表
 */
function mountField(modelValue: readonly string[]) {
  return mount(StringListField, { props: { modelValue, label: '名单' } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取组件最近一次向外写回的字符串列表。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): readonly string[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回名单')
  return events[events.length - 1]?.[0] as readonly string[]
}

/** 验证列表值到输入框文本的回显契约。 */
describe('回显', () => {
  /** 验证字符串列表使用逗号加空格拼接回显。 */
  it('用逗号加空格拼回去', () => {
    expect(mountField(['a', 'b']).find('input').element.value).toBe('a, b')
  })
})

/** 验证输入文本切分与空白清理契约。 */
describe('切分', () => {
  /** 验证半角与全角逗号均作为分隔符切分。 */
  it('半角与全角逗号都当分隔', async () => {
    const wrapper = mountField([])

    await wrapper.find('input').setValue('a，b, c')

    expect(lastWrite(wrapper)).toEqual(['a', 'b', 'c'])
  })

  /** 验证切分时保留各段内部空格。 */
  it('不按空白切，段内空格留着', async () => {
    const wrapper = mountField([])

    await wrapper.find('input').setValue('一号 机组, 二号')

    expect(lastWrite(wrapper)).toEqual(['一号 机组', '二号'])
  })

  /** 验证切分后丢弃空字符串段。 */
  it('空段丢掉', async () => {
    const wrapper = mountField([])

    await wrapper.find('input').setValue('a, , b,')

    expect(lastWrite(wrapper)).toEqual(['a', 'b'])
  })
})

/** 验证聚焦草稿保护与失焦回滚契约。 */
describe('焦点', () => {
  /** 验证聚焦编辑期间外部属性变更不覆盖当前输入原文。 */
  it('焦点在里面时外面的值盖不掉正敲着的原文', async () => {
    const wrapper = mountField(['a'])

    await wrapper.find('.dt-t2-list').trigger('focusin')
    await wrapper.find('input').setValue('a, ')
    await wrapper.setProps({ modelValue: ['a'] })

    expect(wrapper.find('input').element.value).toBe('a, ')
  })

  /** 验证失焦时恢复显示已提交值并触发 blur 事件。 */
  it('失焦把框拨回文档里的值并转出一次 blur', async () => {
    const wrapper = mountField(['a'])

    await wrapper.find('.dt-t2-list').trigger('focusin')
    await wrapper.find('input').setValue('a,,')
    await wrapper.find('.dt-t2-list').trigger('focusout')

    expect(wrapper.find('input').element.value).toBe('a')
    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
