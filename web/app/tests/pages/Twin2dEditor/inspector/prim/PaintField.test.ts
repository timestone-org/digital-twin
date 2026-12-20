/** @fileoverview SVG 上色属性编辑组件契约测试，覆盖三档切换、纯色消毒、悬空渐变引用警示与失焦事件。 */
import { TWIN_2D_PAINT_KINDS } from '@dt/twin2d'
import type { Twin2dPaint } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PaintField from '@/pages/Twin2dEditor/components/inspector/prim/PaintField.vue'

/**
 * 挂载上色属性编辑组件。
 * @param modelValue 初始上色配置
 * @param gradientIds 当前可用的渐变标识列表
 */
function mountField(
  modelValue: Twin2dPaint,
  gradientIds: readonly string[] = [],
) {
  return mount(PaintField, { props: { modelValue, gradientIds } })
}

/** 组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取组件最近一次向外写回的上色配置。
 * @param wrapper 组件挂载包装器
 */
function lastWrite(wrapper: Wrapper): Twin2dPaint {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回上色')
  return events[events.length - 1]?.[0] as Twin2dPaint
}

/**
 * 按 data-test 查找下拉选择器组件。
 * @param wrapper 组件挂载包装器
 * @param test 目标 data-test 标识
 */
function selectAt(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((one) => one.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证三种上色档位及其切换契约。 */
describe('三档', () => {
  /** 验证上色类型下拉包含全部三种档位。 */
  it('一档不少', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField({ kind: 'none' }),
      'paint-kind',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual([...TWIN_2D_PAINT_KINDS])
  })

  /** 验证无可用渐变时禁用渐变选项。 */
  it('一个渐变都没有时渐变那一档禁用', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField({ kind: 'none' }),
      'paint-kind',
    ).props('options')

    expect(options.find((one) => one.value === 'gradient')?.disabled).toBe(true)
  })

  /** 验证存在可用渐变时启用渐变选项。 */
  it('有渐变时那一档放开', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField({ kind: 'none' }, ['g1']),
      'paint-kind',
    ).props('options')

    expect(options.find((one) => one.value === 'gradient')?.disabled).toBe(
      false,
    )
  })

  /** 验证切换为纯色档时赋予默认可见颜色。 */
  it('换纯色时给一档看得见的颜色', () => {
    const wrapper = mountField({ kind: 'none' })

    selectAt(wrapper, 'paint-kind').vm.$emit('update:modelValue', 'color')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })

  /** 验证切换为渐变档时默认选中首个可用渐变。 */
  it('换渐变时落到第一条已建的渐变上', () => {
    const wrapper = mountField({ kind: 'none' }, ['g1', 'g2'])

    selectAt(wrapper, 'paint-kind').vm.$emit('update:modelValue', 'gradient')

    expect(lastWrite(wrapper)).toEqual({ kind: 'gradient', id: 'g1' })
  })

  /** 验证无可用渐变时强制切换渐变会回落为不上色。 */
  it('一个渐变都没有时换渐变落回不上色', () => {
    const wrapper = mountField({ kind: 'color', color: 'red' })

    selectAt(wrapper, 'paint-kind').vm.$emit('update:modelValue', 'gradient')

    expect(lastWrite(wrapper)).toEqual({ kind: 'none' })
  })

  /** 验证重复选择当前档位时不触发写回。 */
  it('换成本来那一档什么都不写', () => {
    const wrapper = mountField({ kind: 'none' })

    selectAt(wrapper, 'paint-kind').vm.$emit('update:modelValue', 'none')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证纯色输入的安全校验契约。 */
describe('颜色', () => {
  /** 验证非法外链颜色值会回落为 currentColor。 */
  it('经消毒，外链回落到取自身文字色', async () => {
    const wrapper = mountField({ kind: 'color', color: 'red' })

    await wrapper.find('.dt-color__text input').setValue('url(a.png)')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })
})

/** 验证渐变引用选择与悬空引用警示契约。 */
describe('渐变引用', () => {
  /** 验证选择其他渐变标识会写回对应引用。 */
  it('挑另一条写回那一条', () => {
    const wrapper = mountField({ kind: 'gradient', id: 'g1' }, ['g1', 'g2'])

    selectAt(wrapper, 'paint-gradient').vm.$emit('update:modelValue', 'g2')

    expect(lastWrite(wrapper)).toEqual({ kind: 'gradient', id: 'g2' })
  })

  /** 验证引用的渐变不存在时展示错误提示。 */
  it('引空了当场标红', () => {
    const wrapper = mountField({ kind: 'gradient', id: 'gone' }, ['g1'])

    expect(selectAt(wrapper, 'paint-gradient').props('error')).toContain(
      '整个不上色',
    )
  })

  /** 验证悬空渐变标识仍保留在下拉选项列表中。 */
  it('引空了的那个 id 也摆进下拉', () => {
    const options: readonly DtSelectOption[] = selectAt(
      mountField({ kind: 'gradient', id: 'gone' }, ['g1']),
      'paint-gradient',
    ).props('options')

    expect(options.map((one) => one.value)).toEqual(['g1', 'gone'])
  })

  /** 验证渐变引用有效时不展示错误提示。 */
  it('引得到时不标红', () => {
    const wrapper = mountField({ kind: 'gradient', id: 'g1' }, ['g1'])

    expect(selectAt(wrapper, 'paint-gradient').props('error')).toBe('')
  })
})

/** 验证编辑失焦事件的透传契约。 */
describe('合并撤销的出口', () => {
  /** 验证失焦会向外发出一次 blur 事件。 */
  it('失焦转出一次 blur', async () => {
    const wrapper = mountField({ kind: 'none' })

    await wrapper.find('div').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
