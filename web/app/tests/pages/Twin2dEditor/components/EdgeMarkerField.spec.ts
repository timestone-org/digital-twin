/**
 * @fileoverview 2D 边端点标记控件组件测试，覆盖标记类型切换、参数更新、空值兜底与失焦通知。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { DtCheckbox, DtNumberInput, DtSelect } from '@dt/ui'
import type { Twin2dEdgeMarker } from '@dt/twin2d'

import EdgeMarkerField from '@/pages/Twin2dEditor/components/fields/EdgeMarkerField.vue'

/** 验证边端点标记字段的档位切换与箭头参数编辑。 */
describe('EdgeMarkerField', () => {
  /** 验证在无标记与箭头档位间切换并忽略同档选择。 */
  it('在 none 与 arrow 间切换并忽略同档选择', () => {
    const wrapper = mount(EdgeMarkerField, {
      props: { modelValue: { kind: 'none' }, label: '起点标记' },
    })
    expect(wrapper.findAllComponents(DtNumberInput)).toHaveLength(0)

    const select = wrapper.getComponent(DtSelect)
    select.vm.$emit('update:modelValue', 'none')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    select.vm.$emit('update:modelValue', 'arrow')
    const first = wrapper.emitted('update:modelValue')?.[0]?.[0] as
      Twin2dEdgeMarker | undefined
    expect(first).toMatchObject({ kind: 'arrow', size: 8, filled: true })
  })

  /** 验证箭头档位下各参数编辑、空值兜底与失焦事件。 */
  it('箭头档更新长度、张开半角弧度、不透明度与实心并处理空值兜底与失焦', async () => {
    const arrow: Twin2dEdgeMarker = {
      kind: 'arrow',
      size: 10,
      spread: Math.PI / 6,
      filled: true,
      opacity: 0.8,
    }
    const wrapper = mount(EdgeMarkerField, {
      props: { modelValue: arrow, label: '终点标记' },
    })

    const nums = wrapper.findAllComponents(DtNumberInput)
    expect(nums).toHaveLength(3)
    const [sizeInput, spreadInput, opacityInput] = nums
    if (!sizeInput || !spreadInput || !opacityInput) throw new Error('inputs')
    sizeInput.vm.$emit('update:modelValue', 14)
    sizeInput.vm.$emit('update:modelValue', null)
    spreadInput.vm.$emit('update:modelValue', 45)
    spreadInput.vm.$emit('update:modelValue', null)
    opacityInput.vm.$emit('update:modelValue', 0.5)
    opacityInput.vm.$emit('update:modelValue', null)

    wrapper.getComponent(DtCheckbox).vm.$emit('update:modelValue', false)
    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'none')
    await wrapper.find('div').trigger('focusout')

    const emitted = wrapper.emitted('update:modelValue') ?? []
    /**
     * 按索引获取已抛出的 update:modelValue 载荷。
     * @param index 事件序号
     */
    const payload = (index: number) => emitted[index]?.[0]
    expect(emitted).toHaveLength(8)
    expect(payload(0)).toMatchObject({ kind: 'arrow', size: 14 })
    expect(payload(2)).toMatchObject({ kind: 'arrow' })
    expect(
      (payload(2) as Twin2dEdgeMarker & { spread: number }).spread,
    ).toBeCloseTo(Math.PI / 4, 5)
    expect(payload(4)).toMatchObject({ kind: 'arrow', opacity: 0.5 })
    expect(payload(6)).toMatchObject({ kind: 'arrow', filled: false })
    expect(payload(7)).toEqual({ kind: 'none' })
    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
