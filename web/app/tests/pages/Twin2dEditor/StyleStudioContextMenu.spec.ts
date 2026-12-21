/**
 * @fileoverview 验证样式画布右键菜单浮层的重叠图层展示、键盘导航、外部点击与视口变更自动收起行为。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import StyleStudioContextMenu from '@/pages/Twin2dEditor/components/StyleStudioContextMenu.vue'
import {
  clampStudioMenuPosition,
  estimateStudioMenuHeight,
  type StyleStudioContextMenuState,
} from '@/pages/Twin2dEditor/scripts/styleStudioContextMenu'

/**
 * 构造包含多层重叠图元与快捷操作的测试菜单状态。
 * @param over 需要覆盖的菜单状态字段
 */
function makeMenu(
  over: Partial<StyleStudioContextMenuState> = {},
): StyleStudioContextMenuState {
  return {
    x: 120,
    y: 160,
    targetPrimId: 'inner',
    overlapping: [
      {
        primId: 'outer',
        label: 'outer · 盒',
        summary: '',
        isSelected: false,
        isLocked: true,
        isPointerNone: false,
      },
      {
        primId: 'inner',
        label: 'inner · 文本',
        summary: '读数',
        isSelected: true,
        isLocked: false,
        isPointerNone: false,
      },
      {
        primId: 'deco',
        label: 'deco · 矢量',
        summary: '矩形',
        isSelected: false,
        isLocked: false,
        isPointerNone: true,
      },
    ],
    items: [
      {
        action: 'toggle-lock',
        label: '锁定图元（点击透传下层）',
        keys: 'L',
        danger: false,
        disabled: false,
      },
      {
        action: 'remove',
        label: '删除图元',
        keys: '⌫',
        danger: true,
        disabled: false,
      },
    ],
    ...over,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证样式工作台画布右键上下文菜单的展示、导航与关闭契约。 */
describe('StyleStudioContextMenu 右键重叠图层菜单', () => {
  /** 验证展示重叠图层状态标签、悬停透视、点击选层与快捷动作事件。 */
  it('展示锁定/当前/透传标签，支持悬停与聚焦透视、点击选层及快捷动作', async () => {
    const wrapper = mount(StyleStudioContextMenu, {
      props: { menu: makeMenu() },
      global: { stubs: { Teleport: true } },
    })
    await nextTick()

    expect(
      wrapper.find('[data-test="studio-ctx-overlap-section"]').text(),
    ).toContain('3 层')
    const rows = wrapper.findAll('[data-test="studio-ctx-overlap-item"]')
    expect(rows).toHaveLength(3)
    expect(rows[0]?.text()).toContain('已锁定 · 解锁')
    expect(rows[1]?.text()).toContain('当前')
    expect(rows[2]?.text()).toContain('透传')

    await rows[0]?.trigger('mouseenter')
    await rows[0]?.trigger('mouseleave')
    await rows[2]?.trigger('focus')
    await rows[2]?.trigger('blur')
    expect(wrapper.emitted('hoverPrim')?.slice(-4)).toEqual([
      ['outer'],
      [''],
      ['deco'],
      [''],
    ])

    await rows[0]?.trigger('click')
    expect(wrapper.emitted('pickOverlap')).toEqual([['outer']])

    await wrapper.get('[data-test="studio-ctx-action-remove"]').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['remove', 'inner']])
  })

  /** 验证键盘上下导航、Escape 关闭、点击外部关闭及视口滚动/缩放关闭。 */
  it('支持 ArrowDown/ArrowUp/Tab 键盘导航，Escape、点击外部与视口变更自动关闭', async () => {
    const wrapper = mount(StyleStudioContextMenu, {
      props: { menu: makeMenu() },
      global: { stubs: { Teleport: true } },
      attachTo: document.body,
    })
    await nextTick()

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        cancelable: true,
      }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
    )
    expect(wrapper.emitted('close')).toHaveLength(1)

    const inside = wrapper.get('[data-test="studio-context-menu"]').element
    inside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    )
    expect(wrapper.emitted('close')).toHaveLength(2)

    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toHaveLength(4)

    await wrapper.setProps({ menu: null })
    expect(wrapper.find('[data-test="studio-context-menu"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  /** 验证在 720p 等紧凑视口下，多层重叠右键菜单依据实际高度向上钳位避免底边截断。 */
  it('按估算与实测高度钳位菜单位置，在 720p 视口下不溢出底边', async () => {
    const tallMenu = makeMenu({
      x: 520,
      y: 420,
      overlapping: [
        ...makeMenu().overlapping,
        {
          primId: 'extra',
          label: 'extra · 盒',
          summary: '',
          isSelected: false,
          isLocked: false,
          isPointerNone: false,
        },
      ],
      items: [...makeMenu().items, ...makeMenu().items, ...makeMenu().items],
    })
    const estH = estimateStudioMenuHeight(tallMenu)
    expect(estH).toBeGreaterThan(320)
    const clamped = clampStudioMenuPosition(520, 420, 1280, 720, 224, estH)
    expect(clamped.y + estH).toBeLessThanOrEqual(712)

    const origW = window.innerWidth
    const origH = window.innerHeight
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 720,
    })
    try {
      const wrapper = mount(StyleStudioContextMenu, {
        props: { menu: null },
        global: { stubs: { Teleport: true } },
      })
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        width: 210,
        height: 368,
        top: 0,
        left: 0,
        right: 210,
        bottom: 368,
        toJSON: () => ({}),
      })
      await wrapper.setProps({ menu: tallMenu })
      await nextTick()
      await nextTick()
      const el = wrapper.get<HTMLElement>(
        '[data-test="studio-context-menu"]',
      ).element
      const top = Number.parseFloat(el.style.top.replace('px', ''))
      expect(top + 368).toBeLessThanOrEqual(712)
      wrapper.unmount()
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: origW,
      })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: origH,
      })
    }
  })
})
