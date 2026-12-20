/** @fileoverview TransitionField 过渡配置编辑字段组件单元测试，验证属性勾选、时长、缓动消毒与失焦事件契约。 */
import { TWIN_2D_TRANSITION_PROPS } from '@dt/twin2d'
import type { Twin2dTransition } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TransitionField from '@/pages/Twin2dEditor/components/fields/TransitionField.vue'

/**
 * 挂载 TransitionField 测试实例。
 * @param value 初始过渡配置
 */
function mountField(value: Twin2dTransition | null) {
  return mount(TransitionField, { props: { modelValue: value } })
}

/** TransitionField 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取指定过渡属性对应的复选框。
 * @param wrapper 组件挂载封装
 * @param prop 过渡属性名
 */
function box(wrapper: Wrapper, prop: string) {
  return wrapper.find(`[data-test="transition-prop-${prop}"] input`)
}

/**
 * 读取最近一次回写的过渡配置。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): Twin2dTransition | null {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回过渡')
  return events[events.length - 1]?.[0] as Twin2dTransition | null
}

// 示例单项过渡配置
const ONE: Twin2dTransition = {
  props: ['opacity'],
  durationMs: 180,
  easing: 'ease',
}

/** 验证过渡属性复选框的渲染与开关逻辑。 */
describe('六档属性名', () => {
  /** 验证全部过渡属性复选框均已渲染。 */
  it('六档一档不少', () => {
    const wrapper = mountField(null)

    for (const prop of TWIN_2D_TRANSITION_PROPS) {
      expect(
        wrapper.find(`[data-test="transition-prop-${prop}"]`).exists(),
      ).toBe(true)
    }
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(
      TWIN_2D_TRANSITION_PROPS.length,
    )
  })

  /** 验证从空配置勾选属性时补齐默认时长与缓动。 */
  it('从没配过渡勾上一档，其余取值由归一化补', async () => {
    const wrapper = mountField(null)

    await box(wrapper, 'transform').setValue(true)

    expect(lastWrite(wrapper)).toEqual({
      props: ['transform'],
      durationMs: 180,
      easing: 'ease',
    })
  })

  /** 验证新增勾选属性时保持标准属性顺序。 */
  it('再勾一档时按闭合表的次序收，不按勾选顺序', async () => {
    const wrapper = mountField(ONE)

    await box(wrapper, 'transform').setValue(true)

    expect(lastWrite(wrapper)?.props).toEqual(['transform', 'opacity'])
  })

  /** 验证取消最后一个属性时回写 null。 */
  it('取消最后一档就落成没配过渡', async () => {
    const wrapper = mountField(ONE)

    await box(wrapper, 'opacity').setValue(false)

    expect(lastWrite(wrapper)).toBeNull()
  })

  /** 验证未配置过渡时展示提示并隐藏时长输入框。 */
  it('没配过渡时只说明后果，不摆时长与缓动', () => {
    const wrapper = mountField(null)

    expect(wrapper.find('[data-test="transition-off-hint"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="transition-duration"]').exists()).toBe(
      false,
    )
  })
})

/** 验证过渡时长与缓动函数的输入及消毒契约。 */
describe('时长与缓动', () => {
  /** 验证修改时长回写新毫秒数。 */
  it('时长写回', async () => {
    const wrapper = mountField(ONE)

    await wrapper.find('[data-test="transition-duration"]').setValue('320')

    expect(lastWrite(wrapper)).toEqual({ ...ONE, durationMs: 320 })
  })

  /** 验证清空时长时回落至默认时长。 */
  it('时长清空落回缺省', async () => {
    const wrapper = mountField({ ...ONE, durationMs: 400 })

    await wrapper.find('[data-test="transition-duration"]').setValue('')

    expect(lastWrite(wrapper)?.durationMs).toBe(180)
  })

  /** 验证合法缓动表达式原样写回。 */
  it('缓动原样写回', async () => {
    const wrapper = mountField(ONE)

    await wrapper
      .find('[data-test="transition-easing"]')
      .setValue('cubic-bezier(0.4, 0, 0.2, 1)')

    expect(lastWrite(wrapper)?.easing).toBe('cubic-bezier(0.4, 0, 0.2, 1)')
  })

  /** 验证非法缓动值被消毒并在失焦时恢复显示。 */
  it('缓动里的外链被拒，写回缺省且失焦时框跟着拨回', async () => {
    const wrapper = mountField(ONE)
    const easing = wrapper.find('[data-test="transition-easing"]')

    await easing.setValue('url(a.css)')
    expect(lastWrite(wrapper)?.easing).toBe('ease')

    await wrapper.find('div').trigger('focusout')

    expect((easing.element as HTMLInputElement).value).toBe('ease')
  })

  /** 验证外部属性更新时同步缓动输入框。 */
  it('外部换值时缓动框跟着换', async () => {
    const wrapper = mountField(ONE)

    await wrapper.setProps({ modelValue: { ...ONE, easing: 'linear' } })

    expect(
      (
        wrapper.find('[data-test="transition-easing"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('linear')
  })
})

/** 验证组件失焦事件触发行为。 */
describe('合并撤销的出口', () => {
  /** 验证焦点离开组件时触发 blur 事件。 */
  it('焦点离开时抛 blur', async () => {
    const wrapper = mountField(ONE)

    await wrapper.find('div').trigger('focusin')
    await wrapper.find('div').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
