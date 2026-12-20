/**
 * @fileoverview 寻址键改名草稿状态管理，编辑期间暂存输入并在提交时校验唯一性与非空性。
 */
import { ref } from 'vue'

/** 改名落不下去时的两句说明。 */
export interface Twin2dKeyMessages {
  /** 空名。 */
  empty: string
  /** 与同一份表里另一条重名。 */
  taken: string
}

/** 一份表上的改名草稿。 */
export interface Twin2dKeyDrafts {
  /** 这一格现在显示什么：正在改就是草稿，没在改就是文档里的键。 */
  textOf: (key: string) => string
  /** 这一格现在为什么落不下去；落得下去时是空串。 */
  errorOf: (key: string) => string
  /** 写入指定键的编辑草稿。 */
  edit: (key: string, raw: string) => void
  /** 提交并清理草稿，校验通过时返回新键名，否则返回 null。 */
  commit: (key: string) => string | null
  /** 清空全部键改名草稿。 */
  reset: () => void
}

/**
 * 创建寻址键改名草稿状态管理器。
 * @param keys 获取当前全部有效键名的回调
 * @param messages 校验失败时的提示文案集合
 */
export function useKeyDrafts(
  keys: () => readonly string[],
  messages: Twin2dKeyMessages,
): Twin2dKeyDrafts {
  const drafts = ref<Record<string, string>>({})

  /**
   * 判断新键名是否与已有其他键冲突。
   * @param key 当前编辑的原始键名
   * @param next 候选新键名
   */
  function isTaken(key: string, next: string): boolean {
    return next !== key && keys().includes(next)
  }

  /**
   * 获取指定键当前应显示的文本。
   * @param key 原始键名
   */
  function textOf(key: string): string {
    return drafts.value[key] ?? key
  }

  /**
   * 获取指定键当前草稿的校验错误信息。
   * @param key 原始键名
   */
  function errorOf(key: string): string {
    const draft = drafts.value[key]
    if (draft === undefined) return ''
    const next = draft.trim()
    if (next === '') return messages.empty
    return isTaken(key, next) ? messages.taken : ''
  }

  /**
   * 更新指定键的输入草稿。
   * @param key 原始键名
   * @param raw 最新输入值
   */
  function edit(key: string, raw: string): void {
    drafts.value = { ...drafts.value, [key]: raw }
  }

  /**
   * 提交并清理指定键的草稿，合法时返回新键名。
   * @param key 原始键名
   */
  function commit(key: string): string | null {
    const draft = drafts.value[key]
    if (draft === undefined) return null
    const next = draft.trim()
    const rest = { ...drafts.value }
    delete rest[key]
    drafts.value = rest
    if (next === '' || next === key || isTaken(key, next)) return null
    return next
  }

  /** 清空全部未提交草稿。 */
  function reset(): void {
    drafts.value = {}
  }

  return { textOf, errorOf, edit, commit, reset }
}
