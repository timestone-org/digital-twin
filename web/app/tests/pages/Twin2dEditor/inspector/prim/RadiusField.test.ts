/** @fileoverview 圆角属性编辑组件契约测试，覆盖三种形态识别、互换取值转换、四角独立编辑与失焦事件。 */
import type { Twin2dRadius } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import RadiusField from '@/pages/Twin2dEditor/components/inspector/prim/RadiusField.vue'

/**
 * 挂载圆角属性编辑组件。
 * @param modelValue 初始圆角值
 */
function mountField(modelValue: Twin2dRadius) {
  return mount(RadiusField, { props: { modelValue } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取组件最近一次向外写回的圆角值。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dRadius {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回圆角')
  return events[events.length - 1]?.[0] as Twin2dRadius
}

/**
 * 获取圆角形态下拉选择器组件。
 * @param wrapper 组件挂载包装器
 */
function form(wrapper: Wrapper) {
  return wrapper.getComponent(DtSelect)
}

/** 验证不同圆角值对应的形态识别契约。 */
describe('认形', () => {
  /** 验证单数值识别为统一圆角形态。 */
  it('数是一个数那一形', () => {
    expect(form(mountField(6)).props('modelValue')).toBe('one')
  })

  /** 验证四元组识别为四角独立形态。 */
  it('四元组是四角那一形', () => {
    expect(form(mountField([1, 2, 3, 4])).props('modelValue')).toBe('corners')
  })

  /** 验证药丸关键字识别为药丸形态。 */
  it('药丸自成一形', () => {
    expect(form(mountField('pill')).props('modelValue')).toBe('pill')
  })
})

/** 验证圆角形态互换与默认值转换契约。 */
describe('换形', () => {
  /** 验证统一圆角切换为四角独立时四角使用相同数值。 */
  it('一个数换四角时四角同值', () => {
    const wrapper = mountField(6)

    form(wrapper).vm.$emit('update:modelValue', 'corners')

    expect(lastWrite(wrapper)).toEqual([6, 6, 6, 6])
  })

  /** 验证四角独立切换为统一圆角时取左上角数值。 */
  it('四角换一个数时取左上角', () => {
    const wrapper = mountField([8, 2, 2, 2])

    form(wrapper).vm.$emit('update:modelValue', 'one')

    expect(lastWrite(wrapper)).toBe(8)
  })

  /** 验证药丸切换为统一圆角时从零起步。 */
  it('药丸换一个数时从 0 起步', () => {
    const wrapper = mountField('pill')

    form(wrapper).vm.$emit('update:modelValue', 'one')

    expect(lastWrite(wrapper)).toBe(0)
  })

  /** 验证药丸切换为四角独立时四角均从零起步。 */
  it('药丸换四角时四角都从 0 起步', () => {
    const wrapper = mountField('pill')

    form(wrapper).vm.$emit('update:modelValue', 'corners')

    expect(lastWrite(wrapper)).toEqual([0, 0, 0, 0])
  })

  /** 验证切换为药丸形态写回 pill 字符串。 */
  it('换药丸写回药丸', () => {
    const wrapper = mountField(6)

    form(wrapper).vm.$emit('update:modelValue', 'pill')

    expect(lastWrite(wrapper)).toBe('pill')
  })

  /** 验证重复选择当前形态不触发写回。 */
  it('换成本来那一形什么都不写', () => {
    const wrapper = mountField(6)

    form(wrapper).vm.$emit('update:modelValue', 'one')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证非法形态枚举值不触发写回。 */
  it('认不出的形什么都不写', () => {
    const wrapper = mountField(6)

    form(wrapper).vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证圆角数值编辑、输入显隐与失焦事件契约。 */
describe('改值', () => {
  /** 验证统一圆角形态可直接写回新数值。 */
  it('一个数那一形直接写回', async () => {
    const wrapper = mountField(6)

    await wrapper.find('[data-test="radius-one"]').setValue('10')

    expect(lastWrite(wrapper)).toBe(10)
  })

  /** 验证四角按左上、右上、右下、左下顺序写回。 */
  it('四角各写各的，次序是 tl / tr / br / bl', async () => {
    const wrapper = mountField([0, 0, 0, 0])

    await wrapper.find('[data-test="radius-corner-2"]').setValue('5')

    expect(lastWrite(wrapper)).toEqual([0, 0, 5, 0])
  })

  /** 验证修改任意单个角仅更新对应下标位置。 */
  it('四角逐角各写各的', async () => {
    const wrapper = mountField([1, 2, 3, 4])

    await wrapper.find('[data-test="radius-corner-0"]').setValue('9')
    expect(lastWrite(wrapper)).toEqual([9, 2, 3, 4])

    await wrapper.find('[data-test="radius-corner-1"]').setValue('9')
    expect(lastWrite(wrapper)).toEqual([1, 9, 3, 4])

    await wrapper.find('[data-test="radius-corner-3"]').setValue('9')
    expect(lastWrite(wrapper)).toEqual([1, 2, 3, 9])
  })

  /** 验证药丸形态不渲染数值输入框。 */
  it('药丸那一形不摆数字格', () => {
    const wrapper = mountField('pill')

    expect(wrapper.find('[data-test="radius-one"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="radius-corner-0"]').exists()).toBe(false)
  })

  /** 验证失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountField(6)

    await wrapper.find('div').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
