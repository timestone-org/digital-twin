/** @fileoverview 检查器分区的会话内折叠状态记忆，按分区标题保持开合取舍。 */
import { reactive } from 'vue'

/** 用户显式点过的分区；没点过的不在表里，按各检查器给的初值走。 */
const choices = reactive(new Map<string, boolean>())

/**
 * 这一节现在该不该展开。
 * @param title 分区标题
 * @param defaultOpen 用户没点过时的初值
 */
export function isSectionOpen(title: string, defaultOpen: boolean): boolean {
  return choices.get(title) ?? defaultOpen
}

/**
 * 记下用户这一次的取舍。
 * @param title 分区标题
 * @param open 展开还是折叠
 */
export function setSectionOpen(title: string, open: boolean): void {
  choices.set(title, open)
}

/** 清空记忆，供测试隔离。 */
export function __resetSectionCollapse(): void {
  choices.clear()
}
