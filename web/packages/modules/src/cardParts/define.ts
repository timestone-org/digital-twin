/**
 * @fileoverview 卡片部件定义与配置键规范化工具，负责生成前缀化字段键与过滤单档配置。
 */
import type { ConfigField } from '@dt/contracts'

import type { CardPartDefinition, CardPartInput } from './types'

export const CARD_PART_KIND_KEY = 'kind' // 部件档名字段键
export const CARD_PART_PLACE_KEY = 'place' // 部件占位字段键
export const CARD_PART_PLACES = ['block', 'left', 'right'] as const // 部件可选占位方式
/** 部件占位方式联合类型。 */
export type CardPartPlace = (typeof CARD_PART_PLACES)[number]

const SEPARATOR = '-' // 部件档名与字段键的分隔符

/**
 * 生成带部件档名前缀的字段键。
 * @param kind 部件档名
 * @param key 原始字段键
 */
export function partFieldKey(kind: string, key: string): string {
  return `${kind}${SEPARATOR}${key}`
}

/**
 * 从部件配置行中提取指定档名的去前缀配置。
 * @param kind 部件档名
 * @param row 部件配置行数据
 */
export function partConfigOf(
  kind: string,
  row: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const head = `${kind}${SEPARATOR}`
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith(head)) out[key.slice(head.length)] = value
  }
  return out
}

/**
 * 为字段键及显示条件补充部件档名前缀。
 * @param kind 部件档名
 * @param field 原始配置字段
 */
function prefixed(kind: string, field: ConfigField): ConfigField {
  const out: ConfigField = { ...field, key: partFieldKey(kind, field.key) }
  out.when =
    field.when === undefined
      ? { key: CARD_PART_KIND_KEY, in: [kind] }
      : { ...field.when, key: partFieldKey(kind, field.when.key) }
  return out
}

/**
 * 创建规范化后的卡片部件定义。
 * @param input 原始部件定义输入
 */
export function defineCardPart(input: CardPartInput): CardPartDefinition {
  return {
    ...input,
    fields: input.fields.map((field) => prefixed(input.kind, field)),
  }
}
