/** @fileoverview 规划绑定复制的纯计算逻辑，根据对齐方式判定可复制与跳过的条目。 */
import type {
  BindingPayload,
  BindingSourceKind,
  BindingView,
} from '@dt/contracts'

import { createBinding } from '@/features/dashboard/editorDoc'
import type { BindingRowInput } from './bindingReport'

export const COPY_MATCHES = ['by_label', 'by_index'] as const // 支持的绑定对齐方式

/** 绑定复制的对齐方式。 */
export type CopyMatch = (typeof COPY_MATCHES)[number]

/** 参与绑定复制的一侧数据行与当前绑定。 */
export interface CopySide {
  /** 参与对齐的数据行集合。 */
  rows: readonly BindingRowInput[]
  bindings: readonly BindingView[]
}

/** 计划复制的绑定摘要。 */
export interface CopiedBinding {
  from_field_key: string
  to_field_key: string
  source_kind: BindingSourceKind
  node_key: string | null
  matched_by: CopyMatch
  /** 是否覆盖目标槽位原有绑定。 */
  is_overwrite: boolean
}

/** 被跳过的绑定条目及原因。 */
export interface SkippedBinding {
  from_field_key: string
  reason: string
}

/** 绑定复制的规划结果。 */
export interface CopyPlan {
  copied: CopiedBinding[]
  skipped: SkippedBinding[]
  is_dry_run: boolean
}

/** 规划绑定复制所需的输入参数。 */
export interface CopyPlanInput {
  from: CopySide
  to: CopySide
  match: CopyMatch
  isDryRun: boolean
}

const AMBIGUOUS_SOURCE = '来源中存在同名数据行，无法确定复制来源。' // 来源重名冲突提示
const AMBIGUOUS_TARGET = '目标中存在同名数据行，无法确定复制位置。' // 目标重名冲突提示
const NO_LABEL = '当前行缺少名称，无法按名称匹配。' // 缺少名称提示
const NO_MATCH_LABEL = '目标中未找到同名数据行。' // 名称未匹配提示
const NO_MATCH_INDEX = '目标槽位的行数不足，无法按位置匹配。' // 位置未匹配提示
// 派生输入未匹配提示
const COMPUTE_UNMAPPED_INPUT =
  '派生绑定的部分输入在目标中未匹配到对应槽位，无法复制。'
const COMPUTE_SELF_CYCLE = '派生绑定的输入会形成自引用，无法复制。' // 派生自引用提示

/**
 * 提取数组槽位键中的子槽名称；无子槽时返回空串。
 * @param fieldKey 槽位键
 */
function subKeyOf(fieldKey: string): string {
  const dot = fieldKey.lastIndexOf('].')
  return dot < 0 ? '' : fieldKey.slice(dot + 2)
}

/**
 * 生成按名称对齐的唯一键；名称为空时返回空串。
 * @param row 数据行
 */
function labelKeyOf(row: BindingRowInput): string {
  const name = row.label.trim()
  if (name === '') return ''
  return `${row.slotKey}\0${subKeyOf(row.fieldKey)}\0${name}`
}

/** 附带对齐键的数据行。 */
interface KeyedRow {
  row: BindingRowInput
  key: string
}

/**
 * 为一侧的全部数据行生成对齐键。
 * @param rows 数据行列表
 * @param match 对齐方式
 */
function keyRows(
  rows: readonly BindingRowInput[],
  match: CopyMatch,
): KeyedRow[] {
  const ordinals = new Map<string, number>()
  return rows.map((row) => {
    const bucket = `${row.slotKey}\0${subKeyOf(row.fieldKey)}`
    const ordinal = ordinals.get(bucket) ?? 0
    ordinals.set(bucket, ordinal + 1)
    return {
      row,
      key: match === 'by_label' ? labelKeyOf(row) : `${bucket}#${ordinal}`,
    }
  })
}

/**
 * 收集重复出现的对齐键集合。
 * @param keyed 已生成对齐键的行列表
 */
function duplicatesOf(keyed: readonly KeyedRow[]): Set<string> {
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const one of keyed) {
    if (seen.has(one.key)) twice.add(one.key)
    seen.add(one.key)
  }
  return twice
}

