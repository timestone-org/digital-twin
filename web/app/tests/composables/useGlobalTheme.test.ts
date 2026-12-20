/** @fileoverview 验证全局主题注入对文档根样式、配色方案及嵌入主题优先级的行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'

/** 挂载仅启用全局主题注入的测试宿主组件并返回主题偏好句柄与嵌入上下文。 */
async function mountInjector() {
  vi.resetModules()
  const { useGlobalTheme } = await import('@/composables/useGlobalTheme')
  const { useThemePreference } =
    await import('@/composables/useThemePreference')
  const embed = await import('@/features/embed/context')
  const host = defineComponent({
    /** 初始化组件并启用全局主题注入。 */
    setup() {
      useGlobalTheme()
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { wrapper, handle: useThemePreference(), embed }
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined })),
  )
})

afterEach(() => {
  document.documentElement.removeAttribute('style')
  vi.unstubAllGlobals()
})

/** 全局主题注入契约测试。 */
describe('useGlobalTheme', () => {
  /** 验证默认主题不在文档根注入自定义 CSS 变量。 */
  it('默认主题不在根上留任何变量——它逐项等于 tokens.scss 的 :root', async () => {
    await mountInjector()
    expect(
      document.documentElement.style.getPropertyValue('--surface-base'),
    ).toBe('')
    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('')
  })

  /** 验证切换主题时将主题色变量写入文档根。 */
  it('选了主题就把整盘色写到文档根上，级联到不套壳的页面', async () => {
    const { handle } = await mountInjector()
    handle.setPreference('emerald')
    await Promise.resolve()

    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
    expect(
      document.documentElement.style.getPropertyValue('--surface-base'),
    ).toBe('#03140f')
  })

  /** 验证连续切换主题时覆盖原有变量值。 */
  it('换一套主题会重写，不是叠加', async () => {
    const { handle } = await mountInjector()
    handle.setPreference('emerald')
    await Promise.resolve()
    handle.setPreference('lava-amber')
    await Promise.resolve()

    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('#ff8a3d')
  })

  /** 验证切回默认主题时清除之前写入的主题变量。 */
  it('切回默认深色会把变量清干净', async () => {
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { handle } = await mountInjector()
    handle.setPreference('emerald')
    await Promise.resolve()
    handle.setPreference(DEFAULT_THEME_ID)
    await Promise.resolve()

    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('')
  })

  /** 验证浅色主题下同步更新文档根配色方案。 */
  it('浅色主题下 color-scheme 跟着变——不然原生滚动条与下拉还是深色皮肤', async () => {
    const { handle } = await mountInjector()
    handle.setPreference('light')
    await Promise.resolve()

    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  /** 验证嵌入主题优先于用户偏好且不覆写持久化主题，复位后恢复用户偏好。 */
  it('嵌入主题高于用户偏好，且不会把 embed 取值写进 dt.theme', async () => {
    const { handle, embed } = await mountInjector()
    handle.setPreference('emerald')
    embed.activateEmbed('lava-amber')
    await Promise.resolve()

    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('#ff8a3d')
    expect(localStorage.getItem('dt.theme')).toBe('emerald')

    embed.resetEmbedContext()
    await Promise.resolve()
    expect(
      document.documentElement.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
  })
})
