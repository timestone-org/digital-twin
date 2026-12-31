/** @fileoverview 基于原始 2D 孪生图配置检测归一化过程中被丢弃、截断或失效的条目。 */
import { TWIN_2D_MAX_PRIM_DEPTH } from './constants'
import {
  TWIN_2D_MARK_KINDS,
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_SPRITE_IDS,
} from './kinds'
import { normalizeEdge, normalizeEndpoint } from './normalizeEdges'
import { normalizeMark } from './normalizeMarks'
import { normalizeNode } from './normalizeNodes'
import { normalizePrim } from './normalizePrims'
import {
  normalizeNodeStyle,
  normalizePort,
  normalizeSlot,
  normalizeVariant,
} from './normalizeStyles'
import { idOf, isRecord, oneOf, toArray } from './sanitize'
import type { Twin2dIssue, Twin2dIssueCode } from './issueTypes'
import type { Twin2dConfig } from './types'

// 图元树超过深度上限时的诊断文案
const TOO_DEEP_MESSAGE = `图元树深度超过 ${TWIN_2D_MAX_PRIM_DEPTH} 层，超限层及其子树将被移除。`

/** 原始数组中被丢弃条目的路径、原始值与重复键。 */
interface Twin2dDropRow {
  at: string
  raw: unknown
  duplicateOf: string | null
}

/** 原始数组中保留条目的路径与原始记录。 */
interface Twin2dKeptRow {
  at: string
  raw: Record<string, unknown>
}

/** 原始数组扫描后的保留与丢弃分组。 */
interface Twin2dTableRows {
  kept: Twin2dKeptRow[]
  dropped: Twin2dDropRow[]
}

/** 某类条目的丢弃诊断代码与提示文案配置。 */
interface Twin2dDropWords {
  code: Twin2dIssueCode
  missing: (raw: unknown) => string
  duplicate: (key: string) => string
}

/**
 * 构造一条错误级别的丢弃诊断条目。
 * @param code 问题代码
 * @param at 原始文档中的字段路径
 * @param message 诊断提示文本
 */
function droppedIssue(
  code: Twin2dIssueCode,
  at: string,
  message: string,
): Twin2dIssue {
  return { level: 'error', code, message, at }
}

/**
 * 读取原始记录中的指定标识字段，无效时返回空串。
 * @param raw 原始条目
 * @param key 目标字段名
 */
function rawIdOf(raw: unknown, key: string): string {
  return isRecord(raw) ? idOf(raw[key]) : ''
}

/**
 * 扫描原始数组并按身份键区分保留与丢弃条目。
 * @param raw 原始数组
 * @param at 数组在文档中的字段路径
 * @param one 单条归一化函数
 * @param keyOf 身份键提取函数
 */
function scanTable<T>(
  raw: unknown,
  at: string,
  one: (item: unknown) => T | null,
  keyOf: (item: T) => string,
): Twin2dTableRows {
  const rows: Twin2dTableRows = { kept: [], dropped: [] }
  const seen = new Set<string>()
  toArray(raw).forEach((item, index) => {
    const here = `${at}[${index}]`
    if (!isRecord(item)) {
      rows.dropped.push({ at: here, raw: item, duplicateOf: null })
      return
    }
    const kept = one(item)
    if (kept === null) {
      rows.dropped.push({ at: here, raw: item, duplicateOf: null })
      return
    }
    const key = keyOf(kept)
    if (seen.has(key)) {
      rows.dropped.push({ at: here, raw: item, duplicateOf: key })
      return
    }
    seen.add(key)
    rows.kept.push({ at: here, raw: item })
  })
  return rows
}

/**
 * 将扫描结果中的丢弃条目转换为诊断列表。
 * @param rows 扫描分组结果
 * @param words 对应类型的诊断代码与文案
 */
function tableDrops(
  rows: Twin2dTableRows,
  words: Twin2dDropWords,
): Twin2dIssue[] {
  return rows.dropped.map((row) =>
    droppedIssue(
      words.code,
      row.at,
      row.duplicateOf === null
        ? words.missing(row.raw)
        : words.duplicate(row.duplicateOf),
    ),
  )
}

// 节点丢弃诊断文案配置
const NODE_WORDS: Twin2dDropWords = {
  code: 'dropped-node',
  missing: () => '节点缺少有效 ID，将忽略此节点。',
  duplicate: (key) => `节点 ID ${key} 重复，仅保留首个节点。`,
}

