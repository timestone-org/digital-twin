/** @fileoverview 从 chromeJson 读取并校验大屏联动规则，保留有效条目。 */
import type { InteractionAction, InteractionRule } from '@dt/contracts'
import { INTERACTION_EVENTS } from '@dt/contracts'

export const INTERACTIONS_CHROME_KEY = 'interactions' // 联动规则在 chromeJson 中的键名

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 解析目标节点 ID 字符串列表。
 * @param raw 原始目标列表数据
 */
function parseTargets(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const targets = raw.filter((item): item is string => typeof item === 'string')
  return targets.length === raw.length ? targets : null
}

/**
 * 解析显隐类联动动作。
 * @param type 显隐动作类型
 * @param raw 原始动作对象
 */
function parseVisibility(
  type: 'show' | 'hide' | 'toggle',
  raw: Record<string, unknown>,
): InteractionAction | null {
  const targets = parseTargets(raw.targets)
  return targets === null ? null : { type, targets }
}

/**
 * 解析互斥激活类联动动作。
 * @param raw 原始动作对象
 */
function parseSetActive(
  raw: Record<string, unknown>,
): InteractionAction | null {
  if (!Array.isArray(raw.groups)) return null
  const groups: { value: string; targets: string[] }[] = []
  for (const item of raw.groups) {
    if (!isRecord(item) || typeof item.value !== 'string') return null
    const targets = parseTargets(item.targets)
    if (targets === null) return null
    groups.push({ value: item.value, targets })
  }
  return { type: 'setActive', groups }
}

/**
 * 解析打开弹窗类联动动作。
 * @param raw 原始动作对象
 */
function parseOpenModal(
  raw: Record<string, unknown>,
): InteractionAction | null {
  if (typeof raw.target !== 'string') return null
  return {
    type: 'openModal',
    target: raw.target,
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
  }
}

/**
 * 解析跳转大屏类联动动作，保留空字符串目标以表示尚未选择。
 * @param raw 原始动作对象
 */
function parseNavigate(raw: Record<string, unknown>): InteractionAction | null {
  return typeof raw.target === 'string'
    ? { type: 'navigate', target: raw.target }
    : null
}

/**
 * 解析按值路由跳转类联动动作。
 * @param raw 原始动作对象
 */
function parseNavigateByValue(
  raw: Record<string, unknown>,
): InteractionAction | null {
  if (!Array.isArray(raw.routes)) return null
  const routes: { value: string; target: string }[] = []
  for (const item of raw.routes) {
    if (!isRecord(item)) return null
    if (typeof item.value !== 'string' || typeof item.target !== 'string') {
      return null
    }
    routes.push({ value: item.value, target: item.target })
  }
  return { type: 'navigateByValue', routes }
}

/**
 * 解析单条联动动作，格式无效时返回 null。
 * @param raw 原始动作数据
 */
export function parseInteractionAction(raw: unknown): InteractionAction | null {
  if (!isRecord(raw)) return null
  const type = raw.type
  if (type === 'show' || type === 'hide' || type === 'toggle') {
    return parseVisibility(type, raw)
  }
  if (type === 'setActive') return parseSetActive(raw)
  if (type === 'openModal') return parseOpenModal(raw)
  if (type === 'closeModal') return { type: 'closeModal' }
  if (type === 'navigate') return parseNavigate(raw)
  if (type === 'navigateByValue') return parseNavigateByValue(raw)
  return null
}

/**
 * 解析单条联动规则，格式无效时返回 null。
 * @param raw 原始规则数据
 */
function parseRule(raw: unknown): InteractionRule | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  const source = raw.source
  if (!isRecord(source) || typeof source.nodeId !== 'string') return null
  const event = source.event
  if (
    typeof event !== 'string' ||
    !(INTERACTION_EVENTS as readonly string[]).includes(event)
  ) {
    return null
  }
  const action = parseInteractionAction(raw.action)
  if (action === null) return null
  return {
    id: raw.id,
    source: {
      nodeId: source.nodeId,
      event: event as InteractionRule['source']['event'],
    },
    action,
  }
}

/**
 * 解析 chromeJson 中的全部有效联动规则。
 * @param chromeJson 大屏配置对象
 */
export function parseInteractionRules(
  chromeJson: Record<string, unknown>,
): InteractionRule[] {
  const raw = chromeJson[INTERACTIONS_CHROME_KEY]
  if (!Array.isArray(raw)) return []
  return raw
    .map(parseRule)
    .filter((rule): rule is InteractionRule => rule !== null)
}
