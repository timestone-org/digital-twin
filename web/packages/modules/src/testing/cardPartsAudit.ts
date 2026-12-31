/**
 * @fileoverview 卡片部件定义一致性审计工具，用于检查必填项、字段冲突、条件引用与子槽声明。
 */
import type { ConfigField } from '@dt/contracts'

import { CARD_PART_KIND_KEY } from '../cardParts/define'
import type { CardPartDefinition, CardSlotKey } from '../cardParts/types'

const REQUIRED_TEXT = ['label', 'icon', 'hint'] as const // 部件定义必填文本字段

/**
 * 判断值是否为空白文本。
 * @param value 待检测的值
 */
function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

/**
 * 查找缺少必填文本或组件加载器的部件项。
 * @param parts 待检查的部件定义列表
 */
export function incompleteParts(
  parts: readonly CardPartDefinition[],
): string[] {
  return parts.flatMap((part) => [
    ...REQUIRED_TEXT.filter((key) => isBlank(part[key])).map(
      (key) => `${part.kind}.${key}`,
    ),
    ...(typeof part.component === 'function' ? [] : [`${part.kind}.component`]),
  ])
}

/**
 * 查找在部件定义间重复出现的配置字段键。
 * @param parts 待检查的部件定义列表
 */
export function duplicateFieldKeys(
  parts: readonly CardPartDefinition[],
): string[] {
  const seen = new Set<string>()
  const clashed = new Set<string>()
  for (const field of parts.flatMap((part) => part.fields)) {
    if (seen.has(field.key)) clashed.add(field.key)
    seen.add(field.key)
  }
  return [...clashed].sort()
}

/**
 * 查找 `when` 条件指向不存在字段键的配置项。
 * @param parts 待检查的部件定义列表
 * @param outerKeys 部件字段之外的同级键集合
 */
export function danglingPartConditions(
  parts: readonly CardPartDefinition[],
  outerKeys: readonly string[],
): string[] {
  const keys = new Set<string>([
    ...outerKeys,
    ...parts.flatMap((part) => part.fields.map((field) => field.key)),
  ])
  return parts.flatMap((part) =>
    part.fields
      .filter((field) => field.when !== undefined && !keys.has(field.when.key))
      .map((field) => `${field.key} → ${field.when?.key ?? ''}`),
  )
}

/**
 * 查找声明了未允许子槽的部件项。
 * @param parts 待检查的部件定义列表
 * @param allowed 允许声明的子槽集合
 */
export function strayPartSlots(
  parts: readonly CardPartDefinition[],
  allowed: readonly CardSlotKey[],
): string[] {
  const known = new Set<string>(allowed)
  return parts.flatMap((part) =>
    part.slots
      .filter((slot) => !known.has(slot))
      .map((slot) => `${part.kind}.${slot}`),
  )
}

/**
 * 查找无法关联到部件档名条件的字段键。
 * @param part 待检查的部件定义
 */
export function fieldsWithoutKindCondition(part: CardPartDefinition): string[] {
  const byKey = new Map(part.fields.map((field) => [field.key, field]))
  return part.fields
    .filter((field) => !reachesKind(field, byKey))
    .map((field) => field.key)
}

/**
 * 判断字段是否直接或间接依赖部件档名条件。
 * @param field 起始配置字段
 * @param byKey 当前部件的字段索引表
 */
function reachesKind(
  field: ConfigField,
  byKey: ReadonlyMap<string, ConfigField>,
): boolean {
  const seen = new Set<string>([field.key])
  let current: ConfigField | undefined = field
  while (current?.when !== undefined) {
    const key: string = current.when.key
    if (key === CARD_PART_KIND_KEY) return true
    if (seen.has(key) || !byKey.has(key)) return false
    seen.add(key)
    current = byKey.get(key)
  }
  return false
}
