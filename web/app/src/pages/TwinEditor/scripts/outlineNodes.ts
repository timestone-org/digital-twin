/** @fileoverview 大纲树数据结构推导、删除引用影响评估与诊断定位映射。 */
import type { TwinConfig, TwinConfigIssue, TwinPart } from '@dt/twin-config'
import { panelDisplayName, partChildren } from '@dt/twin-config'

import {
  TWIN_ENTITY_LABELS,
  TWIN_SELECT_MODEL,
  TWIN_SELECT_ROAM,
  TWIN_SELECT_VIEWPOINTS,
} from './types'
import type { TwinEntityKind, TwinSelection } from './types'

/** 大纲树中的单个实体行。 */
export interface TwinOutlineRow {
  /** 行唯一键。 */
  key: string
  id: string
  kind: TwinEntityKind
  /** 从 1 开始的文档序号。 */
  index: number
  /** 显示名称；为空时回退为标识。 */
  label: string
  /** 补充信息文本。 */
  meta: string
  /** 显隐状态；不支持显隐的实体为空值。 */
  visible: boolean | null
  /** 是否存在关联的诊断问题。 */
  flagged: boolean
  canMoveUp: boolean
  canMoveDown: boolean
}

/** 大纲分组内的文件夹视图。 */
export interface TwinOutlineFolderView {
  /** 折叠状态键。 */
  key: string
  id: string
  kind: TwinEntityKind
  /** 显示名称；为空时回退为标识。 */
  label: string
  rows: readonly TwinOutlineRow[]
}

/** 大纲树中的单个实体分组。 */
export interface TwinOutlineSection {
  key: string
  title: string
  kind: TwinEntityKind
  folders: readonly TwinOutlineFolderView[]
  /** 未归属文件夹的散行列表。 */
  rows: readonly TwinOutlineRow[]
  /** 分组内实体总数。 */
  count: number
}

/** 场景配置区的单例入口项。 */
export interface TwinSceneEntry {
  key: 'model' | 'viewpoints' | 'roam'
  title: string
  icon: string
  selection: TwinSelection
}

// 场景配置区固定入口列表
export const TWIN_SCENE_ENTRIES: readonly TwinSceneEntry[] = [
  {
    key: 'model',
    title: '模型与场景',
    icon: 'building',
    selection: TWIN_SELECT_MODEL,
  },
  {
    key: 'viewpoints',
    title: '视点切换',
    icon: 'list-checks',
    selection: TWIN_SELECT_VIEWPOINTS,
  },
  {
    key: 'roam',
    title: '自动漫游',
    icon: 'route',
    selection: TWIN_SELECT_ROAM,
  },
]

/** 删除实体后将悬空的各类引用计数。 */
export interface TwinRemoveImpact {
  panels: number
  flows: number
  viewpoints: number
  /** 引用该视点的部件数量。 */
  parts: number
}

// 无悬空引用的零计数默认值
const NO_IMPACT: TwinRemoveImpact = {
  panels: 0,
  flows: 0,
  viewpoints: 0,
  parts: 0,
}

// 大纲实体分组的固定顺序
const ENTITY_KINDS: readonly TwinEntityKind[] = [
  'parts',
  'anchors',
  'cameras',
  'panels',
  'arrows',
  'flows',
]

// 配置诊断问题的短标签映射
export const TWIN_ISSUE_LABELS: Readonly<
  Record<TwinConfigIssue['kind'], string>
> = {
  'duplicate-id': 'id 重复',
  'duplicate-field-key': '字段 key 重复',
  'dangling-camera': '视点丢失',
  'dangling-anchor': '锚点丢失',
  'flow-too-short': '流画不出',
  'dangling-part-camera': '视点丢失',
  'part-focus-no-target': '取景参数不完整',
  'part-far-unreachable': '远档没分界',
  'part-detail-unreachable': '详情弹不出来',
  'part-detail-empty': '详情没有字段',
  'dangling-part-parent': '上级不存在',
  'dangling-anchor-detail': '详情部件丢失',
  'dangling-panel-style': '外观来源丢失',
  'part-parent-cycle': '上级成环',
  'part-parent-too-deep': '装配压太深',
  'roam-too-short': '漫游飞不起来',
  'tint-no-stops': '染色没档位',
  'tint-empty-range': '档位区间为空',
  'panel-empty-range': '图形量程为空',
  'model-effect-missing-id': '未选特效方案',
  'model-effect-orphan': '无模型残留特效',
  'model-effect-orphan-vars': '特效变量残留',
  'model-effect-duplicate-var': '特效变量重复',
}

