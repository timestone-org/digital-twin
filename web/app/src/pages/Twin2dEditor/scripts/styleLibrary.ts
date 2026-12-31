/**
 * @fileoverview 样式库抽屉行推导与过滤工具，负责汇总内置与文档样式并生成展示元数据。
 */
import type { Twin2dConfig } from '@dt/twin2d'

import type { Twin2dStyleKind } from './editorSelection'
import {
  twin2dEdgeStyleOrigin,
  twin2dEdgeStyleUsage,
  twin2dMergedEdgeStyles,
  twin2dMergedNodeStyles,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
} from './styleOps'
import type { Twin2dStyleOrigin } from './styleOps'
import { TWIN_2D_ENTITY_LABELS } from './types'

// 样式来源对应的徽标文本
export const TWIN_2D_STYLE_ORIGIN_LABELS: Readonly<
  Record<Twin2dStyleOrigin, string>
> = {
  builtin: '内置',
  override: '覆盖内置',
  custom: '自建',
  missing: '',
}

/** 样式库列表中的单行展示模型。 */
export interface Twin2dStyleLibRow {
  /** 行列表键。 */
  key: string
  /** 样式类别。 */
  kind: Twin2dStyleKind
  /** 样式 id。 */
  id: string
  /** 样式显示名。 */
  name: string
  /** 类别与 id 摘要。 */
  note: string
  /** 样式来源类型。 */
  origin: Twin2dStyleOrigin
  /** 样式来源徽标文本。 */
  originLabel: string
  /** 引用该样式的实体数量。 */
  usedBy: number
  /** 是否允许恢复内置。 */
  canRestore: boolean
  /** 是否允许删除。 */
  canRemove: boolean
}

/**
 * 构建单个样式库展示行。
 * @param kind 样式类别
 * @param style 样式标识与名称
 * @param origin 样式来源
 * @param usedBy 引用数量
 */
function rowOf(
  kind: Twin2dStyleKind,
  style: { id: string; name: string },
  origin: Twin2dStyleOrigin,
  usedBy: number,
): Twin2dStyleLibRow {
  return {
    key: `${kind}:${style.id}`,
    kind,
    id: style.id,
    name: style.name !== '' ? style.name : style.id,
    note: `${TWIN_2D_ENTITY_LABELS[kind]} · ${style.id}`,
    origin,
    originLabel: TWIN_2D_STYLE_ORIGIN_LABELS[origin],
    usedBy,
    canRestore: origin === 'override',
    canRemove: origin === 'custom',
  }
}

/**
 * 生成包含全部节点样式与连线样式的展示行列表。
 * @param config 当前配置
 */
export function twin2dStyleLibRows(
  config: Twin2dConfig,
): readonly Twin2dStyleLibRow[] {
  const nodes = twin2dMergedNodeStyles(config.styles).map((style) =>
    rowOf(
      'styles',
      style,
      twin2dNodeStyleOrigin(config, style.id),
      twin2dNodeStyleUsage(config, style.id).length,
    ),
  )
  const edges = twin2dMergedEdgeStyles(config.edgeStyles).map((style) =>
    rowOf(
      'edgeStyles',
      style,
      twin2dEdgeStyleOrigin(config, style.id),
      twin2dEdgeStyleUsage(config, style.id).length,
    ),
  )
  return [...nodes, ...edges]
}

/**
 * 按名称与标识不区分大小写过滤样式库展示行。
 * @param rows 样式库行列表
 * @param keyword 搜索关键字
 */
export function twin2dStyleLibFilter(
  rows: readonly Twin2dStyleLibRow[],
  keyword: string,
): readonly Twin2dStyleLibRow[] {
  const needle = keyword.trim().toLowerCase()
  if (needle === '') return rows
  return rows.filter((row) =>
    `${row.name} ${row.id}`.toLowerCase().includes(needle),
  )
}
