/**
 * @fileoverview 节点角标字段契约测试，覆盖字面量、形状与底色的回显、校验及合并段事件。
 */
import { TWIN_2D_BADGE_SHAPES } from '@dt/twin2d'
import type { Twin2dBadgeShape } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodeBadgeFields from '@/pages/Twin2dEditor/components/inspector/NodeBadgeFields.vue'

/**
 * 挂载节点角标字段组件。
 * @param badge 角标文本
 * @param badgeColor 角标底色
 * @param badgeShape 角标形状
 */
function mountFields(
  badge = '3',
  badgeColor = '',
  badgeShape: Twin2dBadgeShape = 'round',
) {
  return mount(NodeBadgeFields, { props: { badge, badgeColor, badgeShape } })
}

/** 角标字段挂载包装类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 获取最后一次提交的补丁与合并段标识。
 * @param wrapper 挂好的角标字段
 */
function lastUpdate(
  wrapper: Wrapper,
): [Record<string, unknown>, string | null] {
  const events = wrapper.emitted('update')
  if (!events?.length) throw new Error('没有写回角标')
  const last = events[events.length - 1]
  return [last?.[0] as Record<string, unknown>, last?.[1] as string | null]
}

/**
 * 获取形状下拉的全部选项。
 * @param wrapper 挂好的角标字段
 */
function shapeOptions(
  wrapper: Wrapper,
): readonly { value: string; label: string }[] {
  return wrapper.findComponent(DtSelect).props('options')
}

/** 验证角标字面量、形状与底色三项字段行为。 */
describe('角标三项', () => {
  /** 验证三项输入入口均已渲染。 */
  it('字面量、形状与底色各有一个入口', () => {
    const wrapper = mountFields()

    expect(wrapper.find('input[data-test="node-badge"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="node-badge-shape"]').exists()).toBe(true)
    expect(wrapper.find('.dt-t2-color input[type="text"]').exists()).toBe(true)
  })

  /** 验证三项控件正确回显初始属性。 */
  it('三项各自回显文档里的值', () => {
    const wrapper = mountFields('7', 'tomato', 'diamond')

    expect(
      wrapper.find('input[data-test="node-badge"]').attributes('value'),
    ).toBe('7')
    expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe('diamond')
    expect(
      wrapper.find('.dt-t2-color input[type="text"]').attributes('value'),
    ).toBe('tomato')
  })

  /** 验证连续输入字面量携带同一合并段标识。 */
  it('敲字面量走合并段，一段里连着敲并成一帧', async () => {
    const wrapper = mountFields('')

    await wrapper.find('input[data-test="node-badge"]').setValue('A')
    await wrapper.find('input[data-test="node-badge"]').setValue('AB')

    const events = wrapper.emitted('update') ?? []
    expect(events).toHaveLength(2)
    expect(lastUpdate(wrapper)).toEqual([{ badge: 'AB' }, 'badge'])
  })

  /** 验证每种有效角标形状均可选中并写回。 */
  it.each(TWIN_2D_BADGE_SHAPES)('形状 %s 选得到', (shape) => {
    const wrapper = mountFields('3', '', shape === 'round' ? 'square' : 'round')

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', shape)

    expect(lastUpdate(wrapper)).toEqual([{ badgeShape: shape }, null])
  })

  /** 验证形状下拉包含全部预设形状选项。 */
  it('形状下拉里三档一档不少', () => {
    const values = shapeOptions(mountFields()).map((option) => option.value)

    expect(values).toEqual([...TWIN_2D_BADGE_SHAPES])
  })

  /** 验证重选当前形状与无效形状不触发写回。 */
  it('认不出的形状与当前那一档都不写回', () => {
    const wrapper = mountFields('3', '', 'round')
    const select = wrapper.findComponent(DtSelect)

    select.vm.$emit('update:modelValue', 'round')
    select.vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证底色经过安全消毒并携带独立合并段写回。 */
  it('底色经消毒之后带着自己的合并段写回', async () => {
    const wrapper = mountFields('3', '')

    await wrapper.find('.dt-t2-color input[type="text"]').setValue('url(evil)')

    expect(lastUpdate(wrapper)).toEqual([{ badgeColor: '' }, 'badgeColor'])
  })

  /** 验证输入框失焦触发断段事件。 */
  it('焦点离开这一段就断段', async () => {
    const wrapper = mountFields()

    await wrapper.find('input[data-test="node-badge"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
