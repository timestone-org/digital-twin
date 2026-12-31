/**
 * @fileoverview 助手输入区与面板的按键动作判定，提供平台修饰键展示名称。
 */

/** 输入区按键触发的动作类型；返回 null 表示保留默认输入行为。 */
export type ComposeKeyAction = 'send' | 'recall'

/** 用于按键动作判定的按键事件摘要。 */
export interface ComposeKeyStroke {
  key: string
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  /** 是否处于输入法组合输入阶段。 */
  isComposing: boolean
  keyCode: number
}

/**
 * 根据按键信息与草稿状态判定输入区动作。
 * @param stroke 按键事件摘要
 * @param hasDraft 当前草稿是否非空
 */
export function composeKeyOf(
  stroke: ComposeKeyStroke,
  hasDraft: boolean,
): ComposeKeyAction | null {
  if (stroke.key === 'Enter') return enterOf(stroke)
  if (stroke.key === 'ArrowUp') return recallOf(stroke, hasDraft)
  return null
}

/**
 * 判定回车键是否触发发送消息。
 * @param stroke 按键事件摘要
 */
function enterOf(stroke: ComposeKeyStroke): ComposeKeyAction | null {
  if (stroke.isComposing || stroke.keyCode === 229) return null
  return stroke.shiftKey || stroke.altKey ? null : 'send'
}

/**
 * 判定上方向键是否触发召回上一条消息。
 * @param stroke 按键事件摘要
 * @param hasDraft 当前草稿是否非空
 */
function recallOf(
  stroke: ComposeKeyStroke,
  hasDraft: boolean,
): ComposeKeyAction | null {
  const modified =
    stroke.shiftKey || stroke.altKey || stroke.metaKey || stroke.ctrlKey
  return modified || hasDraft ? null : 'recall'
}

/**
 * 判断按键组合是否为切换助手面板的快捷键。
 * @param stroke 按键事件摘要
 */
export function isAssistantToggle(stroke: ComposeKeyStroke): boolean {
  return (
    stroke.key.toLowerCase() === 'i' &&
    (stroke.metaKey || stroke.ctrlKey) &&
    !stroke.shiftKey &&
    !stroke.altKey
  )
}

/**
 * 根据平台标识返回主修饰键的显示名称。
 * @param platform 运行平台标识字符串
 */
export function modLabelOf(platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘' : 'Ctrl'
}
