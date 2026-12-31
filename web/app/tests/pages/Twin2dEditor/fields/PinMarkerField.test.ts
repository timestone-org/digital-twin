/** @fileoverview PinMarkerField 引脚符号编辑字段组件单元测试，验证填充、长度、几何与多遍描边契约。 */
import { TWIN_2D_PAINT_KINDS } from '@dt/twin2d'
import type { Twin2dPinMarker } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PinMarkerField from '@/pages/Twin2dEditor/components/fields/PinMarkerField.vue'

/**
 * 构造示例引脚符号配置。
 * @param over 覆盖默认字段的取值
 */
function marker(over: Partial<Twin2dPinMarker> = {}): Twin2dPinMarker {
  return {
    shape: { kind: 'line', x1: 0, y1: 0.5, x2: 1, y2: 0.5 },
    strokes: [],
    fill: { kind: 'none' },
    length: 8,
    ...over,
  }
}

/**
 * 挂载 PinMarkerField 测试实例。
 * @param value 初始引脚符号配置
 */
function mountField(value: Twin2dPinMarker) {
  return mount(PinMarkerField, { props: { modelValue: value } })
}

/** PinMarkerField 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 读取最近一次回写的引脚符号配置。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): Twin2dPinMarker {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回引脚符号')
  return events[events.length - 1]?.[0] as Twin2dPinMarker
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证引脚符号填充选项与切换行为。 */
describe('上色三档', () => {
  /** 验证填充下拉包含全部选项且禁用渐变项。 */
  it('三档一档不少，渐变那一档禁着', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountField(marker()),
      '填充',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_PAINT_KINDS,
    ])
    expect(
      options.find((option) => option.value === 'gradient')?.disabled,
    ).toBe(true)
  })

  /** 验证切换到纯色填充时提供默认颜色。 */
  it('换成纯色时带一个跟随主题的颜色', () => {
    const wrapper = mountField(marker())

    selectBy(wrapper, '填充').vm.$emit('update:modelValue', 'color')

    expect(lastWrite(wrapper).fill).toEqual({
      kind: 'color',
      color: 'currentColor',
    })
  })

  /** 验证可切换回不填充状态。 */
  it('换回不填充', () => {
    const wrapper = mountField(
      marker({ fill: { kind: 'color', color: 'red' } }),
    )

    selectBy(wrapper, '填充').vm.$emit('update:modelValue', 'none')

    expect(lastWrite(wrapper).fill).toEqual({ kind: 'none' })
  })

  /** 验证切换到当前档或禁用档时不触发回写。 */
  it('换成同一档与接不住的档位都不写回', () => {
    const wrapper = mountField(marker())

    selectBy(wrapper, '填充').vm.$emit('update:modelValue', 'none')
    selectBy(wrapper, '填充').vm.$emit('update:modelValue', 'gradient')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证仅在纯色填充时渲染颜色输入框。 */
  it('纯色那一档才摆颜色格', () => {
    const off = mountField(marker())
    const on = mountField(marker({ fill: { kind: 'color', color: 'red' } }))

    expect(off.find('.dt-t2-color').exists()).toBe(false)
    expect(on.find('.dt-t2-color').exists()).toBe(true)
  })
})

/** 验证引脚伸出长度与几何配置契约。 */
describe('长度与几何', () => {
  /** 验证修改伸出长度触发回写。 */
  it('伸出长度写回', async () => {
    const wrapper = mountField(marker())

    await wrapper.find('[data-test="pin-length"]').setValue('12')

    expect(lastWrite(wrapper).length).toBe(12)
  })

  /** 验证不渲染坐标口径选项。 */
  it('不摆坐标口径那一档', () => {
    expect(
      mountField(marker()).find('[data-test="geometry-coord"]').exists(),
    ).toBe(false)
  })

  /** 验证不渲染画布取点按钮。 */
  it('也不给在画布上取点的键', () => {
    expect(
      mountField(marker()).find('[data-test="geometry-pick"]').exists(),
    ).toBe(false)
  })

  /** 验证切换几何类型时保留其余字段。 */
  it('换几何时其余三件原样留着', () => {
    const wrapper = mountField(marker({ length: 12 }))

    selectBy(wrapper, '几何').vm.$emit('update:modelValue', 'ellipse')
    const next = lastWrite(wrapper)

    expect(next.shape.kind).toBe('ellipse')
    expect(next.length).toBe(12)
  })
})

/** 验证引脚多遍描边子表行为。 */
describe('多遍描边', () => {
  /** 验证空描边列表时展示默认描边提示。 */
  it('一遍都没有时写明落盘会补一遍缺省', () => {
    expect(mountField(marker()).text()).toContain('2 px 的默认描边')
  })

  /** 验证新增描边项时回写完整符号配置。 */
  it('新增一遍写回整份符号', async () => {
    const wrapper = mountField(marker())

    await wrapper.find('[data-test="stroke-add"]').trigger('click')

    expect(lastWrite(wrapper).strokes).toHaveLength(1)
  })
})
