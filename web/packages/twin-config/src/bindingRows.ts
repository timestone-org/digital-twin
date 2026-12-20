/** @fileoverview 孪生配置绑定行与实体的映射关系及配置变更后的重映射。 */
import {
  remapComputeBindings,
  type BindingRowLabel,
  type RemappableBinding,
} from '@dt/contracts'

import {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
  arrayRowFieldKey,
} from './constants'
import { flattenPanelFields } from './normalizeElements'
import { flattenPartFields } from './partFields'
import { tintedParts } from './partTint'
import { effectParts } from './partEffect'
import type { TwinAnchor, TwinConfig, TwinPanel } from './types'

/** 单个数组绑定行与对应实体的映射描述。 */
export interface TwinBindingRow {
  slotKey: string
  index: number
  /** 绑定字段键。 */
  fieldKey: string
  /** 绑定的实体标识。 */
  entityId: string
  /** 绑定行的展示名称。 */
  label: string
}

/**
 * 返回非空名称，为空时回退至指定标识。
 * @param name 候选名称
 * @param fallback 回退标识
 */
function nameOr(name: string, fallback: string): string {
  return name.trim() === '' ? fallback : name.trim()
}

/**
 * 将实体列表转换为指定槽位的绑定行。
 * @param slotKey 数组绑定槽键
 * @param entities 实体标识与标签列表
 * @param sub 行内子槽名
 */
function rowsOf(
  slotKey: string,
  entities: readonly { id: string; label: string }[],
  sub: 'value' | 'intensity',
): TwinBindingRow[] {
  return entities.map((entity, index) => ({
    slotKey,
    index,
    fieldKey: arrayRowFieldKey(slotKey, index, sub),
    entityId: entity.id,
    label: entity.label,
  }))
}

/**
 * 获取信息牌的展示名称。
 * @param panel 信息牌配置
 * @param anchors 锚点配置列表
 */
export function panelDisplayName(
  panel: Pick<TwinPanel, 'id' | 'name' | 'anchorId' | 'fields'>,
  anchors: readonly Pick<TwinAnchor, 'id' | 'name'>[],
): string {
  const named = panel.name.trim()
  if (named !== '') return named
  const anchorName = anchors
    .find((anchor) => anchor.id === panel.anchorId)
    ?.name.trim()
  if (anchorName !== undefined && anchorName !== '') {
    return `信息牌 · ${anchorName}`
  }
  const fieldNames = panel.fields
    .map((field) => field.label.trim())
    .filter((label) => label !== '')
    .slice(0, 2)
  if (fieldNames.length > 0) return `信息牌 · ${fieldNames.join('/')}`
  return panel.id
}

/**
 * 生成信息牌字段对应的绑定实体列表。
 * @param config 归一化后的孪生配置
 */
function panelBindingEntities(
  config: TwinConfig,
): readonly { id: string; label: string }[] {
  const panelNames = new Map<string, string>()
  for (const panel of config.panels) {
    if (!panelNames.has(panel.id)) {
      panelNames.set(panel.id, panelDisplayName(panel, config.anchors))
    }
  }
  return flattenPanelFields(config.panels).map((entry) => ({
    id: entry.valueKey,
    label: `${panelNames.get(entry.panelId) ?? entry.panelId} · ${nameOr(entry.field.label, entry.field.key)}`,
  }))
}

/**
 * 生成模型特效变量的绑定行展示标签。
 * @param item 特效变量基础信息
 */
function effectVariableLabel(item: {
  key: string
  label: string
  unit: string
}): string {
  const title = nameOr(item.label, item.key)
  const unit = item.unit.trim()
  return unit === '' ? `模型特效 · ${title}` : `模型特效 · ${title} (${unit})`
}

/**
 * 将孪生配置展开为全部有序绑定行。
 * @param config 归一化后的孪生配置
 */
