/**
 * @fileoverview 可组合卡片的数据格分组与值规则求值工具。
 */
import { readText } from '../../shared/config'
import {
  evaluateValueRules,
  type ValueHit,
  type ValueRule,
} from '../../shared/valueRules'

export const CARD_GROUPINGS = ['none', 'section', 'tabs'] as const // 卡片分组展示模式
/** 卡片分组展示模式类型。 */
export type CardGrouping = (typeof CARD_GROUPINGS)[number]

export const UNGROUPED_LABEL = '其他' // 未命名分组的默认标签

/** 单个分组及其包含的数据格下标列表。 */
export interface CardGroup {
  name: string
  indexes: number[]
}

/**
 * 按分组名称对数据格归组并保持首次出现顺序。
 * @param groups 各数据格的原始分组名称列表
 */
export function toCardGroups(groups: readonly unknown[]): CardGroup[] {
  const out: CardGroup[] = []
  const seen = new Map<string, CardGroup>()
  groups.forEach((raw, index) => {
    const name = readText(raw).trim() || UNGROUPED_LABEL
    const found = seen.get(name)
    if (found === undefined) {
      const made: CardGroup = { name, indexes: [index] }
      seen.set(name, made)
      out.push(made)
    } else {
      found.indexes.push(index)
    }
  })
  return out
}

/**
 * 选出当前激活的分组名称，无效名称时回退至首个分组。
 * @param groups 分组列表
 * @param wanted 期望选中的分组名称
 */
export function pickGroup(
  groups: readonly CardGroup[],
  wanted: string,
): string {
  if (groups.length === 0) return ''
  const hit = groups.find((one) => one.name === wanted)
  return hit?.name ?? groups[0]?.name ?? ''
}

/** 单个数据格的告警求值结果。 */
export interface CardAlarm {
  hit: ValueHit | null
  blink: boolean
}

/**
 * 对各数据格读数执行值规则求值。
 * @param judged 待求值的逐格读数列表
 * @param rules 已规整的值规则列表
 */
export function evaluateCells(
  judged: readonly unknown[],
  rules: readonly ValueRule[],
): CardAlarm[] {
  if (rules.length === 0) return judged.map(() => ({ hit: null, blink: false }))
  return judged.map((one) => {
    const hit = evaluateValueRules(one, rules)
    return { hit, blink: hit?.blink ?? false }
  })
}
