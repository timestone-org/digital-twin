/**
 * @fileoverview 多个报告编辑器实例共享的 `<html theme-mode>` 引用计数与单监听同步，
 * 避免关闭任一页签抹掉另一活跃实例的主题，并在页签失活时暂停 MutationObserver。
 */

const THEME_ATTRIBUTE = 'theme-mode'

const activeOwners = new Set<symbol>()
let savedTheme: string | null = null
let observer: MutationObserver | null = null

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
 * 声明一个活跃的报告编辑器实例需要同步 `<html theme-mode>`。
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
 * 释放一个活跃实例的主题占用；最后一个活跃实例离开时断开监听并恢复原属性。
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