/**
 * 按对齐键建立到首条匹配行的映射。
 * @param keyed 已生成对齐键的行列表
 */
function firstByKey(keyed: readonly KeyedRow[]): Map<string, BindingRowInput> {
  const found = new Map<string, BindingRowInput>()
  for (const one of keyed) {
    if (!found.has(one.key)) found.set(one.key, one.row)
  }
  return found
}

/** 单行对齐结果，返回匹配行或未匹配原因。 */
type RowMatch = { row: BindingRowInput } | { reason: string }

/**
 * 判定单条源行在目标侧的匹配结果。
 * @param parts 源行键与目标侧索引信息
 */
function matchOf(parts: {
  keyed: KeyedRow
  match: CopyMatch
  sourceDuplicated: ReadonlySet<string>
  targetDuplicated: ReadonlySet<string>
  targetByKey: ReadonlyMap<string, BindingRowInput>
}): RowMatch {
  const { key } = parts.keyed
  if (parts.match === 'by_label' && key === '') return { reason: NO_LABEL }
  if (parts.sourceDuplicated.has(key)) return { reason: AMBIGUOUS_SOURCE }
  if (parts.targetDuplicated.has(key)) return { reason: AMBIGUOUS_TARGET }
  const found = parts.targetByKey.get(key)
  if (found === undefined) {
    return {
      reason: parts.match === 'by_label' ? NO_MATCH_LABEL : NO_MATCH_INDEX,
    }
  }
  return { row: found }
}

/** 已存在绑定的待复制候选行。 */
interface Candidate {
  keyed: KeyedRow
  binding: BindingView
}

/**
 * 筛选源侧已绑定的待复制候选行。
 * @param side 来源侧行与绑定
 * @param match 对齐方式
 */
function candidatesOf(side: CopySide, match: CopyMatch): Candidate[] {
  const bound = new Map(side.bindings.map((one) => [one.fieldKey, one]))
  const found: Candidate[] = []
  for (const keyed of keyRows(side.rows, match)) {
    const binding = bound.get(keyed.row.fieldKey)
    if (binding !== undefined) found.push({ keyed, binding })
  }
  return found
}

/**
 * 深拷贝未知 JSON 值。
 * @param value 待拷贝的值
 */
function cloneUnknownJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => cloneUnknownJson(item))
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, cloneUnknownJson(v)]),
  )
}

/**
 * 构建来源槽位键到目标槽位键的映射表。
 * @param fromRows 来源数据行
 * @param toRows 目标数据行
 * @param match 对齐方式
 * @param copied 已确定复制的绑定条目
 */
export function copyFieldKeyMap(
  fromRows: readonly BindingRowInput[],
  toRows: readonly BindingRowInput[],
  match: CopyMatch,
  copied: readonly Pick<CopiedBinding, 'from_field_key' | 'to_field_key'>[],
): Map<string, string> {
  const fromKeyed = keyRows(fromRows, match)
  const toKeyed = keyRows(toRows, match)
  const parts = {
    match,
    sourceDuplicated: duplicatesOf(fromKeyed),
    targetDuplicated: duplicatesOf(toKeyed),
    targetByKey: firstByKey(toKeyed),
  }
  const map = new Map<string, string>()
  for (const keyed of fromKeyed) {
    const found = matchOf({ keyed, ...parts })
    if ('row' in found) map.set(keyed.row.fieldKey, found.row.fieldKey)
  }
  for (const one of copied) {
    map.set(one.from_field_key, one.to_field_key)
  }
  return map
}

/**
 * 检查派生绑定复制后的输入映射冲突。
 * @param inputs 派生绑定输入槽位键
 * @param toFieldKey 目标槽位键
 * @param rowMap 源槽到目标槽的映射表
 * @param fromRowKeys 来源侧全部槽位键集合
 */
