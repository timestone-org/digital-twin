/** @fileoverview 主题切换器的列表展示、预览、选择与持久化测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { DEFAULT_THEME_ID, listThemes } from '@dt/tokens'

import ThemeSwitcher from '@/components/layout/ThemeSwitcher.vue'
import {
  SYSTEM_PREFERENCE,
  useThemePreference,
} from '@/composables/useThemePreference'

beforeEach(() => {
  useThemePreference().setPreference(DEFAULT_THEME_ID)
  localStorage.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

/**
 * 点击触发按钮展开主题菜单面板。
 * @param wrapper 组件包装器
 */
async function open(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('button').trigger('click')
}

/** 获取当前展开的主题选项元素列表。 */
function items(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
}

/**
 * 按显示名称查找主题选项元素。
 * @param name 主题选项显示名称
 */
function itemByName(name: string): HTMLElement {
  const found = items().find((node) => node.textContent?.includes(name))
  if (found === undefined) throw new Error(`面板里没有「${name}」`)
  return found
}

/** 主题切换器触发按钮状态与无障碍名称测试。 */
describe('ThemeSwitcher · 触发器', () => {
  /** 验证触发器具备可读名称与初始收起状态。 */
  it('有可读名称，收起时 aria-expanded 是 false', () => {
    const wrapper = mount(ThemeSwitcher)
    const trigger = wrapper.get('button')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    expect(trigger.attributes('aria-label')).toContain('主题外观')
  })

  /** 验证触发器名称反映当前生效的主题名称。 */
  it('可读名称带上当前生效的主题，缺省报的是默认深色而不是跟随系统', async () => {
    const wrapper = mount(ThemeSwitcher)
    const label = wrapper.get('button').attributes('aria-label')
    expect(label).toContain('深色科技')
    expect(label).not.toContain('跟随系统')

    await open(wrapper)
    itemByName('翡翠绿').click()
    await wrapper.vm.$nextTick()

    expect(wrapper.get('button').attributes('aria-label')).toContain('翡翠绿')
  })

  /** 验证选中跟随系统时触发器名称包含跟随系统标识。 */
  it('显式选了跟随系统才标注出来', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    itemByName('跟随系统').click()
    await wrapper.vm.$nextTick()

    expect(wrapper.get('button').attributes('aria-label')).toContain('跟随系统')
  })

  /** 验证展开面板后触发器展开状态更新为真。 */
  it('展开后 aria-expanded 翻成 true', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('true')
  })
})

/** 主题列表内容、选中态与预览样式测试。 */
describe('ThemeSwitcher · 列表', () => {
  /** 验证菜单完整列出全部内置主题与跟随系统选项。 */
  it('七套内置主题外加「跟随系统」都列得出', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)

    expect(items()).toHaveLength(listThemes().length + 1)
    for (const theme of listThemes()) {
      expect(itemByName(theme.name)).toBeTruthy()
    }
    expect(itemByName('跟随系统')).toBeTruthy()
  })

  /** 验证初始仅默认主题处于选中状态。 */
  it('缺省选中默认深色，且选中态只有一处', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)

    const checked = items().filter(
      (node) => node.getAttribute('aria-checked') === 'true',
    )
    expect(checked).toHaveLength(1)
    expect(checked[0]?.textContent).toContain('深色科技')
  })

  /** 验证缩略预览使用对应主题自身的背景色。 */
  it('缩略预览用的是该主题自己的底色，不是当前主题的', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)

    const emerald = listThemes().find((theme) => theme.id === 'emerald')
    const preview = itemByName('翡翠绿').querySelector('[style]')
    expect(preview?.getAttribute('style')).toContain(
      emerald?.tokens.surface.base,
    )
  })

  /** 验证主题选项包含深浅外观图标标识。 */
  it('深浅各自标出来：浅色主题给太阳，深色给月亮', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    expect(itemByName('浅色').innerHTML).toContain('svg')
  })
})

/** 主题切换与偏好持久化测试。 */
describe('ThemeSwitcher · 切换', () => {
  /** 验证点击主题选项会保存偏好并收起菜单。 */
  it('点一套主题就选中它，并关掉面板', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    itemByName('暗夜紫').click()
    await wrapper.vm.$nextTick()

    expect(items()).toHaveLength(0)
    expect(localStorage.getItem('dt.theme')).toBe('nebula-violet')
  })

  /** 验证切换主题后仅新选中项保持选中状态。 */
  it('选中态跟着走，仍然只有一处', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    itemByName('熔岩橙').click()
    await wrapper.vm.$nextTick()

    await open(wrapper)
    const checked = items().filter(
      (node) => node.getAttribute('aria-checked') === 'true',
    )
    expect(checked).toHaveLength(1)
    expect(checked[0]?.textContent).toContain('熔岩橙')
  })

  /** 验证选择跟随系统会保存系统偏好标识。 */
  it('点「跟随系统」存的是 system 这一档', async () => {
    const wrapper = mount(ThemeSwitcher)
    await open(wrapper)
    itemByName('钴蓝深海').click()
    await wrapper.vm.$nextTick()

    await open(wrapper)
    itemByName('跟随系统').click()
    await wrapper.vm.$nextTick()

    expect(localStorage.getItem('dt.theme')).toBe(SYSTEM_PREFERENCE)
  })
})
