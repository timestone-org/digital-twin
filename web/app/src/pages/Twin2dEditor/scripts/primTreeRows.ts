/**
 * @fileoverview 图元树列表展平与显示元数据生成，提供图元摘要、新建种子、
 * 覆盖可选项及新图元默认插入位置计算。
 */
import type {
  Twin2dIcoSrc,
  Twin2dPrim,
  Twin2dPrimKind,
  Twin2dShapeKind,
  Twin2dTxtSrc,
} from '@dt/twin2d'

import { findTwin2dPrim } from './primOps'
import type { Twin2dPrimSeed, Twin2dPrimSpot } from './primOps'

// 矢量图形类型的中文名称映射
const SHAPE_LABELS: Readonly<Record<Twin2dShapeKind, string>> = {
  path: '路径',
  rect: '矩形',
  ellipse: '椭圆',
  line: '线段',
  poly: '折线',
}

/**
 * 生成文本图元来源的简短中文摘要。
 * @param src 文本来源配置
 */
function txtSummary(src: Twin2dTxtSrc): string {
  switch (src.kind) {
    case 'lit':
      return src.text !== '' ? `“${src.text}”` : '空文本'
    case 'slot':
      return src.slot !== '' ? `槽位 ${src.slot}` : '未选槽位'
    case 'label':
      return '节点显示名'
    case 'badge':
      return '节点角标'
    case 'id':
      return '节点 ID'
  }
}

/**
 * 生成图标图元来源的简短中文摘要。
 * @param src 图标来源配置
 */
function icoSummary(src: Twin2dIcoSrc): string {
  switch (src.kind) {
    case 'sprite':
      return src.id
    case 'name':
      return src.name !== '' ? src.name : '未选图标'
    case 'asset':
      return '素材图标'
    case 'draw':
      return `手绘 ${src.parts.length} 笔`
    case 'none':
      return '空图标'
  }
}

/**
 * 生成图元在图层列表中的简短语义摘要。
 * @param prim 目标图元
 */
export function primDisplaySummary(prim: Twin2dPrim): string {
  if (prim.kind === 'txt') return txtSummary(prim.src)
  if (prim.kind === 'ico') return icoSummary(prim.src)
  if (prim.kind === 'vec') return SHAPE_LABELS[prim.shape.kind]
  if (prim.layout.flow === 'row') return '横排'
  if (prim.layout.flow === 'col') return '竖排'
  return ''
}

// 图元类型的中文名称映射
export const TWIN_2D_PRIM_KIND_LABELS: Readonly<
  Record<Twin2dPrimKind, string>
> = {
  box: '盒',
  vec: '矢量',
  ico: '图标',
  txt: '文本',
}

// 图元类型对应的图标名称映射
export const TWIN_2D_PRIM_KIND_ICONS: Readonly<Record<Twin2dPrimKind, string>> =
  {
    box: 'layout-template',
    vec: 'pencil',
    ico: 'image',
    txt: 'type',
  }

// 各类新图元的初始可视种子配置
export const TWIN_2D_PRIM_SEEDS: Readonly<
  Record<Twin2dPrimKind, Twin2dPrimSeed>
> = {
  box: { kind: 'box', size: { w: 40, h: 24 }, border: { width: 1 } },
  vec: {
    kind: 'vec',
    size: { w: 24, h: 24 },
    strokes: [{ id: 'stroke-0', width: 2 }],
  },
  ico: {
    kind: 'ico',
    size: { w: 20, h: 20 },
    src: { kind: 'name', name: 'image' },
  },
  txt: { kind: 'txt', src: { kind: 'lit', text: '文本' } },
}

/** 展平后图元列表中的单行数据。 */
export interface Twin2dPrimRow {
  key: string
  /** 当前行前的插入位置。 */
  spot: Twin2dPrimSpot
  /** 缩进深度，根层为 0。 */
  depth: number
  /** 是否对应真实图元行。 */
  hasRow: boolean
  /** 图元 ID，尾缝行为空字符串。 */
  id: string
  kindLabel: string
  /** 图元内容简短摘要。 */
  summary: string
  /** 是否隐藏。 */
  hidden: boolean
  icon: string
  /** 行尾状态说明。 */
  note: string
  /** 是否为容器盒图元。 */
  isBox: boolean
  childCount: number
}

