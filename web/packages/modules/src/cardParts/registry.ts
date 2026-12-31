/**
 * @fileoverview 卡片部件注册表，维护部件档名到部件定义的映射与查询。
 */
import type { CardPartDefinition } from './types'

/** 部件注册告警回调类型。 */
export type CardPartWarn = (message: string) => void

/** 忽略告警的默认空回调。 */
const DISCARD: CardPartWarn = () => undefined

const parts = new Map<string, CardPartDefinition>()
let warn: CardPartWarn = DISCARD

/**
 * 设置部件注册期告警接收回调。
 * @param sink 告警消息处理函数
 */
export function setCardPartWarn(sink: CardPartWarn): void {
  warn = sink
}

/**
 * 注册卡片部件定义；同档重复注册时覆盖旧定义。
 * @param part 待注册的部件定义
 */
export function registerCardPart(part: CardPartDefinition): void {
  const kind = typeof part.kind === 'string' ? part.kind.trim() : ''
  if (kind === '') {
    throw new Error('部件定义必须有 kind')
  }
  const existing = parts.get(kind)
  if (existing !== undefined && existing !== part) {
    warn(`部件 ${kind} 被重复登记，后登记的生效`)
  }
  parts.set(kind, part)
}

/**
 * 按档名获取已注册的部件定义。
 * @param kind 部件档名
 */
export function getCardPart(kind: string): CardPartDefinition | undefined {
  return parts.get(kind)
}

/** 获取按注册顺序排列的全部部件定义。 */
export function listCardParts(): readonly CardPartDefinition[] {
  return [...parts.values()]
}

/**
 * 返回指定档名列表中尚未注册的部件档名。
 * @param kinds 待检查的部件档名列表
 */
export function missingCardParts(kinds: readonly string[]): readonly string[] {
  return kinds.filter((kind) => !parts.has(kind))
}

/** 清空已注册部件及告警回调，用于测试隔离。 */
export function __resetCardParts(): void {
  parts.clear()
  warn = DISCARD
}
