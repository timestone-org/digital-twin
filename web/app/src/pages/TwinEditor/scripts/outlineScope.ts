/** @fileoverview 大纲类别与配置状态筛选，保留原始行号和绑定身份。 */
import type { BindingPayload } from '@dt/contracts'
import {
  TWIN_MODEL_EFFECT_BINDING_KEY,
  twinRowsOfEntity,
  twinBindingRows,
  type TwinConfig,
} from '@dt/twin-config'
import type { TwinOutlineView, TwinOutlineRowView } from './outlineFilter'
// 大纲筛选支持的类别列表
export const OUTLINE_KINDS = [
  'all',
  'scene',
  'animations',
  'parts',
  'anchors',
  'cameras',
  'panels',
  'arrows',
  'flows',
] as const
/** 大纲筛选类别联合类型。 */
export type OutlineKind = (typeof OUTLINE_KINDS)[number]
/** 大纲筛选状态联合类型。 */
export type OutlineStatus = 'all' | 'issues' | 'unbound'
/**
 * 判断绑定项是否已完成有效配置。
 * @param binding 绑定配置载荷
 */
export function bindingConfigured(binding: BindingPayload): boolean {
  if (binding.sourceKind === 'opcua')
    return (binding.nodeKey ?? '').trim() !== ''
  if (binding.sourceKind === 'static') return binding.staticValueJson !== null
  if (binding.sourceKind === 'computed') return binding.computeJson !== null
  return binding.detailJson !== null
}
/**
 * 按实体类别与配置状态筛选大纲视图，保留原始行号与绑定身份。
 * @param view 已按搜索词过滤的大纲视图
 * @param config 当前孪生配置
 * @param bindings 当前绑定配置列表
 * @param kind 目标筛选类别
 * @param status 目标筛选状态
 * @param flaggedIds 存在诊断问题的实体标识集合
 */
export function scopeOutline(
  view: TwinOutlineView,
  config: TwinConfig,
  bindings: readonly BindingPayload[],
  kind: OutlineKind,
  status: OutlineStatus,
  flaggedIds?: ReadonlySet<string>,
): TwinOutlineView {
  const bound = new Set(
    bindings.filter(bindingConfigured).map((binding) => binding.fieldKey),
  )
  const missing = twinBindingRows(config).filter(
    (row) => !bound.has(row.fieldKey),
  )
  const hasUnboundModelEffect = missing.some(
    (item) => item.slotKey === TWIN_MODEL_EFFECT_BINDING_KEY,
  )
  /**
   * 判断单个大纲行是否满足当前状态筛选条件。
   * @param row 待判定的大纲行视图
   */
  const keep = (row: TwinOutlineRowView): boolean => {
    if (status === 'all') return true
    if (status === 'issues') return row.row.flagged
    const own = twinRowsOfEntity(config, row.row.kind, row.row.id)
    return missing.some((item) => own?.[item.slotKey]?.includes(item.index))
  }
  const sections = view.sections
    .filter((section) => kind === 'all' || kind === section.section.kind)
    .map((section) => {
      const folders = section.folders
        .map((folder) => ({ ...folder, rows: folder.rows.filter(keep) }))
        .filter((folder) => status === 'all' || folder.rows.length > 0)
      const rows = section.rows.filter(keep)
      return {
        ...section,
        folders,
        rows,
        hitCount: folders.reduce(
          (sum, folder) => sum + folder.rows.length,
          rows.length,
        ),
      }
    })
    .filter((section) => status === 'all' || section.hitCount > 0)
  const scene =
    kind === 'all' || kind === 'scene'
      ? view.scene.filter((item) => {
          if (status === 'all') return true
          if (status === 'unbound') {
            return item.entry.key === 'model' && hasUnboundModelEffect
          }
          if (item.entry.key === 'model')
            return flaggedIds?.has('model') === true
          if (item.entry.key === 'roam')
            return flaggedIds?.has('roamTour') === true
          return false
        })
      : []
  return {
    ...view,
    active: view.active || status !== 'all',
    sections,
    scene,
  }
}