/** 构造大纲行所需的通用实体字段。 */
interface RowInput {
  kind: TwinEntityKind
  id: string
  name: string
  meta: string
  visible: boolean | null
}

/**
 * 生成部件行的补充说明文本。
 * @param config 当前孪生配置
 * @param part 目标部件
 */
function partMeta(config: TwinConfig, part: TwinPart): string {
  const bits = [`${part.nodes.length} 节点`]
  const parent = config.parts.find((item) => item.id === part.parentId)
  if (parent !== undefined) {
    bits.push(`属于 ${parent.name === '' ? parent.id : parent.name}`)
  }
  const children = partChildren(config.parts, part.id)
  if (children.length > 0) bits.push(`收 ${children.length} 件`)
  return bits.join(' · ')
}

// 各类实体到大纲行输入字段的映射
const ROW_INPUTS: Readonly<
  Record<TwinEntityKind, (config: TwinConfig) => RowInput[]>
> = {
  parts: (config) =>
    config.parts.map((part) => ({
      kind: 'parts',
      id: part.id,
      name: part.name,
      meta: partMeta(config, part),
      visible: part.visibility.visible,
    })),
  anchors: (config) =>
    config.anchors.map((anchor) => ({
      kind: 'anchors',
      id: anchor.id,
      name: anchor.name,
      meta: anchor.unit,
      visible: anchor.visibility.visible,
    })),
  cameras: (config) =>
    config.cameras.map((camera) => ({
      kind: 'cameras',
      id: camera.id,
      name: camera.name,
      meta: camera.isDefault ? '默认' : '',
      visible: null,
    })),
  panels: (config) =>
    config.panels.map((panel) => {
      const displayName = panelDisplayName(panel, config.anchors)
      const count = `${panel.fields.length} 字段`
      const showIdMeta = panel.name.trim() === '' && displayName !== panel.id
      return {
        kind: 'panels',
        id: panel.id,
        name: displayName,
        meta: showIdMeta ? `${count} · ${panel.id}` : count,
        visible: panel.visibility.visible,
      }
    }),
  arrows: (config) =>
    config.arrows.map((arrow) => ({
      kind: 'arrows',
      id: arrow.id,
      name: arrow.name,
      meta: arrow.labelText,
      visible: arrow.visibility.visible,
    })),
  flows: (config) =>
    config.flows.map((flow) => ({
      kind: 'flows',
      id: flow.id,
      name: flow.name,
      meta: `${flow.pathAnchors.length} 锚点`,
      visible: flow.visibility.visible,
    })),
}

/**
 * 将通用行输入列表转换为大纲行视图。
 * @param items 通用行输入列表
 * @param flaggedIds 存在诊断问题的实体标识集合
 */
function buildRows(
  items: readonly RowInput[],
  flaggedIds: ReadonlySet<string>,
): TwinOutlineRow[] {
  return items.map((item, index) => ({
    key: `${item.kind}:${index}:${item.id}`,
    id: item.id,
    kind: item.kind,
    index: index + 1,
    label: item.name === '' ? item.id : item.name,
    meta: item.meta,
    visible: item.visible,
    flagged: flaggedIds.has(item.id),
    canMoveUp: index > 0,
    canMoveDown: index < items.length - 1,
  }))
}

/**
 * 判断字符串是否为合法的大纲实体类别。
 * @param value 待判断的字符串
 */
function isEntityKind(value: string): value is TwinEntityKind {
  return ENTITY_KINDS.some((kind) => kind === value)
}

/**
 * 构建指定实体类别的大纲分组。
 * @param kind 实体类别
 * @param config 当前孪生配置
 * @param flaggedIds 存在诊断问题的实体标识集合
 */
