/** @fileoverview 提供全局快捷键让位判定，判断当前焦点是否位于可编辑表单元素内。 */
import { ownsKeyboard } from '@/utils/keyboardOwner'

/** 判断当前文档焦点元素是否应独占键盘输入。 */
export function isFormFocused(): boolean {
  return ownsKeyboard(document.activeElement)
}
