/**
 * @fileoverview 2D 孪生编辑器的键盘快捷键判定与监听挂载，支持保存、撤销重做、
 * 剪贴板操作、删除、全选、取消与方向键微调。
 */
import { TWIN_2D_DEFAULT_GRID } from '@dt/twin2d'
import type { Pt } from '@dt/twin2d'
import { onMounted, onUnmounted } from 'vue'
import { useWorkspacePage } from '@/features/workspace/context'
import { ownsKeyboard } from '@/utils/keyboardOwner'

// 方向键对应的单位位移映射
export const TWIN_2D_ARROWS: Readonly<Record<string, Pt>> = Object.freeze({
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
})

const COARSE_FACTOR = 10 // Shift 粗调倍率

/** 判断当前焦点是否位于应独占键盘的控件内。 */
export function isTwin2dFormFocused(): boolean {
  return ownsKeyboard(document.activeElement)
}

/** 编辑器快捷键动作类型。 */
export type Twin2dShortcutAction =
  | 'save'
  | 'undo'
  | 'redo'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'duplicate'
  | 'remove'
  | 'selectAll'
  | 'escape'
  | 'nudge'

// 带修饰键的编辑快捷键映射表
const EDIT_COMMAND: Readonly<Record<string, Twin2dShortcutAction>> =
  Object.freeze({
    z: 'undo',
    y: 'redo',
    c: 'copy',
    x: 'cut',
    v: 'paste',
    d: 'duplicate',
    a: 'selectAll',
  })

/**
 * 计算方向键单次微调的步长。
 * @param event 键盘事件
 * @param grid 当前画布栅格步长
 */
export function twin2dNudgeStep(event: KeyboardEvent, grid: number): number {
  if (event.altKey) return 1
  const step =
    Number.isFinite(grid) && grid >= 1 ? Math.round(grid) : TWIN_2D_DEFAULT_GRID
  return event.shiftKey ? step * COARSE_FACTOR : step
}

/**
 * 计算方向键对应的位移向量，非方向键返回 null。
 * @param event 键盘事件
 * @param grid 当前画布栅格步长
 */
export function twin2dNudgeOf(event: KeyboardEvent, grid: number): Pt | null {
  const at = TWIN_2D_ARROWS[event.key]
  if (at === undefined) return null
  const step = twin2dNudgeStep(event, grid)
  return { x: at.x * step, y: at.y * step }
}

/**
 * 解析带命令修饰键的快捷键动作。
 * @param event 键盘事件
 */
function commandActionOf(event: KeyboardEvent): Twin2dShortcutAction | null {
  const action = EDIT_COMMAND[event.key.toLowerCase()] ?? null
  return action === 'undo' && event.shiftKey ? 'redo' : action
}

/**
 * 解析不带命令修饰键的快捷键动作。
 * @param event 键盘事件
 */
function plainActionOf(event: KeyboardEvent): Twin2dShortcutAction | null {
  const key = event.key
  if (key === 'Delete' || key === 'Backspace') return 'remove'
  return key in TWIN_2D_ARROWS ? 'nudge' : null
}

/**
 * 判定键盘事件触发的快捷键动作，未命中时返回 null。
 * @param event 键盘事件
 * @param formFocused 当前焦点是否位于应独占键盘的控件内
 */
export function twin2dShortcutOf(
  event: KeyboardEvent,
  formFocused: boolean,
): Twin2dShortcutAction | null {
  const withCommand = event.metaKey || event.ctrlKey
  if (withCommand && event.key.toLowerCase() === 's') return 'save'
  if (event.key === 'Escape') return formFocused ? null : 'escape'
  if (formFocused) return null
  return withCommand ? commandActionOf(event) : plainActionOf(event)
}

/** 快捷键动作回调集合。 */
export interface Twin2dShortcutHandlers {
  save: () => void
  undo: () => void
  redo: () => void
  copy: () => void
  cut: () => void
  paste: () => void
  duplicate: () => void
  remove: () => void
  selectAll: () => void
  /** 取消当前手势或清除选中。 */
  escape: () => void
  /** 按指定位移微调选中对象。 */
  nudge: (at: Pt, repeat: boolean) => void
}

/** 快捷键监听注册选项。 */
export interface Twin2dShortcutOptions {
  handlers: Twin2dShortcutHandlers
  /** 获取当前画布栅格步长。 */
  grid: () => number
  /** 判断是否暂停编辑快捷键。 */
  suspended?: () => boolean
}

/**
 * 注册 2D 孪生编辑器的全局键盘快捷键监听。
 * @param options 回调、栅格步长与暂停判断选项
 */
export function useTwin2dShortcuts(options: Twin2dShortcutOptions): void {
  const page = useWorkspacePage()
  let listeners: AbortController | null = null

  /**
   * 执行指定快捷键动作对应的回调。
   * @param action 快捷键动作
   * @param event 原始键盘事件
   */
  function run(action: Twin2dShortcutAction, event: KeyboardEvent): void {
    const { handlers } = options
    if (action === 'nudge') {
      const at = twin2dNudgeOf(event, options.grid())
      if (at !== null) handlers.nudge(at, event.repeat)
      return
    }
    handlers[action]()
  }

  /**
   * 处理窗口按键事件并分发快捷键动作。
   * @param event 键盘事件
   */
  function onKeyDown(event: KeyboardEvent): void {
    if (page?.active.value === false) return
    if (options.suspended?.() === true) {
      if (event.key === 'Escape') options.handlers.escape()
      return
    }
    const formFocused = isTwin2dFormFocused()
    if (event.key === 'Escape' && formFocused) {
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
      return
    }
    const action = twin2dShortcutOf(event, formFocused)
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
