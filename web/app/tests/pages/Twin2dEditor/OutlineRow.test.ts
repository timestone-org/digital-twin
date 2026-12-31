/** @fileoverview OutlineRow 组件的行内容展示、无障碍语义与选中交互契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import OutlineRow from '@/pages/Twin2dEditor/components/OutlineRow.vue'

/**
 * 挂载大纲行组件。
 * @param props 需要覆盖的组件 props
 */
function mountRow(props: Record<string, unknown> = {}) {
  return mount(OutlineRow, {
    props: { title: '一号泵', icon: 'layout-grid', ...props },
  })
}

/** 大纲行组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountRow>

/**
 * 获取最后一次抛出的加选标记值。
 * @param wrapper 组件挂载包装器
 */
function lastPick(wrapper: Wrapper): boolean {
  const events = wrapper.emitted('pick')
  if (!events?.length) throw new Error('没有点出去')
  return events[events.length - 1]?.[0] as boolean
}

/** 验证大纲行的主副标题、徽标与警告样式渲染。 */
describe('一行画什么', () => {
  /** 验证仅提供主名时不渲染副名与徽标节点。 */
  it('主名照写，副名与徽标不给就整个不出现', () => {
    const wrapper = mountRow()

    expect(wrapper.text()).toContain('一号泵')
    expect(wrapper.find('[data-test="row-note"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="row-badge"]').exists()).toBe(false)
  })

  /** 验证提供副名与徽标时分别渲染对应节点。 */
  it('副名与徽标给了就各占一格', () => {
    const wrapper = mountRow({ note: '蒸汽锅炉', badge: 'P1' })

    expect(wrapper.find('[data-test="row-note"]').text()).toBe('蒸汽锅炉')
    expect(wrapper.find('[data-test="row-badge"]').text()).toBe('P1')
  })

  /** 验证有副名时提示文本合并主名与副名。 */
  it('悬浮提示把主名与副名并起来——窄栏里两段都会被截断', () => {
    const wrapper = mountRow({ note: '蒸汽锅炉' })

    expect(wrapper.attributes('title')).toBe('一号泵 · 蒸汽锅炉')
  })

  /** 验证无副名时提示文本仅包含主名。 */
  it('没有副名时悬浮提示就是主名', () => {
    expect(mountRow().attributes('title')).toBe('一号泵')
  })

  /** 验证警告状态下副名应用警告文字样式类。 */
  it('副名是警告时另换一种颜色的类', () => {
    const warned = mountRow({ note: '样式缺失 · ghost', warn: true })
    const plain = mountRow({ note: '蒸汽锅炉' })

    expect(warned.find('[data-test="row-note"]').classes()).toContain(
      'text-state-warning',
    )
    expect(plain.find('[data-test="row-note"]').classes()).not.toContain(
      'text-state-warning',
    )
  })
})

/** 验证大纲行的按钮语义、选中状态与修饰键点击契约。 */
describe('选中与点选', () => {
  /** 验证根元素为原生按钮且不包含 option 角色。 */
  it('行是 button 而不是 listbox 的选项——listbox 会让快捷键整片让位', () => {
    const wrapper = mountRow()
    const root: Element = wrapper.element

    expect(root.tagName).toBe('BUTTON')
    expect(wrapper.attributes('type')).toBe('button')
    expect(wrapper.attributes('role')).toBeUndefined()
  })

  /** 验证选中状态同步反映到 aria-pressed 属性。 */
  it('选中态落在 aria-pressed 上', async () => {
    const wrapper = mountRow({ selected: true })
    expect(wrapper.attributes('aria-pressed')).toBe('true')

    await wrapper.setProps({ selected: false })
    expect(wrapper.attributes('aria-pressed')).toBe('false')
  })

  /** 验证普通点击与修饰键点击分别抛出替换与加选标记。 */
  it('直接点是顶替，带 Ctrl 或 ⌘ 点是加选', async () => {
    const wrapper = mountRow()

    await wrapper.trigger('click')
    expect(lastPick(wrapper)).toBe(false)

    await wrapper.trigger('click', { ctrlKey: true })
    expect(lastPick(wrapper)).toBe(true)

    await wrapper.trigger('click', { metaKey: true })
    expect(lastPick(wrapper)).toBe(true)
  })
})
