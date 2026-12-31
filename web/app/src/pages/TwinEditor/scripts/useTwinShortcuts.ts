/**
 * @fileoverview 提供 3D 孪生编辑器的保存、撤销、重做与删除快捷键解析和绑定。
 * 表单控件获焦时撤销与删除交由控件处理，保存快捷键仍由编辑器接管。
 */
import { onMounted, onUnmounted } from 'vue'

import { useWorkspacePage } from '@/features/workspace/context'
import { ownsKeyboard } from '@/utils/keyboardOwner'

/** 孪生编辑器快捷键对应的动作类型。 */
export type TwinShortcutAction = 'save' | 'undo' | 'redo' | 'remove'

// 组合修饰键对应的快捷键动作映射
const COMMAND_ACTIONS: Readonly<Record<string, TwinShortcutAction>> =
  Object.freeze({ s: 'save', z: 'undo', y: 'redo' })

// 无修饰键对应的快捷键动作映射
const PLAIN_ACTIONS: Readonly<Record<string, TwinShortcutAction>> =
  Object.freeze({ delete: 'remove', backspace: 'remove' })

/**
 * 判定按键事件对应的编辑器动作；不匹配时返回 null。
 * @param event 键盘事件
 * @param formFocused 当前焦点是否位于独占键盘输入的元素内
 */
export function twinShortcutOf(
  event: KeyboardEvent,
  formFocused: boolean,
): TwinShortcutAction | null {
  const withCommand = event.metaKey || event.ctrlKey
  const table = withCommand ? COMMAND_ACTIONS : PLAIN_ACTIONS
  const action = table[event.key.toLowerCase()] ?? null
  if (action === null || (formFocused && action !== 'save')) return null
  return action === 'undo' && event.shiftKey ? 'redo' : action
}

/** 孪生编辑器快捷键挂载选项。 */
export interface TwinShortcutOptions {
  /** 各快捷键动作的执行回调。 */
  handlers: Record<TwinShortcutAction, () => void>
  /** 返回 true 时暂时挂起全部快捷键响应。 */
  suspended?: () => boolean
}

/**
 * 在组件生命周期内注册并清理 3D 孪生编辑器快捷键监听。
 * @param options 动作回调与暂停判定选项
 */
export function useTwinShortcuts(options: TwinShortcutOptions): void {
  const page = useWorkspacePage()
  let listeners: AbortController | null = null

  /**
   * 响应全局按键事件并分发至对应编辑器动作。
   * @param event 键盘事件
   */
  function onKeyDown(event: KeyboardEvent): void {
    if (page?.active.value === false) return
    if (options.suspended?.() === true) return
    const action = twinShortcutOf(event, ownsKeyboard(document.activeElement))
    if (action === null) return
    event.preventDefault()
    options.handlers[action]()
  }

  onMounted(() => {
    listeners = new AbortController()
    window.addEventListener('keydown', onKeyDown, { signal: listeners.signal })
  })

  onUnmounted(() => {
    listeners?.abort()
    listeners = null
  })
}
