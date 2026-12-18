/**
 * @fileoverview 绑定行 ⇄ 孪生实体的对应关系，以及实体增删之后的重映射。
 *
 * ⚠ 这是全仓唯一知道「`anchorValues[2]` 喂的是哪个锚点」的地方。数组绑定的行号
 * 是**文档序**，实体本身不在 fieldKey 里露面——所以删掉一个实体之后，它后面每一行
 * 都会安静地改喂前一个实体。绑定还在、值也还在，只是全接错了对象，界面上看不出来。
 * 编辑器每次增删/重排实体，都必须拿 `remapBindingRows` 把绑定跟着搬一次。
 */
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

/** 一个数组绑定行落在哪个实体上。 */
export interface TwinBindingRow {
  slotKey: string
  index: number
  /** 落库的 fieldKey，如 `anchorValues[2].value`。 */
  fieldKey: string
  /** 这一行喂的实体 id；重映射按它对齐。 */
  entityId: string
  /** 给人看的一行名字，绑点面板拿它当组标题。 */
  label: string
}

/** 名字空着时退回 id：绑点面板上一行没有任何标识比显示 id 更糟。 */
function nameOr(name: string, fallback: string): string {
  return name.trim() === '' ? fallback : name.trim()
}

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

/** 没起名的信息牌回落名：优先关联锚点名，再取前两个字段标签，均为空时退回 id。 */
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
 * 一份配置摊成全部绑定行，顺序与运行时缝合读值的顺序**逐行相同**。
 * ⚠ 两边各算各的顺序时，每一行都会有值、但全都接错了对象——所以缝合函数与
 * 这里必须共用同一套文档序推导，由契约测试钉住。
 * @param config 归一化后的孪生配置
 */
export function twinBindingRows(config: TwinConfig): TwinBindingRow[] {
  // ⚠ 只有配了状态染色的部件占行：没有染色规则却摆一个槽位，用户绑完点位
  //   看到的是「绑了没反应」。过滤口径与 `stitchPartValues` 共用 `tintedParts`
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
 * id → 名字的一次性查表；同 id 重复时取先出现的那个，与逐个 `find` 的结果一致。
 * ⚠ 不逐字段 `find`：字段数 × 实体数，而编辑器每次写配置都要把绑定行重算几遍。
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
 * 部件详情字段的行：按**扁平化后**的字段序，一行名字是「部件名 · 字段标签」。
 * ⚠ 与部件状态染色是两个槽：染色一个部件只占一行，详情字段一个部件占几行看
 * 它配了几个字段，两者的行号各数各的。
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
 * 绑定行的组标题表，键是 fieldKey。绑点面板直接用。
 *
 * ⚠ `id` 给的就是 `entityId`——信息牌字段是 `<牌 id>::<字段 key>`，与信息牌
 * 字段列表上显示的那一份**逐字相同**。两边显示不同的标识时，用户没有任何办法
 * 确认第 7 行绑的到底是哪个字段，只能一行行数。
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

/**
 * 有绑定的五类实体各自落在哪个数组槽。键是 `TwinConfig` 上的数组字段名。
 * ⚠ 视点**不在表里**：它不取数，选中它时没有「只看这一个」可言。
 * 部件分别占染色、效果与详情字段槽，各自按文档序计算行号。
 */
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
 * 一行是不是属于某个实体。
 *
 * ⚠ 信息牌与部件详情一个实体摊成多行，行的 id 是 `<实体 id>::<字段 key>`；
 * 锚点/箭头/能量流一个实体一行，行的 id 就是实体 id。两种都要认。
 * @param rowEntityId 行上记的实体标识
 * @param entityId 实体 id
 */
function isRowOf(rowEntityId: string, entityId: string): boolean {
  return rowEntityId === entityId || rowEntityId.startsWith(`${entityId}::`)
}

/**
 * 某个实体占了哪几行，键是槽键、值是行号。绑点面板据它只摆这一个实体的行。
 *
 * ⚠ 给的是**行号**不是过滤后的行：数组绑定的 fieldKey 是 `槽[行号].子键`，
 * 按过滤后的位置重新编号会让每一条绑定都改喂另一个实体。
 * ⚠ 这类实体不取数时回 `null`（视点，以及模型/视点控件/漫游这些单例段），
 * 与「取数但一行都没有」的空表分开：前者该退回整段孪生的全部绑定，后者该老实
 * 说这个实体没有可绑的字段。
 *
 * @param config 归一化后的孪生配置
 * @param kind 实体集合名，与 `TwinConfig` 的数组字段同名
 * @param entityId 实体 id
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

/** 选中模型根节点时，返回全部模型特效变量与动画控制所在的数组行号。 */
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

/** 数组槽，重映射与行数统计逐个走一遍。 */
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
 * 数组槽各应有几行，键是槽键。绑点面板据它把行钉在实体上。
 * ⚠ 一个实体都没有的槽也要出现在表里、值为 0：漏掉的槽会被面板当成
 * 「行数由用户手工增删」，于是摆出一个加了也喂不到任何东西的「新增一行」。
 */
export function twinRowCounts(config: TwinConfig): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const slotKey of ARRAY_SLOTS) counts[slotKey] = 0
  for (const row of twinBindingRows(config)) {
    counts[row.slotKey] = (counts[row.slotKey] ?? 0) + 1
  }
  return counts
}

