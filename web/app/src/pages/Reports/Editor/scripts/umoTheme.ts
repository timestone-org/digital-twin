/**
 * @fileoverview 多报告编辑器实例共享的主题属性引用计数与同步控制。
 */

const THEME_ATTRIBUTE = 'theme-mode' // 文档主题属性名

const activeOwners = new Set<symbol>()
let savedTheme: string | null = null
let observer: MutationObserver | null = null

/** 根据当前色彩方案同步文档主题属性。 */
function syncThemeAttribute(): void {
  const isDark = getComputedStyle(
    document.documentElement,
  ).colorScheme.includes('dark')
  document.documentElement.setAttribute(
    THEME_ATTRIBUTE,
    isDark ? 'dark' : 'light',
  )
}

/**
 * 注册活跃报告编辑器实例并按需开启主题同步。
 * @param owner 实例唯一令牌
 */
export function acquireUmoTheme(owner: symbol): void {
  if (activeOwners.has(owner)) return
  if (activeOwners.size === 0) {
    savedTheme = document.documentElement.getAttribute(THEME_ATTRIBUTE)
    syncThemeAttribute()
    observer = new MutationObserver(syncThemeAttribute)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    })
  }
  activeOwners.add(owner)
}

/**
 * 释放活跃实例的主题占用，最后一个实例离开时恢复原主题属性。
 * @param owner 实例唯一令牌
 */
export function releaseUmoTheme(owner: symbol): void {
  if (!activeOwners.delete(owner)) return
  if (activeOwners.size > 0) return
  observer?.disconnect()
  observer = null
  if (savedTheme === null) {
    document.documentElement.removeAttribute(THEME_ATTRIBUTE)
  } else {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, savedTheme)
  }
  savedTheme = null
}
