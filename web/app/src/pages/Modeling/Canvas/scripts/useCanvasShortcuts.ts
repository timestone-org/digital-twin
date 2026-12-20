/** @fileoverview 注册并分发建模画布的全局键盘快捷键。 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useWorkspacePage } from '@/features/workspace/context'
import { ownsKeyboard } from '@/utils/keyboardOwner'

const NUDGE_STEP = 8 // 方向键默认微调像素步长
const NUDGE_LEAP = 40 // 按住 Shift 时的方向键微调像素步长

/** 画布快捷键对应的业务操作集合。 */
export interface ShortcutActions {
  removeSelected: () => void
  undo: () => void
  redo: () => void
  clearSelection: () => void
  selectAll: () => void
  copy: () => void
  paste: () => void
  duplicate: () => void
  rename: () => void
  openConfig: () => void
  fit: () => void
  save: () => void
  nudge: (deltaLeft: number, deltaTop: number) => void
  canEdit: () => boolean
}

/** 无参数快捷键动作名称联合类型。 */
type SimpleAction = Exclude<keyof ShortcutActions, 'nudge' | 'canEdit'>

// 只读状态下仍允许响应的非修改类快捷键动作集合
const READONLY_SAFE = new Set<SimpleAction>([
  'clearSelection',
  'selectAll',
  'copy',
  'openConfig',
  'fit',
])

/**
 * 解析带修饰键的组合按键对应的快捷键动作。
 * @param event 键盘事件对象
 */
function withModifier(event: KeyboardEvent): SimpleAction | null {
  const key = event.key.toLowerCase()
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
  if (key === 'y') return 'redo'
  if (key === 'a') return 'selectAll'
  if (key === 'c') return 'copy'
  if (key === 'v') return 'paste'
  if (key === 'd') return 'duplicate'
  if (key === 's') return 'save'
  if (key === '0') return 'fit'
  return null
}

/** 判断页面中是否存在非折叠的文本选区。 */
function hasTextSelection(): boolean {
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed
}

/**
 * 解析方向键事件对应的位移增量。
 * @param event 键盘事件对象
 */
function nudgeOf(event: KeyboardEvent): [number, number] | null {
  const step = event.shiftKey ? NUDGE_LEAP : NUDGE_STEP
  if (event.key === 'ArrowLeft') return [-step, 0]
  if (event.key === 'ArrowRight') return [step, 0]
  if (event.key === 'ArrowUp') return [0, -step]
  if (event.key === 'ArrowDown') return [0, step]
  return null
}

/**
 * 解析键盘事件对应的无参数快捷键动作。
 * @param event 键盘事件对象
 */
function actionOf(event: KeyboardEvent): SimpleAction | null {
  if (event.metaKey || event.ctrlKey) return withModifier(event)
  if (event.key === 'Escape') return 'clearSelection'
  if (event.key === 'Delete' || event.key === 'Backspace') {
    return 'removeSelected'
  }
  if (event.key === 'F2') return 'rename'
  if (event.key === 'Enter') return 'openConfig'
  return null
}

/**
 * 判断指定快捷键动作在当前状态下是否允许执行。
 * @param action 待执行的快捷键动作
 * @param actions 快捷键业务操作集合
 */
function isAllowed(action: SimpleAction, actions: ShortcutActions): boolean {
  if (action === 'copy' && hasTextSelection()) return false
  return READONLY_SAFE.has(action) || actions.canEdit()
}

/**
 * 在画布页面激活期间绑定并处理全局快捷键。
 * @param actions 快捷键业务操作集合
 */
export function useCanvasShortcuts(actions: ShortcutActions): void {
  const page = useWorkspacePage()
  const active = page?.active ?? ref(true)
  /**
   * 过滤按键归属并分发匹配的画布快捷键动作。
   * @param event 键盘事件对象
   */
  function onKey(event: KeyboardEvent): void {
    if (!active.value) return
    if (ownsKeyboard(event.target)) return
    const nudge = event.metaKey || event.ctrlKey ? null : nudgeOf(event)
    if (nudge !== null) {
      if (!actions.canEdit()) return
      event.preventDefault()
      return actions.nudge(nudge[0], nudge[1])
    }
    const action = actionOf(event)
    if (action === null || !isAllowed(action, actions)) return
    event.preventDefault()
    actions[action]()
  }

  onMounted(() => window.addEventListener('keydown', onKey))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
}
