/**
 * @fileoverview 单屏主题的读取与宿主注入；未配置时继承系统主题。
 */
import { provideOverlayTheme } from '@dt/ui'
import { applyScopedTheme, listThemes } from '@dt/tokens'
import { inject, watchEffect, type InjectionKey, type Ref } from 'vue'

/** 单屏主题配置读取函数类型。 */
type DashboardThemeSource = () => Record<string, unknown> | undefined

// 单屏主题依赖注入键
export const DASHBOARD_THEME_KEY: InjectionKey<DashboardThemeSource> =
  Symbol('dashboard-theme')

// 画布可选底纹选项列表
export const BACKGROUND_OPTIONS = [
  { value: '', label: '跟随主题' },
  { value: 'atlas', label: '深海透视网格' },
  { value: 'solid', label: '纯色' },
  { value: 'mesh', label: '三色渐变' },
  { value: 'mesh-dots', label: '三色渐变与点阵' },
] as const

/** 画布可选底纹取值类型。 */
export type DashboardBackground = (typeof BACKGROUND_OPTIONS)[number]['value']

/**
 * 从配置值解析画布底纹，未知取值回退到跟随主题。
 * @param value 配置中的底纹取值
 */
export function dashboardBackground(value: unknown): DashboardBackground {
  return (
    BACKGROUND_OPTIONS.find((option) => option.value === value)?.value ?? ''
  )
}

/**
 * 读取已登记的单屏主题 ID，缺失或失效时返回 null 以跟随系统主题。
 * @param themeJson 单屏主题配置对象
 */
export function dashboardThemeId(
  themeJson: Record<string, unknown> | undefined,
): string | null {
  const id = themeJson?.__base
  return typeof id === 'string' && listThemes().some((theme) => theme.id === id)
    ? id
    : null
}

/**
 * 随配置与宿主变化应用局部主题，卸载时释放覆盖。
 * @param host 画布、预览或运行页的主题宿主
 * @param themeJson 缺省时读取编辑器注入的草稿
 */
export function useDashboardTheme(
  host: Ref<HTMLElement | null>,
  themeJson: DashboardThemeSource = inject(
    DASHBOARD_THEME_KEY,
    () => undefined,
  ),
): void {
  provideOverlayTheme(() => dashboardThemeId(themeJson()))
  watchEffect(
    (onCleanup) => {
      const el = host.value
      const theme = themeJson()
      const id = dashboardThemeId(theme)
      const background = dashboardBackground(theme?.__background)
      if (el === null) return
      applyScopedTheme(el, id)
      if (background) el.dataset.dashboardBackground = background
      onCleanup(() => {
        delete el.dataset.dashboardBackground
        applyScopedTheme(el, null)
      })
    },
    { flush: 'post' },
  )
}
