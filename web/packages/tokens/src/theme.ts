/**
 * @fileoverview 提供设计令牌运行时读取与祖先节点主题变更监听能力。
 */

// 控件各尺寸档位的标准像素高度。
export const CONTROL_SIZE_PX = {
  sm: 32,
  md: 40,
  lg: 48,
} as const

/**
 * 读取指定 CSS 变量的计算值，缺席时返回兜底值。
 * @param name 待读取的 CSS 变量名
 * @param fallback 变量缺失或为空时的返回值
 * @param host 用于计算级联样式的宿主元素
 */
export function readToken(
  name: string,
  fallback: string,
  host?: Element | null,
): string {
  if (typeof window === 'undefined') return fallback
  const target = host ?? document.documentElement
  const value = getComputedStyle(target).getPropertyValue(name).trim()
  return value || fallback
}

const THEME_ATTRS = ['style', 'class'] // 监听祖先节点上可触发主题变化的属性列表。

/** 主题变更监听的可选配置。 */
interface ThemeObservation {
  themeTarget?: Element
  onLayoutChange?: () => void
}

/**
 * 采集目标元素当前生效的自定义属性与前景色快照。
 * @param target 目标元素
 */
function computedTheme(target: Element): Map<string, string> {
  const style = getComputedStyle(target)
  const values = new Map([['color', style.color]])
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index)
    if (name.startsWith('--')) values.set(name, style.getPropertyValue(name))
  }
  return values
}

/**
 * 判断两次主题快照是否存在实质变更。
 * @param previous 上一次主题快照
 * @param current 当前主题快照
 */
function themeChanged(
  previous: Map<string, string>,
  current: Map<string, string>,
): boolean {
  if (previous.size !== current.size) return true
  for (const [name, value] of current) {
    if (previous.get(name) !== value) return true
  }
  return false
}

/**
 * 监听宿主祖先链的主题变更并返回解除监听函数。
 * @param host 监听起点元素
 * @param onChange 生效主题变化时触发的回调
 * @param options 主题读取目标与布局复查回调配置
 */
export function observeThemeChange(
  host: Element,
  onChange: () => void,
  { themeTarget = host, onLayoutChange }: ThemeObservation = {},
): () => void {
  if (typeof MutationObserver === 'undefined') return () => {}
  let previous = computedTheme(themeTarget)
  const observer = new MutationObserver(() => {
    const current = computedTheme(themeTarget)
    if (!themeChanged(previous, current)) {
      onLayoutChange?.()
      return
    }
    previous = current
    onChange()
  })
  let node = host.parentElement
  while (node) {
    observer.observe(node, { attributes: true, attributeFilter: THEME_ATTRS })
    node = node.parentElement
  }
  return () => observer.disconnect()
}
