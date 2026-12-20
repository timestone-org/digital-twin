/** @fileoverview 长度输入组件契约测试，覆盖数值/百分比/关键字回显、逐键写回校验与焦点保护行为。 */
import type { Twin2dLen } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import LenField from '@/pages/Twin2dEditor/components/inspector/prim/LenField.vue'

/**
 * 挂载长度输入组件。
 * @param modelValue 初始长度值，可为空
 * @param nullable 是否允许输入为空值
 */
function mountField(modelValue: Twin2dLen | null, nullable = false) {
  return mount(LenField, { props: { modelValue, nullable, label: '宽' } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 收集组件发出的全部更新值。
 * @param wrapper 组件挂载包装器
 */
function writes(wrapper: Wrapper): readonly unknown[] {
  return (wrapper.emitted('update:modelValue') ?? []).map((one) => one[0])
}

/** 验证不同形态长度值的回显契约。 */
describe('回显', () => {
  /** 验证数值、百分比与 auto 均按原样回显。 */
  it('三种形都照原样回显', () => {
    expect(mountField(24).find('input').element.value).toBe('24')
    expect(mountField('50%').find('input').element.value).toBe('50%')
    expect(mountField('auto').find('input').element.value).toBe('auto')
  })

  /** 验证可空模式下 null 回显为空输入框。 */
  it('缺席那一档是空框', () => {
    expect(mountField(null, true).find('input').element.value).toBe('')
  })
})

/** 验证用户输入解析与写回契约。 */
describe('写回', () => {
  /** 验证纯数字输入按数值写回。 */
  it('裸数按设计像素收', async () => {
    const wrapper = mountField(24)

    await wrapper.find('input').setValue('36')

    expect(writes(wrapper)).toEqual([36])
  })

  /** 验证百分比与 em 单位输入按原字符串写回。 */
  it('百分比与 em 原样收', async () => {
    const wrapper = mountField(24)

    await wrapper.find('input').setValue('50%')
    await wrapper.find('input').setValue('1.5em')

    expect(writes(wrapper)).toEqual(['50%', '1.5em'])
  })

  /** 验证无法解析的中间输入不会触发写回。 */
  it('解析不出的半截输入不写回', async () => {
    const wrapper = mountField(24)

    await wrapper.find('input').setValue('5e')

    expect(writes(wrapper)).toEqual([])
  })

  /** 验证可空模式下清空输入会写回 null。 */
  it('允许缺席时空框写回缺席', async () => {
    const wrapper = mountField(24, true)

    await wrapper.find('input').setValue('')

    expect(writes(wrapper)).toEqual([null])
  })

  /** 验证不可空模式下清空输入不会触发写回。 */
  it('不允许缺席时空框什么都不写', async () => {
    const wrapper = mountField(24)

    await wrapper.find('input').setValue('')

    expect(writes(wrapper)).toEqual([])
  })
})

/** 验证聚焦与失焦时的草稿保留及回滚契约。 */
describe('焦点', () => {
  /** 验证聚焦编辑期间外部属性变更不会覆盖正在输入的草稿。 */
  it('焦点在里面时外面的值盖不掉正敲着的那半截', async () => {
    const wrapper = mountField(24)

    await wrapper.find('.dt-t2-len').trigger('focusin')
    await wrapper.find('input').setValue('5e')
    await wrapper.setProps({ modelValue: 99 })

    expect(wrapper.find('input').element.value).toBe('5e')
  })

  /** 验证失焦时恢复显示已提交值并触发 blur 事件。 */
  it('失焦把框拨回文档里的值并转出一次 blur', async () => {
    const wrapper = mountField(24)

    await wrapper.find('.dt-t2-len').trigger('focusin')
    await wrapper.find('input').setValue('5e')
    await wrapper.find('.dt-t2-len').trigger('focusout')

    expect(wrapper.find('input').element.value).toBe('24')
    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
