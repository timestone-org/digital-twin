/**
 * @fileoverview 节点与连线样式工作台专属快捷键：视图缩放（+ / - / 0）、图层调序（[ / ]）、
 * 显隐切换（H）、网格/轮廓开关（G / O）、工具切换（V / P）、取点确认（Enter）与速查弹窗（?）。
 *
 * ⚠ 表单/弹窗获焦时自动让位（复用 `isTwin2dFormFocused`），卸载时通过 `AbortController` 摘除监听。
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
  | 'toggleGrid'
  | 'toggleOutline'
  | 'toggleAddPort'
  | 'selectTool'
  | 'finishPick'
  | 'toggleHelp'

/** 单键映射表（不含修饰键，大小写归一化后匹配）。 */
const PLAIN_HOTKEYS: Readonly<Record<string, Twin2dStudioHotkey>> =
  Object.freeze({
    '+': 'zoomIn',
    '=': 'zoomIn',
    '-': 'zoomOut',
    '0': 'zoomReset',
    '[': 'layerBackward',
    ']': 'layerForward',
    h: 'toggleHidden',
    g: 'toggleGrid',
    o: 'toggleOutline',
    p: 'toggleAddPort',
    v: 'selectTool',
    '?': 'toggleHelp',
  })

/**
 * 判定一次按键是否命中工作台专属快捷键；表单获焦或带 Ctrl/Meta/Alt 修饰时一律放行。
 * @param event 键盘事件
 * @param formFocused 焦点是否落在表单/弹窗内
 */
export function studioHotkeyOf(
  event: KeyboardEvent,
  formFocused: boolean,
): Twin2dStudioHotkey | null {
  if (formFocused || event.metaKey || event.ctrlKey || event.altKey) return null
  if (event.key === 'Enter') return 'finishPick'
  return PLAIN_HOTKEYS[event.key.toLowerCase()] ?? null
}

export interface StyleStudioHotkeyHandlers {
  suspended?: () => boolean
  onZoomIn?: () => void
  onZoomOut?: () => void
  onZoomReset?: () => void
  onLayerBackward?: () => void
  onLayerForward?: () => void
  onToggleHidden?: () => void
  onToggleGrid?: () => void
  onToggleOutline?: () => void
  onToggleAddPort?: () => void
  onSelectTool?: () => void
  onFinishPick?: () => boolean
  onToggleHelp?: () => void
}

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
