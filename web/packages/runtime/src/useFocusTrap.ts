/** @fileoverview 浮层焦点约束，负责挂载聚焦、Tab 键焦点循环与卸载焦点归还。 */
import { nextTick, onBeforeUnmount, onMounted, type Ref } from 'vue'

// 可聚焦元素选择器
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 将 Tab 焦点限制在指定面板元素内，并在卸载时恢复原焦点。
 * @param panel 焦点限制容器元素引用
 */
export function useFocusTrap(panel: Ref<HTMLElement | null>): {
  /** 供宿主在 Tab 按键时调用的焦点循环处理器。 */
  trapTab: (event: KeyboardEvent) => void
} {
  let previouslyFocused: HTMLElement | null = null

  /** 获取容器内当前可见且可聚焦的元素列表。 */
  function focusables(): HTMLElement[] {
    const host = panel.value
    if (host === null) return []
    return [...host.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.offsetParent !== null || element === host,
    )
  }

  /**
   * 处理 Tab 按键，使焦点在面板内循环切换。
   * @param event 键盘事件
   */
  function trapTab(event: KeyboardEvent): void {
    const list = focusables()
    if (list.length === 0) {
      event.preventDefault()
      panel.value?.focus()
      return
    }
    const first = list[0]
    const last = list[list.length - 1]
    const active = document.activeElement
    const atEdge = event.shiftKey
      ? active === first || active === panel.value
      : active === last
    if (!atEdge) return
    event.preventDefault()
    const wrapTo = event.shiftKey ? last : first
    wrapTo?.focus()
  }

  onMounted(async () => {
    previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    await nextTick()
    panel.value?.focus()
  })

  onBeforeUnmount(() => {
    previouslyFocused?.focus()
  })

  return { trapTab }
}
