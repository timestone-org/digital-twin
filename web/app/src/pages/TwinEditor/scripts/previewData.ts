/** @fileoverview 选中对象的模拟数据行，覆盖与实时值分开保存。 */
import {
  twinBindingRows,
  twinRowsOfEntity,
  twinRowsOfModel,
  type TwinConfig,
  type TwinSceneValues,
} from '@dt/twin-config'
import type { TwinSelection } from './types'
/** 模拟数据行的采样值。 */
export type PreviewSample = string | number | boolean | null
/** 选中对象的一条模拟数据行描述。 */
export interface PreviewDataRow {
  key: string
  label: string
  slot:
    | 'parts'
    | 'effectParts'
    | 'anchors'
    | 'panels'
    | 'arrows'
    | 'flows'
    | 'partFields'
    | 'animations'
    | 'modelEffects'
  entityId: string
}
// 配置绑定槽键到模拟值槽名的映射
const SLOTS: Readonly<Record<string, PreviewDataRow['slot']>> = {
  partValues: 'parts',
  partEffectValues: 'effectParts',
  anchorValues: 'anchors',
  panelValues: 'panels',
  arrowValues: 'arrows',
  flowValues: 'flows',
  partFieldValues: 'partFields',
  animationValues: 'animations',
  modelEffectValues: 'modelEffects',
}
/**
 * 提取当前选中对象或动画关联的模拟数据行列表。
 * @param config 孪生配置
 * @param selection 当前选中对象
 * @param animation 当前选中的动画名
 */
export function previewDataRows(
  config: TwinConfig,
  selection: TwinSelection,
  animation: string | null,
): PreviewDataRow[] {
  const scope =
    animation !== null
      ? twinRowsOfEntity(config, 'animations', animation)
      : 'id' in selection
        ? twinRowsOfEntity(config, selection.kind, selection.id)
        : selection.kind === 'model'
          ? twinRowsOfModel(config)
          : null
  if (scope === null) return []
  return twinBindingRows(config).flatMap((row) => {
    const slot = SLOTS[row.slotKey]
    if (slot === undefined || !scope[row.slotKey]?.includes(row.index))
      return []
    return [
      {
        key: `${slot}:${row.entityId}`,
        label: row.label,
        slot,
        entityId: row.entityId,
      },
    ]
  })
}
/**
 * 将采样值格式化为可编辑文本。
 * @param value 原始采样值
 */
export function sampleText(value: unknown): string {
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
    ? String(value)
    : ''
}
/**
 * 将输入文本解析为模拟采样值。
 * @param value 输入文本
 */
export function previewSample(value: string): PreviewSample {
  const text = value.trim()
  if (text === '') return null
  if (text === 'true' || text === 'false') return text === 'true'
  return Number.isFinite(Number(text)) ? Number(text) : text
}
/**
 * 读取指定模拟数据行在场景值中的当前采样值。
 * @param values 场景值集合
 * @param row 目标模拟数据行
 */
export function rowSample(
  values: TwinSceneValues,
  row: PreviewDataRow,
): unknown {
  if (row.slot === 'animations') return values.animations?.[row.entityId]
  if (row.slot === 'modelEffects') return values.modelEffects?.[row.entityId]
  if (row.slot === 'flows') return values.flows[row.entityId]?.intensity
  return values[row.slot]?.[row.entityId]?.value
}
/**
 * 将模拟采样值覆盖写入场景值副本并返回新对象。
 * @param values 原始场景值集合
 * @param rows 模拟数据行列表
 * @param samples 按行键组织的模拟采样值
 */
export function applyPreviewData(
  values: TwinSceneValues,
  rows: readonly PreviewDataRow[],
  samples: Readonly<Record<string, PreviewSample>>,
): TwinSceneValues {
  const result = { ...values }
  for (const row of rows) {
    if (!Object.hasOwn(samples, row.key)) continue
    const value = samples[row.key] ?? null
    if (row.slot === 'animations')
      result.animations = { ...result.animations, [row.entityId]: value }
    else if (row.slot === 'modelEffects')
      result.modelEffects = { ...result.modelEffects, [row.entityId]: value }
    else if (row.slot === 'flows')
      result.flows = {
        ...result.flows,
        [row.entityId]: {
          intensity: value,
          active: result.flows[row.entityId]?.active ?? true,
        },
      }
    else result[row.slot] = { ...result[row.slot], [row.entityId]: { value } }
  }
  return result
}
