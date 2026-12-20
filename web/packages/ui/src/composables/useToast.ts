/**
 * @fileoverview 全局消息通知队列管理，供宿主组件渲染消息并由业务侧推送或关闭。
 */

import { readonly, ref, type DeepReadonly, type Ref } from 'vue'
import type { DtIntent } from '@dt/contracts'

/** 单条消息通知的数据结构。 */
export interface DtToast {
  id: number
  intent: DtIntent
  title: string | undefined
  message: string
  /** 自动关闭时长（毫秒）；为 0 时不自动关闭。 */
  duration: number
}

/** 推送消息通知的可选参数。 */
export interface DtToastOptions {
  title?: string
  /** 覆盖默认自动关闭时长（毫秒）；为 0 时需手动关闭。 */
  duration?: number
}

const DURATION_MS = { error: 6000, default: 3500 } // 不同意图消息的默认停留时长（ms）

const items = ref<DtToast[]>([])
const timers = new Map<number, ReturnType<typeof setTimeout>>()
let sequence = 0

/**
 * 关闭指定标识的消息并清理其自动关闭定时器。
 * @param id 消息标识
 */
function dismiss(id: number): void {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
  items.value = items.value.filter((item) => item.id !== id)
}

const MAX_VISIBLE = 5 // 同时展示的最大消息数量

/**
 * 为指定消息设置或重置自动关闭定时器。
 * @param id 消息标识
 * @param duration 自动关闭时长（毫秒）
 */
function arm(id: number, duration: number): void {
  const previous = timers.get(id)
  if (previous !== undefined) clearTimeout(previous)
  timers.delete(id)
  if (duration > 0) {
    timers.set(
      id,
      setTimeout(() => dismiss(id), duration),
    )
  }
}

/**
 * 判断消息是否与最新一条内容完全一致并返回该条消息。
 * @param intent 消息意图
 * @param message 消息正文
 * @param title 可选标题
 * @param duration 自动关闭时长（毫秒）
 */
function repeatOfLatest(
  intent: DtIntent,
  message: string,
  title: string | undefined,
  duration: number,
): DtToast | undefined {
  const latest = items.value[items.value.length - 1]
  if (latest === undefined) return undefined
  const same =
    latest.intent === intent &&
    latest.message === message &&
    latest.title === title &&
    latest.duration === duration
  return same ? latest : undefined
}

/**
 * 向队列推送一条消息并返回消息标识。
 * @param intent 消息意图
 * @param message 消息正文
 * @param options 可选标题与停留时长配置
 */
function push(
  intent: DtIntent,
  message: string,
  options: DtToastOptions = {},
): number {
  const duration =
    options.duration ??
    (intent === 'danger' ? DURATION_MS.error : DURATION_MS.default)
  const repeat = repeatOfLatest(intent, message, options.title, duration)
  if (repeat !== undefined) {
    arm(repeat.id, duration)
    return repeat.id
  }
  while (items.value.length >= MAX_VISIBLE) {
    const oldest = items.value[0]
    if (oldest === undefined) break
    dismiss(oldest.id)
  }
  const id = ++sequence
  items.value = [
    ...items.value,
    { id, intent, message, title: options.title, duration },
  ]
  arm(id, duration)
  return id
}

/** 清空全部消息并取消所有自动关闭定时器。 */
function clear(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  items.value = []
}

/** 全局消息通知组合式函数对外暴露的接口。 */
interface ToastApi {
  toasts: DeepReadonly<Ref<DtToast[]>>
  info: (message: string, options?: DtToastOptions) => number
  success: (message: string, options?: DtToastOptions) => number
  warning: (message: string, options?: DtToastOptions) => number
  error: (message: string, options?: DtToastOptions) => number
  dismiss: (id: number) => void
  clear: () => void
}

/** 获取全局消息队列只读视图及操作方法。 */
export function useToast(): ToastApi {
  return {
    toasts: readonly(items),
    info: (message, options) => push('info', message, options),
    success: (message, options) => push('success', message, options),
    warning: (message, options) => push('warning', message, options),
    error: (message, options) => push('danger', message, options),
    dismiss,
    clear,
  }
}
