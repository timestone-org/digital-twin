/**
 * @fileoverview 边框字段组件契约测试，覆盖线型、线宽、四边开关校验、颜色消毒与失焦事件转发。
 */
import { TWIN_2D_BORDER_STYLES } from '@dt/twin2d'
import type { Twin2dBorder } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BorderField from '@/pages/Twin2dEditor/components/inspector/prim/BorderField.vue'

/**
 * 构造边框配置夹具。
 * @param over 需要覆盖的边框字段
 */
function border(over: Partial<Twin2dBorder> = {}): Twin2dBorder {
  return {
    width: 1,
    style: 'solid',
    color: 'currentColor',
    sides: { top: true, right: true, bottom: true, left: true },
    ...over,
  }
}

/**
 * 挂载边框字段组件。
 * @param value 初始边框配置
 */
function mountField(value: Twin2dBorder = border()) {
  return mount(BorderField, { props: { modelValue: value } })
}

/** 边框字段挂载包装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取最后一次提交的边框对象。
 * @param wrapper 挂好的字段组件
 */
function lastWrite(wrapper: Wrapper): Twin2dBorder {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回边框')
  return events[events.length - 1]?.[0] as Twin2dBorder
}

/** 验证边框线型选项展示、切换与非法值忽略。 */
describe('线型', () => {
  /** 验证线型下拉包含全部预设线型。 */
  it('四档一档不少', () => {
    const options: readonly DtSelectOption[] = mountField()
      .getComponent(DtSelect)
      .props('options')

    expect(options.map((one) => one.value)).toEqual([...TWIN_2D_BORDER_STYLES])
  })

  /** 验证切换线型写回对应取值。 */
  it('选一档写回那一档', () => {
    const wrapper = mountField()

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'dashed')

    expect(lastWrite(wrapper).style).toBe('dashed')
  })

  /** 验证忽略无效线型取值。 */
  it('认不出的档位不写回', () => {
    const wrapper = mountField()

    wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证边框线宽输入、下界夹取与零值提示。 */
describe('线宽', () => {
  /** 验证输入有效线宽数值写回配置。 */
  it('写回新线宽', async () => {
    const wrapper = mountField()

    await wrapper.find('[data-test="border-width"]').setValue('2.5')

    expect(lastWrite(wrapper).width).toBe(2.5)
  })

  /** 验证负数线宽夹取为 0。 */
  it('负线宽夹到 0', async () => {
    const wrapper = mountField()

    await wrapper.find('[data-test="border-width"]').setValue('-3')

    expect(lastWrite(wrapper).width).toBe(0)
  })

  /** 验证线宽为 0 时展示不显示边框提示。 */
  it('线宽 0 时给出「先不画」的说明', () => {
    expect(mountField(border({ width: 0 })).text()).toContain(
      '线宽为 0 时不显示边框',
    )
    expect(mountField().text()).not.toContain('线宽为 0 时不显示边框')
  })
})

/** 验证四条边框边开关编辑与全关警示。 */
describe('四条边', () => {
  /** 验证关闭单条边仅更新对应字段。 */
  it('只改被点名的那一条', async () => {
    const wrapper = mountField()

    await wrapper.find('[data-test="border-side-bottom"] input').setValue(false)

    expect(lastWrite(wrapper).sides).toEqual({
      top: true,
      right: true,
      bottom: false,
      left: true,
    })
  })

  /** 验证四条边全部关闭时显示警示提示。 */
  it('全不勾时当场标红', () => {
    const none = { top: false, right: false, bottom: false, left: false }

    const wrapper = mountField(border({ sides: none }))

    expect(wrapper.find('[data-test="border-none"]').exists()).toBe(true)
  })

  /** 验证至少勾选一条边时不显示警示提示。 */
  it('勾着一条就不标红', () => {
    const one = { top: true, right: false, bottom: false, left: false }

    const wrapper = mountField(border({ sides: one }))

    expect(wrapper.find('[data-test="border-none"]').exists()).toBe(false)
  })
})

/** 验证边框颜色输入的安全消毒行为。 */
describe('颜色', () => {
  /** 验证非法外链颜色回落至 currentColor。 */
  it('经消毒，外链回落到取自身文字色', async () => {
    const wrapper = mountField()

    await wrapper.find('.dt-color__text input').setValue('url(a.png)')

    expect(lastWrite(wrapper).color).toBe('currentColor')
  })
})

/** 验证边框字段失焦事件转发出口。 */
describe('合并撤销的出口', () => {
  /** 验证失焦向上转发一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountField()

    await wrapper.find('div').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