function computeCopyIssue(
  inputs: readonly string[],
  toFieldKey: string,
  rowMap: ReadonlyMap<string, string>,
  fromRowKeys: ReadonlySet<string>,
): string | null {
  for (const key of inputs) {
    let mapped: string
    if (rowMap.has(key)) {
      mapped = rowMap.get(key) ?? key
    } else if (fromRowKeys.has(key)) {
      return COMPUTE_UNMAPPED_INPUT
    } else {
      mapped = key
    }
    if (mapped === toFieldKey) return COMPUTE_SELF_CYCLE
  }
  return null
}

/**
 * 基于来源绑定生成可写入目标槽位的独立绑定副本并重映射派生输入。
 * @param nodeId 目标节点 ID
 * @param toFieldKey 目标槽位键
 * @param source 来源绑定载荷
 * @param fieldKeyMap 源槽到目标槽的映射表
 */
export function cloneCopiedBinding(
  nodeId: string,
  toFieldKey: string,
  source: BindingPayload,
  fieldKeyMap: ReadonlyMap<string, string>,
): BindingPayload {
  return {
    ...createBinding(nodeId, toFieldKey),
    sourceKind: source.sourceKind,
    nodeKey: source.nodeKey,
    staticValueJson: cloneUnknownJson(source.staticValueJson),
    computeJson:
      source.computeJson === null
        ? null
        : {
            ...source.computeJson,
            inputs: source.computeJson.inputs.map(
              (key) => fieldKeyMap.get(key) ?? key,
            ),
          },
    detailJson:
      source.detailJson === null
        ? null
        : {
            ...source.detailJson,
            range: { ...source.detailJson.range },
          },
    transformJson:
      source.transformJson === null ? null : { ...source.transformJson },
  }
}

/**
 * 规划绑定复制结果，区分可复制条目与跳过条目。
 * @param input 两侧数据、对齐方式与试运行标记
 */
export function planCopyBindings(input: CopyPlanInput): CopyPlan {
  const candidates = candidatesOf(input.from, input.match)
  const targetKeyed = keyRows(input.to.rows, input.match)
  const parts = {
    match: input.match,
    sourceDuplicated: duplicatesOf(candidates.map((one) => one.keyed)),
    targetDuplicated: duplicatesOf(targetKeyed),
    targetByKey: firstByKey(targetKeyed),
  }
  const toBound = new Set(input.to.bindings.map((one) => one.fieldKey))
  const matched: Array<{ entry: CopiedBinding; binding: BindingView }> = []
  const skipped: SkippedBinding[] = []
  for (const { keyed, binding } of candidates) {
    const found = matchOf({ keyed, ...parts })
    if ('reason' in found) {
      skipped.push({ from_field_key: keyed.row.fieldKey, reason: found.reason })
      continue
    }
    matched.push({
      binding,
      entry: {
        from_field_key: keyed.row.fieldKey,
        to_field_key: found.row.fieldKey,
        source_kind: binding.sourceKind,
        node_key: binding.nodeKey,
        matched_by: input.match,
        is_overwrite: toBound.has(found.row.fieldKey),
      },
    })
  }
  const rowMap = copyFieldKeyMap(
    input.from.rows,
    input.to.rows,
    input.match,
    matched.map((one) => one.entry),
  )
  const fromRowKeys = new Set(input.from.rows.map((row) => row.fieldKey))
  const copied: CopiedBinding[] = []
  for (const { entry, binding } of matched) {
    if (binding.sourceKind === 'computed' && binding.computeJson !== null) {
      const issue = computeCopyIssue(
        binding.computeJson.inputs,
        entry.to_field_key,
        rowMap,
        fromRowKeys,
      )
      if (issue !== null) {
        skipped.push({ from_field_key: entry.from_field_key, reason: issue })
        continue
      }
    }
    copied.push(entry)
  }
  return { copied, skipped, is_dry_run: input.isDryRun }
}

/**
 * 解析并校验绑定对齐方式；未指定时默认按名称对齐。
 * @param given 待校验的对齐方式参数
 */
export function copyMatchOf(given: unknown): CopyMatch {
  if (given === undefined || given === null) return 'by_label'
  const found = COPY_MATCHES.find((one) => one === given)
  if (found === undefined) {
    const named = typeof given === 'string' ? given : '这个'
    throw new Error(`match 仅支持 by_label 和 by_index，当前值为 ${named}`)
  }
  return found
}
