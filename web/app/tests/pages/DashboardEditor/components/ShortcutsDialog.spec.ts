/**
 * @fileoverview 验证快捷键帮助弹窗的分组渲染、条目对齐、
 * 平台修饰键适配以及开关显示与关闭回调契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import {
  modLabel,
  shortcutGroups,
} from '@/pages/DashboardEditor/scripts/shortcuts'
import ShortcutsDialog from '@/pages/DashboardEditor/components/ShortcutsDialog.vue'

/**
 * 模拟浏览器运行平台信息。
 * @param platform 平台标识
 * @param userAgent 用户代理字符串
 */
function stubPlatform(platform: string, userAgent: string): void {
  vi.stubGlobal('navigator', { platform, userAgent })
}

/** 查询当前文档中渲染的快捷键分组元素列表。 */
function groupsInDom(): Element[] {
  return [...document.querySelectorAll('[data-test="sc-group"]')]
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

/** 验证快捷键帮助弹窗的内容渲染、平台适配与关闭行为。 */
describe('快捷键帮助', () => {
  /** 验证渲染的分组数量与快捷键清单一致。 */
  it('分组数与清单一致', () => {
    stubPlatform('Win32', 'Windows NT')
    mount(ShortcutsDialog, { props: { open: true } })

    expect(groupsInDom()).toHaveLength(shortcutGroups('Ctrl').length)
  })

  /** 验证各分组标题与按键条目数量与清单一致。 */
  it('每一组的标题与条数都照清单摆', () => {
    stubPlatform('Win32', 'Windows NT')
    mount(ShortcutsDialog, { props: { open: true } })
    const expected = shortcutGroups(modLabel('Win32'))

    expect(
      groupsInDom().map((group) => group.querySelector('h3')?.textContent),
    ).toEqual(expected.map((group) => group.title))
    expect(groupsInDom()[0]?.querySelectorAll('kbd')).toHaveLength(
      expected[0]?.items.length ?? 0,
    )
  })

  /** 验证苹果平台修饰键显示为命令键符号。 */
  it('Mac 上修饰键显示 ⌘', () => {
    stubPlatform('MacIntel', 'Macintosh')
    mount(ShortcutsDialog, { props: { open: true } })

    const keys = [...document.querySelectorAll('kbd')].map(
      (kbd) => kbd.textContent,
    )
    expect(keys.some((text) => text?.includes('⌘') === true)).toBe(true)
    expect(keys.some((text) => text?.includes('Ctrl') === true)).toBe(false)
  })

  /** 验证非苹果平台修饰键显示为控制键名称。 */
  it('非 Mac 上修饰键显示 Ctrl', () => {
    stubPlatform('Win32', 'Windows NT 10.0')
    mount(ShortcutsDialog, { props: { open: true } })

    const keys = [...document.querySelectorAll('kbd')].map(
      (kbd) => kbd.textContent,
    )
    expect(keys.some((text) => text?.includes('Ctrl') === true)).toBe(true)
    expect(keys.some((text) => text?.includes('⌘') === true)).toBe(false)
  })

  /** 验证关闭状态下不渲染分组内容。 */
  it('关着的时候一个字都不画', () => {
    stubPlatform('Win32', 'Windows NT')
    mount(ShortcutsDialog, { props: { open: false } })

    expect(groupsInDom()).toHaveLength(0)
  })

  /** 验证点击关闭按钮触发开合状态更新事件。 */
  it('点关闭把开合状态交还给父组件', async () => {
    stubPlatform('Win32', 'Windows NT')
    const wrapper = mount(ShortcutsDialog, { props: { open: true } })
    const close = [...document.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-label') === '关闭',
    )

    close?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })
})
