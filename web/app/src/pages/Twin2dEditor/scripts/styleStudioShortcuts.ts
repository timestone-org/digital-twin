/**
 * @fileoverview 节点与连线样式工作台的专属快捷键判定与全局监听挂载，
 * 支持缩放、图层调序、显隐切换、辅助视图开关、工具切换及速查弹窗。
 */
import { onMounted, onUnmounted } from 'vue'

import { useWorkspacePage } from '@/features/workspace/context'

import { isTwin2dFormFocused } from './shortcuts'

/** 工作台专属快捷键动作。 */
export type Twin2dStudioHotkey =
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'layerBackward'
  | 'layerForward'
  | 'toggleHidden'
  | 'toggleLock'
  | 'toggleGrid'
  | 'toggleOutline'
  | 'toggleAddPort'
  | 'selectTool'
  | 'finishPick'
  | 'toggleHelp'

// 单键快捷键映射表
const PLAIN_HOTKEYS: Readonly<Record<string, Twin2dStudioHotkey>> =
  Object.freeze({
    '+': 'zoomIn',
    '=': 'zoomIn',
    '-': 'zoomOut',
    '0': 'zoomReset',
    '[': 'layerBackward',
    ']': 'layerForward',
    h: 'toggleHidden',
    l: 'toggleLock',
    g: 'toggleGrid',
    o: 'toggleOutline',
    p: 'toggleAddPort',
    v: 'selectTool',
    '?': 'toggleHelp',
  })

/**
 * 判定按键事件是否触发工作台专属快捷键。
 * @param event 键盘事件
 * @param formFocused 焦点是否位于表单或弹窗内
 */
export function studioHotkeyOf(
  event: KeyboardEvent,
  formFocused: boolean,
): Twin2dStudioHotkey | null {
  if (formFocused || event.metaKey || event.ctrlKey || event.altKey) return null
  if (event.key === 'Enter') return 'finishPick'
  return PLAIN_HOTKEYS[event.key.toLowerCase()] ?? null
}

/** 样式工作台快捷键回调集合。 */
export interface StyleStudioHotkeyHandlers {
  suspended?: () => boolean
  onZoomIn?: () => void
  onZoomOut?: () => void
  onZoomReset?: () => void
  onLayerBackward?: () => void
  onLayerForward?: () => void
  onToggleHidden?: () => void
  onToggleLock?: () => void
  onToggleGrid?: () => void
  onToggleOutline?: () => void
  onToggleAddPort?: () => void
  onSelectTool?: () => void
  onFinishPick?: () => boolean
  onToggleHelp?: () => void
}

/**
 * 分发并执行指定的工作台快捷键回调。
 * @param action 快捷键动作
 * @param handlers 快捷键回调集合
 */
function dispatchHotkey(
  action: Twin2dStudioHotkey,
  handlers: StyleStudioHotkeyHandlers,
): boolean {
  const map: Record<Twin2dStudioHotkey, (() => void) | undefined> = {
    zoomIn: handlers.onZoomIn,
    zoomOut: handlers.onZoomOut,
    zoomReset: handlers.onZoomReset,
    layerBackward: handlers.onLayerBackward,
    layerForward: handlers.onLayerForward,
    toggleHidden: handlers.onToggleHidden,
    toggleLock: handlers.onToggleLock,
    toggleGrid: handlers.onToggleGrid,
    toggleOutline: handlers.onToggleOutline,
    toggleAddPort: handlers.onToggleAddPort,
    selectTool: handlers.onSelectTool,
    finishPick: undefined,
    toggleHelp: handlers.onToggleHelp,
  }
  if (action === 'finishPick') return handlers.onFinishPick?.() === true
  const fn = map[action]
  if (fn === undefined) return false
  fn()
  return true
}

/**
 * 挂载样式工作台专属快捷键监听。
 * @param handlers 各动作回调（按需提供，节点/连线工作台共用）
 */
export function useStyleStudioHotkeys(
  handlers: StyleStudioHotkeyHandlers,
): void {
  const page = useWorkspacePage()
  let controller: AbortController | null = null

  /**
   * 处理窗口按键事件并触发对应工作台快捷键。
   * @param event 键盘事件
   */
  function onKeyDown(event: KeyboardEvent): void {
    if (page?.active.value === false) return
    if (handlers.suspended?.() === true) {
      if (event.key === '?') {
        event.preventDefault()
        handlers.onToggleHelp?.()
      }
      return
    }
    const action = studioHotkeyOf(event, isTwin2dFormFocused())
    if (action === null) return
    if (dispatchHotkey(action, handlers)) event.preventDefault()
  }

  onMounted(() => {
    controller = new AbortController()
    window.addEventListener('keydown', onKeyDown, { signal: controller.signal })
  })

  onUnmounted(() => {
    controller?.abort()
    controller = null
  })
}
