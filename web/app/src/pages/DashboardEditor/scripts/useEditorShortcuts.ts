/** @fileoverview 在编辑器激活期间监听全局键盘快捷键并分发至对应操作处理器。 */

import { onMounted, onUnmounted } from 'vue'
import { useWorkspacePage } from '@/features/workspace/context'

import { isFormFocused } from './isFormFocused'
import {
  ARROWS,
  nudgeStepOf,
  shortcutOf,
  type ShortcutAction,
} from './shortcutKeys'

export { shortcutOf } from './shortcutKeys'
export type {
  EditorShortcutHandlers,
  NudgeStep,
  ShortcutAction,
} from './shortcutKeys'

import type { EditorShortcutHandlers } from './shortcutKeys'

/** 编辑器快捷键注册配置。 */
export interface EditorShortcutOptions {
  handlers: EditorShortcutHandlers
  /** 覆盖层打开时暂停其余快捷键，仅保留 Esc 退出。 */
  suspended?: () => boolean
}

/**
 * 注册编辑器键盘快捷键并在页面卸载时自动清理。
 * @param options 快捷键处理器与暂停判定配置
 */
export function useEditorShortcuts(options: EditorShortcutOptions): void {
  const page = useWorkspacePage()
  const { handlers } = options
  let listeners: AbortController | null = null

  /**
   * 根据快捷键动作类型调用对应的处理函数。
   * @param action 解析后的快捷键动作
   * @param event 原始键盘事件
   */
  function run(action: ShortcutAction, event: KeyboardEvent): void {
    if (action === 'nudge') {
      const arrow = ARROWS[event.key]
      if (arrow !== undefined) {
        handlers.nudge(arrow[0], arrow[1], nudgeStepOf(event))
      }
      return
    }
    if (action === 'zoomStep') {
      handlers.zoomStep(event.key === '-' ? -1 : 1)
      return
    }
    handlers[action]()
  }

  /**
   * 处理全局按键事件并按当前页面与焦点状态分发动作。
   * @param event 键盘事件
   */
  function onKeyDown(event: KeyboardEvent): void {
    if (page?.active.value === false) return
    if (options.suspended?.() === true) {
      if (event.key === 'Escape') handlers.escape()
      return
    }
    const formFocused = isFormFocused()
    if (event.key === 'Escape' && formFocused) {
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
      return
    }
    const action = shortcutOf(event, formFocused)
    if (action === null) return
    event.preventDefault()
    run(action, event)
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