/** 新图元默认插入位置与提示文案。 */
export interface Twin2dPrimAddAt {
  spot: Twin2dPrimSpot
  hint: string
}

/** 图元下拉选项。 */
export interface Twin2dPrimOption {
  value: string
  label: string
}

/**
 * 将图元树展平为包含所有后代图元的列表。
 * @param prims 图元树列表
 */
function twin2dFlatPrims(prims: readonly Twin2dPrim[]): readonly Twin2dPrim[] {
  return prims.flatMap((prim) =>
    prim.kind === 'box' ? [prim, ...twin2dFlatPrims(prim.children)] : [prim],
  )
}

/**
 * 生成尚未设置覆盖的图元下拉选项列表。
 * @param prims 图元树列表
 * @param patched 已存在覆盖的图元 ID 映射
 */
export function twin2dPatchOptions(
  prims: readonly Twin2dPrim[],
  patched: Readonly<Record<string, unknown>>,
): readonly Twin2dPrimOption[] {
  return twin2dFlatPrims(prims)
    .filter((prim) => patched[prim.id] === undefined)
    .map((prim) => ({
      value: prim.id,
      label: `${prim.id} · ${TWIN_2D_PRIM_KIND_LABELS[prim.kind]}`,
    }))
}

/**
 * 生成图元行尾的状态摘要文本。
 * @param prim 目标图元
 */
function noteOf(prim: Twin2dPrim): string {
  const marks: string[] = []
  if (prim.hidden) marks.push('隐藏')
  if (prim.when !== null) marks.push('有条件')
  if (prim.kind === 'box') marks.push(`${prim.children.length} 子`)
  return marks.join(' · ')
}

/**
 * 将一层图元及每层末尾插入位展平追加到结果列表中。
 * @param list 当前层级的图元列表
 * @param parentId 父容器图元 ID，为 null 表示根层
 * @param depth 当前层级深度
 * @param into 展平结果收集数组
 */
function walkPrims(
  list: readonly Twin2dPrim[],
  parentId: string | null,
  depth: number,
  into: Twin2dPrimRow[],
): void {
  for (const [index, prim] of list.entries()) {
    const isBox = prim.kind === 'box'
    into.push({
      key: `row:${prim.id}`,
      spot: { parentId, index },
      depth,
      hasRow: true,
      id: prim.id,
      kindLabel: TWIN_2D_PRIM_KIND_LABELS[prim.kind],
      summary: primDisplaySummary(prim),
      hidden: prim.hidden,
      icon: TWIN_2D_PRIM_KIND_ICONS[prim.kind],
      note: noteOf(prim),
      isBox,
      childCount: isBox ? prim.children.length : 0,
    })
    if (isBox) walkPrims(prim.children, prim.id, depth + 1, into)
  }
  into.push({
    key: `end:${parentId ?? ''}`,
    spot: { parentId, index: list.length },
    depth,
    hasRow: false,
    id: '',
    kindLabel: '',
    summary: '',
    hidden: false,
    icon: '',
    note: '',
    isBox: false,
    childCount: 0,
  })
}

/**
 * 将整棵图元树展平为可供列表渲染的行序列。
 * @param prims 图元树列表
 */
export function twin2dPrimRows(
  prims: readonly Twin2dPrim[],
): readonly Twin2dPrimRow[] {
  const rows: Twin2dPrimRow[] = []
  walkPrims(prims, null, 0, rows)
  return rows
}

/**
 * 根据当前选中图元计算新图元的默认插入位置和提示文案。
 * @param prims 图元树列表
 * @param selected 当前选中的图元 ID
 */
export function twin2dPrimAddAt(
  prims: readonly Twin2dPrim[],
  selected: string,
): Twin2dPrimAddAt {
  const at = findTwin2dPrim(prims, selected)
  if (at === null) {
    return {
      spot: { parentId: null, index: prims.length },
      hint: '新图元落在根层末尾',
    }
  }
  if (at.prim.kind === 'box') {
    return {
      spot: { parentId: at.prim.id, index: at.prim.children.length },
      hint: `新图元落进 ${at.prim.id} 里`,
    }
  }
  return {
    spot: { parentId: at.parentId, index: at.index + 1 },
    hint: `新图元排在 ${at.prim.id} 后面`,
  }
}
