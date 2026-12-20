/** @fileoverview 提供六类孪生实体的不可变增删改、复制与重排纯函数。 */
import {
  type TwinConfig,
  type TwinPanelField,
  normalizeTwinConfig,
} from '@dt/twin-config'

import { TWIN_ENTITY_LABELS } from './types'
import type { TwinEntityKind, TwinEntityLists } from './types'

/**
 * 实体标识生成函数。
 * @param prefix 实体类型前缀
 */
export type TwinIdFactory = (prefix: string) => string

// 实体集合名到标识前缀的映射
const ID_PREFIX: Readonly<Record<TwinEntityKind, string>> = {
  parts: 'part',
  anchors: 'anchor',
  cameras: 'camera',
  panels: 'panel',
  arrows: 'arrow',
  flows: 'flow',
}

/**
 * 生成带指定前缀的本地随机实体标识。
 * @param prefix 实体类型前缀
 */
export function newEntityId(prefix: string): string {
  const random = Math.random().toString(16).slice(2, 8).padEnd(6, '0')
  return `${prefix}-${random}`
}

/**
 * 生成不与已有集合冲突的新标识。
 * @param prefix 实体类型前缀
 * @param taken 已被占用的标识集合
 * @param makeId 标识生成函数
 */
export function freshId(
  prefix: string,
  taken: ReadonlySet<string>,
  makeId: TwinIdFactory,
): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = makeId(prefix)
    if (!taken.has(candidate)) return candidate
  }
  let index = taken.size
  while (taken.has(`${prefix}-${index}`)) index += 1
  return `${prefix}-${index}`
}

/**
 * 收集指定实体集合中的全部已有标识。
 * @param config 当前孪生配置
 * @param kind 实体集合名
 */
function idsOf(config: TwinConfig, kind: TwinEntityKind): Set<string> {
  return new Set(config[kind].map((item) => item.id))
}

/**
 * 创建只包含标识和默认名称的空白实体草稿。
 * @param kind 实体集合名
 * @param id 新实体标识
 * @param index 当前实体序号
 */
function blank(
  kind: TwinEntityKind,
  id: string,
  index: number,
): Record<string, unknown> {
  const base = { id, name: `${TWIN_ENTITY_LABELS[kind]} ${index + 1}` }
  return kind === 'panels' ? { ...base, fields: [blankPanelField(0)] } : base
}

/**
 * 生成信息牌上的空白字段草稿。
 * @param index 字段序号
 */
export function blankPanelField(index: number): Partial<TwinPanelField> {
  return { key: `f${index + 1}`, label: `字段 ${index + 1}`, decimals: 2 }
}

/**
 * 对修改后的孪生配置执行归一化校验与缺省值补齐。
 * @param config 待归一化的配置对象
 */
function renormalize(config: unknown): TwinConfig {
  return normalizeTwinConfig(config)
}

/**
 * 新增一个实体，追加在末尾。
 * @param config 当前配置
 * @param kind 实体集合
 * @param makeId id 工厂，缺省随机
 */
export function addEntity(
  config: TwinConfig,
  kind: TwinEntityKind,
  makeId: TwinIdFactory = newEntityId,
): { config: TwinConfig; id: string } {
  const id = freshId(ID_PREFIX[kind], idsOf(config, kind), makeId)
  const next = renormalize({
    ...config,
    [kind]: [...config[kind], blank(kind, id, config[kind].length)],
  })
  return { config: next, id }
}

/**
 * 移除指定实体并保持其它实体与引用不变。
 * @param config 当前孪生配置
 * @param kind 实体集合名
 * @param id 待删除的实体标识
 */
export function removeEntity(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
): TwinConfig {
  return renormalize({
    ...config,
    [kind]: config[kind].filter((item) => item.id !== id),
  })
}

/**
 * 复制一个实体，插在它自己后面。
 * @param config 当前配置
 * @param kind 实体集合
 * @param id 被复制的实体 id
 * @param makeId id 工厂，缺省随机
 */
export function duplicateEntity(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
  makeId: TwinIdFactory = newEntityId,
): { config: TwinConfig; id: string | null } {
  const list = config[kind]
  const index = list.findIndex((item) => item.id === id)
  const source = list[index]
  if (source === undefined) return { config, id: null }

  const nextId = freshId(ID_PREFIX[kind], idsOf(config, kind), makeId)
  const copy = { ...source, id: nextId, name: `${source.name} 副本` }
  const nextList = [...list.slice(0, index + 1), copy, ...list.slice(index + 1)]
  return { config: renormalize({ ...config, [kind]: nextList }), id: nextId }
}

/**
 * 按指定偏移量上移或下移实体在集合中的顺序。
 * @param config 当前孪生配置
 * @param kind 实体集合名
 * @param id 待移动的实体标识
 * @param delta 移动偏移量，负值上移正值下移
 */
export function moveEntity(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
  delta: number,
): TwinConfig {
  const list = config[kind]
  const from = list.findIndex((item) => item.id === id)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return config

  const nextList = [...list]
  const [moved] = nextList.splice(from, 1)
  if (moved === undefined) return config
  nextList.splice(to, 0, moved)
  return renormalize({ ...config, [kind]: nextList })
}

/**
 * 改一个实体的若干字段。
 * @param config 当前配置
 * @param kind 实体集合
 * @param id 要改的实体 id
 * @param patch 要覆盖的字段
 */
export function updateEntity<K extends TwinEntityKind>(
  config: TwinConfig,
  kind: K,
  id: string,
  patch: Partial<TwinEntityLists[K]>,
): TwinConfig {
  const list: readonly { id: string }[] = config[kind]
  if (!list.some((item) => item.id === id)) return config
  return renormalize({
    ...config,
    [kind]: list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  })
}
