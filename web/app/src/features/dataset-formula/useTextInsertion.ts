/** @fileoverview 管理文本输入框的选区状态与片段插入操作。 */

import { nextTick, ref, type Ref } from 'vue'

import { spliceText, type InsertPayload } from './text'

/** 文本框选区维护与片段插入能力接口。 */
export interface TextInsertion {
  selection: Ref<{ start: number; end: number }>
  /** 同步输入框当前选区。 */
  sync: () => void
  /** 将选区移动到文本末尾。 */
  moveToEnd: (length: number) => void
  /** 返回当前选区对应的子串。 */
  selected: (text: string) => string
  /** 在当前选区插入片段并恢复光标与焦点。 */
  insert: (
    text: string,
    payload: InsertPayload,
    commit: (next: string) => void,
  ) => Promise<void>
}

/**
 * 创建绑定到目标文本框的选区与插入控制器。
 * @param element 返回当前目标文本框元素的函数
 */
export function useTextInsertion(
  element: () => HTMLTextAreaElement | null,
): TextInsertion {
  const selection = ref({ start: 0, end: 0 })

  /** 从当前文本框同步选区起止位置。 */
  function sync(): void {
    const node = element()
    if (node === null) return
    selection.value = { start: node.selectionStart, end: node.selectionEnd }
  }

  /**
   * 将选区重置到指定文本长度的末尾位置。
   * @param length 新文本长度
   */
  function moveToEnd(length: number): void {
    selection.value = { start: length, end: length }
  }

  /**
   * 截取当前选区对应的文本片段。
   * @param text 完整文本
   */
  function selected(text: string): string {
    return text.slice(selection.value.start, selection.value.end)
  }

  /**
   * 在当前选区插入片段并提交新文本，同时恢复输入焦点与光标位置。
   * @param text 插入前的全文
   * @param payload 待插入的片段及光标偏移
   * @param commit 写回新文本的回调
   */
  async function insert(
    text: string,
    payload: InsertPayload,
    commit: (next: string) => void,
  ): Promise<void> {
    const { start, end } = selection.value
    const next = spliceText(text, start, end, payload.snippet, payload.caret)
    selection.value = { start: next.start, end: next.end }
    commit(next.text)
    await nextTick()
    const node = element()
    if (node !== null) {
      node.focus()
      node.setSelectionRange(next.start, next.end)
    }
  }

  return { selection, sync, moveToEnd, selected, insert }
}
