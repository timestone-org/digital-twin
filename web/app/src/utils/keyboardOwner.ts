/** @fileoverview 判定目标元素是否独占键盘输入焦点的工具函数。 */
// 需要独占键盘输入的交互元素选择器
const INTERACTIVE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="listbox"], [role="dialog"], [role="menu"], [role="menuitem"]'

/**
 * 判断目标元素是否应独占当前键盘事件。
 * @param target 按键事件目标或当前焦点元素
 */
export function ownsKeyboard(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest(INTERACTIVE_SELECTOR) !== null)
  )
}