/** 一份绑定行里某个槽的实体 id，按文档序。 */
function entityIdsOf(
  rows: readonly TwinBindingRow[],
  slotKey: string,
): string[] {
  return rows
    .filter((row) => row.slotKey === slotKey)
    .map((row) => row.entityId)
}

/**
 * 配置改动前后对比，把各槽的绑定一次全搬到位。
 *
 * ⚠ 编辑器每一次写配置都要过这里，别挑「看起来会影响绑定」的那几个动作调用——
 * 会影响的动作比直觉多：给某张信息牌插一个字段，会让**后面每一张牌**的每一行
 * 整体后移一格，因为牌的值是按摊平后的字段序对齐的。
 *
 * @param before 改动前的配置
 * @param after 改动后的配置
 * @param bindings 该节点当前的全部绑定
 */
export function remapTwinBindings<T extends RemappableBinding>(
  before: TwinConfig,
  after: TwinConfig,
  bindings: readonly T[],
): T[] {
  // 前后两份各摊一次：逐槽重摊的话每次写配置要把整份绑定行重算十几遍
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

/** id → 它占的各行行号，按文档序。 */
function rowsById(ids: readonly string[]): ReadonlyMap<string, number[]> {
  const rows = new Map<string, number[]>()
  ids.forEach((id, index) => {
    const list = rows.get(id)
    if (list === undefined) rows.set(id, [index])
    else list.push(index)
  })
  return rows
}

/** 每一行是它那个 id 的第几次出现（从 0 数）。 */
function occurrences(ids: readonly string[]): number[] {
  const seen = new Map<string, number>()
  return ids.map((id) => {
    const nth = seen.get(id) ?? 0
    seen.set(id, nth + 1)
    return nth
  })
}

/** `slotKey[index].sub` 拆成三段；形状不符给 null。 */
function parseFieldKey(
  fieldKey: string,
): { slotKey: string; index: number; sub: string } | null {
  const matched = /^([A-Za-z0-9_]+)\[(\d+)\]\.([A-Za-z0-9_]+)$/.exec(fieldKey)
  if (matched === null) return null
  const [, slotKey = '', digits = '', sub = ''] = matched
  return { slotKey, index: Number(digits), sub }
}

/**
 * 实体增删或重排之后，把绑定搬到新的行号上。
 *
 * ⚠ 这一步漏掉，删一个实体就会让它后面的每一条绑定改喂前一个实体——**没有任何
 * 报错**，读数照常刷新，只是全都接错了对象。
 * ⚠ 实体没了的那些行整条丢弃，不留着：留着的话它会占住一个行号，把后面的又推错一格。
 * ⚠ id 重复时按「第几次出现」对应：按 id 单值建表的话两条绑定会叠到同一行，保存时撞唯一键。
 *
 * ⚠ 只按 `fieldKey` 认人、其余字段整份带走：这里既要能搬已落库的绑定，也要能搬
 * 编辑器里还没落库的草稿，两者字段集不同。收窄成某一种就得在另一种上补一堆
 * 用不到的字段，而那些字段一旦被顺手填错，落库时才会炸。
 *
 * @param slotKey 受影响的数组槽
 * @param beforeIds 改动前这个槽的实体 id，按文档序
 * @param afterIds 改动后这个槽的实体 id，按文档序
 * @param bindings 该节点当前的全部绑定
 */
export function remapBindingRows<T extends RemappableBinding>(
  slotKey: string,
  beforeIds: readonly string[],
  afterIds: readonly string[],
  bindings: readonly T[],
): T[] {
  const target = rowsById(afterIds)
  const before = occurrences(beforeIds)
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