function buildSection(
  kind: TwinEntityKind,
  config: TwinConfig,
  flaggedIds: ReadonlySet<string>,
): TwinOutlineSection {
  const rows = buildRows(ROW_INPUTS[kind](config), flaggedIds)
  const folders = config.folders.filter((folder) => folder.kind === kind)
  const grouped = new Map<string, TwinOutlineRow[]>(
    folders.map((folder) => [folder.id, []]),
  )
  const loose: TwinOutlineRow[] = []
  for (const row of rows) {
    const home = folders.find((folder) => folder.itemIds.includes(row.id))
    const bucket = home === undefined ? loose : (grouped.get(home.id) ?? loose)
    bucket.push(row)
  }
  return {
    key: kind,
    title: TWIN_ENTITY_LABELS[kind],
    kind,
    folders: folders.map((folder) => ({
      key: `folder:${folder.id}`,
      id: folder.id,
      kind,
      label: folder.name === '' ? folder.id : folder.name,
      rows: grouped.get(folder.id) ?? [],
    })),
    rows: loose,
    count: rows.length,
  }
}

/**
 * 根据配置构建六个实体分组的大纲树。
 * @param config 当前孪生配置
 * @param flaggedIds 存在诊断问题的实体标识集合
 */
export function buildTwinOutline(
  config: TwinConfig,
  flaggedIds: ReadonlySet<string>,
): TwinOutlineSection[] {
  return ENTITY_KINDS.map((kind) => buildSection(kind, config, flaggedIds))
}

/**
 * 统计删除指定实体后会产生悬空的引用条数。
 * @param config 当前孪生配置
 * @param kind 实体类别
 * @param id 目标实体标识
 */
export function twinRemoveImpact(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
): TwinRemoveImpact {
  if (kind === 'anchors') {
    return {
      ...NO_IMPACT,
      panels: config.panels.filter((panel) => panel.anchorId === id).length,
      flows: config.flows.filter((flow) => flow.pathAnchors.includes(id))
        .length,
    }
  }
  if (kind === 'cameras') {
    return {
      ...NO_IMPACT,
      viewpoints: config.viewpoints.items.filter((item) => item === id).length,
      parts: config.parts.filter((part) => part.click.cameraId === id).length,
    }
  }
  return NO_IMPACT
}

/**
 * 生成删除确认提示中的连带影响文案；无影响时返回空串。
 * @param config 当前孪生配置
 * @param kind 实体类别
 * @param id 目标实体标识
 */
export function twinRemoveImpactText(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
): string {
  const impact = twinRemoveImpact(config, kind, id)
  const clauses: string[] = []
  if (impact.panels > 0) clauses.push(`${impact.panels} 张信息牌`)
  if (impact.flows > 0) clauses.push(`${impact.flows} 条能量流`)
  if (impact.viewpoints > 0)
    clauses.push(`视点切换里的 ${impact.viewpoints} 项`)
  if (impact.parts > 0) clauses.push(`${impact.parts} 个部件的远距取景`)
  if (clauses.length === 0) return ''
  return `${clauses.join('、')}会悬空，需要自己改绑`
}

/**
 * 根据配置诊断定位对应的编辑器选中项；无法定位时返回空值。
 * @param issue 配置诊断问题
 */
export function twinIssueSelection(
  issue: TwinConfigIssue,
): TwinSelection | null {
  const head = /^[a-zA-Z]+/.exec(issue.path)?.[0] ?? ''
  if (head === 'model') return TWIN_SELECT_MODEL
  if (head === 'viewpoints') return TWIN_SELECT_VIEWPOINTS
  if (head === 'roamTour') return TWIN_SELECT_ROAM
  if (!isEntityKind(head)) return null
  return { kind: head, id: issue.entityId }
}

/**
 * 提取所有配置诊断关联的实体标识集合。
 * @param issues 配置诊断问题列表
 */
export function twinFlaggedIds(
  issues: readonly TwinConfigIssue[],
): Set<string> {
  return new Set(issues.map((issue) => issue.entityId))
}
