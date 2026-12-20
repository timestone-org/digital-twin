/**
 * @fileoverview 验证样式槽控件的子键回显、整块写回与未配置键不物化契约。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { DtColorInput } from '@dt/ui'

import StyleControl from '@/features/dashboard/controls/StyleControl.vue'

// 测试用样式字段定义
const FIELD: ConfigField = {
  key: 'cardStyle',
  label: '卡片样式',
  type: 'style',
}

/**
 * 挂载样式槽控件。
 * @param value 控件初始样式值
 */
function mountStyle(value: unknown) {
  return mount(StyleControl, { props: { field: FIELD, value } })
}

/**
 * 读取控件最后一次抛出的 update 事件参数。
 * @param wrapper 已挂载的控件包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountStyle>): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

/**
 * 读取指定序号文本输入框的当前值。
 * @param wrapper 已挂载的控件包装器
 * @param at 目标输入框索引
 */
function inputValue(
  wrapper: ReturnType<typeof mountStyle>,
  at: number,
): string | undefined {
  const el = wrapper.findAll('.dt-input__el').at(at)?.element
  return el instanceof HTMLInputElement ? el.value : undefined
}

/**
 * 读取指定序号数字输入框的当前值。
 * @param wrapper 已挂载的控件包装器
 * @param at 目标数字输入框索引
 */
function numberValue(
  wrapper: ReturnType<typeof mountStyle>,
  at: number,
): string | undefined {
  const el = wrapper.findAll('.dt-number__el').at(at)?.element
  return el instanceof HTMLInputElement ? el.value : undefined
}

const BORDER_INPUT = 2 // 边框文本输入框索引
const PADDING_INPUT = 3 // 内边距文本输入框索引
const SHADOW_INPUT = 4 // 阴影文本输入框索引
const RADIUS_NUMBER = 0 // 圆角数字输入框索引
const OPACITY_NUMBER = 1 // 不透明度数字输入框索引

/** 验证样式子键的初始回显行为。 */
describe('显示现值', () => {
  /** 验证七个样式子键分别回显到对应输入控件。 */
  it('七个子键各回显到自己的控件上', () => {
    const wrapper = mountStyle({
      color: '--text-primary',
      background: '--surface-panel',
      border: '1px solid var(--border-default)',
      borderRadius: 8,
      boxShadow: '0 0 12px var(--accent-primary)',
      padding: '8px 12px',
      opacity: 0.6,
    })

    expect(wrapper.findComponent(DtColorInput).props('modelValue')).toBe(
      '--text-primary',
    )
    expect(inputValue(wrapper, BORDER_INPUT)).toBe(
      '1px solid var(--border-default)',
    )
    expect(inputValue(wrapper, PADDING_INPUT)).toBe('8px 12px')
    expect(inputValue(wrapper, SHADOW_INPUT)).toBe(
      '0 0 12px var(--accent-primary)',
    )
    expect(numberValue(wrapper, RADIUS_NUMBER)).toBe('8')
    expect(numberValue(wrapper, OPACITY_NUMBER)).toBe('0.6')
  })

  /** 验证不透明度为 0 时按有效配置回显。 */
  it('不透明度 0 是实配的值，不当成没配过', () => {
    const wrapper = mountStyle({ opacity: 0 })

    expect(numberValue(wrapper, OPACITY_NUMBER)).toBe('0')
  })

  /** 验证非对象值按未配置状态渲染。 */
  it('值不是对象时按没配过画', () => {
    const wrapper = mountStyle([1, 2])

    expect(inputValue(wrapper, BORDER_INPUT)).toBe('')
    expect(numberValue(wrapper, RADIUS_NUMBER)).toBe('')
  })
})

/** 验证样式字段编辑后的整块上抛行为。 */
describe('编辑上抛', () => {
  /** 验证修改边框值时以连续输入模式写回完整样式对象。 */
  it('改边框写回整块，打字算连续输入', async () => {
    const wrapper = mountStyle({ padding: '4px' })

    await wrapper.findAll('.dt-input__el')[BORDER_INPUT]?.setValue('2px dashed')

    expect(lastUpdate(wrapper)).toStrictEqual([
      { padding: '4px', border: '2px dashed' },
      true,
    ])
  })

  /** 验证修改前景色时写回完整样式对象。 */
  it('改前景色写回整块', async () => {
    const wrapper = mountStyle({})
    wrapper.findComponent(DtColorInput).vm.$emit('update:modelValue', '#fefefe')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual([{ color: '#fefefe' }, true])
  })
})

/** 验证未配置或已清空样式键的省略行为。 */
describe('缺席键不物化', () => {
  /** 验证仅修改圆角时不会补写其余未配置键。 */
  it('只改圆角时其余六个键一个都不写', async () => {
    const wrapper = mountStyle({})

    await wrapper.findAll('.dt-number__el')[RADIUS_NUMBER]?.setValue('12')

    expect(lastUpdate(wrapper)).toStrictEqual([{ borderRadius: 12 }, true])
  })

  /** 验证清空阴影会移除该键而非保留 undefined。 */
  it('清空阴影是把这个键删掉，不是写成 undefined', async () => {
    const wrapper = mountStyle({ boxShadow: '0 0 4px #000', padding: '2px' })

    await wrapper.findAll('.dt-input__el')[SHADOW_INPUT]?.setValue('')

    expect(lastUpdate(wrapper)).toStrictEqual([{ padding: '2px' }, true])
  })

  /** 验证不透明度设置为 0 时正常写入而非视为清空。 */
  it('把不透明度改成 0 要写进去，不许当成清空', async () => {
    const wrapper = mountStyle({})

    await wrapper.findAll('.dt-number__el')[OPACITY_NUMBER]?.setValue('0')

    expect(lastUpdate(wrapper)).toStrictEqual([{ opacity: 0 }, true])
  })
})