// 标注丢弃诊断文案配置
const MARK_WORDS: Twin2dDropWords = {
  code: 'dropped-mark',
  missing: (raw) =>
    rawIdOf(raw, 'id') === ''
      ? '标注缺少有效 ID，将忽略此标注。'
      : `标注类型不在支持范围内（${TWIN_2D_MARK_KINDS.join(' / ')}），将忽略此标注。`,
  duplicate: (key) => `标注 ID ${key} 重复，仅保留首条标注。`,
}

// 槽位丢弃诊断文案配置
const SLOT_WORDS: Twin2dDropWords = {
  code: 'dropped-slot',
  missing: () => '槽位缺少有效标识，将忽略此槽位。',
  duplicate: (key) => `槽位标识 ${key} 重复，仅保留首个槽位。`,
}

// 端口丢弃诊断文案配置
const PORT_WORDS: Twin2dDropWords = {
  code: 'dropped-port',
  missing: () => '端口缺少有效 ID，将忽略此端口。',
  duplicate: (key) => `端口 ID ${key} 重复，仅保留首个端口。`,
}

// 变体丢弃诊断文案配置
const VARIANT_WORDS: Twin2dDropWords = {
  code: 'dropped-variant',
  missing: (raw) =>
    rawIdOf(raw, 'id') === ''
      ? '变体缺少有效 ID，将忽略此变体。'
      : '变体触发条件无效，将忽略此变体。',
  duplicate: (key) => `变体 ID ${key} 重复，仅保留首个变体。`,
}

// 图元丢弃诊断文案配置
const PRIM_WORDS: Twin2dDropWords = {
  code: 'dropped-prim',
  missing: (raw) =>
    rawIdOf(raw, 'id') === ''
      ? '图元缺少有效 ID，将忽略此图元及其子树。'
      : `图元类型不在支持范围内（${TWIN_2D_PRIM_KINDS.join(' / ')}），将忽略此图元及其子树。`,
  duplicate: (key) => `同层图元 ID ${key} 重复，仅保留首个图元及其子树。`,
}

/**
 * 说明单个连线端点无效的原因，有效时返回 null。
 * @param raw 原始端点
 * @param nodeIds 有效节点标识集合
 * @param label 端点方位名称
 */
function endpointDropReason(
  raw: unknown,
  nodeIds: ReadonlySet<string>,
  label: string,
): string | null {
  if (normalizeEndpoint(raw, nodeIds) !== null) return null
  const nodeId = rawIdOf(raw, 'nodeId')
  return nodeId === ''
    ? `${label}未指定目标节点`
    : `${label}指向的节点 ${nodeId} 不存在于当前文档中`
}

/**
 * 生成连线被丢弃的原因说明。
 * @param raw 原始连线
 * @param nodeIds 有效节点标识集合
 */
function edgeDropReason(raw: unknown, nodeIds: ReadonlySet<string>): string {
  if (!isRecord(raw)) return '连线配置必须为对象'
  const from = endpointDropReason(raw.from, nodeIds, '起点')
  if (from !== null) return from
  const to = endpointDropReason(raw.to, nodeIds, '终点')
  if (to !== null) return to
  return '连线缺少有效 ID'
}

/**
 * 构造连线丢弃诊断的文案配置。
 * @param nodeIds 有效节点标识集合
 */
function edgeWords(nodeIds: ReadonlySet<string>): Twin2dDropWords {
  return {
    code: 'dropped-edge',
    missing: (raw) => `${edgeDropReason(raw, nodeIds)}，将忽略此连线。`,
    duplicate: (key) => `连线 ID ${key} 重复，仅保留首条连线。`,
  }
}

/**
 * 检查原始图标图元引用的内置图标标识是否有效。
 * @param raw 原始图元记录
 * @param at 图元在原始文档中的字段路径
 */
function spriteIssues(raw: Record<string, unknown>, at: string): Twin2dIssue[] {
  const src = raw.src
  if (raw.kind !== 'ico' || !isRecord(src) || src.kind !== 'sprite') return []
  if (oneOf<string>(src.id, TWIN_2D_SPRITE_IDS, '') !== '') return []
  const id = idOf(src.id)
  return [
    {
      level: 'error',
      code: 'dangling-sprite',
      message:
        id === ''
          ? '图标缺少 sprite ID，无法显示。'
          : `内置图标集中未找到 ${id}，无法显示该图标。`,
      at: `${at}.src.id`,
    },
  ]
}