export function twinBindingRows(config: TwinConfig): TwinBindingRow[] {
  const parts = tintedParts(config.parts).map((item) => ({
    id: item.id,
    label: nameOr(item.name, item.id),
  }))
  const anchors = config.anchors.map((item) => ({
    id: item.id,
    label: nameOr(item.name, item.id),
  }))
  const arrows = config.arrows.map((item) => ({
    id: item.id,
    label: nameOr(item.name, nameOr(item.labelText, item.id)),
  }))
  const flows = config.flows.map((item) => ({
    id: item.id,
    label: nameOr(item.name, item.id),
  }))
  return [
    ...rowsOf(
      TWIN_ANIMATION_BINDING_KEY,
      config.model.animations.controls.map((item) => ({
        id: item.clip,
        label: nameOr(item.name, item.clip),
      })),
      'value',
    ),
    ...rowsOf(
      TWIN_MODEL_EFFECT_BINDING_KEY,
      config.model.effect.variables.map((item) => ({
        id: item.key,
        label: effectVariableLabel(item),
      })),
      'value',
    ),
    ...rowsOf(TWIN_PART_BINDING_KEY, parts, 'value'),
    ...rowsOf(
      TWIN_PART_EFFECT_BINDING_KEY,
      effectParts(config.parts).map((item) => ({
        id: item.id,
        label: `${nameOr(item.name, item.id)} · 状态效果`,
      })),
      'value',
    ),
    ...rowsOf(TWIN_ANCHOR_BINDING_KEY, anchors, 'value'),
    ...rowsOf(TWIN_PANEL_BINDING_KEY, panelBindingEntities(config), 'value'),
    ...rowsOf(TWIN_ARROW_BINDING_KEY, arrows, 'value'),
    ...rowsOf(TWIN_FLOW_BINDING_KEY, flows, 'intensity'),
    ...rowsOf(TWIN_PART_FIELD_BINDING_KEY, partFieldEntities(config), 'value'),
  ]
}

/**
 * 构建实体标识到名称的映射表，重复标识保留首次出现项。
 * @param items 含标识与名称的实体列表
 */
function namesById(
  items: readonly { id: string; name: string }[],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const item of items)
    if (!names.has(item.id)) names.set(item.id, item.name)
  return names
}

/**
 * 生成部件详情字段对应的绑定实体列表。
 * @param config 归一化后的孪生配置
 */
function partFieldEntities(
  config: TwinConfig,
): { id: string; label: string }[] {
  const partNames = namesById(config.parts)
  return flattenPartFields(config.parts).map((entry) => ({
    id: entry.valueKey,
    label: `${nameOr(partNames.get(entry.partId) ?? '', entry.partId)} · ${nameOr(entry.field.label, entry.field.key)}`,
  }))
}

/**
 * 生成以字段键为索引的绑定行标题与实体标识表。
 * @param config 归一化后的孪生配置
 */
export function twinRowLabels(
  config: TwinConfig,
): Record<string, BindingRowLabel> {
  const labels: Record<string, BindingRowLabel> = {}
  for (const row of twinBindingRows(config)) {
    labels[row.fieldKey] = { title: row.label, id: row.entityId }
  }
  return labels
}

// 各类实体对应的数组绑定槽键集合
const SLOTS_OF_KIND: Readonly<Record<string, readonly string[]>> = {
  animations: [TWIN_ANIMATION_BINDING_KEY],
  modelEffects: [TWIN_MODEL_EFFECT_BINDING_KEY],
  parts: [
    TWIN_PART_BINDING_KEY,
    TWIN_PART_EFFECT_BINDING_KEY,
    TWIN_PART_FIELD_BINDING_KEY,
  ],
  anchors: [TWIN_ANCHOR_BINDING_KEY],
  panels: [TWIN_PANEL_BINDING_KEY],
  arrows: [TWIN_ARROW_BINDING_KEY],
  flows: [TWIN_FLOW_BINDING_KEY],
}

/**
 * 判断绑定行标识是否归属于指定实体。
 * @param rowEntityId 绑定行的实体标识
 * @param entityId 目标实体标识
 */
function isRowOf(rowEntityId: string, entityId: string): boolean {
  return rowEntityId === entityId || rowEntityId.startsWith(`${entityId}::`)
}

/**
 * 查询指定实体占用的各槽位绑定行号，不涉及绑定的实体类型返回 null。
 * @param config 归一化后的孪生配置
 * @param kind 实体集合名
 * @param entityId 实体标识
 */
export function twinRowsOfEntity(
  config: TwinConfig,
  kind: string,
  entityId: string,
): Record<string, number[]> | null {
  const slotKeys = SLOTS_OF_KIND[kind]
  if (slotKeys === undefined) return null
  const out: Record<string, number[]> = {}
  for (const slotKey of slotKeys) out[slotKey] = []
  for (const row of twinBindingRows(config)) {
    if (!slotKeys.includes(row.slotKey)) continue
    if (!isRowOf(row.entityId, entityId)) continue
    out[row.slotKey]?.push(row.index)
  }
  return out
}

/**
 * 查询模型根节点关联的模型特效绑定行号。
 * @param config 归一化后的孪生配置
 */
export function twinRowsOfModel(config: TwinConfig): Record<string, number[]> {
  const out: Record<string, number[]> = {
    [TWIN_MODEL_EFFECT_BINDING_KEY]: [],
  }
  for (const row of twinBindingRows(config)) {
    if (row.slotKey === TWIN_MODEL_EFFECT_BINDING_KEY) {
      out[TWIN_MODEL_EFFECT_BINDING_KEY]?.push(row.index)
    }
  }
  return out
}

