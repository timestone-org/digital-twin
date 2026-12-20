/** @fileoverview 批量配置的纯变更计划，保留目标对象身份和几何关系。 */
import type { BindingPayload } from '@dt/contracts'
import {
  normalizeTwinConfig,
  twinBindingRows,
  twinRowsOfEntity,
  type TwinConfig,
  type TwinPart,
} from '@dt/twin-config'
/** 支持批量复制的部件配置项名称。 */
export type CopySetting =
  'look' | 'tint' | 'effect' | 'detailStyle' | 'detailFields' | 'click'
/** 支持批量处理的对象类别名称。 */
export type BatchKind =
  | 'parts'
  | 'panels'
  | 'anchors'
  | 'arrows'
  | 'flows'
  | 'animations'
  | 'modelEffects'
/** 单条点位替换预览项。 */
export interface PointReplacement {
  bindingId: string
  fieldKey: string
  label: string
  before: string
  after: string
}
// 可批量复制的部件配置项选项列表
export const COPY_SETTINGS: readonly { value: CopySetting; label: string }[] = [
  { value: 'look', label: '常态外观' },
  { value: 'tint', label: '状态染色规则' },
  { value: 'effect', label: '状态效果规则' },
  { value: 'detailStyle', label: '详情样式' },
  { value: 'detailFields', label: '详情字段' },
  { value: 'click', label: '点击行为与距离限制' },
]
/**
 * 按选定设置项将源部件属性复制到目标部件并保留目标身份与几何字段。
 * @param source 源部件配置
 * @param target 目标部件配置
 * @param settings 需要复制的配置项列表
 */
function copiedPart(
  source: TwinPart,
  target: TwinPart,
  settings: readonly CopySetting[],
): TwinPart {
  const next = { ...target }
  if (settings.includes('look')) next.look = { ...source.look }
  if (settings.includes('tint')) next.tint = source.tint
  if (settings.includes('effect')) next.effect = source.effect ?? null
  if (settings.includes('detailStyle'))
    next.detail = {
      ...source.detail,
      title: target.detail.title,
      subtitle: target.detail.subtitle,
      fields: target.detail.fields,
      view: target.detail.view,
    }
  if (settings.includes('detailFields'))
    next.detail = { ...next.detail, fields: source.detail.fields }
  if (settings.includes('click')) {
    next.click = {
      ...source.click,
      viewSource: target.click.viewSource,
      view: target.click.view,
      cameraId: target.click.cameraId,
    }
    next.clickDistance = source.clickDistance
  }
  return next
}
/**
 * 将源部件的指定设置复制到多个目标部件，无变更时返回原配置。
 * @param config 当前孪生配置
 * @param sourceId 源部件标识
 * @param targetIds 目标部件标识列表
 * @param settings 需要复制的配置项列表
 */
export function copyPartSettings(
  config: TwinConfig,
  sourceId: string,
  targetIds: readonly string[],
  settings: readonly CopySetting[],
): TwinConfig {
  const source = config.parts.find((part) => part.id === sourceId)
  if (source === undefined || settings.length === 0) return config
  const template = normalizeTwinConfig({ parts: [source] }).parts[0] ?? source
  let changed = false
  const parts = config.parts.map((part) => {
    if (part.id === sourceId || !targetIds.includes(part.id)) return part
    const next = copiedPart(template, part, settings)
    if (JSON.stringify(next) !== JSON.stringify(part)) changed = true
    return next
  })
  return changed ? { ...config, parts } : config
}
/**
 * 列出指定批量类别下可供选择的对象列表。
 * @param config 当前孪生配置
 * @param kind 批量处理的对象类别
 */
export function batchCandidates(
  config: TwinConfig,
  kind: BatchKind,
): { id: string; name: string }[] {
  if (kind === 'animations') {
    return config.model.animations.controls.map((control) => ({
      id: control.clip,
      name: control.name || control.clip,
    }))
  }
  if (kind === 'modelEffects') {
    return config.model.effect.variables.map((item) => ({
      id: item.key,
      name: item.label || item.key,
    }))
  }
  return config[kind].map((item) => ({
    id: item.id,
    name: item.name || item.id,
  }))
}
/**
 * 计算选定对象下点位地址查找替换的变更预览计划。
 * @param config 当前孪生配置
 * @param bindings 当前绑定列表
 * @param kind 批量处理的对象类别
 * @param ids 目标对象标识列表
 * @param replacement 查找与替换文本
 */
export function replacementPlan(
  config: TwinConfig,
  bindings: readonly BindingPayload[],
  kind: BatchKind,
  ids: readonly string[],
  replacement: { find: string; replace: string },
): PointReplacement[] {
  const { find, replace } = replacement
  if (find === '' || find === replace) return []
  const prefixes = new Set(
    ids.flatMap((id) =>
      Object.entries(twinRowsOfEntity(config, kind, id) ?? {}).flatMap(
        ([slot, indexes]) => indexes.map((index) => `${slot}[${index}].`),
      ),
    ),
  )
  const rows = twinBindingRows(config)
  return bindings.flatMap((binding) => {
    if (binding.sourceKind !== 'opcua' || !binding.nodeKey?.includes(find))
      return []
    const prefix = [...prefixes].find((prefix) =>
      binding.fieldKey.startsWith(prefix),
    )
    if (prefix === undefined) return []
    const row = rows.find((row) =>
      binding.fieldKey.startsWith(`${row.slotKey}[${row.index}].`),
    )
    return [
      {
        bindingId: binding.id,
        fieldKey: binding.fieldKey,
        label: row?.label ?? binding.fieldKey,
        before: binding.nodeKey,
        after: binding.nodeKey.split(find).join(replace),
      },
    ]
  })
}
/**
 * 根据替换计划生成更新点位地址后的绑定列表。
 * @param bindings 当前绑定列表
 * @param plan 点位替换预览计划
 */
export function replacedBindings(
  bindings: readonly BindingPayload[],
  plan: readonly PointReplacement[],
): BindingPayload[] {
  return bindings.map((binding) => {
    const row = plan.find(
      (row) =>
        row.bindingId === binding.id &&
        row.fieldKey === binding.fieldKey &&
        row.before === binding.nodeKey,
    )
    return row === undefined ? binding : { ...binding, nodeKey: row.after }
  })
}
