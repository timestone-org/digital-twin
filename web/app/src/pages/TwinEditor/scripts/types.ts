/** @fileoverview 孪生编辑器共享的选中目标与实体集合类型定义。 */
import type {
  TwinAnchor,
  TwinArrow,
  TwinCamera,
  TwinFlowLink,
  TwinPanel,
  TwinPart,
} from '@dt/twin-config'

/** 六类可编辑实体集合的键与元素类型映射。 */
export interface TwinEntityLists {
  parts: TwinPart
  anchors: TwinAnchor
  cameras: TwinCamera
  panels: TwinPanel
  arrows: TwinArrow
  flows: TwinFlowLink
}

/** 实体集合类型名。 */
export type TwinEntityKind = keyof TwinEntityLists

/** 新建时需先拾取位置的实体类型。 */
export type TwinPlaceableKind = 'anchors' | 'panels'

// 实体集合显示名称映射
export const TWIN_ENTITY_LABELS: Readonly<Record<TwinEntityKind, string>> = {
  parts: '部件',
  anchors: '锚点',
  cameras: '视点',
  panels: '信息牌',
  arrows: '箭头',
  flows: '能量流',
}

/** 当前选中的单例段或具体实体目标。 */
export type TwinSelection =
  | { kind: 'model' }
  | { kind: 'viewpoints' }
  | { kind: 'roam' }
  | { kind: TwinEntityKind; id: string }

export const TWIN_SELECT_MODEL: TwinSelection = { kind: 'model' } // 模型单例段选中值
export const TWIN_SELECT_VIEWPOINTS: TwinSelection = { kind: 'viewpoints' } // 视点控件单例段选中值
export const TWIN_SELECT_ROAM: TwinSelection = { kind: 'roam' } // 自动漫游单例段选中值

/**
 * 判断两个选中目标是否指向同一项。
 * @param left 左侧选中目标
 * @param right 右侧选中目标
 */
export function isSameSelection(
  left: TwinSelection | null,
  right: TwinSelection | null,
): boolean {
  if (left === null || right === null) return left === right
  if (left.kind !== right.kind) return false
  const leftId = 'id' in left ? left.id : ''
  const rightId = 'id' in right ? right.id : ''
  return leftId === rightId
}
