/** @fileoverview 2D 孪生图节点实例及其标签、覆盖补丁的归一化处理。 */
import { TWIN_2D_MAX_TAG_LENGTH } from './constants'
import {
  TWIN_2D_BADGE_SHAPES,
  TWIN_2D_LABEL_POSITIONS,
  TWIN_2D_NODE_ROTATIONS,
  TWIN_2D_STATUSES,
} from './kinds'
import { normalizePrimPatch, normalizePrims } from './normalizePrims'
import { normalizePorts, normalizeSlots } from './normalizeStyles'
import {
  boolOr,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  posDim,
  toArray,
  toFiniteNumber,
  trimmedString,
  uniqueBy,
} from './sanitize'
import type { Twin2dStatus } from './kinds'
import type { Twin2dPrimPatch } from './typesPrim'
import type { Twin2dNode } from './types'

// 节点静态状态可选取值（含未指定）
const NODE_STATUSES: readonly (Twin2dStatus | '')[] = Object.freeze([
  ...TWIN_2D_STATUSES,
  '',
])

// 默认空标签映射表
const EMPTY_TAGS: Readonly<Record<string, string>> = Object.freeze({})
// 默认空图元补丁映射表
const EMPTY_PATCH: Readonly<Record<string, Twin2dPrimPatch>> = Object.freeze({})

/**
 * 归一化节点自定义标签映射，裁剪空白与超长内容并忽略空键。
 * @param raw 原始标签对象
 */
export function normalizeTags(raw: unknown): Readonly<Record<string, string>> {
  if (!isRecord(raw)) return EMPTY_TAGS
  const kept = new Map<string, string>()
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = trimmedString(rawKey).slice(0, TWIN_2D_MAX_TAG_LENGTH)
    if (key === '' || kept.has(key)) continue
    kept.set(key, trimmedString(rawValue).slice(0, TWIN_2D_MAX_TAG_LENGTH))
  }
  return Object.freeze(Object.fromEntries(kept))
}

/**
 * 归一化节点级图元覆盖补丁表，丢弃空键、重复键与非对象值。
 * @param raw 原始补丁对象
 */
export function normalizeNodePatch(
  raw: unknown,
): Readonly<Record<string, Twin2dPrimPatch>> {
  if (!isRecord(raw)) return EMPTY_PATCH
  const kept = new Map<string, Twin2dPrimPatch>()
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const primId = idOf(rawKey)
    if (primId === '' || kept.has(primId) || !isRecord(rawValue)) continue
    kept.set(primId, normalizePrimPatch(rawValue))
  }
  return Object.freeze(Object.fromEntries(kept))
}

/**
 * 归一化单个节点实例配置，缺少标识时返回 null。
 * @param raw 原始节点配置
 */
export function normalizeNode(raw: unknown): Twin2dNode | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  return {
    id,
    styleId: idOf(raw.styleId),
    x: finiteOr(raw.x, 0),
    y: finiteOr(raw.y, 0),
    w: posDim(raw.w, 0),
    h: posDim(raw.h, 0),
    rotate: oneOf(toFiniteNumber(raw.rotate), TWIN_2D_NODE_ROTATIONS, 0),
    flipX: boolOr(raw.flipX, false),
    flipY: boolOr(raw.flipY, false),
    label: trimmedString(raw.label),
    labelPos: oneOf(raw.labelPos, TWIN_2D_LABEL_POSITIONS, 'bottom'),
    status: oneOf(trimmedString(raw.status), NODE_STATUSES, ''),
    accent: trimmedString(raw.accent),
    badge: trimmedString(raw.badge),
    badgeColor: trimmedString(raw.badgeColor),
    badgeShape: oneOf(raw.badgeShape, TWIN_2D_BADGE_SHAPES, 'round'),
    tags: normalizeTags(raw.tags),
    slots: normalizeSlots(raw.slots),
    layers: normalizePrims(raw.layers, 0),
    patch: normalizeNodePatch(raw.patch),
    ports: normalizePorts(raw.ports),
  }
}

/**
 * 归一化节点列表，丢弃无效项、按标识去重并保持原始顺序。
 * @param raw 原始节点数组
 */
export function normalizeNodes(raw: unknown): Twin2dNode[] {
  const nodes: Twin2dNode[] = []
  for (const item of toArray(raw)) {
    const node = normalizeNode(item)
    if (node !== null) nodes.push(node)
  }
  return uniqueBy(nodes, (node) => node.id)
}
