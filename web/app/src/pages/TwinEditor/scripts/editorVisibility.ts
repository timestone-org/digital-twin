/** @fileoverview 管理左栏编辑态显隐覆盖状态并生成仅供编辑视口展示的派生配置。 */
import type { TwinConfig, TwinVisibilityRule } from '@dt/twin-config'

import type { TwinEntityKind } from './types'

/** 支持在编辑视口中临时切换显隐的五类实体。 */
type EditorVisibleKind = Exclude<TwinEntityKind, 'cameras'>

/** 编辑态显隐切换的目标实体标识。 */
export interface EditorVisibilityTarget {
  kind: TwinEntityKind
  id: string
}

/**
 * 构造编辑态显隐集合使用的实体复合键。
 * @param target 目标实体标识
 */
function keyOf(target: EditorVisibilityTarget): string {
  return `${target.kind}:${target.id}`
}

/**
 * 切换指定实体的编辑态显隐状态并返回新集合。
 * @param hidden 当前已隐藏的实体键集合
 * @param target 目标实体标识
 */
export function toggleEditorVisibility(
  hidden: ReadonlySet<string>,
  target: EditorVisibilityTarget,
): ReadonlySet<string> {
  const next = new Set(hidden)
  const key = keyOf(target)
  if (!next.delete(key)) next.add(key)
  return next
}

/**
 * 根据编辑态隐藏集合更新实体列表中的可见标记。
 * @param kind 实体集合名
 * @param items 实体列表
 * @param hidden 当前已隐藏的实体键集合
 */
function applyToList<T extends { id: string; visibility: TwinVisibilityRule }>(
  kind: EditorVisibleKind,
  items: readonly T[],
  hidden: ReadonlySet<string>,
): T[] {
  return items.map((item) => ({
    ...item,
    visibility: {
      ...item.visibility,
      visible: !hidden.has(keyOf({ kind, id: item.id })),
    },
  }))
}

/**
 * 生成应用编辑态显隐覆盖后的派生配置。
 * @param config 持久化文档配置
 * @param hidden 当前已隐藏的实体键集合
 */
export function withEditorVisibility(
  config: TwinConfig,
  hidden: ReadonlySet<string>,
): TwinConfig {
  return {
    ...config,
    parts: applyToList('parts', config.parts, hidden),
    anchors: applyToList('anchors', config.anchors, hidden),
    panels: applyToList('panels', config.panels, hidden),
    arrows: applyToList('arrows', config.arrows, hidden),
    flows: applyToList('flows', config.flows, hidden),
  }
}
