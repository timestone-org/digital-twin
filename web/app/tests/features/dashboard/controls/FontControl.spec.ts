/** @fileoverview 校验字体配置控件的现值回显、编辑上抛与缺席键清理行为。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField, DtSelectOption } from '@dt/contracts'
import { DtColorInput, DtSelect } from '@dt/ui'

import FontControl from '@/features/dashboard/controls/FontControl.vue'

const FIELD: ConfigField = { key: 'titleFont', label: '标题字体', type: 'font' } // 测试用字体字段定义

/**
 * 挂载字体控件测试实例。
 * @param value 初始字体配置值
 */
function mountFont(value: unknown) {
  return mount(FontControl, { props: { field: FIELD, value } })
}

/**
 * 获取最近一次触发的 update 事件载荷。
 * @param wrapper 组件挂载包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountFont>): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

/**
 * 读取指定索引文本输入框的当前值。
 * @param wrapper 组件挂载包装器
 * @param at 输入框索引
 */
function textValue(
  wrapper: ReturnType<typeof mountFont>,
  at: number,
): string | undefined {
  const el = wrapper.findAll('.dt-input__el').at(at)?.element
  return el instanceof HTMLInputElement ? el.value : undefined
}

/**
 * 读取指定索引数值输入框的当前值。
 * @param wrapper 组件挂载包装器
 * @param at 输入框索引
 */
function numberValue(
  wrapper: ReturnType<typeof mountFont>,
  at: number,
): string | undefined {
  const el = wrapper.findAll('.dt-number__el').at(at)?.element
  return el instanceof HTMLInputElement ? el.value : undefined
}

/** 字体控件现值回显测试。 */
describe('显示现值', () => {
  /** 验证五个字体子键分别回显到对应子控件。 */
  it('五个子键各回显到自己的控件上', () => {
    const wrapper = mountFont({
      family: 'Inter',
      size: 16,
      weight: 600,
      letterSpacing: 1.5,
      color: '--accent-primary',
    })

    expect(textValue(wrapper, 0)).toBe('Inter')
    expect(numberValue(wrapper, 0)).toBe('16')
    expect(numberValue(wrapper, 1)).toBe('1.5')
    expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe('600')
    expect(wrapper.findComponent(DtColorInput).props('modelValue')).toBe(
      '--accent-primary',
    )
  })

  /** 验证非对象配置值按空配置正常渲染。 */
  it('值不是对象时按没配过画，而不是把面板打不开', () => {
    const wrapper = mountFont('乱写的')

    expect(textValue(wrapper, 0)).toBe('')
    expect(numberValue(wrapper, 0)).toBe('')
  })

  /** 验证关键字字重会补充对应选项以完整回显。 */
  it('字重是 CSS 关键字时补一条选项，不回显成空白', () => {
    const wrapper = mountFont({ weight: 'bold' })
    const select = wrapper.findComponent(DtSelect)
    const options: readonly DtSelectOption[] = select.props('options')

    expect(select.props('modelValue')).toBe('bold')
    expect(options.map((option) => option.value)).toContain('bold')
  })
})

/** 字体控件编辑上抛测试。 */
describe('编辑上抛', () => {
  /** 验证修改字体族写回完整对象并标记为连续输入。 */
  it('改字体族写回整块，打字算连续输入', async () => {
    const wrapper = mountFont({ family: 'Inter', size: 16 })

    await wrapper.findAll('.dt-input__el')[0]?.setValue('Roboto')

    expect(lastUpdate(wrapper)).toStrictEqual([
      { family: 'Roboto', size: 16 },
      true,
    ])
  })

  /** 验证字重更新以数值形式上抛。 */
  it('字重写回数字而不是它的字符串键', async () => {
    const wrapper = mountFont({})
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '700')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual([{ weight: 700 }, false])
  })

  /** 验证颜色更新按连续输入上抛。 */
  it('颜色也是连续输入', async () => {
    const wrapper = mountFont({})
    wrapper.findComponent(DtColorInput).vm.$emit('update:modelValue', '#101010')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual([{ color: '#101010' }, true])
  })
})

/** 未设置子键不物化测试。 */
describe('缺席键不物化', () => {
  /** 验证修改单个子键时不写入其余未设置的键。 */
  it('只改一个子键时其余的键一个都不写', async () => {
    const wrapper = mountFont({})

    await wrapper.findAll('.dt-number__el')[0]?.setValue('20')

    expect(lastUpdate(wrapper)).toStrictEqual([{ size: 20 }, true])
  })

  /** 验证清空字体族时移除对应键而非写入 undefined。 */
  it('清空一个子键是把它删掉，不是写成 undefined', async () => {
    const wrapper = mountFont({ family: 'Inter', size: 16 })

    await wrapper.findAll('.dt-input__el')[0]?.setValue('')

    expect(lastUpdate(wrapper)).toStrictEqual([{ size: 16 }, true])
  })

  /** 验证清空字号时移除字号键。 */
  it('清空字号同样是删键', async () => {
    const wrapper = mountFont({ family: 'Inter', size: 16 })

    await wrapper.findAll('.dt-number__el')[0]?.setValue('')

    expect(lastUpdate(wrapper)).toStrictEqual([{ family: 'Inter' }, true])
  })

  /** 验证字重选回跟随主题时移除字重键。 */
  it('字重选回「跟随主题」也是删键', async () => {
    const wrapper = mountFont({ weight: 600, size: 12 })
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()

    expect(lastUpdate(wrapper)).toStrictEqual([{ size: 12 }, false])
  })
})