// 参与行数统计与重映射的数组绑定槽集合
const ARRAY_SLOTS = [
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
] as const

/**
 * 统计各数组绑定槽应有的行数。
 * @param config 归一化后的孪生配置
 */
export function twinRowCounts(config: TwinConfig): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const slotKey of ARRAY_SLOTS) counts[slotKey] = 0
  for (const row of twinBindingRows(config)) {
    counts[row.slotKey] = (counts[row.slotKey] ?? 0) + 1
  }
  return counts
}

/**
 * 提取指定槽位下的实体标识序列。
 * @param rows 绑定行列表
 * @param slotKey 目标数组槽键
 */
function entityIdsOf(
  rows: readonly TwinBindingRow[],
  slotKey: string,
): string[] {
  return rows
    .filter((row) => row.slotKey === slotKey)
    .map((row) => row.entityId)
}

/**
 * 根据配置变更前后差异重映射全部槽位的绑定项。
 * @param before 变更前的孪生配置
 * @param after 变更后的孪生配置
 * @param bindings 当前全部绑定项
 */
export function remapTwinBindings<T extends RemappableBinding>(
  before: TwinConfig,
  after: TwinConfig,
  bindings: readonly T[],
): T[] {
  const beforeRows = twinBindingRows(before)
  const afterRows = twinBindingRows(after)
  let moved = [...bindings]
  for (const slotKey of ARRAY_SLOTS) {
    moved = remapBindingRows(
      slotKey,
      entityIdsOf(beforeRows, slotKey),
      entityIdsOf(afterRows, slotKey),
      moved,
    )
  }
  return moved
}

/**
 * 按实体标识归组其出现的全部行号。
 * @param ids 实体标识列表
 */
function rowsById(ids: readonly string[]): ReadonlyMap<string, number[]> {
  const rows = new Map<string, number[]>()
  ids.forEach((id, index) => {
    const list = rows.get(id)
    if (list === undefined) rows.set(id, [index])
    else list.push(index)
  })
  return rows
}

/**
 * 计算每个位置上的实体标识在序列中为第几次出现。
 * @param ids 实体标识列表
 */
function occurrences(ids: readonly string[]): number[] {
  const seen = new Map<string, number>()
  return ids.map((id) => {
    const nth = seen.get(id) ?? 0
    seen.set(id, nth + 1)
    return nth
  })
}

/**
 * 解析数组绑定字段键的槽键、下标与子槽名，格式不符返回 null。
 * @param fieldKey 绑定字段键
 */
function parseFieldKey(
  fieldKey: string,
): { slotKey: string; index: number; sub: string } | null {
  const matched = /^([A-Za-z0-9_]+)\[(\d+)\]\.([A-Za-z0-9_]+)$/.exec(fieldKey)
  if (matched === null) return null
  const [, slotKey = '', digits = '', sub = ''] = matched
  return { slotKey, index: Number(digits), sub }
}

/**
 * 按实体增删或重排结果迁移指定数组槽的绑定行号，并丢弃失效绑定。
 * @param slotKey 受影响的数组槽键
 * @param beforeIds 变更前的实体标识序列
 * @param afterIds 变更后的实体标识序列
 * @param bindings 当前全部绑定项
 */
export function remapBindingRows<T extends RemappableBinding>(
  slotKey: string,
  beforeIds: readonly string[],
  afterIds: readonly string[],
  bindings: readonly T[],
): T[] {
  const target = rowsById(afterIds)
  const before = occurrences(beforeIds)
  /**
   * 将单个旧字段键映射为新字段键，实体已移除时返回 null。
   * @param fieldKey 待映射的字段键
   */
  const mapKey = (fieldKey: string): string | null => {
    const parsed = parseFieldKey(fieldKey)
    if (parsed === null || parsed.slotKey !== slotKey) return fieldKey
    const entityId = beforeIds[parsed.index]
    const nth = before[parsed.index] ?? 0
    const moved =
      entityId === undefined ? undefined : target.get(entityId)?.[nth]
    if (moved === undefined) return null
    return `${slotKey}[${moved}].${parsed.sub}`
  }
  const kept: T[] = []
  for (const binding of bindings) {
    const nextKey = mapKey(binding.fieldKey)
    if (nextKey === null) continue
    kept.push(
      nextKey === binding.fieldKey
        ? binding
        : { ...binding, fieldKey: nextKey },
    )
  }
  return remapComputeBindings(kept, mapKey)
}
