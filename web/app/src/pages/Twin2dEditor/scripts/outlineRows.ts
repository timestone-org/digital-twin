/**
 * @fileoverview 左栏大纲行数据推导模块，负责将节点、连线与标注实体映射为展示行及选中回调。
 */
import { TWIN_2D_EDGE_PRESETS, twin2dStyleResolver } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEndpoint, Twin2dMarkKind } from '@dt/twin2d'

import type { Twin2dEditorSelection, Twin2dPickKind } from './editorSelection'

/** 大纲列表中的单行展示模型。 */
export interface Twin2dOutlineRow {
  /** 行列表键。 */
  key: string
  /** 主标题。 */
  title: string
  /** 辅助说明文本。 */
  note: string
  /** 图标名称。 */
  icon: string
  /** 右侧徽标文本。 */
  badge: string
  /** 是否以警告状态展示。 */
  warn: boolean
  /** 当前是否处于选中状态。 */
  selected: boolean
  /** 触发该行的选中回调。 */
  pick: (additive: boolean) => void
}

// 三类实体对应的行首图标
export const TWIN_2D_OUTLINE_ICONS: Readonly<Record<Twin2dPickKind, string>> = {
  nodes: 'layout-grid',
  edges: 'route',
  marks: 'ruler',
}

// 标注类型对应的图标与名称
const MARK_KINDS: Readonly<
  Record<Twin2dMarkKind, { icon: string; label: string }>
> = {
  rect: { icon: 'layout-template', label: '辅助框' },
  line: { icon: 'ruler', label: '辅助线' },
  text: { icon: 'type', label: '文字' },
}

/**
 * 选中或切换单个实体行。
 * @param selection 编辑器选中状态
 * @param kind 实体类别
 * @param id 实体 id
 * @param additive 是否为追加多选
 */
function pickOne(
  selection: Twin2dEditorSelection,
  kind: Twin2dPickKind,
  id: string,
  additive: boolean,
): void {
  if (additive) selection.toggle(kind, id)
  else selection.select(kind, id)
}

/**
 * 解析连线端点的显示名称，缺少显示名或目标缺失时回退为节点 id。
 * @param config 当前配置
 * @param at 连线端点
 */
function endName(config: Twin2dConfig, at: Twin2dEndpoint): string {
  const node = config.nodes.find((item) => item.id === at.nodeId)
  return node !== undefined && node.label !== '' ? node.label : at.nodeId
}

/**
 * 查找连线样式的显示名称。
 * @param config 当前配置
 * @param id 样式 id
 */
function edgeStyleName(config: Twin2dConfig, id: string): string | undefined {
  const hit =
    config.edgeStyles.find((style) => style.id === id) ??
    TWIN_2D_EDGE_PRESETS.find((style) => style.id === id)
  return hit?.name
}

/**
 * 生成节点分段的大纲行列表。
 * @param config 当前配置
 * @param selection 编辑器选中状态
 */
function nodeRows(
  config: Twin2dConfig,
  selection: Twin2dEditorSelection,
): readonly Twin2dOutlineRow[] {
  const styleOf = twin2dStyleResolver(config)
  return config.nodes.map((node) => {
    const style = styleOf(node.styleId)
    return {
      key: node.id,
      title: node.label !== '' ? node.label : node.id,
      note: style === null ? `样式缺失 · ${node.styleId}` : style.name,
      icon: TWIN_2D_OUTLINE_ICONS.nodes,
      badge: node.badge,
      warn: style === null,
      selected: selection.isPicked('nodes', node.id),
      pick: (additive: boolean) =>
        pickOne(selection, 'nodes', node.id, additive),
    }
  })
}

/**
 * 生成连线分段的大纲行列表。
 * @param config 当前配置
 * @param selection 编辑器选中状态
 */
function edgeRows(
  config: Twin2dConfig,
  selection: Twin2dEditorSelection,
): readonly Twin2dOutlineRow[] {
  return config.edges.map((edge) => {
    const name = edgeStyleName(config, edge.styleId)
    return {
      key: edge.id,
      title: `${endName(config, edge.from)} → ${endName(config, edge.to)}`,
      note: name ?? `样式缺失 · ${edge.styleId}`,
      icon: TWIN_2D_OUTLINE_ICONS.edges,
      badge: edge.label,
      warn: name === undefined,
      selected: selection.isPicked('edges', edge.id),
      pick: (additive: boolean) =>
        pickOne(selection, 'edges', edge.id, additive),
    }
  })
}

/**
 * 生成标注分段的大纲行列表。
 * @param config 当前配置
 * @param selection 编辑器选中状态
 */
function markRows(
  config: Twin2dConfig,
  selection: Twin2dEditorSelection,
): readonly Twin2dOutlineRow[] {
  return config.marks.map((mark) => ({
    key: mark.id,
    title: mark.text !== '' ? mark.text : mark.id,
    note: `${MARK_KINDS[mark.kind].label} · ${
      mark.zOrder === 'above' ? '节点之上' : '节点之下'
    }`,
    icon: MARK_KINDS[mark.kind].icon,
    badge: '',
    warn: false,
    selected: selection.isPicked('marks', mark.id),
    pick: (additive: boolean) => pickOne(selection, 'marks', mark.id, additive),
  }))
}

/**
 * 生成指定实体类别的大纲行列表。
 * @param config 当前配置
 * @param selection 编辑器选中状态
 * @param kind 实体类别
 */
export function twin2dOutlineRows(
  config: Twin2dConfig,
  selection: Twin2dEditorSelection,
  kind: Twin2dPickKind,
): readonly Twin2dOutlineRow[] {
  if (kind === 'nodes') return nodeRows(config, selection)
  if (kind === 'edges') return edgeRows(config, selection)
  return markRows(config, selection)
}