/**
 * 递归检查一层原始图元中的丢弃、超深截断与无效内置图标问题。
 * @param raw 原始图元数组
 * @param at 当前层在原始文档中的字段路径
 * @param depth 当前层深度
 */
function primLayerIssues(
  raw: unknown,
  at: string,
  depth: number,
): Twin2dIssue[] {
  if (depth > TWIN_2D_MAX_PRIM_DEPTH) {
    return toArray(raw).map((_, index) =>
      droppedIssue('prim-too-deep', `${at}[${index}]`, TOO_DEEP_MESSAGE),
    )
  }
  const rows = scanTable(
    raw,
    at,
    (item) => normalizePrim(item, depth - 1),
    (prim) => prim.id,
  )
  return [
    ...tableDrops(rows, PRIM_WORDS),
    ...rows.kept.flatMap((row) => keptPrimIssues(row, depth)),
  ]
}

/**
 * 检查保留图元自身的内置图标引用及其子图元层。
 * @param row 保留的图元记录与路径
 * @param depth 图元所在层深度
 */
function keptPrimIssues(row: Twin2dKeptRow, depth: number): Twin2dIssue[] {
  return [
    ...spriteIssues(row.raw, row.at),
    ...(row.raw.kind === 'box'
      ? primLayerIssues(row.raw.children, `${row.at}.children`, depth + 1)
      : []),
  ]
}

/**
 * 检查样式或节点下槽位与端口的丢弃问题。
 * @param raw 样式或节点的原始记录
 * @param at 当前记录在原始文档中的字段路径
 */
function slotAndPortDrops(
  raw: Record<string, unknown>,
  at: string,
): Twin2dIssue[] {
  return [
    ...tableDrops(
      scanTable(raw.slots, `${at}.slots`, normalizeSlot, (slot) => slot.key),
      SLOT_WORDS,
    ),
    ...tableDrops(
      scanTable(raw.ports, `${at}.ports`, normalizePort, (port) => port.id),
      PORT_WORDS,
    ),
  ]
}

/**
 * 检查保留样式内部的图元、槽位、端口与变体丢弃问题。
 * @param row 保留的样式记录与路径
 */
function styleInnerIssues(row: Twin2dKeptRow): Twin2dIssue[] {
  return [
    ...primLayerIssues(row.raw.prims, `${row.at}.prims`, 1),
    ...slotAndPortDrops(row.raw, row.at),
    ...tableDrops(
      scanTable(
        row.raw.variants,
        `${row.at}.variants`,
        normalizeVariant,
        (variant) => variant.id,
      ),
      VARIANT_WORDS,
    ),
  ]
}

/**
 * 检查保留节点内部追加的槽位、端口与图元层丢弃问题。
 * @param row 保留的节点记录与路径
 */
function nodeInnerIssues(row: Twin2dKeptRow): Twin2dIssue[] {
  return [
    ...slotAndPortDrops(row.raw, row.at),
    ...primLayerIssues(row.raw.layers, `${row.at}.layers`, 1),
  ]
}

/**
 * 收集原始配置在归一化阶段会被丢弃或截断的全部诊断条目。
 * @param raw 原始配置对象
 * @param config 同一份配置的归一化结果
 */
export function collectTwin2dDroppedIssues(
  raw: unknown,
  config: Twin2dConfig,
): Twin2dIssue[] {
  const source = isRecord(raw) ? raw : {}
  const nodeIds = new Set(config.nodes.map((node) => node.id))
  const nodes = scanTable(
    source.nodes,
    'nodes',
    normalizeNode,
    (node) => node.id,
  )
  const styles = scanTable(
    source.styles,
    'styles',
    normalizeNodeStyle,
    (style) => style.id,
  )
  return [
    ...tableDrops(nodes, NODE_WORDS),
    ...tableDrops(
      scanTable(
        source.edges,
        'edges',
        (item) => normalizeEdge(item, nodeIds),
        (edge) => edge.id,
      ),
      edgeWords(nodeIds),
    ),
    ...tableDrops(
      scanTable(source.marks, 'marks', normalizeMark, (mark) => mark.id),
      MARK_WORDS,
    ),
    ...styles.kept.flatMap(styleInnerIssues),
    ...nodes.kept.flatMap(nodeInnerIssues),
  ]
}
