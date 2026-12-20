/** @fileoverview 输入法组词期间按键事件的判定工具。 */

const IME_PROCESS_KEY_CODE = 229 // 输入法处理中的按键码

/**
 * 判断键盘按下事件是否发生在输入法组词期间。
 * @param event 键盘按下事件
 */
export function isImeKeydown(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE
}
