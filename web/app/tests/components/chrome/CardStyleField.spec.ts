/** @fileoverview 卡片外观单字段控件契约测试，覆盖帮助提示气泡、数值单位展示与颜色占位符。 */
import { DtColorInput, DtHelpTip, DtNumberInput } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CardStyleField from '@/components/chrome/CardStyleField.vue'
import type { CardField } from '@/features/dashboard/cardStyleFields'

/**
 * 挂载单个卡片外观字段控件。
 * @param field 字段配置描述
 * @param value 字段当前取值
 */
function mountField(field: CardField, value: unknown = undefined) {
  return mount(CardStyleField, { props: { field, value } })
}

/**
 * 查找字段控件内的帮助提示气泡组件。
 * @param wrapper 控件挂载包装器
 */
function tipOf(wrapper: ReturnType<typeof mountField>) {
  return wrapper.findComponent(DtHelpTip)
}

/** 帮助提示气泡渲染契约。 */
describe('help 气泡', () => {
  /** 验证各类型分支在声明帮助文案时渲染对应气泡。 */
  it.each([
    ['num', { key: 'cornerSize', label: '角标尺寸', kind: 'num' }],
    ['color', { key: 'textColor', label: '正文字色', kind: 'color' }],
    [
      'enum',
      {
        key: 'cornerStyle',
        label: '角标形状',
        kind: 'enum',
        options: [{ value: '', label: '默认' }],
      },
    ],
  ] as const)('%s 分支声明了 help 就画气泡，文案与标签齐全', (_kind, base) => {
    const wrapper = mountField({ ...base, help: '成段解释' })
    const tip = tipOf(wrapper)

    expect(tip.exists()).toBe(true)
    expect(tip.props('text')).toBe('成段解释')
    expect(tip.props('label')).toBe(`${base.label}说明`)
  })

  /** 验证未声明帮助文案的字段不渲染气泡。 */
  it('没声明 help 的字段不画气泡', () => {
    const wrapper = mountField({ key: 'radius', label: '圆角', kind: 'num' })

    expect(tipOf(wrapper).exists()).toBe(false)
  })
})

/** 数值字段单位与说明展示契约。 */
describe('数值字段的单位', () => {
  /** 验证单位文本并入字段标签展示。 */
  it('单位写进标签，不再孤零零挂在控件下面', () => {
    const wrapper = mountField({
      key: 'radius',
      label: '圆角',
      kind: 'num',
      hint: 'px',
    })
    const input = wrapper.findComponent(DtNumberInput)

    expect(input.props('label')).toBe('圆角 (px)')
    expect(input.props('hint')).toBeUndefined()
  })

  /** 验证单位后的补充说明展示在帮助气泡中。 */
  it('单位后面的说明通过标签旁的问号显示', () => {
    const wrapper = mountField({
      key: 'cornerOffset',
      label: '角标内缩',
      kind: 'num',
      hint: 'px，贴框内沿',
    })
    const input = wrapper.findComponent(DtNumberInput)

    expect(input.props('label')).toBe('角标内缩 (px)')
    expect(tipOf(wrapper).props('text')).toBe('贴框内沿')
  })

  /** 验证非单位提示文本保留在帮助气泡中。 */
  it('不是单位的提示原样保留', () => {
    const wrapper = mountField({
      key: 'cornerOpacity',
      label: '角标透明度',
      kind: 'num',
      hint: '0–1',
    })
    const input = wrapper.findComponent(DtNumberInput)

    expect(input.props('label')).toBe('角标透明度')
    expect(tipOf(wrapper).props('text')).toBe('0–1')
  })
})

/** 颜色字段展示契约。 */
describe('颜色字段', () => {
  /** 验证颜色输入框使用简短占位符。 */
  it('占位符短到半栏放得下，不会被截断', () => {
    const wrapper = mountField({ key: 'bg', label: '卡片背景', kind: 'color' })

    expect(wrapper.findComponent(DtColorInput).props('placeholder')).toBe(
      '#RRGGBB / 变量',
    )
  })
})
