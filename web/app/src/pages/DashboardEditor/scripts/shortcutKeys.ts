/**
 * @fileoverview 将键盘事件映射为编辑器快捷键动作，区分表单获焦时仍接管的全局手势与应让位给浏览器的编辑手势。
 */

/** 方向键微调步长档位。 */
export type NudgeStep = 'step' | 'fine' | 'coarse'

/** 编辑器快捷键动作处理器集合。 */
export interface EditorShortcutHandlers {
  save: () => void
  undo: () => void
  redo: () => void
  copy: () => void
  paste: () => void
  duplicate: () => void
  remove: () => void
  selectAll: () => void
  escape: () => void
  /** 方向键微调。 */
  nudge: (dx: number, dy: number, step: NudgeStep) => void
  /** 逐层或一步调整层序。 */
  orderForward: () => void
  orderBackward: () => void
  orderFront: () => void
  orderBack: () => void
  zoomStep: (direction: 1 | -1) => void
  /** 将画布缩放重置为 100%。 */
  zoomReset: () => void
  /** 将画布缩放调整为适应窗口。 */
  zoomFit: () => void
  help: () => void
}

/** 编辑器快捷键动作名称。 */
export type ShortcutAction = keyof EditorShortcutHandlers

// 方向键对应的单位偏移向量
export const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/**
 * 判定方向键微调的步长档位。
 * @param event 键盘事件
 */
export function nudgeStepOf(event: KeyboardEvent): NudgeStep {
  if (event.altKey) return 'fine'
  return event.shiftKey ? 'coarse' : 'step'
}

// 表单获焦时仍接管的全局组合键映射
const GLOBAL_COMMAND: Record<string, ShortcutAction> = {
  s: 'save',
  '+': 'zoomStep',
  '=': 'zoomStep',
  '-': 'zoomStep',
}

// 编辑器编辑类组合键映射
const EDIT_COMMAND: Record<string, ShortcutAction> = {
  z: 'undo',
  y: 'redo',
  c: 'copy',
  v: 'paste',
  d: 'duplicate',
  a: 'selectAll',
}

// 层序调整按键与方向映射
const ORDER_KEYS: Record<string, 'up' | 'down'> = {
  ']': 'up',
  '}': 'up',
  '[': 'down',
  '{': 'down',
}

/**
 * 将层序调整方向与置顶/置底标记映射为具体动作。
 * @param direction 调整方向
 * @param toEnd 是否直接移至顶层或底层
 */
function orderActionOf(
  direction: 'up' | 'down',
  toEnd: boolean,
): ShortcutAction {
  if (direction === 'up') return toEnd ? 'orderFront' : 'orderForward'
  return toEnd ? 'orderBack' : 'orderBackward'
}

/**
 * 判定表单获焦时仍需全局接管的快捷键动作。
 * @param event 键盘事件
 * @param withCommand 是否按下主修饰键
 */
function globalActionOf(
  event: KeyboardEvent,
  withCommand: boolean,
): ShortcutAction | null {
  if (!withCommand) return null
  if (event.key === '0') return event.shiftKey ? 'zoomFit' : 'zoomReset'
  return GLOBAL_COMMAND[event.key.toLowerCase()] ?? null
}

/**
 * 判定带主修饰键的编辑类快捷键动作。
 * @param event 键盘事件
 */
function commandEditActionOf(event: KeyboardEvent): ShortcutAction | null {
  const order = ORDER_KEYS[event.key]
  if (order !== undefined) return orderActionOf(order, event.shiftKey)
  const action = EDIT_COMMAND[event.key.toLowerCase()] ?? null
  return action === 'undo' && event.shiftKey ? 'redo' : action
}

/**
 * 判定未聚焦表单时的编辑类快捷键动作。
 * @param event 键盘事件
 * @param withCommand 是否按下主修饰键
 */
function editActionOf(
  event: KeyboardEvent,
  withCommand: boolean,
): ShortcutAction | null {
  const key = event.key
  if (withCommand) return commandEditActionOf(event)
  if (key === 'Delete' || key === 'Backspace') return 'remove'
  if (key === '?' || key === 'F1') return 'help'
  return key in ARROWS ? 'nudge' : null
}

/**
 * 判定一次按键触发的快捷键动作，未命中时返回 null。
 * @param event 键盘事件
 * @param formFocused 焦点是否位于表单类元素内
 */
export function shortcutOf(
  event: KeyboardEvent,
  formFocused: boolean,
): ShortcutAction | null {
  if (event.key === 'Escape') return formFocused ? null : 'escape'
  const withCommand = event.metaKey || event.ctrlKey
  const global = globalActionOf(event, withCommand)
  if (global !== null) return global
  if (formFocused) return null
  return editActionOf(event, withCommand)
}
