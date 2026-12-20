/** @fileoverview PlacementField 摆位编辑字段组件单元测试，验证五档摆位切换、九档锚点、铺满、绝对定位与周长契约。 */
import type { DtSelectOption } from '@dt/contracts'
import { TWIN_2D_ANCHORS, TWIN_2D_PLACEMENT_KINDS } from '@dt/twin2d'
import type { Twin2dPlacement } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PlacementField from '@/pages/Twin2dEditor/components/fields/PlacementField.vue'

/**
 * 挂载 PlacementField 测试实例。
 * @param at 初始摆位配置
 */
function mountField(at: Twin2dPlacement) {
  return mount(PlacementField, { props: { modelValue: at } })
}

/** PlacementField 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 读取最近一次回写的摆位配置。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): Twin2dPlacement {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回摆位')
  return events[events.length - 1]?.[0] as Twin2dPlacement
}

const FLOW: Twin2dPlacement = { kind: 'flow' } // 示例排流摆位
const FILL: Twin2dPlacement = { kind: 'fill', inset: [0, 0, 0, 0] } // 示例铺满摆位
// 示例绝对定位摆位
const ABS: Twin2dPlacement = {
  kind: 'abs',
  left: null,
  right: null,
  top: null,
  bottom: null,
  tx: '0',
  ty: '0',
}
const ANCHOR: Twin2dPlacement = { kind: 'anchor', anchor: 'c', dx: 0, dy: 0 } // 示例锚点摆位
const PERIM: Twin2dPlacement = { kind: 'perim', t: 0, gap: 0, dx: 0, dy: 0 } // 示例周长摆位

/** 验证五档摆位类型选项与切换行为。 */
describe('五档切换', () => {
  /** 验证摆位下拉包含全部五种类型。 */
  it('五档都摆得出选项', () => {
    const wrapper = mountField(FLOW)
    const options: readonly DtSelectOption[] = wrapper
      .findComponent(DtSelect)
      .props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_PLACEMENT_KINDS,
    ])
  })

  /** 验证切换摆位档位时使用默认取值。 */
  it('换档取的是归一化缺省', () => {
    const wrapper = mountField(FLOW)

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'anchor')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'anchor',
      anchor: 'c',
      dx: 0,
      dy: 0,
    })
  })

  /** 验证切换到当前相同档位时不触发回写。 */
  it('换成同一档不写回', () => {
    const wrapper = mountField(ANCHOR)

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'anchor')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证未知摆位档位不触发回写。 */
  it('认不出的档位不写回', () => {
    const wrapper = mountField(FLOW)

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证排流档仅显示提示而不渲染输入框。 */
  it('排流档只说明位置由父级决定，不摆任何取值', () => {
    const wrapper = mountField(FLOW)

    expect(wrapper.find('[data-test="placement-flow-hint"]').exists()).toBe(
      true,
    )
    expect(wrapper.findAll('input')).toHaveLength(0)
  })
})

/** 验证九档锚点按钮与偏移编辑交互。 */
describe('九档锚点', () => {
  /** 验证全部九个锚点按钮均已渲染。 */
  it('九档一档不少', () => {
    const wrapper = mountField(ANCHOR)

    for (const anchor of TWIN_2D_ANCHORS) {
      expect(
        wrapper.find(`[data-test="placement-anchor-${anchor}"]`).exists(),
      ).toBe(true)
    }
    expect(wrapper.findAll('[role="group"] button')).toHaveLength(
      TWIN_2D_ANCHORS.length,
    )
  })

  /** 验证切换锚点时保留现有微调偏移。 */
  it('点一档只换锚点，微调留着', async () => {
    const wrapper = mountField({ ...ANCHOR, dx: 6, dy: -3 })

    await wrapper.find('[data-test="placement-anchor-br"]').trigger('click')

    expect(lastWrite(wrapper)).toEqual({
      kind: 'anchor',
      anchor: 'br',
      dx: 6,
      dy: -3,
    })
  })

  /** 验证当前锚点按钮具备按下态属性。 */
  it('当前那一档是按下态', () => {
    const wrapper = mountField({ ...ANCHOR, anchor: 'tl' })

    expect(
      wrapper
        .find('[data-test="placement-anchor-tl"]')
        .attributes('aria-pressed'),
    ).toBe('true')
    expect(
      wrapper
        .find('[data-test="placement-anchor-c"]')
        .attributes('aria-pressed'),
    ).toBe('false')
  })

  /** 验证锚点横向与纵向微调独立写回。 */
  it('两格微调各写各的', async () => {
    const wrapper = mountField(ANCHOR)
    const box = wrapper.find('[data-test="placement-anchor-dy"]')

    await box.setValue('12')

    expect(lastWrite(wrapper)).toEqual({ ...ANCHOR, dy: 12 })
  })
})

/** 验证铺满摆位四向内缩编辑与输入校验。 */
describe('铺满档', () => {
  /** 验证渲染四个方向的内缩输入框。 */
  it('四向内缩各一格', () => {
    const wrapper = mountField(FILL)

    expect(wrapper.findAll('input')).toHaveLength(4)
  })

  /** 验证数值、百分比与相对单位长度均可回写。 */
  it('三种长度写法都收', async () => {
    const wrapper = mountField(FILL)

    await wrapper.find('[data-test="placement-inset-i0"]').setValue('8')
    expect(lastWrite(wrapper)).toEqual({ kind: 'fill', inset: [8, 0, 0, 0] })

    await wrapper.find('[data-test="placement-inset-i1"]').setValue('10%')
    expect(lastWrite(wrapper)).toEqual({
      kind: 'fill',
      inset: [0, '10%', 0, 0],
    })

    await wrapper.find('[data-test="placement-inset-i2"]').setValue('1em')
    expect(lastWrite(wrapper)).toEqual({
      kind: 'fill',
      inset: [0, 0, '1em', 0],
    })
  })

  /** 验证未完成的非法长度输入不触发回写。 */
  it('打到一半的写法不写回文档', async () => {
    const wrapper = mountField(FILL)

    await wrapper.find('[data-test="placement-inset-i3"]').setValue('5e')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证失焦时恢复非法输入为当前值并触发 blur。 */
  it('失焦时把框拨回文档里的值', async () => {
    const wrapper = mountField({ kind: 'fill', inset: [4, 0, 0, 0] })
    const box = wrapper.find('[data-test="placement-inset-i0"]')

    await wrapper.find('.flex').trigger('focusin')
    await box.setValue('5e')
    await wrapper.find('.flex').trigger('focusout')

    expect(
      (
        wrapper.find('[data-test="placement-inset-i0"]')
          .element as HTMLInputElement
      ).value,
    ).toBe('4')
    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})

/** 验证绝对定位四边坐标与自身位移编辑。 */
describe('绝对定位档', () => {
  /** 验证清空边距输入框写回 null。 */
  it('四边留空就是这一边不给', async () => {
    const wrapper = mountField({ ...ABS, top: 12 })

    await wrapper.find('[data-test="placement-abs-top"]').setValue('')

    expect(lastWrite(wrapper)).toEqual({ ...ABS, top: null })
  })

  /** 验证四边数值各自独立写回。 */
  it('四边各写各的', async () => {
    const wrapper = mountField(ABS)

    await wrapper.find('[data-test="placement-abs-right"]').setValue('16')

    expect(lastWrite(wrapper)).toEqual({ ...ABS, right: 16 })
  })

  /** 验证非法位移字符串被消毒回落。 */
  it('自身位移经消毒，外链回落到不推移', async () => {
    const wrapper = mountField({ ...ABS, tx: '-50%' })

    await wrapper.find('[data-test="placement-tx"]').setValue('url(a.png)')

    expect(lastWrite(wrapper)).toEqual({ ...ABS, tx: '0' })
  })

  /** 验证合法百分比位移原样写回。 */
  it('百分比位移原样写回', async () => {
    const wrapper = mountField(ABS)

    await wrapper.find('[data-test="placement-ty"]').setValue('-115%')

    expect(lastWrite(wrapper)).toEqual({ ...ABS, ty: '-115%' })
  })
})

/** 验证周长摆位参数编辑与范围限制。 */
describe('周长档', () => {
  /** 验证周长参数各自独立写回。 */
  it('四格取值各写各的', async () => {
    const wrapper = mountField(PERIM)
    const box = wrapper.find('[data-test="placement-perim-gap"]')

    await box.setValue('6')

    expect(lastWrite(wrapper)).toEqual({ ...PERIM, gap: 6 })
  })

  /** 验证周长位置被夹紧到 0 至 1 范围。 */
  it('周长位置夹在 0 到 1 之间', async () => {
    const wrapper = mountField(PERIM)
    const box = wrapper.find('[data-test="placement-perim-t"]')

    await box.setValue('9')

    expect(lastWrite(wrapper)).toEqual({ ...PERIM, t: 1 })
  })

  /** 验证周长模式下的横向与纵向微调独立写回。 */
  it('两格微调各写各的', async () => {
    const wrapper = mountField(PERIM)
    const box = wrapper.find('[data-test="placement-perim-dx"]')

    await box.setValue('-4')

    expect(lastWrite(wrapper)).toEqual({ ...PERIM, dx: -4 })
  })
})
