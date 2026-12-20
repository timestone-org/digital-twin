/** @fileoverview 下拉选择器的键盘按键到动作映射。 */

/** 解析按键时所需的下拉状态。 */
export interface SelectKeyState {
  isOpen: boolean
  /** 是否启用搜索框。 */
  hasSearch: boolean
  hasQuery: boolean
}

/** 按键映射产生的下拉动作联合类型。 */
export type SelectAction =
  | { kind: 'open' }
  | { kind: 'move'; delta: number }
  | { kind: 'jump'; to: 'first' | 'last' }
  | { kind: 'pick' }
  | { kind: 'clear-query' }
  | { kind: 'toggle' }
  /** 关闭动作；`stop` 表示是否阻止事件继续冒泡。 */
  | { kind: 'close'; stop: boolean }

/** 按键解析函数类型。 */
type Resolver = (state: SelectKeyState) => SelectAction | null

// 按键与动作的映射表。
const HANDLERS: Readonly<Record<string, Resolver>> = {
  ArrowDown: (state) =>
    state.isOpen ? { kind: 'move', delta: 1 } : { kind: 'open' },
  ArrowUp: (state) =>
    state.isOpen ? { kind: 'move', delta: -1 } : { kind: 'open' },
  Home: (state) => (state.isOpen ? { kind: 'jump', to: 'first' } : null),
  End: (state) => (state.isOpen ? { kind: 'jump', to: 'last' } : null),
  Enter: (state) => (state.isOpen ? { kind: 'pick' } : { kind: 'open' }),
  ' ': (state) => (state.hasSearch ? null : { kind: 'toggle' }),
  Escape: (state) => {
    if (!state.isOpen) return null
    return state.hasQuery
      ? { kind: 'clear-query' }
      : { kind: 'close', stop: true }
  },
  Tab: (state) => (state.isOpen ? { kind: 'close', stop: false } : null),
}

/**
 * 将按键解析为下拉动作。
 * @param key 按键名称
 * @param state 当前下拉状态
 */
export function resolveKey(
  key: string,
  state: SelectKeyState,
): SelectAction | null {
  return HANDLERS[key]?.(state) ?? null
}
